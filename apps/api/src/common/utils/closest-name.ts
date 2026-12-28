/** Names close to a mistyped one, for "Did you mean ...?" messages. Pure. */

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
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
  const best = rankByCloseness(name, candidates)[0];
  if (!best) return undefined;
  const limit = Math.max(2, Math.floor(name.length / 3));
  return best.distance <= limit ? best.name : undefined;
}
