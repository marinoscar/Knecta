/**
 * The indexed label culling (#537) gives the same labels as comparing every
 * box with every box already placed, on random input with a fixed seed.
 */
import { describe, it, expect } from 'vitest';
import { MAX_NAMES_IN_VIEW, boxesOverlap, cullLabelOptions, cullLabels } from '../../../components/ontologies/business/overviewModel';
import type { ScreenBox } from '../../../components/ontologies/business/overviewModel';

/** mulberry32. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bruteForce<T extends ScreenBox>(candidates: readonly (readonly T[])[], occupied: readonly ScreenBox[], max: number, pad: number): T[] {
  const taken: ScreenBox[] = [...occupied];
  const placed: T[] = [];
  for (const options of candidates) {
    if (placed.length >= max) break;
    const fit = options.find((box) => taken.every((other) => !boxesOverlap(box, other, pad)));
    if (!fit) continue;
    placed.push(fit);
    taken.push(fit);
  }
  return placed;
}

function input(seed: number) {
  const next = random(seed);
  // Negative coordinates, boxes over several cells of the index, and whole numbers on the cell borders.
  const span = 200 + next() * 2000;
  const value = (v: number) => (next() < 0.2 ? Math.round(v / 64) * 64 : v);
  const box = (id: number) => ({
    id,
    left: value(next() * span - span / 3),
    top: value(next() * span - span / 3),
    width: next() < 0.05 ? next() * 600 : 1 + next() * 160,
    height: next() < 0.05 ? next() * 300 : 1 + next() * 24,
  });
  let id = 0;
  const candidates = Array.from({ length: Math.floor(next() * 400) }, () => Array.from({ length: 1 + Math.floor(next() * 2) }, () => box((id += 1))));
  const occupied = Array.from({ length: Math.floor(next() * 20) }, () => box((id += 1)));
  return { candidates, occupied };
}

describe('cullLabelOptions and cullLabels', () => {
  const pads = [0, 2, 9, 70];
  const maxes = [0, 1, 7, MAX_NAMES_IN_VIEW, Infinity];

  it('match a brute-force reference on 300 random inputs', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const { candidates, occupied } = input(seed);
      const pad = pads[seed % pads.length];
      const max = maxes[seed % maxes.length];
      expect(cullLabelOptions(candidates, occupied, max, pad), `seed ${seed}`).toEqual(bruteForce(candidates, occupied, max, pad));
      const single = candidates.map((c) => c[0]);
      expect(cullLabels(single, occupied, max, pad), `seed ${seed}, one box each`).toEqual(bruteForce(single.map((c) => [c]), occupied, max, pad));
    }
  });

  it('by default keep 60 at most, 2 px apart, and every one that fits with an infinite max', () => {
    const row = Array.from({ length: 500 }, (_, i) => ({ left: i * 20, top: 0, width: 10, height: 10 }));
    expect(cullLabels(row)).toHaveLength(MAX_NAMES_IN_VIEW);
    expect(cullLabels(row, [], Infinity)).toHaveLength(500);
    const near = [{ left: 0, top: 0, width: 10, height: 10 }, { left: 11, top: 0, width: 10, height: 10 }];
    expect(cullLabels(near)).toEqual([near[0]]);
  });
});
