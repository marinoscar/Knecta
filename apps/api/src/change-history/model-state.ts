/**
 * The state of a semantic model as history items, and the document of a state
 * (CH.2, #1163). Pure: no database, no logging.
 *
 * Every dataset, field, relationship and metric of the document is an item
 * that holds its own object as stored. The lists they stand in are the `order`
 * of the state, as lineage ids:
 *
 *   datasets, relationships, metrics    the lists of `semantic_model[0]`
 *   fields:<lineage>, metrics:<lineage> the lists of one dataset
 *   context                             the parts of the generation context
 *
 * A list that is absent from the document is absent here; an empty one is [].
 *
 * What cannot be an item stays, as it is, in the object that holds it, and the
 * list names it by its place there (`#0`, `#1`): an entry without a name, a
 * second entry with the same key (as everywhere, the first one is the
 * element), a key longer than its column. Further entries of `semantic_model`,
 * unknown root keys and lists that are not lists stay in the `model` item. So
 * `documentFromState(modelStateOf(document))` always gives the document back.
 */
import { createHash } from 'crypto';
import { attachDomain, attachDomainList, detachDomain, detachDomainList } from '../semantic-models/domains/domain-document';
import { definitionOf, ELEMENT_KINDS, metricKey, splitChildKey, type ElementKind } from '../semantic-models/elements/element-document';
import { CONTEXT_FILE_SELECT, type ContextFileFacts } from '../semantic-models/context/context-file-facts';
import { CONTEXT_KIND_SELECT } from '../semantic-models/context/context-part-kind';
import {
  HistoryStateError,
  type ElementRowSide,
  type ElementSide,
  type HistoryItem,
  type HistoryState,
  type ModelItemKind,
} from './change-types';
import type { LineageEntry, LineageOf } from './lineage';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Longest key of a `change_items` and of a `semantic_model_elements` row. */
export const MAX_ITEM_KEY = 500;
/** Characters as PostgreSQL counts them. */
export const keyFits = (key: string): boolean => key.length <= MAX_ITEM_KEY || [...key].length <= MAX_ITEM_KEY;

export const fieldsOrder = (datasetLineageId: string) => `fields:${datasetLineageId}`;
export const metricsOrder = (datasetLineageId: string) => `metrics:${datasetLineageId}`;

/** The columns of `semantic_model_elements` that a state reads (a Prisma `select`). */
export const MODEL_ELEMENT_SELECT = {
  id: true,
  kind: true,
  key: true,
  origin: true,
  reviewStatus: true,
  checkStatus: true,
  reasonCode: true,
  inModel: true,
  editedByUser: true,
  proposal: true,
  evidence: true,
  decidedByUserId: true,
  decidedAt: true,
} as const;

export interface ModelElementRow {
  id: string;
  kind: string;
  key: string;
  origin: string;
  reviewStatus: string;
  checkStatus: string;
  reasonCode: string | null;
  inModel: boolean;
  editedByUser: boolean;
  proposal: unknown;
  evidence: unknown;
  decidedByUserId: string | null;
  decidedAt: Date | string | null;
}

/** The columns of `semantic_model_context_parts` that a state reads, to be ordered by `position`. */
export const MODEL_CONTEXT_SELECT = { id: true, ...CONTEXT_KIND_SELECT, title: true, text: true, ...CONTEXT_FILE_SELECT } as const;

export interface ModelContextPart {
  id: string | null;
  kind: string;
  title: string;
  text: string;
  /** Absent for a part that is no file Knecta read. */
  file?: ContextFileFacts | null;
}

/** The fragment of a `context` item. The text itself is in `change_blobs`. */
export interface ContextFragment {
  kind: string;
  title: string;
  /** SHA-256 (hex) of the text. */
  blob: string;
  /** Of a file Knecta read (#1337); absent for any other part, whose state is as it was before. */
  file?: ContextFileFacts;
}

/** The fragment of the `domains` item, as stored in the document; assignments by dataset name. */
export interface DomainsFragment {
  domains: unknown[];
  assignments: { dataset: string; domain: string; reason?: string }[];
}

/** The name of a text in `change_blobs`. */
export const blobHash = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

