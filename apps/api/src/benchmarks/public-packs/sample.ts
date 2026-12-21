/**
 * Stratified sample of a public pack's questions (BM.21, #258).
 *
 * Each stratum (difficulty) gets a share proportional to its size (largest
 * remainder, so the shares add up to the sample size), and the questions of a
 * stratum are drawn by a seeded shuffle: the same pack and seed give the same
 * sample on every deployment. The result keeps the pack's order.
 */

/** mulberry32: small, fast, deterministic. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How many of each stratum a sample of `size` takes. */
export function stratumShares(sizes: Record<string, number>, size: number): Record<string, number> {
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  const shares: Record<string, number> = {};
  if (total === 0 || size >= total) {
    for (const [k, n] of Object.entries(sizes)) shares[k] = n;
    return shares;
  }
  const exact = Object.entries(sizes).map(([k, n]) => ({ k, n, q: (n * size) / total }));
  let given = 0;
  for (const e of exact) {
    shares[e.k] = Math.floor(e.q);
    given += shares[e.k];
  }
  // Largest remainders first; ties by stratum name, so the result is stable
  const order = [...exact].sort((a, b) => b.q - Math.floor(b.q) - (a.q - Math.floor(a.q)) || (a.k < b.k ? -1 : 1));
  for (const e of order) {
    if (given >= size) break;
    if (shares[e.k] < e.n) {
      shares[e.k] += 1;
      given += 1;
    }
  }
  return shares;
}

export function stratifiedSample<T>(items: readonly T[], stratumOf: (item: T) => string, size: number, seed: number): T[] {
  if (size >= items.length) return [...items];
  const groups = new Map<string, number[]>();
  items.forEach((item, i) => {
    const s = stratumOf(item);
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s)!.push(i);
  });
  const shares = stratumShares(Object.fromEntries([...groups].map(([k, v]) => [k, v.length])), size);
  const chosen = new Set<number>();
  for (const [stratum, indexes] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const rnd = mulberry32(seed ^ hash(stratum));
    const shuffled = [...indexes];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    for (const i of shuffled.slice(0, shares[stratum] ?? 0)) chosen.add(i);
  }
  return items.filter((_item, i) => chosen.has(i));
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}
