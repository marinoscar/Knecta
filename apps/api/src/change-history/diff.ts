/**
 * What changed between two states (CH.2, #1163; docs/specs/CHANGE-HISTORY.md,
 * "Diff rules"). Pure: no database, no logging.
 */
import { runToEnd, runYielding, type Steps } from '../common/utils/yield-to-event-loop';
import { detachKnectaValues, KNECTA_IDENTITY_KEYS, readKnectaExtension, withoutPresentationValues } from '../semantic-models/agent/osi/knecta-extensions';
import { definitionOf, ELEMENT_KINDS, elementContent, stableJson, type ElementKind } from '../semantic-models/elements/element-document';
import {
  CHANGED_FIELDS,
  type ChangeCounts,
  type ChangedField,
  type ChangeItemData,
  type ChangeSummary,
  type ElementRowSide,
  type ElementSide,
  type HistoryItem,
  type HistoryItemKind,
  type HistoryState,
  type OrderChange,
  type StateDiff,
} from './change-types';
import { contextChangeOf } from './context-change';
import { carryDomains } from './model-state';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => a === b || stableJson(a) === stableJson(b);

export const SUMMARY_LABELS = 3;

export const diffStates = (before: HistoryState, after: HistoryState): StateDiff => runToEnd(diffSteps(before, after));

/** `diffStates` in slices, so a large state does not hold the main thread. */
export const diffStatesYielding = (before: HistoryState, after: HistoryState): Promise<StateDiff> => runYielding(diffSteps(before, after));

function* diffSteps(before: HistoryState, after: HistoryState): Steps<StateDiff> {
  const items: ChangeItemData[] = [];
  const domains = carryDomains(before, after.items);
  for (const [lineageId, now] of after.items) {
    yield;
    // The domains are compared with what they are anyway once their datasets changed
    const was = before.items.get(lineageId);
    const compared = domains?.lineageId === lineageId ? domains.item : was;
    if (!was || !compared) items.push(itemOf(lineageId, now, { change: 'added', after: now.side }));
    else if (compared !== now) {
      const fields = compared.side === now.side ? [] : changedFields(now.kind, compared.side, now.side);
      const previousKey = was.key === now.key ? null : was.key;
      if (fields.length > 0 || previousKey !== null) {
        items.push(itemOf(lineageId, now, { change: 'changed', previousKey, fields, before: was.side, after: now.side }));
      }
    }
  }
  for (const [lineageId, was] of before.items) {
    if (!after.items.has(lineageId)) items.push(itemOf(lineageId, was, { change: 'removed', before: was.side }));
  }
  return { items, order: diffOrder(before.order, after.order), summary: summaryOf(items) };
}

const itemOf = (lineageId: string, item: HistoryItem, rest: Partial<ChangeItemData> & Pick<ChangeItemData, 'change'>): ChangeItemData => ({
  kind: item.kind,
  lineageId,
  parentLineageId: item.parentLineageId,
  elementId: item.elementId,
  key: item.key,
  previousKey: null,
  fields: [],
  before: null,
  after: null,
  ...rest,
});

function diffOrder(before: HistoryState['order'], after: HistoryState['order']): OrderChange | null {
  const changed: [string, string[] | null][] = [];
  for (const [list, members] of Object.entries(after)) {
    const was = before[list];
    if (!was || was.length !== members.length || was.some((m, i) => m !== members[i])) changed.push([list, members]);
  }
  for (const list of Object.keys(before)) if (!(list in after)) changed.push([list, null]);
  return changed.length > 0 ? Object.fromEntries(changed) : null;
}

/** An item that only got another check result: shown as affected, not as changed. */
export const isAffectedOnly = (item: Pick<ChangeItemData, 'change' | 'previousKey' | 'fields'>): boolean =>
  item.change === 'changed' && item.previousKey === null && item.fields.length === 1 && item.fields[0] === 'check_status';

/** What a person looks for first. */
const LABEL_ORDER: readonly HistoryItemKind[] = [
  'dataset',
  'relationship',
  'metric',
  'field',
  'model',
  'domains',
  'context',
  'concept',
  'concept_relationship',
  'mapping',
  'root',
];

/** Counts per kind and of the context, and the names of the first elements: changed ones before those only affected. */
export function summaryOf(items: readonly ChangeItemData[]): ChangeSummary {
  const counts: ChangeSummary['counts'] = {};
  for (const item of items) {
    const ofKind: ChangeCounts = (counts[item.kind] ??= { added: 0, changed: 0, removed: 0, affected: 0 });
    ofKind[isAffectedOnly(item) ? 'affected' : item.change] += 1;
  }
  const rank = (item: ChangeItemData) => (isAffectedOnly(item) ? LABEL_ORDER.length : 0) + LABEL_ORDER.indexOf(item.kind);
  const labels = items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.i - b.i)
    .slice(0, SUMMARY_LABELS)
    .map(({ item: { kind, key, fields } }) => ({ kind, key, fields }));
  const contextChange = contextChangeOf(items);
  return { counts, labels, ...(contextChange ? { contextChange } : {}) };
}

// ---------------------------------------------------------------- one element

/** The part of a row whose change is a change, and that the state hash holds. */
export function rowContent(row: ElementRowSide | null) {
  if (!row) return null;
  const { evidence: _evidence, decidedByUserId: _by, decidedAt: _at, ...content } = row;
  return content;
}

