// Random numbers that depend only on a text key, so that a day, an employee or a
// product always gets the same ones, however far the simulation runs.

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A generator for one key: `next()` is in [0, 1). */
export function random(key) {
  let a = hash(key);
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min, max) => min + Math.floor(next() * (max - min + 1));
  const chance = (p) => next() < p;
  const pick = (list) => list[Math.floor(next() * list.length)];
  /** `cumulative` holds running totals of the weights; returns an index. */
  const pickCumulative = (cumulative) => {
    const at = next() * cumulative[cumulative.length - 1];
    let low = 0;
    let high = cumulative.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (cumulative[middle] > at) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  /** `pairs` is [[value, weight], ...]. */
  const weighted = (pairs) => pairs[pickCumulative(cumulate(pairs.map(([, weight]) => weight)))][0];
  const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  /** A count around `mean`. The normal approximation is close enough above 30. */
  const poisson = (mean) => {
    if (mean > 30) return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal()));
    const limit = Math.exp(-mean);
    let count = 0;
    for (let p = next(); p > limit; p *= next()) count += 1;
    return count;
  };
  return { next, int, chance, pick, pickCumulative, weighted, normal, poisson };
}

export function cumulate(weights) {
  let total = 0;
  return weights.map((weight) => (total += weight));
}
