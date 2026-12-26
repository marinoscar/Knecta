/**
 * CH.7 (#1168): what a restore of a whole semantic model makes of the model
 * (docs/specs/CHANGE-HISTORY.md, "Restore of a whole subject"). Pure: no
 * database, no logging. States hold descriptions, formulas and queries: never
 * log or audit them.
 */
import { Prisma } from '@prisma/client';
import type { ChangeItemData, ElementRowSide, ElementSide, HistoryItem, HistoryState, StateDiff } from '../../change-history/change-types';
import { lineageKey } from '../../change-history/lineage';
import { fieldsOrder, metricsOrder } from '../../change-history/model-state';
import { ELEMENT_KINDS, stableJson, type ElementKind, type ElementProposal } from '../elements/element-document';
import { sameSourceText, setSourceKey, sourceOfDataset, statedSourceKey, statedSourceKeys, type SourceRef } from '../sources/dataset-source';

type Obj = Record<string, any>;
type RowData = Prisma.SemanticModelElementUncheckedUpdateManyInput;

const isElement = (item: HistoryItem): item is HistoryItem & { kind: ElementKind } => (ELEMENT_KINDS as readonly string[]).includes(item.kind);

/**
 * The state that the restore makes: `target`, with the generation context of
 * now. `people` are those of `peopleOf` who still exist.
 *
 * An element of `target` that the model does not have takes the lineage of the
 * one that has its kind and name now, when `target` does not have that one: it
 * is written over that row, and the version will record it so.
 */
export function goalOf(target: HistoryState, current: HistoryState, sources: readonly SourceRef[], people: ReadonlySet<string>): HistoryState {
  const inTarget = [...target.items].filter(([, item]) => item.kind !== 'context');
  const kept = new Set(inTarget.map(([lineageId]) => lineageId));
  const free = new Map([...current.items].flatMap(([lineageId, item]) => (kept.has(lineageId) ? [] : [[lineageKey(item), lineageId] as const])));
  const lineages = new Map(inTarget.map(([lineageId, item]) => [lineageId, current.items.has(lineageId) ? lineageId : (free.get(lineageKey(item)) ?? lineageId)]));
  const lineageOf = (lineageId: string) => lineages.get(lineageId) ?? lineageId;
  const keyed = sourceKeysOf(target, current, sources, lineageOf);

  const goal: HistoryState = { items: new Map(), order: {} };
  for (const [lineageId, item] of inTarget) {
    goal.items.set(lineageOf(lineageId), {
      ...item,
      parentLineageId: item.parentLineageId && lineageOf(item.parentLineageId),
      side: keyed(lineageId, item, { fragment: item.side.fragment, row: withPerson(item.side.row, people) }),
    });
  }
  const listNames = new Map(inTarget.flatMap(([id]) => [[fieldsOrder(id), fieldsOrder(lineageOf(id))], [metricsOrder(id), metricsOrder(lineageOf(id))]] as const));
  for (const [list, members] of Object.entries(target.order)) if (list !== 'context') goal.order[listNames.get(list) ?? list] = members.map(lineageOf);

  for (const [lineageId, item] of current.items) if (item.kind === 'context') goal.items.set(lineageId, item);
  if (current.order.context) goal.order.context = current.order.context;
  return goal;
}

/** Everyone who decided about an element. */
export const peopleOf = (state: HistoryState): string[] => [...new Set([...state.items.values()].flatMap((i) => i.side.row?.decidedByUserId ?? []))];

/** A decision outlives the person who took it, as when a user is deleted. */
const withPerson = (row: ElementRowSide | null, people: ReadonlySet<string>): ElementRowSide | null =>
  row?.decidedByUserId && !people.has(row.decidedByUserId) ? { ...row, decidedByUserId: null } : row;

/**
 * A model with one source names it nowhere. When it got a second one, each
 * dataset took the key of the one it had (`withSourceKeys`), so an older
 * dataset gets its key here: the one that the same dataset has now, else that
 * of the first source, when nothing else tells which it is.
 */
