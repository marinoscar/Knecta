/**
 * The line diff of the change history (#1174), with bounded work: a query of a
 * dataset or a context text can have many thousand lines. Pure.
 */
import { matchedLines, replacedLines, type DiffLine } from '../semantic-models/regeneration/fragmentDiff';

export type { DiffLine };

/** Lines before × lines after that are matched one by one. Above it the changed part is shown whole. */
export const MAX_DIFF_CELLS = 1_000_000;
/** An unchanged run longer than this is folded, */
const FOLD_FROM = 10;
/** except for these many lines beside a change. */
const CONTEXT = 3;

export interface LineDiff {
  lines: DiffLine[];
  /** False when the changed part was too long to match: all of it is removed, then added. */
  matched: boolean;
}

const same = (text: string): DiffLine => ({ kind: 'same', text });

export function lineDiff(before: readonly string[], after: readonly string[]): LineDiff {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;

  const a = before.slice(start, before.length - end);
  const b = after.slice(start, after.length - end);
  const matched = a.length * b.length <= MAX_DIFF_CELLS;
  return {
    lines: [...before.slice(0, start).map(same), ...(matched ? matchedLines(a, b) : replacedLines(a, b)), ...before.slice(before.length - end).map(same)],
    matched,
  };
}

/** A line, or the number of unchanged lines folded in its place. */
export type ShownLine = DiffLine | { folded: number };

/** Long runs without a change become one entry each. A text without any change is left whole. */
export function folded(lines: readonly DiffLine[]): ShownLine[] {
  if (lines.every((l) => l.kind === 'same')) return [...lines];
  const out: ShownLine[] = [];
  let from = 0;
  while (from < lines.length) {
    let to = from;
    while (to < lines.length && lines[to].kind === 'same') to++;
    const run = lines.slice(from, to);
    const head = from === 0 ? 0 : CONTEXT;
    const tail = to === lines.length ? 0 : CONTEXT;
    if (run.length > FOLD_FROM) out.push(...run.slice(0, head), { folded: run.length - head - tail }, ...run.slice(run.length - tail));
    else out.push(...run);
    if (to < lines.length) out.push(lines[to]);
    from = to + 1;
  }
  return out;
}
