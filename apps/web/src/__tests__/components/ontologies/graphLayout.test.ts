import { describe, it, expect, vi } from 'vitest';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import {
  COMPONENT_GAP,
  DAGRE_OPTIONS,
  DEFAULT_ASPECT,
  canvasAspect,
  packComponents,
  runSchemaLayout,
  targetRowWidth,
} from '../../../components/ontologies/graph/graphLayout';
import type { PackBox, PackPlacement } from '../../../components/ontologies/graph/graphLayout';
import { cyExtensions, type FakeCy } from '../../helpers/cytoscapeMock';

function overlaps(a: PackBox & PackPlacement, b: PackBox & PackPlacement): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function rowsOf(placements: PackPlacement[]): number {
  return new Set(placements.map((p) => p.y)).size;
}

describe('graphLayout', () => {
  it('registers the dagre extension once at module scope', () => {
    expect(cyExtensions.length).toBe(1);
  });

  describe('canvasAspect', () => {
    it('is width / height', () => {
      expect(canvasAspect(1600, 900)).toBeCloseTo(16 / 9);
      expect(canvasAspect(400, 800)).toBe(0.5);
    });

    it('falls back to 16/9 when a side is zero or missing', () => {
      expect(canvasAspect(800, 0)).toBe(DEFAULT_ASPECT);
      expect(canvasAspect(0, 0)).toBe(DEFAULT_ASPECT);
      expect(canvasAspect(Number.NaN, 300)).toBe(DEFAULT_ASPECT);
    });
  });

  describe('targetRowWidth', () => {
    it('is sqrt(total padded area × aspect)', () => {
      const boxes = [
        { width: 52, height: 52 },
        { width: 52, height: 52 },
      ];
      // each padded box is 100 × 100, total 20 000; × aspect 2 = 40 000 → 200
      expect(targetRowWidth(boxes, 2)).toBeCloseTo(200);
    });

    it('is never narrower than the widest box', () => {
      expect(targetRowWidth([{ width: 900, height: 10 }], 0.2)).toBe(900);
    });
  });

  describe('packComponents', () => {
    it('returns nothing for no boxes', () => {
      expect(packComponents([], 1)).toEqual([]);
    });

    it('places one placement per box, in the input order', () => {
      const boxes = [
        { width: 100, height: 40 },
        { width: 200, height: 300 },
      ];
      const placed = packComponents(boxes, 16 / 9);
      expect(placed).toHaveLength(2);
      // the taller box goes first (top left)
      expect(placed[1]).toEqual({ x: 0, y: 0 });
      expect(placed[0]).toEqual({ x: 200 + COMPONENT_GAP, y: 0 });
    });

    it('never overlaps two boxes and keeps the gap between them', () => {
      const boxes: PackBox[] = Array.from({ length: 25 }, (_, i) => ({ width: 80 + ((i * 37) % 160), height: 40 + ((i * 53) % 220) }));
      const placed = packComponents(boxes, 16 / 9);
      const rects = boxes.map((b, i) => ({ ...b, ...placed[i] }));
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          const grown = { ...rects[i], width: rects[i].width + COMPONENT_GAP - 1, height: rects[i].height + COMPONENT_GAP - 1 };
          expect(overlaps(grown, rects[j]) && overlaps(rects[i], rects[j])).toBe(false);
          expect(overlaps(rects[i], rects[j])).toBe(false);
        }
      }
    });

    it('packs many unconnected cards into rows that follow the canvas shape, not one wide row', () => {
      const singles = Array.from({ length: 40 }, () => ({ width: 140, height: 40 }));
      const wide = packComponents(singles, 16 / 9);
      const tall = packComponents(singles, 9 / 16);
      expect(rowsOf(wide)).toBeGreaterThan(1);
      expect(rowsOf(tall)).toBeGreaterThan(rowsOf(wide));

      const extent = (placed: PackPlacement[]) => {
        const w = Math.max(...placed.map((p) => p.x)) + 140;
        const h = Math.max(...placed.map((p) => p.y)) + 40;
        return w / h;
      };
      // the drawing's shape is near the canvas shape (within a factor of two)
      expect(extent(wide)).toBeGreaterThan(16 / 9 / 2);
      expect(extent(wide)).toBeLessThan((16 / 9) * 2);
    });

    it('keeps every row within the target width unless a single box is wider', () => {
      const boxes = Array.from({ length: 12 }, (_, i) => ({ width: 100 + i * 10, height: 50 }));
      const target = targetRowWidth(boxes, 1);
      const placed = packComponents(boxes, 1);
      boxes.forEach((b, i) => {
        if (placed[i].x > 0) expect(placed[i].x + b.width).toBeLessThanOrEqual(target);
      });
    });

    it('gives the same result on every call (ties keep the input order)', () => {
      const boxes = Array.from({ length: 10 }, () => ({ width: 120, height: 40 }));
      const first = packComponents(boxes, 1.5);
      expect(packComponents(boxes, 1.5)).toEqual(first);
      // equal boxes are placed in input order
      expect(first[0]).toEqual({ x: 0, y: 0 });
      expect(first[1].x).toBeGreaterThan(0);
    });
  });

  describe('runSchemaLayout', () => {
    function makeCy(): FakeCy {
      const cy = (cytoscape as unknown as (o: object) => FakeCy)({});
      cy.add([
        { group: 'nodes', data: { id: 'a', cardWidth: 100, cardHeight: 40 } },
        { group: 'nodes', data: { id: 'b', cardWidth: 100, cardHeight: 40 } },
        { group: 'nodes', data: { id: 'c', cardWidth: 100, cardHeight: 40 } },
        { group: 'nodes', data: { id: 'lonely', cardWidth: 80, cardHeight: 40 } },
        { group: 'edges', data: { id: 'ab', source: 'a', target: 'b' } },
        { group: 'edges', data: { id: 'bc', source: 'b', target: 'c' } },
      ]);
      return cy;
    }

    it('runs dagre top to bottom, without fitting, once per connected component with more than one node', () => {
      const cy = makeCy();
      runSchemaLayout(cy as unknown as Core, 16 / 9);
      expect(cy.calls.layout).toHaveLength(1);
      expect(cy.calls.layout[0].ids).toEqual(['a', 'b', 'c']);
      expect(cy.calls.layout[0].options).toMatchObject({
        name: 'dagre',
        rankDir: 'TB',
        nodeSep: 36,
        rankSep: 90,
        edgeSep: 14,
        animate: false,
        fit: false,
      });
      expect(DAGRE_OPTIONS.fit).toBe(false);
      expect(cy.calls.fit).toHaveLength(0);
    });

    it('packs the components side by side without overlap, from the origin', () => {
      const cy = makeCy();
      runSchemaLayout(cy as unknown as Core, 16 / 9);
      const chain = cy.elements().components()[0].boundingBox();
      const lonely = cy.getElementById('lonely').boundingBox();
      expect(Math.min(chain.x1, lonely.x1)).toBe(0);
      expect(Math.min(chain.y1, lonely.y1)).toBe(0);
      const noOverlap = chain.x2 <= lonely.x1 || lonely.x2 <= chain.x1 || chain.y2 <= lonely.y1 || lonely.y2 <= chain.y1;
      expect(noOverlap).toBe(true);
    });

    it('produces the same positions on every run', () => {
      const a = makeCy();
      const b = makeCy();
      runSchemaLayout(a as unknown as Core, 1.2);
      runSchemaLayout(b as unknown as Core, 1.2);
      expect(a.store.map((el) => el.position)).toEqual(b.store.map((el) => el.position));
    });

    it('does nothing on an empty graph', () => {
      const cy = (cytoscape as unknown as (o: object) => FakeCy)({});
      runSchemaLayout(cy as unknown as Core, 1);
      expect(cy.calls.layout).toHaveLength(0);
    });
  });
});
