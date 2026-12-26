/**
 * Lineage (CH.2, #1163): the id that follows one element through renames, and
 * through removal and return. Element rows cannot do it: they get a new id
 * when an element is removed and added again. Pure.
 */
import { randomUUID } from 'crypto';
import type { HistoryItemKind, HistoryState } from './change-types';

export interface LineageEntry {
  kind: HistoryItemKind;
  key: string;
  elementId: string | null;
  /** Needed for a business relationship and a mapping, whose key is unique in their concept only. */
  parentLineageId?: string | null;
}

/** The lineage of an item. Call it once for each item of one state. */
export type LineageOf = (entry: LineageEntry) => string;

const KEYED_BY_PARENT: readonly HistoryItemKind[] = ['concept_relationship', 'mapping'];

/** What "the same kind and key" means, as one text. */
export const lineageKey = ({ kind, key, parentLineageId }: Omit<LineageEntry, 'elementId'>): string =>
  JSON.stringify([kind, KEYED_BY_PARENT.includes(kind) ? (parentLineageId ?? null) : null, key]);

const rowKey = (kind: string, elementId: string) => `${kind}:${elementId}`;

/**
 * An item keeps the lineage of the same element row. Else, of the item with
 * the same kind and key, when no other row took that one along (an element
 * written again under a new row id, or without a row). Else, of the element
 * of that kind and key that was removed last (`removed`, by `lineageKey`).
 * Else it is new.
 *
 * `previous` is the state just before: of the version recorded last when
 * reading the state before a write, of that state when reading the one after.
 * `entries` are all the items of the state that will be read.
 */
export function createLineageOf(options: {
  previous: HistoryState | null;
  entries: readonly LineageEntry[];
  removed?: ReadonlyMap<string, string>;
  newId?: () => string;
}): LineageOf {
  const { previous, entries, removed, newId = randomUUID } = options;
  const byRow = new Map<string, string>();
  const byKey = new Map<string, string[]>();
  const rows = new Set(entries.flatMap((e) => (e.elementId ? [rowKey(e.kind, e.elementId)] : [])));
  for (const [lineageId, item] of previous?.items ?? []) {
    const row = item.elementId && rowKey(item.kind, item.elementId);
    if (row && rows.has(row)) byRow.set(row, lineageId);
    else {
      const key = lineageKey(item);
      const same = byKey.get(key);
      if (same) same.push(lineageId);
      else byKey.set(key, [lineageId]);
    }
  }
  const given = new Set<string>();
  const give = (lineageId: string) => {
    given.add(lineageId);
    return lineageId;
  };
  return (entry) => {
    const ofRow = entry.elementId ? byRow.get(rowKey(entry.kind, entry.elementId)) : undefined;
    if (ofRow && !given.has(ofRow)) return give(ofRow);
    const key = lineageKey(entry);
    const ofKey = byKey.get(key)?.shift();
    if (ofKey) return give(ofKey);
    const back = removed?.get(key);
    if (back && !given.has(back) && !previous?.items.has(back)) return give(back);
    return give(newId());
  };
}
