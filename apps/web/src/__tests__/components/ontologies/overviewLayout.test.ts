/**
 * The layouts of "Show every concept" (#512): nothing overlaps in any
 * arrangement and detail, concepts stay in their domain block, flow follows
 * the links, and the helpers around them.
 */
import { describe, it, expect } from 'vitest';
import {
  ATTRIBUTE_CARD,
  BLOCK_PADDING,
  DOT_CELL,
  DOT_MAX,
  NAMES_DEFAULT_MAX,
  NARROW_FLOW_INDENT,
  NARROW_MAX_CONCEPTS,
  OVERVIEW_ARRANGES,
  OVERVIEW_SHOWS,
  PILL,
  centreOutCells,
  computeOverviewLayout,
  defaultShow,
  gridDims,
  isNarrowOverview,
  overviewBounds,
  overviewCell,
  overviewLinkCounts,
  packRects,
  parseArrange,
  parseShow,
} from '../../../components/ontologies/business/overviewLayout';
import type { OverviewBlock, OverviewLayout } from '../../../components/ontologies/business/overviewLayout';
import type { BusinessOverview } from '../../../services/businessOntology';
import { largeOverview } from '../../fixtures/largeBusinessOntology';
import { ownerOverview } from '../../fixtures/ownerOverview';

interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const conceptRect = (l: OverviewLayout, i: number): Rect => ({
  x1: l.x[i] - l.w[i] / 2,
  y1: l.y[i] - l.h[i] / 2,
  x2: l.x[i] + l.w[i] / 2,
  y2: l.y[i] + l.h[i] / 2,
});
const blockRect = (b: OverviewBlock): Rect => ({ x1: b.x, y1: b.y, x2: b.x + b.w, y2: b.y + b.h });

/** Pairs of rectangles sharing more than `tolerance` px on both axes (sweep along x). */
function intersections(rects: Rect[], tolerance = 1e-6): Array<[number, number]> {
  const order = rects.map((_, i) => i).sort((a, b) => rects[a].x1 - rects[b].x1);
  const found: Array<[number, number]> = [];
  for (let p = 0; p < order.length; p += 1) {
    const a = rects[order[p]];
    for (let q = p + 1; q < order.length; q += 1) {
      const b = rects[order[q]];
      if (b.x1 >= a.x2 - tolerance) break;
      if (a.y1 < b.y2 - tolerance && b.y1 < a.y2 - tolerance) found.push([order[p], order[q]]);
    }
  }
  return found;
}

/** Positions are rounded, so a box may pass its block by less than a pixel. */
const inside = (r: Rect, outer: Rect) => r.x1 >= outer.x1 - 1 && r.y1 >= outer.y1 - 1 && r.x2 <= outer.x2 + 1 && r.y2 <= outer.y2 + 1;

const combos = OVERVIEW_ARRANGES.flatMap((arrange) => OVERVIEW_SHOWS.map((show) => ({ arrange, show })));
const fixtures: Array<[string, BusinessOverview]> = [
  ['13 concepts in 2 domains', ownerOverview],
  ['3,000 concepts in 12 domains', largeOverview()],
];

/** A desktop canvas, and a phone's (narrower than tall). */
const aspects: Array<[string, number]> = [
  ['16:9', 16 / 9],
  ['390:600', 390 / 600],
];
const cases = fixtures.flatMap(([label, overview]) => aspects.map(([name, aspect]) => [label, name, overview, aspect] as const));

describe.each(cases)('overview layout of %s on a %s canvas', (_label, _name, overview, aspect) => {
  it.each(combos)('$arrange with $show: no boxes intersect, concepts stay in their block, deterministic', ({ arrange, show }) => {
    const layout = computeOverviewLayout(overview, aspect, { arrange, show });
    const n = overview.names.length;
    expect(layout.x).toHaveLength(n);
    expect([...layout.x, ...layout.y].every(Number.isFinite)).toBe(true);
    const rects = overview.names.map((_, i) => conceptRect(layout, i));
    expect(intersections(rects)).toEqual([]);

    if (arrange === 'flow') {
      expect(layout.blocks).toEqual([]);
      expect(layout.clusters).toEqual([]);
      const counts = overviewLinkCounts(overview);
      const alone = counts.flatMap((c, i) => (c === 0 ? [i] : []));
      expect(layout.unconnected?.count).toBe(alone.length);
      const block = blockRect(layout.unconnected!);
      expect(alone.filter((i) => !inside(rects[i], block))).toEqual([]);
      // No connected concept sits in the block of the unconnected ones.
      expect(rects.filter((r, i) => counts[i] > 0 && intersections([r, block]).length > 0)).toEqual([]);
    } else {
      expect(layout.unconnected).toBeNull();
      expect(layout.blocks).toHaveLength(overview.domains.length);
      expect(intersections(layout.blocks.map(blockRect), 1)).toEqual([]);
      const byDomain = new Map(layout.blocks.map((b) => [b.domain, b]));
      expect(overview.names.filter((_, i) => !inside(rects[i], blockRect(byDomain.get(overview.domain[i])!)))).toEqual([]);
      for (const b of layout.blocks) expect(b.count).toBe(overview.domain.filter((d) => d === b.domain).length);
    }

    expect(layout.narrow).toBe(isNarrowOverview(n, aspect, show));
    expect(computeOverviewLayout(overview, aspect, { arrange, show })).toEqual(layout);
  });
});