interface Entry {
  kind: ModelItemKind;
  key: string;
  elementId: string | null;
  parent: Entry | null;
  side: ElementSide;
}

interface List {
  /** The dataset that holds the list; null for a list of the model. */
  owner: Entry | null;
  name: 'datasets' | 'fields' | 'metrics' | 'relationships' | 'context';
  members: (Entry | string)[];
}

/**
 * The state of a model. `rows` are its `semantic_model_elements`, `parts` its
 * context parts in order. The state shares its objects with the document and
 * the rows: do not change them afterwards.
 */
export function modelStateOf(
  document: unknown,
  rows: readonly ModelElementRow[],
  parts: readonly ModelContextPart[],
  lineageOf: LineageOf,
): HistoryState {
  const { entries, lists } = readModel(document, rows, parts);
  const lineages = new Map<Entry, string>();
  const state: HistoryState = { items: new Map(), order: {} };
  // A parent stands before its children in `entries`
  for (const e of entries) {
    const parentLineageId = e.parent ? lineages.get(e.parent)! : null;
    const lineageId = lineageOf({ kind: e.kind, key: e.key, elementId: e.elementId, parentLineageId });
    lineages.set(e, lineageId);
    state.items.set(lineageId, { kind: e.kind, key: e.key, parentLineageId, elementId: e.elementId, side: e.side });
  }
  for (const { owner, name, members } of lists) {
    const list = owner ? (name === 'fields' ? fieldsOrder : metricsOrder)(lineages.get(owner)!) : name;
    state.order[list] = members.map((m) => (typeof m === 'string' ? m : lineages.get(m)!));
  }
  return state;
}

/** The items a model would have, to find their lineages first (`lineagesFor` in `change-store.ts`). */
export function modelEntriesOf(document: unknown, rows: readonly ModelElementRow[], parts: readonly ModelContextPart[]): LineageEntry[] {
  return readModel(document, rows, parts).entries.map(({ kind, key, elementId }) => ({ kind, key, elementId }));
}

function readModel(document: unknown, rows: readonly ModelElementRow[], parts: readonly ModelContextPart[]) {
  const entries: Entry[] = [];
  const lists: List[] = [];
  const rowOf = new Map(rows.map((r) => [`${r.kind}:${r.key}`, r]));
  const found = new Map<string, Entry>();

  const add = (kind: ModelItemKind, key: string, fragment: Obj | null, parent: Entry | null, row: ModelElementRow | null, elementId = row?.id ?? null) => {
    const entry: Entry = { kind, key, elementId, parent, side: { fragment, row: row && rowSide(row) } };
    entries.push(entry);
    if ((ELEMENT_KINDS as readonly string[]).includes(kind)) found.set(`${kind}:${key}`, entry);
    return entry;
  };

  /** One list of `holder`: its items, and `holder` with only what is not an item. */
  const takeList = (holder: Obj, owner: Entry | null, name: List['name'], itemOf: (entry: Obj, name: string) => Entry | null): Obj => {
    const list = holder[name];
    if (!Array.isArray(list)) return holder;
    const left: unknown[] = [];
    const members = list.map((entry: unknown) => {
      const item = isObj(entry) && typeof entry.name === 'string' && entry.name !== '' ? itemOf(entry, entry.name) : null;
      if (item) return item;
      left.push(entry);
      return `#${left.length - 1}`;
    });
    lists.push({ owner, name, members });
    const { [name]: _list, ...rest } = holder;
    return left.length > 0 ? { ...rest, [name]: left } : rest;
  };
  const element = (kind: ElementKind, key: string, fragment: Obj, parent: Entry | null) =>
    found.has(`${kind}:${key}`) || !keyFits(key) ? null : add(kind, key, fragment, parent, rowOf.get(`${kind}:${key}`) ?? null);

  if (document !== null && document !== undefined) {
    if (!isObj(document)) throw new HistoryStateError('document_not_an_object');
    const model = add('model', 'model', document, null, null);
    let def = definitionOf(document) as Obj | null;
    if (def) {
      const assignments: DomainsFragment['assignments'] = [];
      const domains = add('domains', 'domains', null, null, null);
      def = takeList(def, null, 'datasets', (dataset, name) => {
        const item = element('dataset', name, dataset, null);
        if (!item) return null;
        const { element: own, assignment } = detachDomain(dataset);
        if (assignment) assignments.push({ dataset: name, ...assignment });
        const withoutFields = takeList(own, item, 'fields', (f, field) => element('field', `${name}.${field}`, f, item));
        item.side.fragment = takeList(withoutFields, item, 'metrics', (m, metric) => element('metric', metricKey(metric, name), m, item));
        return item;
      });
      def = takeList(def, null, 'relationships', (r, name) => element('relationship', name, r, null));
      def = takeList(def, null, 'metrics', (m, name) => element('metric', name, m, null));
      const list = detachDomainList(def);
      const fragment: DomainsFragment = { domains: list.domains ?? [], assignments: byDataset(assignments) };
      domains.side.fragment = fragment as unknown as Obj;
      model.side.fragment = { ...document, semantic_model: [list.element, ...(document.semantic_model as unknown[]).slice(1)] };
    }
  }

  // Rows of elements that are not in the document: rejected ones, with their fragment in `proposal`
  const datasetsFirst = [...rows].sort((a, b) => Number(b.kind === 'dataset') - Number(a.kind === 'dataset'));
  for (const row of datasetsFirst) {
    if (found.has(`${row.kind}:${row.key}`)) continue;
    add(row.kind as ElementKind, row.key, null, datasetOfRow(row, found), row);
  }

  const context = parts.map((p) => {
    const fragment: ContextFragment = { kind: p.kind, title: p.title, blob: blobHash(p.text), ...(p.file ? { file: p.file } : {}) };
    return add('context', contextKey(p), fragment as unknown as Obj, null, null, p.id);
  });
  lists.push({ owner: null, name: 'context', members: context });
  return { entries, lists };
}

