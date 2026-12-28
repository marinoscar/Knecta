/** Names close to a mistyped one, for "Did you mean ...?" messages. Pure. */

/** A longer text is not a mistyped name: it gets no suggestion (#1279). */
export const MAX_SUGGESTED_NAME_LENGTH = 256;
/** How many different wrong names of one file are looked up; the next ones get no suggestion. */
export const MAX_SUGGESTIONS_PER_FILE = 100;

/**
 * All the work of the suggestions of one file (#1282): one unit for each cell
 * of the distance table, and for each character of a candidate that is looked
 * at. Some tenths of a second, whatever the number of names.
 */
export const MAX_SUGGESTION_WORK = 50_000_000;

/** What is left of the work; below zero once it is used up. */
interface Work {
  left: number;
}

/**
 * The edit distance; some number above `max` as soon as it is known to be above
 * it, or once the work is used up.
 */
function levenshtein(a: string, b: string, max = Infinity, work?: Work): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    let least = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < least) least = cur[j];
    }
    // No later row can be below the least of this one
    if (least > max) return least;
    if (work && (work.left -= n) < 0) return Infinity;
    prev = cur;
  }
  return prev[n];
}

/** The candidates from the closest name to the farthest; equally close ones keep their order. */
export function rankByCloseness(name: string, candidates: Iterable<string>): { name: string; distance: number }[] {
  const lower = name.toLowerCase();
  return [...candidates]
    .map((c) => ({ name: c, distance: levenshtein(lower, c.toLowerCase()) }))
    .sort((a, b) => a.distance - b.distance);
}

/** The closest candidate to `name`, if it is close enough to be a likely typo. */
export function closestName(name: string, candidates: Iterable<string>): string | undefined {
  return closestWithin(name, candidates);
}

/** `closestName` that stops when `work` is used up; what it then gives may not be the closest. */
function closestWithin(name: string, candidates: Iterable<string>, work?: Work): string | undefined {
  if (name.length > MAX_SUGGESTED_NAME_LENGTH) return undefined;
  const lower = name.toLowerCase();
  const limit = Math.max(2, Math.floor(name.length / 3));
  let best: string | undefined;
  let bound = limit;
  for (const candidate of candidates) {
    // Before the lower case copy, which costs the length of the candidate
    if (work && (work.left -= candidate.length + 1) < 0) break;
    const other = candidate.toLowerCase();
    // The distance is never below the difference of the lengths
    if (Math.abs(other.length - lower.length) > bound) continue;
    const distance = levenshtein(lower, other, bound, work);
    if (distance > bound) continue;
    best = candidate;
    // Only a closer one replaces it: of equally close ones the first stays
    bound = distance - 1;
    if (bound < 0) break;
  }
  return best;
}

/**
 * `closestName` for the many bad rows of one file: a repeated wrong name is
 * looked up once, only so many different ones are, and all of them together
 * do only so much work: then there are no more suggestions. `list` names the
 * list of candidates, so that two lists never share an answer.
 */
export function nameSuggester(most = MAX_SUGGESTIONS_PER_FILE, budget = MAX_SUGGESTION_WORK) {
  const seen = new Map<string, string | undefined>();
  const work: Work = { left: budget };
  return (list: string, value: string, candidates: () => Iterable<string>): string | undefined => {
    if (value.length > MAX_SUGGESTED_NAME_LENGTH) return undefined;
    const key = `${list}\u0000${value}`;
    if (seen.has(key)) return seen.get(key);
    if (seen.size >= most || work.left < 0) return undefined;
    const found = closestWithin(value, candidates(), work);
    // A search that was cut short may have missed a closer name: give none
    const close = work.left < 0 ? undefined : found;
    seen.set(key, close);
    return close;
  };
}
