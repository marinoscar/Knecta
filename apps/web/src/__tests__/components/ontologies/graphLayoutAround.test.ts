import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import { AROUND_GAP, arrangeAround, hiddenJoins, lineCrossesBox, runScopedLayout } from '../../../components/ontologies/graph/graphLayout';
import type { PackBox, PackJoin } from '../../../components/ontologies/graph/graphLayout';
import { resetCytoscapeMock, type FakeCy } from '../../helpers/cytoscapeMock';

const boxes = (n: number): PackBox[] => Array.from({ length: n }, () => ({ width: 160, height: 60 }));
const rows = (placed: { y: number }[]) => new Set(placed.map((p) => p.y)).size;

describe('arrangeAround', () => {
  it('returns nothing for no boxes and the single box in the middle', () => {
    expect(arrangeAround([], 2)).toEqual([]);
    expect(arrangeAround(boxes(1), 2)).toEqual([{ x: 0, y: 0 }]);
  });

  it('puts the first box nearest to the middle of the drawing', () => {
    const placed = arrangeAround(boxes(25), 16 / 9);
    const xs = placed.map((p) => p.x);
    const ys = placed.map((p) => p.y);
    const middle = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const distance = placed.map((p) => Math.hypot(p.x - middle.x, p.y - middle.y));
    expect(distance[0]).toBeLessThanOrEqual(Math.min(...distance.slice(1)));
  });

  it('never overlaps two boxes, also of different sizes', () => {
    const mixed = Array.from({ length: 40 }, (_, i) => ({ width: 100 + ((i * 37) % 120), height: 40 + ((i * 17) % 60) }));
    const placed = arrangeAround(mixed, 1.6).map((p, i) => ({ ...p, ...mixed[i] }));
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        const a = placed[i];
        const b = placed[j];
        const apart = Math.abs(a.x - b.x) >= (a.width + b.width) / 2 + AROUND_GAP.x - 0.01 || Math.abs(a.y - b.y) >= (a.height + b.height) / 2;
        expect(apart).toBe(true);
      }
    }
  });

  it('uses fewer rows on a wider canvas, and takes a bad aspect', () => {
    expect(rows(arrangeAround(boxes(30), 4))).toBeLessThan(rows(arrangeAround(boxes(30), 0.4)));
    expect(arrangeAround(boxes(30), Number.NaN)).toHaveLength(30);
    expect(arrangeAround(boxes(30), 0)).toEqual(arrangeAround(boxes(30), 16 / 9));
  });
});

describe('joins and cards', () => {
  const card = { width: 160, height: 60 };
  const star = (n: number): PackJoin[] => Array.from({ length: n }, (_, i) => ({ from: 0, to: i + 1 }));

  it('sees a line that crosses a card, and one that passes beside it', () => {
    const a = { x: 0, y: 0 };
    const b = { x: 600, y: 0 };
    expect(lineCrossesBox(a, b, { x: 300, y: 0 }, card)).toBe(true);
    expect(lineCrossesBox(a, b, { x: 300, y: 29 }, card)).toBe(true);
    expect(lineCrossesBox(a, b, { x: 300, y: 31 }, card)).toBe(false);
    expect(lineCrossesBox(a, b, { x: 300, y: 31 }, card, 5)).toBe(true);
    expect(lineCrossesBox(a, b, { x: 900, y: 0 }, card)).toBe(false);
    expect(lineCrossesBox(a, { x: 600, y: 600 }, { x: 300, y: 300 }, card)).toBe(true);
    expect(lineCrossesBox(a, { x: 600, y: 600 }, { x: 500, y: 100 }, card)).toBe(false);
  });

  it('counts the joins behind cards that are not their ends', () => {
    // As in the check of #733: the join of the far card runs behind the near one.
    const centres = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 400, y: 0 }];
    expect(hiddenJoins(boxes(3), centres, star(2))).toBe(1);
    expect(hiddenJoins(boxes(3), centres, [{ from: 0, to: 1 }, { from: 1, to: 2 }])).toBe(0);
  });

  const wide = 2.6;
  const phone = 0.6;
  it.each([wide, 16 / 9, phone].flatMap((aspect) => [5, 12, 30, 149].map((n) => [n, aspect] as const)))(
    'hides no join of a hub with %i neighbours on a canvas of shape %f, with and without fields',
    (n, aspect) => {
      for (const hub of [card, { width: 190, height: 290 }]) {
        const cards = [hub, ...boxes(n)];
        const placed = arrangeAround(cards, aspect, star(n));
        expect(hiddenJoins(cards, placed, star(n))).toBe(0);
        expect(arrangeAround(cards, aspect, star(n))).toEqual(placed);
      }
    },
  );

  it('keeps the cards of 30 neighbours readable', () => {
    const placed = arrangeAround(boxes(31), wide, star(30));
    const size = (axis: 'x' | 'y', side: number) => Math.max(...placed.map((p) => p[axis])) - Math.min(...placed.map((p) => p[axis])) + side;
    // On a canvas of 1170 x 450: the cards at half their size or larger. One line would be at a fifth.
    expect(Math.min(1170 / size('x', 160), 450 / size('y', 60))).toBeGreaterThan(0.5);
  });

  it('leaves room for the label of a join between two cards side by side', () => {
    for (const n of [1, 2, 5, 12]) {
      const placed = arrangeAround(boxes(n + 1), wide, star(n));
      placed.slice(1).filter((p) => Math.abs(p.y) < 60).forEach((p) => expect(Math.abs(p.x)).toBeGreaterThanOrEqual(160 + 90));
    }
  });

  it('keeps a full part of two hops large enough to see, and still hides no join', () => {
    // A hub with 12 neighbours that share 132 more, some of them joined to each other.
    const joins = Array.from({ length: 144 }, (_, i) => ({ from: i < 12 ? 0 : 1 + ((i - 12) % 12), to: i + 1 }));
    for (let i = 13; i + 3 < 145; i += 6) joins.push({ from: i, to: i + 3 });
    const cards = Array.from({ length: 145 }, () => ({ width: 160, height: 60 }));
    const placed = arrangeAround(cards, 16 / 9, joins);
    const y = placed.map((p) => p.y);
    // A canvas of 450 px at the smallest zoom (0.08) shows 5,600.
    expect(Math.max(...y) - Math.min(...y) + 60).toBeLessThan(5600);
    expect(hiddenJoins(cards, placed, joins)).toBe(0);
  });

  it('hides no join two hops out, where the neighbours have neighbours', () => {
    // 6 neighbours with 5 each, some of them joined to one another.
    const joins: PackJoin[] = [...star(6)];
    for (let i = 7; i <= 36; i += 1) joins.push({ from: 1 + ((i - 7) % 6), to: i });
    joins.push({ from: 1, to: 2 }, { from: 3, to: 4 }, { from: 2, to: 5 });
    for (const aspect of [wide, phone]) {
      expect(hiddenJoins(boxes(37), arrangeAround(boxes(37), aspect, joins), joins)).toBe(0);
    }
  });
});