describe('overview layout on a canvas narrower than tall', () => {
  const portrait = 390 / 600;
  const readable = OVERVIEW_SHOWS.filter((show) => show !== 'dots');

  it('is narrow only for pills and cards, up to 60 concepts, on a portrait canvas', () => {
    expect(NARROW_MAX_CONCEPTS).toBe(60);
    expect(isNarrowOverview(13, portrait, 'names')).toBe(true);
    expect(isNarrowOverview(13, portrait, 'attributes')).toBe(true);
    expect(isNarrowOverview(60, 0.9, 'names')).toBe(true);
    expect(isNarrowOverview(13, portrait, 'dots')).toBe(false);
    expect(isNarrowOverview(61, portrait, 'names')).toBe(false);
    expect(isNarrowOverview(3000, portrait, 'attributes')).toBe(false);
    expect(isNarrowOverview(13, 1, 'names')).toBe(false);
    expect(isNarrowOverview(13, 16 / 9, 'names')).toBe(false);
    expect(isNarrowOverview(0, portrait, 'names')).toBe(false);
  });

  it.each(readable.flatMap((show) => (['domain', 'grid'] as const).map((arrange) => ({ arrange, show }))))(
    '$arrange with $show: one concept per row, the blocks one under another',
    ({ arrange, show }) => {
      const layout = computeOverviewLayout(ownerOverview, portrait, { arrange, show });
      const { cellW, cellH } = overviewCell(show);
      expect(layout.narrow).toBe(true);
      // Every concept in the one column, a cell apart at least.
      expect(new Set(layout.x).size).toBe(1);
      const ys = [...layout.y].sort((a, b) => a - b);
      for (let k = 1; k < ys.length; k += 1) expect(ys[k] - ys[k - 1]).toBeGreaterThanOrEqual(cellH);
      expect(layout.blocks.map((b) => b.x)).toEqual([0, 0]);
      expect(new Set(layout.blocks.map((b) => b.w))).toEqual(new Set([cellW + 2 * BLOCK_PADDING]));
      expect(layout.blocks[1].y).toBeGreaterThan(layout.blocks[0].y + layout.blocks[0].h);
      const bounds = overviewBounds(layout);
      // One cell and its padding wide: a 340 px canvas shows it at 100%.
      expect(bounds.x2 - bounds.x1).toBe(cellW + 2 * BLOCK_PADDING);
      // Domain: the most connected of each block at the top. Grid: the first by name.
      const top = (domain: number) => ownerOverview.names.map((_, i) => i).filter((i) => ownerOverview.domain[i] === domain).sort((a, b) => layout.y[a] - layout.y[b])[0];
      expect([top(0), top(1)]).toEqual([0, 7]);
    },
  );

  it.each(readable)('flow with %s: an outline, each concept under the one it was reached from and a step further right', (show) => {
    // 0 is the most connected; 1 and 2 hang from it, 3 from 1, 4 from 3; 5 has no link.
    const overview: BusinessOverview = {
      names: ['A', 'B', 'C', 'D', 'E', 'F'],
      domain: [0, 0, 0, 0, 0, 0],
      degree: [2, 2, 1, 2, 1, 0],
      status: [3, 3, 3, 3, 3, 3],
      domains: ['One'],
      links: [0, 1, 0, 2, 1, 3, 3, 4],
    };
    const layout = computeOverviewLayout(overview, portrait, { arrange: 'flow', show });
    const { cellH } = overviewCell(show);
    expect(layout.narrow).toBe(true);
    const [a, b, c, d, e, f] = layout.x.map((x, i) => ({ x, y: layout.y[i] }));
    // Rows, top to bottom: A, B, D, E, C, then the block of the unconnected.
    expect([b.y - a.y, d.y - b.y, e.y - d.y, c.y - e.y]).toEqual([cellH, cellH, cellH, cellH]);
    expect([b.x - a.x, d.x - a.x, e.x - a.x, c.x - a.x]).toEqual([1, 2, 3, 1].map((steps) => steps * NARROW_FLOW_INDENT));
    expect(layout.unconnected).toMatchObject({ count: 1, x: 0 });
    expect(f.y).toBeGreaterThan(c.y + cellH);
  });

  it('keeps the wide layout above 60 concepts, and for dots', () => {
    const large = largeOverview();
    for (const options of combos) {
      expect(computeOverviewLayout(large, portrait, options).narrow).toBe(false);
    }
    expect(computeOverviewLayout(ownerOverview, portrait, { show: 'dots' }).narrow).toBe(false);
    expect(computeOverviewLayout(ownerOverview, portrait, { show: 'dots' })).toEqual({ ...computeOverviewLayout(ownerOverview, portrait), narrow: false });
  });
});

