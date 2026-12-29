/**
 * #620: a candidate element (a fragment a person wrote, not stored yet) put
 * into a copy of the model and checked there. Pure: no database, no logging,
 * and neither the document nor the fragment given is changed.
 *
 * Problems of the whole document carry document pointers. The ones inside the
 * candidate are given back with pointers into the fragment, so an editor can
 * mark the line; the others stay document pointers, in `documentProblems`.
 */
import { copyKnectaDisplayOnly, knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import { CheckedOssieDocument, checkOssieDocument } from '../agent/osi/ossie-document';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { normalizedDatasetQuery } from '../sources/dataset-query';
import {
  SourceRef,
  TableKeys,
  datasetTable,
  isQueryDataset,
  sameSourceText,
  setQuerySources,
  setSourceKey,
  statedSourceKey,
  tableSourceProblem,
  statedSourceKeys,
} from '../sources/dataset-source';
import { ElementDocumentError, ElementKind, definitionOf, elementPointer, extractElements, metricKey } from './element-document';
import { planElementReplace, sameJoin } from './element-replace';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Longest key an element row can hold (`semantic_model_elements.key`). */
export const MAX_ELEMENT_KEY = 500;

export interface ElementProblem {
  /** JSON Pointer (RFC 6901); '' is the fragment (or the document) itself. */
  pointer: string;
  message: string;
  /** `structural` for Knecta's own rules, `schema` for the Ossie schema, `query` for the rules of a dataset query (#670). */
  code?: 'structural' | 'schema' | 'query';
}

export interface Candidate {
  kind: ElementKind;
  fragment: Obj;
  /** The dataset of a new field. */
  dataset?: string;
  /** Set when the candidate replaces the stored element with this key. */
  replaceKey?: string;
  /** Relationships stored together with a new dataset. */
  relationships?: Obj[];
  /** A dataset that is not stored, used as one side of a relationship. */
  datasetFragment?: Obj;
  /** Stored fields a replaced query dataset may lose: their column left the result of its new query (#670). */
  removableFields?: readonly string[];
  /** The sources of the model, to tell the tables of its datasets apart. */
  sources?: readonly SourceRef[];
}

/** Where a part of the candidate sits in the spliced document. */
export interface PointerMap {
  document: string;
  fragment: string;
}

export interface SplicedCandidate {
  document: Obj;
  pointers: PointerMap[];
}

export interface CheckedCandidate {
  valid: boolean;
  /** The first check that failed; null when valid. */
  code: 'MODEL_INVALID' | 'OSSIE_SCHEMA_INVALID' | null;
  problems: ElementProblem[];
  documentProblems: ElementProblem[];
  fatalIssues: string[];
  /** The normalized document to store; null when the candidate is not valid. */
  checked: CheckedOssieDocument | null;
}

const LISTS = { dataset: 'datasets', relationship: 'relationships', metric: 'metrics' } as const;

/** The document with the candidate in it: a new element at the end of its list, a replaced one in its place. */
export function spliceCandidate(document: unknown, c: Candidate, databaseType: string | null = null): SplicedCandidate {
  if (c.replaceKey !== undefined) {
    const at = elementPointer(document, c.kind, c.replaceKey);
    if (at === null) throw new ElementDocumentError('not_found', `Element ${c.kind} "${c.replaceKey}" is not in the document`, [c.replaceKey]);
    const plan = planElementReplace(document, c.kind, c.replaceKey, c.fragment, databaseType);
    return withDatasetFragment({ document: plan.document, pointers: [{ document: at, fragment: '' }] }, c);
  }
  const copy = clone(document) as Obj;
  const def = definitionOf(copy);
  if (!def) throw new ElementDocumentError('invalid_document', 'The semantic model has no document');
  const append = (owner: Obj, list: string, base: string, fragment: Obj, pointer: string): PointerMap => {
    if (!Array.isArray(owner[list])) owner[list] = [];
    owner[list].push(clone(fragment));
    return { document: `${base}/${list}/${owner[list].length - 1}`, fragment: pointer };
  };
  const root = '/semantic_model/0';
  const pointers: PointerMap[] = [];
  // A metric of a dataset only comes back in a restore (#1167): nobody can add one
  if (c.kind === 'field' || (c.kind === 'metric' && c.dataset !== undefined)) {
    const list = c.kind === 'field' ? 'fields' : 'metrics';
    const index = Array.isArray(def.datasets) ? def.datasets.findIndex((d: unknown) => isObj(d) && d.name === c.dataset) : -1;
    if (index < 0) throw new ElementDocumentError('parent_missing', `Dataset "${c.dataset}" is not in the document`, [String(c.dataset)]);
    pointers.push(append(def.datasets[index], list, `${root}/datasets/${index}`, c.fragment, ''));
  } else {
    pointers.push(append(def, LISTS[c.kind], root, c.fragment, ''));
  }
  (c.relationships ?? []).forEach((r, i) => pointers.push(append(def, 'relationships', root, r, `/relationships/${i}`)));
  return withDatasetFragment({ document: copy, pointers }, c);
}

function withDatasetFragment(spliced: SplicedCandidate, c: Candidate): SplicedCandidate {
  const def = definitionOf(spliced.document);
  // Appended last, so no pointer moves
  if (c.datasetFragment && def) (Array.isArray(def.datasets) ? def.datasets : (def.datasets = [])).push(clone(c.datasetFragment));
  return spliced;
}

/** Split document problems into those of the candidate (pointers into the fragment) and the rest. */
export function mapProblems(
  problems: readonly ElementProblem[],
  pointers: readonly PointerMap[],
): { problems: ElementProblem[]; documentProblems: ElementProblem[] } {
  const own: ElementProblem[] = [];
  const rest: ElementProblem[] = [];
  for (const p of problems) {
    const at = pointers.find((m) => p.pointer === m.document || p.pointer.startsWith(`${m.document}/`));
    if (at) own.push({ ...p, pointer: at.fragment + p.pointer.slice(at.document.length) });
    else rest.push({ ...p });
  }
  return { problems: own, documentProblems: rest };
}

/** The key the candidate would have, or null while it has no usable name. */
export function candidateKey(c: Candidate, document: unknown): string | null {
  const name = c.fragment.name;
  if (typeof name !== 'string' || name === '') return null;
  const stored = c.replaceKey === undefined ? undefined : extractElements(document).find((e) => e.kind === c.kind && e.key === c.replaceKey);
  if (c.kind === 'field') return `${stored?.dataset ?? c.dataset}.${name}`;
  return c.kind === 'metric' ? metricKey(name, stored?.dataset ?? c.dataset) : name;
}

/** What of the candidate the model already has: its key, or the dataset that reads the same table, or has the same query over the same sources. */
export function candidateConflicts(document: unknown, c: Candidate): { key: string | null; sourceDataset: string | null } {
  const elements = extractElements(document);
  const key = candidateKey(c, document);
  const taken = key !== null && key !== c.replaceKey && elements.some((e) => e.kind === c.kind && e.key === key);
  let sourceDataset: string | null = null;
  if (c.kind === 'dataset' && typeof c.fragment.source === 'string') {
    const stored = elements.find((e) => e.kind === 'dataset' && e.key === c.replaceKey);
    const keys = new TableKeys([...elements.filter((e) => e.kind === 'dataset').map((e) => e.fragment), c.fragment], c.sources);
    if (!stored || !sameSource(stored.fragment, c.fragment, keys, c.sources)) {
      const other = elements.find((e) => e.kind === 'dataset' && e.key !== c.replaceKey && sameSource(e.fragment, c.fragment, keys, c.sources));
      sourceDataset = other?.key ?? null;
    }
  }
  return { key: taken ? key : null, sourceDataset };
}

/** Both are query datasets with the same query, comments and white space aside (#670). */
export function sameDatasetQuery(a: unknown, b: unknown): boolean {
  if (!isObj(a) || !isObj(b) || !isQueryDataset(a) || !isQueryDataset(b)) return false;
  return normalizedDatasetQuery(a.source) === normalizedDatasetQuery(b.source);
}

/**
 * #670: why the stored check of a query dataset no longer applies after a
 * replace: the query changed (comments and white space aside; also to or from
 * a table), or the primary key names other fields. Null when neither did, or
 * when no query is involved: a table dataset has no stored check of its own.
 */
export function queryCheckOutdated(before: unknown, after: unknown): 'queryEdited' | 'primaryKeyEdited' | null {
  if (!isObj(before) || !isObj(after) || (!isQueryDataset(before) && !isQueryDataset(after))) return null;
  if (!sameDatasetQuery(before, after)) return 'queryEdited';
  const key = (d: Obj) =>
    JSON.stringify((Array.isArray(d.primary_key) ? d.primary_key : []).map((k: unknown) => (typeof k === 'string' ? k.trim().toLowerCase() : '')).sort());
  return key(before) === key(after) ? null : 'primaryKeyEdited';
}

/**
 * The same source. Tables: by the key when both datasets name one, else by the
 * text. Queries: by the normalised text and the sources they read (#1325): the
 * same text on another connection reads other data. When the sources of either
 * cannot be told, the text alone decides. A query and a table are never the
 * same source, also when the query reads that table.
 */
function sameSource(a: Obj, b: Obj, keys: TableKeys, sources: Candidate['sources'] = []): boolean {
  if (typeof a.source !== 'string' || typeof b.source !== 'string' || a.source.trim() === '' || b.source.trim() === '') return false;
  if (isQueryDataset(a) || isQueryDataset(b)) {
    if (!sameDatasetQuery(a, b)) return false;
    const [ofA, ofB] = [knownQuerySources(a, sources), knownQuerySources(b, sources)];
    return !ofA || !ofB || (ofA.length === ofB.length && ofA.every((key) => ofB.includes(key)));
  }
  if (!datasetTable(a) || !datasetTable(b)) return sameSourceText(a, b);
  const key = keys.ofDataset(a);
  return key !== '' && key === keys.ofDataset(b);
}

/** The sources a query dataset reads: those it names, else the only one of the model. Null when they cannot be told. */
function knownQuerySources(dataset: Obj, sources: NonNullable<Candidate['sources']>): string[] | null {
  if (sources.length === 1) return [sources[0].key];
  const keys = statedSourceKeys(dataset);
  return keys.length > 0 && (sources.length === 0 || keys.every((key) => sources.some((s) => s.key === key))) ? keys : null;
}

/**
 * A person's fragment in the shape Knecta stores: values the 0.1.1 schema has
 * no key for go into the Knecta extension, and a relationship's description
 * into `ai_context.instructions`. Any other unknown key is left for the schema
 * to report. A fragment never claims a check result: `check_status` is the
 * stored one while the join is the same, and none otherwise. A domain is
 * written by its own route only.
 */
export function normalizeFragment(kind: ElementKind, fragment: Obj, stored?: Obj): Obj {
  const out = clone(fragment);
  if (kind === 'field') moveToExtension(out, 'data_type', (v) => typeof v === 'string');
  if (kind === 'metric') moveToExtension(out, 'label', (v) => typeof v === 'string');
  if (kind === 'dataset') {
    copyKnectaDisplayOnly(stored ?? {}, out, 'dataset');
    if (isQueryDataset(out)) {
      // A query dataset says so, and names its sources; left out, they stay the ones it has
      const keys = statedSourceKeys(out);
      setQuerySources(out, keys.length > 0 ? keys : statedSourceKeys(stored));
    } else if (statedSourceKey(out) === null) {
      // Left out, the source of the dataset stays the one it has
      setSourceKey(out, statedSourceKey(stored));
    }
    for (const f of objects(out.fields)) moveToExtension(f, 'data_type', (v) => typeof v === 'string');
    for (const m of objects(out.metrics)) moveToExtension(m, 'label', (v) => typeof v === 'string');
  }
  if (kind === 'relationship') {
    moveToExtension(out, 'cardinality', (v) => v === 'one_to_one' || v === 'many_to_one');
    if (typeof out.ai_context === 'string') out.ai_context = { instructions: out.ai_context };
    if (isObj(out.ai_context) && typeof out.ai_context.notes === 'string') {
      const { notes, ...rest } = out.ai_context;
      out.ai_context = { ...rest, instructions: rest.instructions ?? notes };
    }
    const kept = stored && sameJoin(stored, out) ? knectaValue(stored, 'check_status') : undefined;
    if (isObj(out.ai_context)) delete out.ai_context.check_status;
    if (knectaValue(out, 'check_status') !== kept) setKnectaValues(out, { check_status: kept });
  }
  return out;
}

/** Move a top-level key the schema does not allow into the Knecta extension; a value of the wrong type stays for the schema to report. */
function moveToExtension(element: Obj, key: string, fits: (v: unknown) => boolean): void {
  if (!(key in element) || !fits(element[key])) return;
  const value = element[key];
  delete element[key];
  setKnectaValues(element, { [key]: value === '' ? undefined : value });
}

/** Rules of a candidate that the checks of a whole document do not have, or report on the other element. */
function ownProblems(document: unknown, c: Candidate): ElementProblem[] {
  const out: ElementProblem[] = [];
  const add = (pointer: string, message: string) => out.push({ pointer, message, code: 'structural' });
  const conflict = candidateConflicts(document, c);
  if (conflict.key !== null) add('/name', `the name "${c.fragment.name}" is taken`);
  if (conflict.sourceDataset !== null) {
    add('/source', `the dataset "${conflict.sourceDataset}" already uses this ${isQueryDataset(c.fragment) ? 'query on the same source' : 'table'}`);
  }
  if (c.kind === 'metric' && typeof c.fragment.name === 'string' && c.fragment.name.includes('::')) add('/name', 'a metric name cannot contain "::"');
  if ((candidateKey(c, document)?.length ?? 0) > MAX_ELEMENT_KEY) add('/name', 'the name is too long');
  if (c.kind === 'dataset' && !isQueryDataset(c.fragment, c.sources ?? [])) {
    // #676: a statement that is not a query (`DELETE FROM shop.decoy`) is not the name of a table.
    // A stored source stays replaceable as it is
    const stored = c.replaceKey === undefined ? undefined : extractElements(document).find((e) => e.kind === 'dataset' && e.key === c.replaceKey);
    const problem = stored?.fragment?.source === c.fragment.source ? null : tableSourceProblem(c.fragment.source, (c.sources ?? []).map((s) => s.databaseName ?? null));
    if (problem) add('/source', problem);
  }
  if (c.kind === 'dataset') {
    if (c.replaceKey !== undefined) {
      const removable = new Set(c.removableFields ?? []);
      const removed = planElementReplace(document, 'dataset', c.replaceKey, c.fragment).removedFields.filter((f) => !removable.has(f));
      if (removed.length > 0) add('/fields', `stored fields are missing: ${removed.join(', ')}`);
    }
    (Array.isArray(c.fragment.fields) ? c.fragment.fields : []).forEach((f: unknown, i: number) => {
      if (isObj(f) && `${c.fragment.name}.${f.name}`.length > MAX_ELEMENT_KEY) add(`/fields/${i}/name`, 'the name is too long');
    });
  }
  (c.relationships ?? []).forEach((r, i) => {
    if (typeof r.name === 'string' && r.name.length > MAX_ELEMENT_KEY) add(`/relationships/${i}/name`, 'the name is too long');
    if (r.from !== c.fragment.name && r.to !== c.fragment.name) add(`/relationships/${i}/from`, 'one side of the relationship has to be the new dataset');
  });
  return out;
}

/** The structural rules, then the Ossie schema, on the document with the candidate in it. */
export function checkCandidate(document: unknown, c: Candidate, databaseType: string | null = null): CheckedCandidate {
  const own = ownProblems(document, c);
  const spliced = spliceCandidate(document, c, databaseType);
  const invalid = (code: 'MODEL_INVALID' | 'OSSIE_SCHEMA_INVALID', found: ElementProblem[], fatalIssues: string[]): CheckedCandidate => {
    const mapped = mapProblems(found, spliced.pointers);
    // A taken name is told once, on the candidate, whichever of the two the validator reports
    const taken = candidateConflicts(document, c).key !== null;
    const second = (p: ElementProblem) => taken && p.pointer.endsWith('/name') && p.message.startsWith('duplicate ');
    return {
      valid: false,
      code,
      problems: [...own, ...mapped.problems.filter((p) => !(p.pointer === '/name' && second(p)))],
      documentProblems: mapped.documentProblems.filter((p) => !second(p)),
      fatalIssues,
      checked: null,
    };
  };
  const copy = clone(spliced.document);
  const validation = validateAndFixModel(copy);
  if (!validation.isValid || own.length > 0) {
    return invalid('MODEL_INVALID', validation.fatalProblems.map((p) => ({ ...p, code: 'structural' as const })), [
      ...own.map((p) => p.message),
      ...validation.fatalIssues,
    ]);
  }
  const checked = checkOssieDocument(copy);
  if (!checked.schema.valid) {
    return invalid('OSSIE_SCHEMA_INVALID', checked.schema.problems.map(({ pointer, message }) => ({ pointer, message, code: 'schema' as const })), []);
  }
  return { valid: true, code: null, problems: [], documentProblems: [], fatalIssues: [], checked };
}
