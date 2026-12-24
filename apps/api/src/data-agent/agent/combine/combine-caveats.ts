import type { StepResult } from '../types';
import type { CombineLinkCounts, CombineOutcome } from './types';

/**
 * What an answer over several connections must state about its join (#649):
 * dataset names, connections and counts, never a key.
 */
export function combineCaveats(steps: ReadonlyArray<Pick<StepResult, 'stepId' | 'combine'>> | null | undefined): string[] {
  return (steps ?? []).flatMap((s) => (s.combine ? [joined(s.stepId, s.combine), ...s.combine.links.map((l) => matches(s.stepId, l)).filter((c): c is string => c !== null)] : []));
}

function joined(stepId: number, combine: CombineOutcome): string {
  const sides = combine.inputs.map((i) => `${i.sourceKey} (${i.datasets.join(', ')}, ${i.rowCount} row${i.rowCount === 1 ? '' : 's'})`);
  return `Step ${stepId}: the answer joins data of several connections, read at slightly different moments: ${sides.join('; ')}.`;
}

function matches(stepId: number, l: CombineLinkCounts): string | null {
  const between = `the relationship "${l.relationship}"`;
  const empty = [[l.fromKeys, l.from], [l.toKeys, l.to]].filter(([keys]) => keys === 0).map(([, dataset]) => dataset);
  if (empty.length > 0) return `Step ${stepId}: no key of ${between} was read from ${empty.join(' and ')}, so nothing could be matched between ${l.from} and ${l.to}.`;
  if (l.matchedKeys === 0) {
    return `Step ${stepId}: no key of ${l.from} matched a key of ${l.to} on ${between}, so the join is empty. That can be a wrong filter or keys that are written differently, not a real zero.`;
  }
  if (l.unmatchedRows > 0 && l.toFiltered === false) {
    return `Step ${stepId}: ${l.unmatchedRows} row${l.unmatchedRows === 1 ? '' : 's'} read from ${l.from} ha${l.unmatchedRows === 1 ? 's' : 've'} no match in ${l.to} on ${between}; figures per ${l.to} leave them out or show them without a match.`;
  }
  return null;
}