describe('overview layout', () => {
  it('lays out 3,000 concepts in every arrangement and detail within a time budget', () => {
    const overview = largeOverview();
    const started = performance.now();
    for (const options of combos) computeOverviewLayout(overview, 16 / 9, options);
    const ms = performance.now() - started;
    console.info(`9 layouts of 3,000 concepts in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(3000);
  });

  it('defaults to domain blocks of dots, and reserves the drawn size of the detail', () => {
    const dots = computeOverviewLayout(ownerOverview);
    expect(dots).toMatchObject({ arrange: 'domain', show: 'dots' });
    expect(dots.w).toEqual(dots.size);
    expect(Math.max(...dots.size)).toBeLessThanOrEqual(DOT_MAX);
    for (const [show, box] of [['names', PILL], ['attributes', ATTRIBUTE_CARD]] as const) {
      const layout = computeOverviewLayout(ownerOverview, 16 / 9, { show });
      expect(new Set(layout.w)).toEqual(new Set([box.width]));
      expect(new Set(layout.h)).toEqual(new Set([box.height]));
    }
  });

  it('marks the unlinked concept and the most connected of each domain', () => {
    const layout = computeOverviewLayout(ownerOverview, 16 / 9, { show: 'names' });
    expect(layout.linked[6]).toBe(0);
    expect(layout.linked.filter((v) => v === 1)).toHaveLength(12);
    expect(layout.hubs).toEqual([0, 7]);
  });

  it('flow: a column further right for each link away from the most connected concept', () => {
    // 0 is the hub; 1 and 2 hang from it, 3 from 1, 4 from 3; 5 has no link.
    const links = [0, 1, 0, 2, 0, 6, 1, 3, 3, 4];
    const overview: BusinessOverview = {
      names: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
      domain: [0, 0, 0, 0, 0, 0, 0],
      degree: [3, 2, 1, 2, 1, 0, 1],
      status: [3, 3, 3, 3, 3, 3, 3],
      domains: ['One'],
      links,
    };
    const layout = computeOverviewLayout(overview, 16 / 9, { arrange: 'flow', show: 'names' });
    const [a, b, c, d, e, f, g] = layout.x.map((x, i) => ({ x, y: layout.y[i] }));
    expect(b.x).toBeGreaterThan(a.x);
    expect([c.x, g.x]).toEqual([b.x, b.x]);
    expect(d.x).toBeGreaterThan(b.x);
    expect(e.x).toBeGreaterThan(d.x);
    expect(layout.blocks).toEqual([]);
    expect(layout.unconnected).toMatchObject({ domain: -1, name: 'Not connected', count: 1 });
    expect(f.y).toBeGreaterThan(Math.max(a.y, b.y, c.y, d.y, e.y, g.y));
  });

  it('flow: no block of unconnected concepts when every concept has a link', () => {
    const overview: BusinessOverview = { names: ['A', 'B'], domain: [0, 0], degree: [1, 1], status: [3, 3], domains: ['One'], links: [0, 1] };
    expect(computeOverviewLayout(overview, 1, { arrange: 'flow' }).unconnected).toBeNull();
  });

  it('copes with an empty overview', () => {
    const empty: BusinessOverview = { names: [], domain: [], degree: [], status: [], domains: [], links: [] };
    for (const options of combos) {
      expect(overviewBounds(computeOverviewLayout(empty, 1, options))).toEqual({ x1: 0, y1: 0, x2: 0, y2: 0 });
    }
  });

  it('counts links per concept, leaving out self links and unknown indices', () => {
    const overview: BusinessOverview = { names: ['A', 'B', 'C'], domain: [0, 0, 0], degree: [0, 0, 0], status: [0, 0, 0], domains: ['One'], links: [0, 1, 2, 2, 0, 9, -1, 1, 1, 0, 2] };
    expect(overviewLinkCounts(overview)).toEqual([2, 2, 0]);
  });

  it('bounds hold every concept and block', () => {
    for (const options of combos) {
      const layout = computeOverviewLayout(ownerOverview, 16 / 9, options);
      const bounds = overviewBounds(layout);
      const all = [...ownerOverview.names.map((_, i) => conceptRect(layout, i)), ...[...layout.blocks, ...(layout.unconnected ? [layout.unconnected] : [])].map(blockRect)];
      expect(bounds).toEqual({
        x1: Math.min(...all.map((r) => r.x1)),
        y1: Math.min(...all.map((r) => r.y1)),
        x2: Math.max(...all.map((r) => r.x2)),
        y2: Math.max(...all.map((r) => r.y2)),
      });
    }
  });

  it('gives the cell and box of each detail', () => {
    expect(overviewCell('dots')).toEqual({ cellW: DOT_CELL, cellH: DOT_CELL, boxW: DOT_MAX, boxH: DOT_MAX });
    expect(overviewCell('names')).toEqual({ cellW: PILL.cellWidth, cellH: PILL.cellHeight, boxW: PILL.width, boxH: PILL.height });
    expect(overviewCell('attributes')).toEqual({ cellW: ATTRIBUTE_CARD.cellWidth, cellH: ATTRIBUTE_CARD.cellHeight, boxW: ATTRIBUTE_CARD.width, boxH: ATTRIBUTE_CARD.height });
    expect(BLOCK_PADDING).toBeGreaterThan(0);
  });

  it('sizes a grid that holds every cell without an empty row', () => {
    for (const count of [0, 1, 2, 7, 13, 250, 3000]) {
      for (const [w, h] of [[20, 20], [196, 52], [196, 172]]) {
        const { cols, rows } = gridDims(count, w, h);
        const n = Math.max(count, 1);
        expect(cols).toBeGreaterThanOrEqual(1);
        expect(cols).toBeLessThanOrEqual(n);
        expect(cols * rows).toBeGreaterThanOrEqual(n);
        expect(cols * (rows - 1)).toBeLessThan(n);
      }
    }
  });

  it('fills cells from the centre outward, each once', () => {
    const cells = centreOutCells(15, 5, 3);
    expect(cells[0]).toEqual([2, 1]);
    expect(new Set(cells.map((c) => c.join(','))).size).toBe(15);
    expect(cells.every(([c, r]) => c >= 0 && c < 5 && r >= 0 && r < 3)).toBe(true);
    expect(centreOutCells(4, 5, 3)).toEqual(cells.slice(0, 4));
  });

  it('packs rectangles without overlap, at least the gap apart, in the order given', () => {
    expect(packRects([], 1.6, 10)).toEqual([]);
    const sizes = [[400, 300], [200, 100], [200, 250], [90, 90], [300, 60], [50, 50]].map(([w, h]) => ({ w, h }));
    for (const aspect of [0.5, 1, 2.6]) {
      const corners = packRects(sizes, aspect, 20);
      expect(corners).toHaveLength(sizes.length);
      // Grown by the gap, the rectangles still do not intersect.
      expect(intersections(corners.map((c, i) => ({ x1: c.x - 10, y1: c.y - 10, x2: c.x + sizes[i].w + 10, y2: c.y + sizes[i].h + 10 })))).toEqual([]);
      for (let i = 1; i < corners.length; i += 1) {
        const [a, b] = [corners[i - 1], corners[i]];
        expect(b.y > a.y || (b.y === a.y && b.x > a.x)).toBe(true);
      }
    }
  });

  it('opens on names up to 200 concepts and on dots above', () => {
    expect(NAMES_DEFAULT_MAX).toBe(200);
    expect(defaultShow(0)).toBe('names');
    expect(defaultShow(200)).toBe('names');
    expect(defaultShow(201)).toBe('dots');
  });

  it('falls back to the default for an unknown or missing URL value', () => {
    for (const arrange of OVERVIEW_ARRANGES) expect(parseArrange(arrange)).toBe(arrange);
    for (const value of [null, undefined, '', 'Flow', 'circle']) expect(parseArrange(value)).toBe('domain');
    for (const show of OVERVIEW_SHOWS) expect(parseShow(show, 5000)).toBe(show);
    for (const value of [null, undefined, '', 'Names', 'cards']) {
      expect(parseShow(value, 13)).toBe('names');
      expect(parseShow(value, 3000)).toBe('dots');
    }
  });
});