/** Parts have no name of their own: the title, which several can share. */
const contextKey = (part: ModelContextPart): string => [...(part.title.trim() || 'Text')].slice(0, MAX_ITEM_KEY).join('');

function rowSide(row: ModelElementRow): ElementRowSide {
  return {
    origin: row.origin,
    reviewStatus: row.reviewStatus,
    checkStatus: row.checkStatus,
    reasonCode: row.reasonCode,
    inModel: row.inModel,
    editedByUser: row.editedByUser,
    proposal: row.proposal ?? null,
    evidence: isObj(row.evidence) ? row.evidence : {},
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt === null ? null : new Date(row.decidedAt).toISOString(),
  };
}

/** The dataset item a row without a place in the document belongs to; null when that dataset is gone. */
function datasetOfRow(row: ModelElementRow, found: ReadonlyMap<string, Entry>): Entry | null {
  if (row.kind !== 'field' && row.kind !== 'metric') return null;
  const stated = isObj(row.proposal) ? row.proposal.dataset : undefined;
  if (typeof stated === 'string') return found.get(`dataset:${stated}`) ?? null;
  if (row.kind === 'metric') return found.get(`dataset:${splitChildKey('metric', row.key).dataset}`) ?? null;
  // A dataset name can hold a dot
  for (let i = row.key.indexOf('.'); i >= 0; i = row.key.indexOf('.', i + 1)) {
    const dataset = found.get(`dataset:${row.key.slice(0, i)}`);
    if (dataset) return dataset;
  }
  return null;
}

/** By name, so that the order of the datasets is not part of the domains. */
const byDataset = (assignments: DomainsFragment['assignments']) =>
  [...assignments].sort((a, b) => (a.dataset < b.dataset ? -1 : a.dataset > b.dataset ? 1 : 0));

const singleOf = (state: HistoryState, kind: ModelItemKind): [string, HistoryItem] | null => {
  for (const entry of state.items) if (entry[1].kind === kind) return entry;
  return null;
};

/**
 * The domains after a change that did not touch them: an assignment follows
 * its dataset. It takes the new name of a renamed dataset and goes with a
 * dataset that left the document. So a rename is no change of the domains, and
 * `diffStates` and `applyChangeSet` agree on it. Null for a state without
 * domains.
 */
