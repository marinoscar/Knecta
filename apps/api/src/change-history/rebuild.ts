/**
 * A state from a full copy and change sets, and its hash (CH.2, #1163). A
 * rebuilt state is good only when its hash is the one stored with its version:
 * `loadState` checks it. Pure.
 */
import { createHash } from 'crypto';
import { runToEnd, runYielding, type Steps } from '../common/utils/yield-to-event-loop';
import { stableJson } from '../semantic-models/elements/element-document';
import type { ChangeItemData, ElementSide, HistoryItem, HistoryState, OrderChange } from './change-types';
import { rowContent } from './diff';
import { carryDomains } from './model-state';

export type ChangeSetItem = Pick<ChangeItemData, 'kind' | 'lineageId' | 'parentLineageId' | 'elementId' | 'key' | 'change' | 'after'>;

export interface ChangeSet {
  items: readonly ChangeSetItem[];
  order: OrderChange | null;
}

/** A new state; the given one is not changed. */
export function applyChangeSet(state: HistoryState, items: readonly ChangeSetItem[], order: OrderChange | null): HistoryState {
  const next = new Map(state.items);
  for (const { kind, lineageId, parentLineageId, elementId, key, change, after } of items) {
    if (change === 'removed' || !after) next.delete(lineageId);
    else next.set(lineageId, { kind, key, parentLineageId, elementId, side: after });
  }
  if (!items.some((i) => i.kind === 'domains')) {
    const domains = carryDomains(state, next);
    if (domains) next.set(domains.lineageId, domains.item);
  }
  const lists = { ...state.order };
  for (const [list, members] of Object.entries(order ?? {})) {
    if (members) lists[list] = members;
    else delete lists[list];
  }
  return { items: next, order: lists };
}

export function rebuild(snapshot: HistoryState, sets: readonly ChangeSet[]): HistoryState {
  return sets.reduce((state, set) => applyChangeSet(state, set.items, set.order), snapshot);
}

/** Remembers the JSON of each side, for several hashes of states that share most of them. */
export type SideCache = Map<ElementSide, string>;

/**
 * `sha256:<hex>` of the stable JSON of the whole state: lineage, kind, key,
 * parent, the element's object as stored, its review state, and the order of
 * every list. Left out, because they can differ for the same state: the row
 * id (a row can be written again), the evidence of a check and who decided
 * when (no change on their own; deleting a user clears that person).
 */
export const stateHash = (state: HistoryState, cache?: SideCache): string => runToEnd(hashSteps(state, cache));

/** `stateHash` in slices, so a large state does not hold the main thread. */
export const stateHashYielding = (state: HistoryState, cache?: SideCache): Promise<string> => runYielding(hashSteps(state, cache));

function* hashSteps(state: HistoryState, cache?: SideCache): Steps<string> {
  const hash = createHash('sha256').update('{"items":{');
  const lineages = [...state.items.keys()].sort();
  for (const [i, lineageId] of lineages.entries()) {
    hash.update(`${i > 0 ? ',' : ''}${JSON.stringify(lineageId)}:${itemJson(state.items.get(lineageId)!, cache)}`);
    yield;
  }
  return `sha256:${hash.update(`},"order":${stableJson(state.order)}}`).digest('hex')}`;
}

function itemJson({ kind, key, parentLineageId, side }: HistoryItem, cache?: SideCache): string {
  let content = cache?.get(side);
  if (content === undefined) {
    content = stableJson({ fragment: side.fragment, row: rowContent(side.row) });
    cache?.set(side, content);
  }
  return `{"content":${content},"key":${JSON.stringify(key)},"kind":${JSON.stringify(kind)},"parentLineageId":${JSON.stringify(parentLineageId)}}`;
}
