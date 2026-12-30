/**
 * Where two versions of a text differ (SCE.7, #1341). Pure.
 *
 * A text is compared line by line, before it is cut into sections: one new line
 * can move every section after it, and those say what they said before. Lines
 * that hold only white space, and how much white space is inside a line, do not
 * count. The lines that are in both texts once are held against each other in
 * their order, and what is between two of them again.
 */
import type { Steps } from '../../common/utils/yield-to-event-loop';

export interface TextLines {
  /** By line: an id that equal lines share, and where the line starts and ends in the text. */
  ids: Int32Array;
  starts: Int32Array;
  ends: Int32Array;
}

export type TextRange = readonly [start: number, end: number];

/** The line of a text ends there; JSON without line ends is cut after its objects and lists. */
const LINE_END = /\r\n|[\n\r\f\v\u2028\u2029]|(?<=[}\]],?)(?=[^\s,}\]])/g;
/** Lines read or compared between two pauses. */
const LINES_AT_ONCE = 2_000;
/** What repeats itself deeper than this is taken as changed. */
const MAX_DEPTH = 40;

/** `indentation`: the white space a line starts with says something (YAML). */
export function* readLines(text: string, known: Map<string, number>, indentation: boolean): Steps<TextLines> {
  const ids: number[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const add = (start: number, end: number) => {
    const line = text.slice(start, end);
    const words = line.trim().replace(/\s+/g, ' ');
    if (words === '') return;
    const key = indentation ? `${line.length - line.trimStart().length} ${words}` : words;
    let id = known.get(key);
    if (id === undefined) known.set(key, (id = known.size));
    ids.push(id);
    starts.push(start);
    ends.push(end);
  };
  let from = 0;
  let read = 0;
  for (const end of text.matchAll(LINE_END)) {
    add(from, end.index);
    from = end.index + end[0].length;
    if (++read % LINES_AT_ONCE === 0) yield;
  }
  add(from, text.length);
  return { ids: Int32Array.from(ids), starts: Int32Array.from(starts), ends: Int32Array.from(ends) };
}

interface Stretch {
  aFrom: number;
  aTo: number;
  bFrom: number;
  bTo: number;
  depth: number;
}

/** The longest run of `pairs`, which are in the order of `a`, that is also in the order of `b`. */
function inBothOrders(pairs: readonly (readonly [a: number, b: number])[]): (readonly [number, number])[] {
  const tails: number[] = [];
  const before = new Int32Array(pairs.length).fill(-1);
  pairs.forEach(([, b], i) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]][1] < b) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[i] = tails[low - 1];
    tails[low] = i;
  });
  const run: (readonly [number, number])[] = [];
  for (let i = tails.at(-1) ?? -1; i >= 0; i = before[i]) run.push(pairs[i]);
  return run.reverse();
}

/** The lines of each text that the other does not have in that place: 1 by line. */
export function* changedLines(a: Int32Array, b: Int32Array): Steps<{ before: Uint8Array; after: Uint8Array }> {
  const before = new Uint8Array(a.length);
  const after = new Uint8Array(b.length);
  const open: Stretch[] = [{ aFrom: 0, aTo: a.length, bFrom: 0, bTo: b.length, depth: 0 }];
  let compared = 0;
  for (let stretch = open.pop(); stretch; stretch = open.pop()) {
    let { aFrom, aTo, bFrom, bTo } = stretch;
    const size = aTo - aFrom + (bTo - bFrom);
    while (aFrom < aTo && bFrom < bTo && a[aFrom] === b[bFrom]) aFrom++, bFrom++;
    while (aFrom < aTo && bFrom < bTo && a[aTo - 1] === b[bTo - 1]) aTo--, bTo--;
    if ((compared += size) >= LINES_AT_ONCE) {
      compared = 0;
      yield;
    }
    const common = aFrom < aTo && bFrom < bTo && stretch.depth < MAX_DEPTH ? yield* onceInBoth(a, b, { ...stretch, aFrom, aTo, bFrom, bTo }) : [];
    if (common.length === 0) {
      before.fill(1, aFrom, aTo);
      after.fill(1, bFrom, bTo);
      continue;
    }
    for (const [atA, atB] of [...common, [aTo, bTo] as const]) {
      if (atA > aFrom || atB > bFrom) open.push({ aFrom, aTo: atA, bFrom, bTo: atB, depth: stretch.depth + 1 });
      aFrom = atA + 1;
      bFrom = atB + 1;
    }
  }
  return { before, after };
}

/** The places of the lines that each stretch has once, in the order of both. */
function* onceInBoth(a: Int32Array, b: Int32Array, { aFrom, aTo, bFrom, bTo }: Stretch): Steps<(readonly [number, number])[]> {
  const SEVERAL = -1;
  const placesIn = function* (lines: Int32Array, from: number, to: number): Steps<Map<number, number>> {
    const places = new Map<number, number>();
    for (let i = from; i < to; i++) {
      places.set(lines[i], places.has(lines[i]) ? SEVERAL : i);
      if ((i - from + 1) % LINES_AT_ONCE === 0) yield;
    }
    return places;
  };
  const inA = yield* placesIn(a, aFrom, aTo);
  const inB = yield* placesIn(b, bFrom, bTo);
  const pairs: (readonly [number, number])[] = [];
  for (const [line, atA] of inA) {
    const atB = inB.get(line);
    if (atA !== SEVERAL && atB !== undefined && atB !== SEVERAL) pairs.push([atA, atB]);
  }
  yield;
  // A line that is there once stands in the map in the order of the text
  return inBothOrders(pairs);
}

/** Where the changed lines are in the text, in its order. */
export function rangesOf({ starts, ends }: TextLines, changed: Uint8Array): TextRange[] {
  const ranges: TextRange[] = [];
  changed.forEach((is, i) => {
    if (is) ranges.push([starts[i], ends[i]]);
  });
  return ranges;
}
