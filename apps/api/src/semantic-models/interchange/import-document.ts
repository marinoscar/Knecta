/**
 * SMQ.15 (#323): the pure parts of importing an Ossie document into a
 * semantic model and of validating one (0.1.1 here; `import-ossie-03.ts` reads
 * the 0.3 shape as 0.1.1 first): parse (YAML or JSON text, or an
 * object), locate structural problems as JSON Pointers, merge by name, the
 * diff per element kind, the element a pointer falls in, and the dataset
 * sources to check on the connection. No database, no logging.
 */
import {
  SourceRef,
  databaseOfSource,
  isQueryDataset,
  setDatasetQuery,
  setSourceKey,
  sourceCovering,
  statedSourceKey,
  statedSourceKeys,
} from '../sources/dataset-source';
import * as jsYaml from 'js-yaml';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { CheckedOssieDocument, checkOssieDocument } from '../agent/osi/ossie-document';
import { OSSIE_SPEC_VERSION } from '../agent/osi/ossie-schema-validator';
import { OSSIE_03_SPEC_VERSION } from '../agent/osi/ossie-03/schema-validator';
import {
  ELEMENT_KINDS,
  ElementKind,
  definitionOf,
  elementId,
  extractElements,
  metricKey,
  stableJson,
} from '../elements/element-document';

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Longest document text accepted (characters). The request body limit (1 MiB) applies first. */
export const MAX_IMPORT_DOCUMENT_CHARS = 1_000_000;
/** Most JSON nodes a parsed document may expand to (guards against YAML alias expansion). */
export const MAX_IMPORT_DOCUMENT_NODES = 200_000;

export type ImportFormat = 'yaml' | 'json';
export type ImportMode = 'replace' | 'merge';

/** One located problem. Messages name elements and keys, never document text. */
export interface LocatedProblem {
  /** `ossie`: the Ossie JSON Schema of the document's version; `knecta`: Knecta's structural and reference checks; `parse`: the text did not parse. */
  source: 'ossie' | 'knecta' | 'parse';
  severity: 'error' | 'warning';
  /** JSON Pointer (RFC 6901) into the document; '' for the root or when unknown. */
  pointer: string;
  message: string;
  /** Machine-readable reason, where there is one. */
  code?: string;
  /** The rule of a dataset query that refused it (the code `analyzeDatasetQuery` gives); never the query. */
  rule?: string;
  /** The element the pointer falls in, so a screen can jump to it. */
  element?: { kind: ElementKind; key: string } | null;
  /** Merge only: whether the pointer is into the imported document or the merged result. */
  document?: 'imported' | 'result';
  /** 1-based line and column, for a parse error of YAML or JSON text. */
  line?: number;
  column?: number;
}

export class ImportDocumentError extends Error {
  constructor(
    readonly code: 'IMPORT_UNREADABLE' | 'IMPORT_TOO_LARGE' | 'OSSIE_VERSION_UNSUPPORTED',
    message: string,
    readonly problems: LocatedProblem[],
  ) {
    super(message);
  }
}

/** Count JSON nodes, stopping at `max` (shared YAML aliases count every time they are reached). */
function countNodes(value: unknown, max: number): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    count += 1;
    if (count > max) return count;
    if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (isObj(v)) for (const k of Object.keys(v)) stack.push(v[k]);
  }
  return count;
}

/** The document holds more values than an import takes. */
export const tooManyValues = (document: unknown): boolean => countNodes(document, MAX_IMPORT_DOCUMENT_NODES) > MAX_IMPORT_DOCUMENT_NODES;

/**
 * Parse an import document: an object, or YAML or JSON text. `format: json`
 * reads the text as strict JSON; otherwise YAML (which reads JSON too), with
 * the core schema so that a date-like string stays a string. Error messages
 * carry the line and column, never a snippet of the text. The result is in the
 * shape of its own version, 0.1.1 or 0.3.0.dev0; any other is refused.
 */
