/**
 * Run order of a benchmark's trials (BM.9, #246; docs/specs/BENCHMARKS.md §8.4).
 *
 * Pure: no Nest, no Prisma. The order is a function of the questions, the
 * arms, the number of trials per question and the seed (`config.orderSeed`),
 * so a benchmark's order can be rebuilt from its config.
 *
 * - A *chain* is a question and its follow-ups (depth first, in suite order).
 *   A follow-up always runs directly after its parent within the same arm and
 *   attempt, so it can reuse the parent's chat.
 * - A *block* is one chain for every arm: arms are interleaved question by
 *   question, so provider drift and cache warm-up spread evenly across arms.
 * - The arm order of each block is a seeded permutation of the arms rotated
 *   by one position per block: over any `arms.length` consecutive blocks each
 *   arm takes each position once, so no arm is always first (cold) or last.
 * - Attempts run in rounds: attempt 1 of every chain, then attempt 2, ...;
 *   the chain order of each round is a seeded shuffle.
 */

export interface OrderQuestion {
  id: string;
  category: string;
  followUpOf?: string | null;
}

export interface OrderArm {
  ref: string;
  label: string;
}

export interface PlannedTrial {
  questionId: string;
  category: string;
  armRef: string;
  armLabel: string;
  /** 1-based attempt number. */
  trialIndex: number;
  /** 0-based position in the run order. */
  slot: number;
}

/** Small seeded PRNG (mulberry32): same seed, same sequence on every platform. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates with the given random source; returns a new array. */
export function seededShuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Questions grouped into chains: each root followed by its follow-ups, depth first. */
export function questionChains<Q extends OrderQuestion>(questions: readonly Q[]): Q[][] {
  const ids = new Set(questions.map((q) => q.id));
  const children = new Map<string, Q[]>();
  const roots: Q[] = [];
  for (const q of questions) {
    if (q.followUpOf && ids.has(q.followUpOf) && q.followUpOf !== q.id) {
      const list = children.get(q.followUpOf) ?? [];
      list.push(q);
      children.set(q.followUpOf, list);
    } else {
      roots.push(q);
    }
  }
  const placed = new Set<string>();
  const walk = (q: Q, out: Q[]) => {
    if (placed.has(q.id)) return;
    placed.add(q.id);
    out.push(q);
    for (const child of children.get(q.id) ?? []) walk(child, out);
  };
  const chains: Q[][] = [];
  for (const root of roots) {
    const chain: Q[] = [];
    walk(root, chain);
    chains.push(chain);
  }
  // A follow-up cycle has no root: run what is left as chains of its own.
  for (const q of questions) {
    if (!placed.has(q.id)) {
      const chain: Q[] = [];
      walk(q, chain);
      chains.push(chain);
    }
  }
  return chains;
}

/** Every trial of a benchmark with its slot, in run order. */
export function planTrialOrder(
  questions: readonly OrderQuestion[],
  arms: readonly OrderArm[],
  trialsPerQuestion: number,
  seed: number,
): PlannedTrial[] {
  const random = seededRandom(seed);
  const chains = questionChains(questions);
  const baseArms = seededShuffle(arms, random);
  const n = baseArms.length;
  const out: PlannedTrial[] = [];
  let block = 0;
  for (let attempt = 1; attempt <= trialsPerQuestion; attempt++) {
    for (const chain of seededShuffle(chains, random)) {
      const rotation = n === 0 ? 0 : block % n;
      const armOrder = [...baseArms.slice(rotation), ...baseArms.slice(0, rotation)];
      block++;
      for (const arm of armOrder) {
        for (const q of chain) {
          out.push({
            questionId: q.id,
            category: q.category,
            armRef: arm.ref,
            armLabel: arm.label,
            trialIndex: attempt,
            slot: out.length,
          });
        }
      }
    }
  }
  return out;
}