export function carryDomains(before: HistoryState, after: ReadonlyMap<string, HistoryItem>): { lineageId: string; item: HistoryItem } | null {
  const entry = singleOf(before, 'domains');
  if (!entry) return null;
  const [lineageId, item] = entry;
  const { domains, assignments } = item.side.fragment as unknown as DomainsFragment;
  const nameNow = new Map<string, string | null>();
  for (const [id, dataset] of before.items) {
    if (dataset.kind !== 'dataset' || dataset.side.fragment === null) continue;
    const now = after.get(id);
    nameNow.set(dataset.key, now && now.side.fragment !== null ? now.key : null);
  }
  const carried = assignments.flatMap((a) => {
    const dataset = nameNow.has(a.dataset) ? nameNow.get(a.dataset)! : a.dataset;
    return dataset === null ? [] : [{ ...a, dataset }];
  });
  const fragment: DomainsFragment = { domains, assignments: byDataset(carried) };
  return { lineageId, item: { ...item, side: { ...item.side, fragment: fragment as unknown as Obj } } };
}

/** The Ossie document of a state, or null when the model had none. The caller may change it. */
export function documentFromState(state: HistoryState): unknown {
  const root = singleOf(state, 'model')?.[1].side.fragment;
  if (!root) return null;
  const def = definitionOf(root) as Obj | null;
  if (!def) return structuredClone(root);

  const placed = new Set<string>();
  const wrong = () => new HistoryStateError('lists_and_items_differ');
  const putList = (holder: Obj, list: string, name: string, kind: ModelItemKind, build: (lineageId: string, item: HistoryItem) => Obj): Obj => {
    const members = state.order[list];
    if (!members) return holder;
    const left = Array.isArray(holder[name]) ? (holder[name] as unknown[]) : [];
    const entries = members.map((member) => {
      if (member.startsWith('#')) {
        const i = Number(member.slice(1));
        if (!(i in left)) throw wrong();
        return left[i];
      }
      const item = state.items.get(member);
      if (!item || item.kind !== kind || item.side.fragment === null || placed.has(member)) throw wrong();
      placed.add(member);
      return build(member, item);
    });
    return { ...holder, [name]: entries };
  };
  const own = (_id: string, item: HistoryItem) => item.side.fragment!;

  const { domains, assignments } = (singleOf(state, 'domains')?.[1].side.fragment ?? { domains: [], assignments: [] }) as unknown as DomainsFragment;
  const domainOf = new Map(assignments.map((a) => [a.dataset, a]));
  let out = putList(def, 'datasets', 'datasets', 'dataset', (id, item) => {
    const withFields = putList(item.side.fragment!, fieldsOrder(id), 'fields', 'field', own);
    const whole = putList(withFields, metricsOrder(id), 'metrics', 'metric', own);
    const domain = domainOf.get(item.key);
    return domain ? attachDomain(whole, domain) : whole;
  });
  out = putList(out, 'relationships', 'relationships', 'relationship', own);
  out = putList(out, 'metrics', 'metrics', 'metric', own);
  out = attachDomainList(out, domains);
  for (const [id, item] of state.items) {
    if ((ELEMENT_KINDS as readonly string[]).includes(item.kind) && item.side.fragment !== null && !placed.has(id)) throw wrong();
  }
  return structuredClone({ ...root, semantic_model: [out, ...(root.semantic_model as unknown[]).slice(1)] });
}

/** The generation context of a state, in order. The texts are in `change_blobs` (`getBlobs`). */
export function contextFromState(state: HistoryState): (ContextFragment & { lineageId: string; elementId: string | null })[] {
  return (state.order.context ?? []).map((lineageId) => {
    const item = state.items.get(lineageId);
    if (!item || item.kind !== 'context') throw new HistoryStateError('lists_and_items_differ');
    return { lineageId, elementId: item.elementId, ...(item.side.fragment as unknown as ContextFragment) };
  });
}

/** The hashes of the context texts that these items name. */
export function blobHashesOf(sides: Iterable<{ kind: string; side: ElementSide | null }>): string[] {
  const hashes = new Set<string>();
  for (const { kind, side } of sides) if (kind === 'context' && side?.fragment) hashes.add((side.fragment as unknown as ContextFragment).blob);
  return [...hashes].sort();
}
