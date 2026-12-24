import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import { AROUND_GAP, arrangeAround, runScopedLayout } from '../../../components/ontologies/graph/graphLayout';
import type { PackBox } from '../../../components/ontologies/graph/graphLayout';
import { resetCytoscapeMock, type FakeCy } from '../../helpers/cytoscapeMock';

const boxes = (n: number): PackBox[] => Array.from({ length: n }, () => ({ width: 160, height: 60 }));
const rows = (placed: { y: number }[]) => new Set(placed.map((p) => p.y)).size;

describe('arrangeAround', () => {
  it('returns nothing for no boxes and the single box in the middle', () => {
    expect(arrangeAround([], 2)).toEqual([]);
    expect(arrangeAround(boxes(1), 2)).toEqual([{ x: 0, y: 30 }]);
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