export function parseImportDocument(input: unknown, format?: ImportFormat, maxValues = MAX_IMPORT_DOCUMENT_NODES): Obj {
  let parsed: unknown = input;
  if (typeof input === 'string') {
    if (input.length > MAX_IMPORT_DOCUMENT_CHARS) {
      throw new ImportDocumentError('IMPORT_TOO_LARGE', `The document is longer than ${MAX_IMPORT_DOCUMENT_CHARS} characters`, []);
    }
    if (format === 'json') {
      try {
        parsed = JSON.parse(input);
      } catch (err) {
        const position = /position (\d+)/.exec(err instanceof Error ? err.message : '');
        const problem: LocatedProblem = { source: 'parse', severity: 'error', pointer: '', message: 'The document is not valid JSON' };
        if (position) {
          const before = input.slice(0, Number(position[1]));
          const lines = before.split('\n');
          problem.line = lines.length;
          problem.column = lines[lines.length - 1].length + 1;
        }
        throw new ImportDocumentError('IMPORT_UNREADABLE', 'The document is not valid JSON', [problem]);
      }
    } else {
      try {
        parsed = jsYaml.load(input, { schema: jsYaml.CORE_SCHEMA });
      } catch (err) {
        const y = err as { reason?: string; mark?: { line?: number; column?: number } };
        const problem: LocatedProblem = {
          source: 'parse',
          severity: 'error',
          pointer: '',
          message: `The document is not valid YAML${y.reason ? `: ${y.reason}` : ''}`,
        };
        if (typeof y.mark?.line === 'number') problem.line = y.mark.line + 1;
        if (typeof y.mark?.column === 'number') problem.column = y.mark.column + 1;
        throw new ImportDocumentError('IMPORT_UNREADABLE', 'The document is not valid YAML', [problem]);
      }
    }
  }
  if (!isObj(parsed)) {
    throw new ImportDocumentError('IMPORT_UNREADABLE', 'The document must be a YAML or JSON object', [
      { source: 'parse', severity: 'error', pointer: '', message: 'The document must be a YAML or JSON object' },
    ]);
  }
  if (countNodes(parsed, maxValues) > maxValues) {
    throw new ImportDocumentError('IMPORT_TOO_LARGE', `The document expands to more than ${maxValues} values`, []);
  }
  if (parsed.version !== undefined && parsed.version !== OSSIE_SPEC_VERSION && parsed.version !== OSSIE_03_SPEC_VERSION) {
    const message = `Import reads Ossie ${OSSIE_SPEC_VERSION} and ${OSSIE_03_SPEC_VERSION} documents`;
    throw new ImportDocumentError('OSSIE_VERSION_UNSUPPORTED', message, [
      { source: 'ossie', severity: 'error', pointer: '/version', message, code: 'OSSIE_VERSION_UNSUPPORTED' },
    ]);
  }
  // A plain JSON copy: no shared references, nothing the caller's object can change later
  return clone(parsed);
}

/** The JSON Pointer of a structural validator message (`Dataset[2] "orders".fields[1] ...`). */
export function structuralPointer(message: string): string {
  let m = /^Dataset\[(\d+)\](?: "[^"]*")?\.fields\[(\d+)\]/.exec(message);
  if (m) return `/semantic_model/0/datasets/${m[1]}/fields/${m[2]}`;
  m = /^Dataset\[(\d+)\](?: "[^"]*")?\.metrics\[(\d+)\]/.exec(message);
  if (m) return `/semantic_model/0/datasets/${m[1]}/metrics/${m[2]}`;
  m = /^Dataset\[(\d+)\]/.exec(message);
  if (m) return `/semantic_model/0/datasets/${m[1]}`;
  m = /^Relationship\[(\d+)\]/.exec(message);
  if (m) return `/semantic_model/0/relationships/${m[1]}`;
  m = /^Metric\[(\d+)\]/.exec(message);
  if (m) return `/semantic_model/0/metrics/${m[1]}`;
  if (message.startsWith('Model definition')) return '/semantic_model/0';
  return '';
}