/** The names of what differs, in the order of `CHANGED_FIELDS`; empty when nothing that counts does. */
export function changedFields(kind: HistoryItemKind, before: ElementSide, after: ElementSide): ChangedField[] {
  const names = new Set<ChangedField>();
  const a = contentOf(kind, before);
  const b = contentOf(kind, after);
  const contentDiffers = !same(a, b);
  if (contentDiffers) {
    if (!a || !b) names.add('content');
    else nameDifferences(kind, a, b, names);
    if (names.size === 0) names.add('other');
  }
  const inDocument = (before.fragment !== null) !== (after.fragment !== null);
  const [was, now] = [rowContent(before.row), rowContent(after.row)];
  if (inDocument || was?.reviewStatus !== now?.reviewStatus || was?.inModel !== now?.inModel) names.add('review_status');
  if (was?.checkStatus !== now?.checkStatus || was?.reasonCode !== now?.reasonCode) names.add('check_status');
  // Leaving the document fills the proposal and coming back empties it: that is the review status, named above
  if (!inDocument && !contentDiffers && !same(was?.proposal, now?.proposal)) names.add('other');
  // Origin and the edited mark change along with something else: named only when alone
  if (names.size === 0 && !same(was, now)) names.add('other');
  return CHANGED_FIELDS.filter((f) => names.has(f));
}

/** What is compared of an element: its own content, or that of the kept fragment of a rejected one. */
function contentOf(kind: HistoryItemKind, side: ElementSide): Obj | null {
  const proposal = side.row?.proposal;
  const fragment = side.fragment ?? (isObj(proposal) && isObj(proposal.fragment) ? proposal.fragment : null);
  return fragment && (ELEMENT_KINDS as readonly string[]).includes(kind) ? elementContent(kind as ElementKind, fragment) : fragment;
}

const FIELD_OF_KEY: Readonly<Record<string, ChangedField>> = {
  name: 'name',
  description: 'description',
  expression: 'expression',
  derived_by: 'expression',
  source: 'source',
  primary_key: 'primary_key',
  unique_keys: 'unique_keys',
  from: 'from_columns',
  from_columns: 'from_columns',
  to: 'to_columns',
  to_columns: 'to_columns',
  dimension: 'dimension',
  reviewStatus: 'review_status',
};

function nameDifferences(kind: HistoryItemKind, a: Obj, b: Obj, names: Set<ChangedField>): void {
  if (kind === 'domains' || kind === 'mapping') {
    names.add('content');
    return;
  }
  if (kind === 'context') {
    if (a.title !== b.title) names.add('name');
    if (a.blob !== b.blob) names.add('content');
    return;
  }
  if (kind === 'model') {
    const [defA, defB] = [definitionOf(a), definitionOf(b)];
    if (defA && defB) {
      nameKeys(kind, defA, defB, names);
      if (!same({ ...a, semantic_model: (a.semantic_model as unknown[]).slice(1) }, { ...b, semantic_model: (b.semantic_model as unknown[]).slice(1) })) {
        names.add('other');
      }
      return;
    }
  }
  nameKeys(kind, a, b, names);
}

function nameKeys(kind: HistoryItemKind, a: Obj, b: Obj, names: Set<ChangedField>): void {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (same(a[key], b[key])) continue;
    if (key === 'ai_context') nameContext(kind, a[key], b[key], names);
    else if (key === 'custom_extensions' && kind === 'dataset') nameExtensions(a, b, names);
    else if (key === 'custom_extensions' && (kind === 'field' || kind === 'metric')) namePresentation(kind, a, b, names);
    else if (key === 'annotations') nameAnnotations(a[key], b[key], names);
    else names.add(FIELD_OF_KEY[key] ?? 'other');
  }
}

/** `ai_context`: a text, or an object with `synonyms` and, on a relationship, the note for AI. */
function nameContext(kind: HistoryItemKind, a: unknown, b: unknown, names: Set<ChangedField>): void {
  const read = (v: unknown) => {
    const { synonyms, instructions, notes, ...rest }: Obj = isObj(v) ? v : { instructions: v };
    return { synonyms, note: instructions ?? notes, rest };
  };
  const [x, y] = [read(a), read(b)];
  if (!same(x.synonyms ?? [], y.synonyms ?? [])) names.add('synonyms');
  if (!same(x.note, y.note)) names.add(kind === 'relationship' ? 'relationship_note' : 'other');
  if (!same(x.rest, y.rest)) names.add('other');
}

/** The source keys of a dataset say which table it is; anything else in an extension is `other`. */
function nameExtensions(a: Obj, b: Obj, names: Set<ChangedField>): void {
  const [x, y] = [detachKnectaValues(a, KNECTA_IDENTITY_KEYS), detachKnectaValues(b, KNECTA_IDENTITY_KEYS)];
  if (!same(x.values, y.values)) names.add('source');
  if (!same(x.element.custom_extensions ?? [], y.element.custom_extensions ?? [])) names.add('other');
}

/** A number format of a field or metric (NF.4); anything else in an extension is `other`. */
function namePresentation(kind: 'field' | 'metric', a: Obj, b: Obj, names: Set<ChangedField>): void {
  const [x, y] = [readKnectaExtension(a), readKnectaExtension(b)];
  if (!same(x.number_format ?? null, y.number_format ?? null)) names.add('number_format');
  const rest = (side: Obj) => withoutPresentationValues(side, kind).custom_extensions ?? [];
  if (!same(rest(a), rest(b))) names.add('other');
}

/** Of a business concept or relationship, or of the root record (its domain list). */
function nameAnnotations(a: unknown, b: unknown, names: Set<ChangedField>): void {
  const read = (v: unknown) => {
    const { 'knecta:synonyms': synonyms, 'knecta:domains': domains, ...rest }: Obj = isObj(v) ? v : {};
    return { synonyms, domains, rest };
  };
  const [x, y] = [read(a), read(b)];
  if (!same(x.synonyms ?? [], y.synonyms ?? [])) names.add('synonyms');
  if (!same(x.domains ?? [], y.domains ?? [])) names.add('domains');
  if (!same(x.rest, y.rest)) names.add('other');
}