function sourceKeysOf(target: HistoryState, current: HistoryState, sources: readonly SourceRef[], lineageOf: (lineageId: string) => string) {
  const datasetOf = (side: ElementSide | undefined): Obj | null => side?.fragment ?? (side?.row?.proposal as Partial<ElementProposal> | null | undefined)?.fragment ?? null;
  const datasets = [...target.items.values()].flatMap((i) => (i.kind === 'dataset' ? (datasetOf(i.side) ?? []) : []));
  const several = sources.length > 1;
  const oneSource = datasets.every((d) => statedSourceKey(d) === null && statedSourceKeys(d).length === 0);

  return (lineageId: string, item: HistoryItem, side: ElementSide): ElementSide => {
    const dataset = item.kind === 'dataset' && several ? datasetOf(side) : null;
    if (!dataset || statedSourceKey(dataset) !== null) return side;
    const now = datasetOf(current.items.get(lineageOf(lineageId))?.side);
    const own = now && sameSourceText(now.source, dataset.source) ? statedSourceKey(now) : null;
    const key = own ?? (oneSource && sourceOfDataset(dataset, sources) === null ? sources[0].key : null);
    if (key === null) return side;
    const copy = structuredClone(dataset);
    setSourceKey(copy, key);
    if (side.fragment) return { ...side, fragment: copy };
    return { ...side, row: { ...side.row!, proposal: { ...(side.row!.proposal as Obj), fragment: copy } } };
  };
}

/** The changes of the element rows that make those of `current` the ones of `goal`. */
export interface RowWrites {
  deleted: string[];
  /** Rows that get another name; `updated` has it. */
  renamed: string[];
  updated: { id: string; data: RowData }[];
  created: Omit<Prisma.SemanticModelElementCreateManyInput, 'semanticModelId'>[];
}

export function rowWritesOf(current: HistoryState, goal: HistoryState): RowWrites {
  const out: RowWrites = { deleted: [], renamed: [], updated: [], created: [] };
  for (const [lineageId, { elementId, side }] of current.items) {
    if (side.row && elementId && !goal.items.get(lineageId)?.side.row) out.deleted.push(elementId);
  }
  for (const [lineageId, item] of goal.items) {
    const { row } = item.side;
    if (!row || !isElement(item)) continue;
    const now = current.items.get(lineageId);
    if (!now?.side.row || !now.elementId) {
      out.created.push({ kind: item.kind, key: item.key, ...(columnsOf(row) as Omit<Prisma.SemanticModelElementCreateManyInput, 'semanticModelId' | 'kind' | 'key'>) });
      continue;
    }
    // Only what differs, so that rows with the same change are one statement
    const data: RowData = columnsOf(row, now.side.row);
    if (now.key !== item.key) {
      data.key = item.key;
      out.renamed.push(now.elementId);
    }
    if (Object.keys(data).length > 0) out.updated.push({ id: now.elementId, data });
  }
  return out;
}

/** The columns of a row: all, or those in which it differs from `other`. */
function columnsOf(row: ElementRowSide, other?: ElementRowSide): RowData {
  const names = (Object.keys(row) as (keyof ElementRowSide)[]).filter((name) => !other || stableJson(row[name]) !== stableJson(other[name]));
  return Object.fromEntries(names.map((name) => [name, name === 'proposal' && row.proposal === null ? Prisma.DbNull : row[name]]));
}

/** The lineages of what the model does not have now, for the recorder (`ChangeMeta.lineages`). */
export const returningLineages = (current: HistoryState, goal: HistoryState): Map<string, string> =>
  new Map([...goal.items].flatMap(([lineageId, item]) => (current.items.has(lineageId) ? [] : [[lineageKey(item), lineageId] as const])));

/** What a query or a concept reads through a dataset or field, by the names of `CHANGED_FIELDS`. */
const READ_THROUGH: readonly string[] = ['name', 'source', 'expression'];

/**
 * The datasets and fields of the model that go away, or that would give
 * another table, query or column, by their name of now. A field whose dataset
 * is among them is left out: what uses it uses the dataset.
 */
export function touchedOf({ items }: StateDiff): { kind: 'dataset' | 'field'; key: string }[] {
  const touched = items.filter(
    ({ kind, change, previousKey, fields, before, after }: ChangeItemData) =>
      (kind === 'dataset' || kind === 'field') &&
      !!before?.fragment &&
      (change === 'removed' || !after?.fragment || previousKey !== null || fields.some((f) => READ_THROUGH.includes(f))),
  );
  const datasets = new Set(touched.flatMap((i) => (i.kind === 'dataset' ? [i.lineageId] : [])));
  return touched
    .filter((i) => i.kind === 'dataset' || !datasets.has(i.parentLineageId ?? ''))
    .map(({ kind, key, previousKey }) => ({ kind: kind as 'dataset' | 'field', key: previousKey ?? key }));
}