function unescapeToken(t: string): string {
  return t.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** The element a JSON Pointer falls in, or null (root, model definition, unknown index). */
export function elementAtPointer(doc: unknown, pointer: string): { kind: ElementKind; key: string } | null {
  const def = definitionOf(doc);
  if (!def || !pointer.startsWith('/semantic_model/0/')) return null;
  const parts = pointer.split('/').slice(3).map(unescapeToken);
  const at = (list: unknown, i: string): Obj | null => {
    if (!Array.isArray(list) || !/^\d+$/.test(i)) return null;
    const v = list[Number(i)];
    return isObj(v) && typeof v.name === 'string' && v.name !== '' ? v : null;
  };
  if (parts[0] === 'datasets') {
    const ds = at(def.datasets, parts[1]);
    if (!ds) return null;
    if (parts[2] === 'fields') {
      const f = at(ds.fields, parts[3]);
      if (f) return { kind: 'field', key: `${ds.name}.${f.name}` };
    }
    if (parts[2] === 'metrics') {
      const m = at(ds.metrics, parts[3]);
      if (m) return { kind: 'metric', key: metricKey(m.name, ds.name) };
    }
    return { kind: 'dataset', key: ds.name };
  }
  if (parts[0] === 'relationships') {
    const r = at(def.relationships, parts[1]);
    return r ? { kind: 'relationship', key: r.name } : null;
  }
  if (parts[0] === 'metrics') {
    const m = at(def.metrics, parts[1]);
    return m ? { kind: 'metric', key: m.name } : null;
  }
  return null;
}

/** The result of the structural validator and the Ossie schema on one document. */
export interface DocumentCheck {
  /** The structurally fixed, normalized document (what a save would store). */
  checked: CheckedOssieDocument;
  /** Structural errors (`knecta`) and schema problems (`ossie`), located. */
  errors: LocatedProblem[];
  /** Structural warnings, located. */
  warnings: LocatedProblem[];
  fixedIssues: string[];
  structuralValid: boolean;
}

/**
 * Run the structural validator (it fixes what it can on a copy) and then the
 * Ossie schema on the fixed, normalized copy: the same steps as PATCH.
 * Pointers of structural problems refer to the input; schema pointers to the
 * normalized copy (the same indexes: normalization never reorders).
 */
export function checkDocument(input: Obj): DocumentCheck {
  const copy = clone(input);
  const structural = validateAndFixModel(copy);
  const checked = checkOssieDocument(copy);
  const errors: LocatedProblem[] = [];
  const located = (message: string, severity: 'error' | 'warning'): LocatedProblem => {
    const pointer = structuralPointer(message);
    return { source: 'knecta', severity, pointer, message, element: elementAtPointer(copy, pointer) };
  };
  for (const issue of structural.fatalIssues) errors.push(located(issue, 'error'));
  for (const p of checked.schema.problems) {
    errors.push({ source: 'ossie', severity: 'error', pointer: p.pointer, message: p.message, element: elementAtPointer(checked.document, p.pointer) });
  }
  return {
    checked,
    errors,
    warnings: structural.warnings.map((w) => located(w, 'warning')),
    fixedIssues: structural.fixedIssues,
    structuralValid: structural.isValid,
  };
}

/**
 * A copy of `checked` whose model, datasets and fields have the `ai_context` of
 * `given`, or none where `given` has none: the defaults `checkDocument` adds are
 * not written (#1262, a workbook changes only what a person changed). `given`
 * is the document before the check, with the same lists in the same order.
 */
export function withGivenAiContext(checked: Obj, given: Obj): Obj {
  const out = clone(checked);
  const restore = (to: unknown, from: unknown) => {
    if (!isObj(to) || !isObj(from)) return;
    if (from.ai_context === undefined) delete to.ai_context;
    else to.ai_context = clone(from.ai_context);
  };
  const def = definitionOf(out);
  const givenDef = definitionOf(given);
  if (!def || !givenDef) return out;
  restore(def, givenDef);
  (Array.isArray(def.datasets) ? def.datasets : []).forEach((dataset: unknown, i: number) => {
    const own = (Array.isArray(givenDef.datasets) ? givenDef.datasets : [])[i];
    restore(dataset, own);
    if (!isObj(dataset) || !isObj(own) || !Array.isArray(dataset.fields)) return;
    dataset.fields.forEach((field: unknown, j: number) => restore(field, (own.fields as unknown[] | undefined)?.[j]));
  });
  return out;
}

/** Merge a list by `name`: an entry of `incoming` replaces the entry of the same name, new names are appended. */
function mergeByName(base: unknown, incoming: unknown, mergeEntry?: (old: Obj, next: Obj) => Obj): Obj[] | undefined {
  const out: Obj[] = Array.isArray(base) ? clone(base) : [];
  if (!Array.isArray(incoming)) return Array.isArray(base) ? out : undefined;
  // By name, the first of each: a list of thousands of fields must not be searched once per entry
  const at = new Map<string, number>();
  const index = (o: unknown, i: number) => {
    if (isObj(o) && typeof o.name === 'string' && !at.has(o.name)) at.set(o.name, i);
  };
  out.forEach(index);
  for (const entry of incoming) {
    if (!isObj(entry)) continue;
    const i = typeof entry.name === 'string' ? at.get(entry.name) : undefined;
    if (i !== undefined) out[i] = mergeEntry ? mergeEntry(out[i], entry) : clone(entry);
    else index(entry, out.push(clone(entry)) - 1);
  }
  return out;
}

/**
 * `checkDocument` gives the model and each dataset a default `ai_context`. A
 * merge would take that for something the document says and clear the stored
 * one (#773), so a copy of `checked` without those defaults is what is merged.
 * `given` is the document before the check, with its datasets in the same
 * order. One that is given, also empty or null, stays and replaces the stored.
 */
export function withoutDefaultAiContext(checked: Obj, given: Obj): Obj {
  const out = clone(checked);
  const def = definitionOf(out);
  const givenDef = definitionOf(given);
  if (!def || !givenDef) return out;
  if (givenDef.ai_context === undefined) delete def.ai_context;
  if (Array.isArray(def.datasets) && Array.isArray(givenDef.datasets)) {
    const before: unknown[] = givenDef.datasets;
    def.datasets.forEach((ds: unknown, i: number) => {
      const own = before[i];
      if (isObj(ds) && isObj(own) && own.ai_context === undefined) delete ds.ai_context;
    });
  }
  return out;
}

/**
 * `merge`: the imported document adds and updates by name and never deletes.
 * Model-level properties and a dataset's own properties given by the import
 * replace the stored ones, and those it leaves out are kept (a dataset listed
 * only to carry new fields keeps its primary key and description); fields,
 * dataset metrics, relationships and model metrics are replaced whole by name,
 * new names are added. Both documents should
 * be normalized (Knecta values in their extensions) before the merge.
 */
export function mergeDocuments(base: unknown, incoming: Obj): Obj {
  const baseDef = definitionOf(base);
  const incDef = definitionOf(incoming);
  if (!baseDef) return clone(incoming);
  const result = clone(base) as Obj;
  if (!incDef) return result;
  const def = definitionOf(result)!;
  for (const [k, v] of Object.entries(incDef)) {
    if (k === 'datasets' || k === 'relationships' || k === 'metrics') continue;
    def[k] = clone(v);
  }
  const datasets = mergeByName(def.datasets, incDef.datasets, (old, next) => {
    const { fields: _f, metrics: _m, ...own } = next;
    const { fields: _of, metrics: _om, ...oldOwn } = old;
    const merged: Obj = { ...oldOwn, ...clone(own) };
    const fields = mergeByName(old.fields, next.fields);
    const metrics = mergeByName(old.metrics, next.metrics);
    if (fields !== undefined) merged.fields = fields;
    if (metrics !== undefined) merged.metrics = metrics;
    return merged;
  });
  if (datasets !== undefined) def.datasets = datasets;
  const relationships = mergeByName(def.relationships, incDef.relationships);
  if (relationships !== undefined) def.relationships = relationships;
  const metrics = mergeByName(def.metrics, incDef.metrics);
  if (metrics !== undefined) def.metrics = metrics;
  // Root keys other than the definitions (version, custom_extensions)
  for (const [k, v] of Object.entries(incoming)) {
    if (k !== 'semantic_model') result[k] = clone(v);
  }
  return result;
}

export interface KindDiff {
  added: string[];
  changed: string[];
  removed: string[];
}

export type ElementDiff = Record<ElementKind, KindDiff>;

export interface DocumentDiff {
  /** Element keys per kind. A rename reads as a removed key and an added key. */
  diff: ElementDiff;
  /** Counts per kind and in total. */
  counts: Record<ElementKind | 'total', { added: number; changed: number; removed: number }>;
  /** Model-level properties (name, description, ai_context, extensions) changed. */
  modelChanged: boolean;
  /** Anything at all differs (key order aside). False: the import is a no-op on the document. */
  documentChanged: boolean;
}

/** What turns `previous` into `next`, per element kind, by element key. */
export function diffDocuments(previous: unknown, next: unknown): DocumentDiff {
  const prev = new Map(extractElements(previous).map((e) => [elementId(e.kind, e.key), e]));
  const nextEls = extractElements(next);
  const nextIds = new Set(nextEls.map((e) => elementId(e.kind, e.key)));
  const diff = Object.fromEntries(ELEMENT_KINDS.map((k) => [k, { added: [], changed: [], removed: [] }])) as unknown as ElementDiff;
  for (const e of nextEls) {
    const before = prev.get(elementId(e.kind, e.key));
    if (!before) diff[e.kind].added.push(e.key);
    else if (before.content !== e.content) diff[e.kind].changed.push(e.key);
  }
  for (const [id, e] of prev) if (!nextIds.has(id)) diff[e.kind].removed.push(e.key);

  const counts = {} as DocumentDiff['counts'];
  const total = { added: 0, changed: 0, removed: 0 };
  for (const k of ELEMENT_KINDS) {
    counts[k] = { added: diff[k].added.length, changed: diff[k].changed.length, removed: diff[k].removed.length };
    total.added += counts[k].added;
    total.changed += counts[k].changed;
    total.removed += counts[k].removed;
  }
  counts.total = total;

  const own = (doc: unknown) => {
    const def = definitionOf(doc);
    if (!def) return 'null';
    const { datasets: _d, relationships: _r, metrics: _m, ...rest } = def;
    const root = isObj(doc) ? Object.fromEntries(Object.entries(doc).filter(([k]) => k !== 'semantic_model')) : {};
    return stableJson({ rest, root });
  };
  return {
    diff,
    counts,
    modelChanged: own(previous) !== own(next),
    documentChanged: stableJson(previous ?? null) !== stableJson(next),
  };
}

/** Dataset sources of a document with their pointers. */
export function datasetSources(doc: unknown): { dataset: string; source: string; pointer: string }[] {
  const def = definitionOf(doc);
  if (!def || !Array.isArray(def.datasets)) return [];
  const out: { dataset: string; source: string; pointer: string }[] = [];
  def.datasets.forEach((ds: unknown, i: number) => {
    if (isObj(ds) && typeof ds.name === 'string' && typeof ds.source === 'string' && ds.source.trim() !== '') {
      out.push({ dataset: ds.name, source: ds.source, pointer: `/semantic_model/0/datasets/${i}/source` });
    }
  });
  return out;
}

/** What an import says about the sources of the model it goes into (§8.3 of semantic-models-across-connections.md). */
export interface ImportSources {
  sources: readonly SourceRef[];
  /** A database or source key of the document to a source key of the model. */
  sourceMap?: Record<string, string>;
  /** The stored document. The databases it names count as those of the model's only source. */
  stored: unknown;
}

export interface MappedSources {
  document: Record<string, any>;
  /** The source of each dataset, in document order. Only complete when `unmapped` is empty. */
  mapping: { dataset: string; sourceKey: string }[];
  unmapped: { dataset: string; source: string }[];
}

/** The datasets of a document that have a name, in its order. */
export const datasetsOf = (doc: unknown): Obj[] => {
  const datasets = definitionOf(doc)?.datasets;
  return Array.isArray(datasets) ? datasets.filter((d) => isObj(d) && typeof d.name === 'string') : [];
};

/**
 * The source of the model each dataset of an imported document belongs to, by
 * its `source_key`, else by the database its `source` names; both through
 * `sourceMap` first. A dataset that no source covers, or more than one, is
 * unmapped, never guessed. Returns a copy in which `source_key` is that of the
 * model: always with several sources, and with one source only where the
 * document states a key. The text of `source` does not change. Pure.
 *
 * A query dataset (#673) goes to the source its `source_keys` name, else to
 * the only source; its extension then says so (`setDatasetQuery`). An
 * unmapped one is listed without its query.
 */
export function mapImportSources(doc: Record<string, any>, { sources, sourceMap = {}, stored }: ImportSources): MappedSources {
  const document = clone(doc);
  const mapping: MappedSources['mapping'] = [];
  const unmapped: MappedSources['unmapped'] = [];
  const databases = sources.map((s) => s.databaseName);
  const wanted = new Map(Object.entries(sourceMap).map(([from, to]) => [from.trim().toLowerCase(), to]));
  const known = new Set(sources.length === 1 ? datasetsOf(stored).map((d) => databaseOfSource(d.source, databases)?.toLowerCase()) : []);

  const resolve = (dataset: Obj): SourceRef | null => {
    const key = statedSourceKey(dataset);
    const database = databaseOfSource(dataset.source, databases);
    const byKey = (k: string | undefined) => sources.find((s) => s.key === k) ?? null;
    if (key !== null) {
      const to = wanted.get(key.trim().toLowerCase());
      if (to !== undefined) return byKey(to);
      if (byKey(key)) return byKey(key);
    }
    if (database !== null) {
      const to = wanted.get(database.trim().toLowerCase());
      if (to !== undefined) return byKey(to);
      if (known.has(database.toLowerCase())) return sources[0];
      return sourceCovering(database, sources);
    }
    // No database and no key: the only source, if there is one
    return key === null && sources.length === 1 ? sources[0] : null;
  };

  for (const dataset of datasetsOf(document)) {
    if (isQueryDataset(dataset, sources)) {
      const stated = statedSourceKeys(dataset);
      const found = stated.map((k) => sources.find((s) => s.key === (wanted.get(k.trim().toLowerCase()) ?? k)) ?? null);
      const own = stated.length === 0 && sources.length === 1 ? [sources[0]] : found;
      if (own.length === 0 || own.some((s) => s === null)) {
        // Never the query text
        unmapped.push({ dataset: dataset.name, source: '' });
        continue;
      }
      mapping.push({ dataset: dataset.name, sourceKey: own[0]!.key });
      setDatasetQuery(dataset, dataset.source, own.map((s) => s!.key));
      continue;
    }
    const source = resolve(dataset);
    if (!source) {
      unmapped.push({ dataset: dataset.name, source: typeof dataset.source === 'string' ? dataset.source : '' });
      continue;
    }
    mapping.push({ dataset: dataset.name, sourceKey: source.key });
    if (sources.length > 1 || statedSourceKey(dataset) !== null) setSourceKey(dataset, source.key);
  }
  return { document, mapping, unmapped };
}