describe('runScopedLayout', () => {
  // A hub with 30 neighbours; the fake layered layout stacks them in one very tall line.
  const hub = () => {
    const ids = ['hub', ...Array.from({ length: 30 }, (_, i) => `n${i}`)];
    const cy = cytoscape({
      elements: [
        ...ids.map((id) => ({ group: 'nodes' as const, data: { id, cardWidth: 160, cardHeight: 60 } })),
        ...ids.slice(1).map((id) => ({ group: 'edges' as const, data: { id: `e${id}`, source: 'hub', target: id } })),
      ],
    }) as unknown as Core;
    return { cy, fake: cy as unknown as FakeCy };
  };
  const spread = (fake: FakeCy, axis: 'x' | 'y') => {
    const values = fake.store.filter((el) => el.group === 'nodes').map((el) => el.position[axis]);
    return Math.max(...values) - Math.min(...values);
  };

  beforeEach(() => resetCytoscapeMock());

  it('draws rows around the centre when the layers would be unreadable', () => {
    const { cy, fake } = hub();
    runScopedLayout(cy, 16 / 9, 'hub');
    expect(spread(fake, 'y')).toBeLessThan(1000);
    expect(spread(fake, 'x')).toBeGreaterThan(500);
    const centre = fake.node('hub')!.position;
    const others = fake.store.filter((el) => el.group === 'nodes' && el.data.id !== 'hub');
    const meanX = others.reduce((sum, el) => sum + el.position.x, 0) / others.length;
    expect(Math.abs(centre.x - meanX)).toBeLessThan(200);
  });

  it('hides no join, and keeps the cards where they are when the joins come in another order', () => {
    const place = (reverse: boolean) => {
      const { cy, fake } = hub();
      if (reverse) fake.store = [...fake.store.filter((el) => el.group === 'nodes'), ...fake.store.filter((el) => el.group === 'edges').reverse()];
      runScopedLayout(cy, 16 / 9, 'hub');
      return fake.store.filter((el) => el.group === 'nodes').map((el) => el.position);
    };
    const placed = place(false);
    expect(hiddenJoins(boxes(31), placed, Array.from({ length: 30 }, (_, i) => ({ from: 0, to: i + 1 })))).toBe(0);
    expect(place(true)).toEqual(placed);
  });

  it('keeps the layers when they fit the canvas as well', () => {
    const { cy, fake } = hub();
    // A canvas as narrow as the column of the layers.
    runScopedLayout(cy, 0.05, 'hub');
    expect(spread(fake, 'x')).toBe(0);
  });

  it('keeps the layers for a centre that is not drawn', () => {
    const { cy, fake } = hub();
    runScopedLayout(cy, 16 / 9, 'nothing');
    expect(spread(fake, 'x')).toBe(0);
  });
});
