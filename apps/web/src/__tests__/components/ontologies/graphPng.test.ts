/**
 * The PNG export engine (#537): the size of the file, its name, the legend,
 * the snapshot of the live graph and the off-screen render, with a fake
 * Cytoscape and a recording canvas.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTheme } from '@mui/material';
import type { Core } from 'cytoscape';

vi.mock('cytoscape', () => import('../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));

import {
  MIN_FILE_TEXT_PX,
  PNG_LONG_EDGE,
  estimateScale,
  layoutLegend,
  loadGraphFonts,
  measureWholeGraph,
  pngFileName,
  renderGraphPng,
  snapshotGraph,
  solveFrame,
} from '../../../components/ontologies/graph/graphPng';
import type { GraphPngPainter, GraphPngRequest, PaintInfo } from '../../../components/ontologies/graph/graphPng';
import { swatchWidth } from '../../../components/ontologies/graph/graphPaint';
import type { GraphLegendItem } from '../../../components/ontologies/graph/GraphCanvas';
import { setPreferredTimeZone } from '../../../ui/timeZone';
import { saveFile } from '../../../components/ontologies/business/downloads';
import { FakeCy, cyInstances, drawPng, pngControl, resetCytoscapeMock } from '../../helpers/cytoscapeMock';
import { installCanvasStubs, textsOf } from '../../helpers/canvasStubs';
import type { CanvasStubs } from '../../helpers/canvasStubs';

const theme = createTheme();
const legend: GraphLegendItem[] = [
  { key: 'a', label: 'Concept', swatch: { type: 'node', shape: 'round', fill: '#fff', borderColor: '#000', borderWidth: 1 } },
  { key: 'b', label: 'No data yet', swatch: { type: 'dot', color: '#000', hollow: true } },
  { key: 'c', label: 'is a kind of', swatch: { type: 'edge', color: '#000', arrow: true, dashed: true } },
];

/** A live graph as a person left it: zoomed far out, one card dragged, a selection fading the rest. */
function liveGraph(): FakeCy {
  const cy = new FakeCy({});
  cy.add([
    { group: 'nodes', data: { id: 'a', title: 'A', cardWidth: 200, cardHeight: 100 }, classes: 'concept far html-text highlighted search-hit', position: { x: 0, y: 0 } },
    { group: 'nodes', data: { id: 'b', title: 'B', cardWidth: 200, cardHeight: 100 }, classes: 'concept mapping faded far', position: { x: 800, y: 300 } },
    { group: 'edges', data: { id: 'e', source: 'a', target: 'b' }, classes: 'kindOf faded' },
  ]);
  cy.moveNode('b', { x: 1234, y: 567 });
  cy.node('a')!.selected = true;
  cy.zoomLevel = 0.1;
  cy.panPos = { x: 17, y: -4 };
  return cy;
}

const stateOf = (cy: FakeCy) => ({
  zoom: cy.zoomLevel,
  pan: { ...cy.panPos },
  elements: structuredClone(cy.store),
  adds: cy.calls.add.length,
  styles: cy.calls.style.length,
  resize: cy.calls.resize,
  fit: cy.calls.fit.length,
  viewports: cy.calls.viewport.length,
  destroyed: cy.destroyed,
});

function request(cy: FakeCy, over: Partial<GraphPngRequest> = {}): GraphPngRequest {
  return {
    snapshot: snapshotGraph(cy as unknown as Core),
    stylesheet: [{ selector: 'node', style: { width: 1 } }],
    theme,
    area: 'whole',
    size: '8k',
    includeFrame: true,
    title: 'Asset maintenance',
    subtitle: 'Business view',
    legend,
    ...over,
  };
}

const copies = () => cyInstances.filter((cy) => (cy.options.container as HTMLElement | undefined)?.dataset.testid === 'graph-png-copy');
const containersLeft = () => document.querySelectorAll('[data-testid="graph-png-copy"]').length;
const expectCleanedUp = (count: number) => {
  expect(copies()).toHaveLength(count);
  expect(copies().every((c) => c.destroyed && c.calls.destroy === 1)).toBe(true);
  expect(containersLeft()).toBe(0);
};

let canvas: CanvasStubs;
beforeEach(() => {
  resetCytoscapeMock();
  canvas = installCanvasStubs();
});
afterEach(() => {
  canvas.restore();
  vi.useRealTimers();
});

describe('solveFrame', () => {
  const areas = {
    wide: { w: 4000, h: 1000 },
    square: { w: 900, h: 900 },
    tall: { w: 1000, h: 4000 },
    'extremely wide': { w: 100000, h: 20 },
    'extremely tall': { w: 20, h: 100000 },
    'tiny': { w: 3, h: 2 },
  };
  // A legend that wraps: the narrower the file, the taller the band.
  const bandsFor = (width: number) => ({ top: 160, bottom: 40 + Math.ceil(4000 / width) * 50 });

  describe.each([3840, 7680])('long edge %i', (longEdge) => {
    it.each(Object.entries(areas))('%s, without bands', (_name, area) => {
      check(longEdge, area, 0, undefined);
    });
    it.each(Object.entries(areas))('%s, with padding, title and legend', (_name, area) => {
      check(longEdge, area, 56, bandsFor);
    });
  });

  function check(longEdge: number, area: { w: number; h: number }, padding: number, bands?: typeof bandsFor) {
    const frame = solveFrame({ longEdge, area, padding, bands, minWidth: bands ? longEdge * 0.25 : 1 });
    expect(Math.max(frame.width, frame.height)).toBe(longEdge);
    expect(Number.isInteger(frame.width) && Number.isInteger(frame.height)).toBe(true);
    const { diagram, top, bottom, scale } = frame;
    expect({ top, bottom }).toEqual(bands ? bands(frame.width) : { top: 0, bottom: 0 });
    // Inside the file, between the title and the legend.
    expect(diagram.x).toBeGreaterThanOrEqual(0);
    expect(diagram.x + diagram.w).toBeLessThanOrEqual(frame.width);
    expect(diagram.y).toBeGreaterThanOrEqual(top);
    expect(diagram.y + diagram.h).toBeLessThanOrEqual(frame.height - bottom);
    // One scale for both axes: the whole area fits, and the aspect is kept (to a pixel).
    expect(scale).toBeGreaterThan(0);
    expect(area.w * scale).toBeLessThanOrEqual(diagram.w - 2 * padding + 1);
    expect(area.h * scale).toBeLessThanOrEqual(diagram.h - 2 * padding + 1);
    expect(Math.abs(diagram.w - Math.max(1, area.w * scale + 2 * padding))).toBeLessThanOrEqual(1);
    expect(Math.abs(diagram.h - Math.max(1, area.h * scale + 2 * padding))).toBeLessThanOrEqual(1);
  }

  it('uses the whole width for a wide area and the whole height for a tall one', () => {
    expect(solveFrame({ longEdge: 7680, area: { w: 2, h: 1 } })).toMatchObject({ width: 7680, height: 3840, scale: 3840 });
    expect(solveFrame({ longEdge: 7680, area: { w: 1, h: 2 } })).toMatchObject({ width: 3840, height: 7680, scale: 3840 });
  });
});

describe('pngFileName', () => {
  it('takes the day of the display zone, not of the machine', () => {
    setPreferredTimeZone('Pacific/Auckland');
    try {
      expect(pngFileName('Ops', 'physical', '4k', new Date('2026-12-26T18:00:00Z'))).toBe('Ops_physical_2026-12-27_4k.png');
    } finally {
      setPreferredTimeZone(null);
    }
  });

  it('is <ontology>_<view>_<local date>_<size>.png', () => {
    expect(pngFileName('Asset maintenance', 'business', '8k', new Date(2026, 0, 5, 23, 59))).toBe('Asset_maintenance_business_2026-01-05_8k.png');
    expect(pngFileName('Ops', 'overview', '4k', new Date(2026, 11, 22))).toBe('Ops_overview_2026-12-22_4k.png');
  });

  it('keeps no path or reserved character of the ontology name', () => {
    const name = pngFileName('../a/b: "c"?', 'physical', '4k', new Date(2026, 4, 1));
    expect(name).not.toMatch(/[/\\:"?]/);
    expect(name.endsWith('_physical_2026-05-01_4k.png')).toBe(true);
  });
});

describe('layoutLegend', () => {
  const measure = (text: string) => text.length * 7;
  const items = Array.from({ length: 7 }, (_, i) => ({ ...legend[i % 3], key: `k${i}`, label: `Entry number ${i}` }));

  it('keeps every entry once, in order, in rows no wider than the width', () => {
    const rows = layoutLegend(items, 300, measure);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.flatMap((r) => r.items.map((e) => e.item.key))).toEqual(items.map((i) => i.key));
    for (const row of rows) {
      let end = -1;
      for (const { item, x, labelWidth } of row.items) {
        expect(x).toBeGreaterThan(end);
        end = x + swatchWidth(item.swatch) + 8 + labelWidth;
        expect(end).toBeLessThanOrEqual(300);
        expect(labelWidth).toBeGreaterThanOrEqual(measure(item.label));
      }
    }
    expect(layoutLegend(items, 5000, measure)).toHaveLength(1);
  });

  it('cuts an entry wider than a row, and draws nothing without entries', () => {
    const [row] = layoutLegend([{ ...legend[0], label: 'x'.repeat(200) }], 300, measure);
    expect(swatchWidth(legend[0].swatch) + 8 + row.items[0].labelWidth).toBe(300);
    expect(layoutLegend([], 300, measure)).toEqual([]);
  });
});

describe('estimateScale', () => {
  const base = { includeFrame: false, legend, theme, area: 'view' as const };
  const box = { x1: 100, y1: 0, x2: 2100, y2: 500 };

  it('is the file px per model unit: exact without padding, doubled from 4K to 8K', () => {
    expect(estimateScale({ ...base, size: '4k' }, box)).toBeCloseTo(3840 / 2000, 6);
    expect(estimateScale({ ...base, size: '8k' }, box)).toBeCloseTo(7680 / 2000, 6);
  });

  it('leaves room for the padding of a whole diagram and for title and legend', () => {
    const tall = { x1: 0, y1: 0, x2: 100, y2: 2000 };
    expect(estimateScale({ ...base, size: '4k', area: 'whole' }, box)).toBeLessThan(estimateScale({ ...base, size: '4k' }, box));
    expect(estimateScale({ ...base, size: '4k', includeFrame: true }, tall)).toBeLessThan(estimateScale({ ...base, size: '4k' }, tall));
    expect(PNG_LONG_EDGE).toEqual({ '4k': 3840, '8k': 7680 });
    expect(MIN_FILE_TEXT_PX).toBe(9);
  });
});

describe('snapshotGraph', () => {
  it('drops the classes of zoom, pointer, selection and search, and keeps the rest, the data and the dragged positions', () => {
    const cy = liveGraph();
    const before = stateOf(cy);
    const { elements, extent } = snapshotGraph(cy as unknown as Core);
    expect(elements.map((e) => e.classes)).toEqual(['concept', 'concept mapping', 'kindOf']);
    expect(elements[0].data).toEqual({ id: 'a', title: 'A', cardWidth: 200, cardHeight: 100 });
    expect(elements[1].position).toEqual({ x: 1234, y: 567 });
    expect(elements[2]).not.toHaveProperty('position');
    expect(elements.some((e) => 'selected' in e)).toBe(false);
    expect(extent).toEqual({ x1: -170, y1: 40, x2: 9830, y2: 7040 });
    // A copy: changing it changes nothing live.
    elements[0].data.title = 'changed';
    elements[1].position!.x = 0;
    expect(stateOf(cy)).toEqual(before);
  });
});

describe('renderGraphPng', () => {
  it.each([
    ['whole', '4k', 3840],
    ['whole', '8k', 7680],
    ['view', '4k', 3840],
    ['view', '8k', 7680],
  ] as const)('%s at %s: the long edge is %i px, the copy is gone, the live graph is untouched', async (area, size, edge) => {
    const cy = liveGraph();
    const before = stateOf(cy);
    const result = await renderGraphPng(request(cy, { area, size }));
    expect(result.size).toBe(size);
    expect(Math.max(result.width, result.height)).toBe(edge);
    expect(result.blob.size).toBeGreaterThan(0);
    expect(canvas.made).toHaveLength(1);
    expect(canvas.made[0]).toMatchObject({ width: result.width, height: result.height });
    expect(canvas.bitmaps.every((b) => b.closed)).toBe(true);
    expectCleanedUp(1);
    expect(stateOf(cy)).toEqual(before);
  });

  it('draws a copy without transient classes, at pixel ratio 1, sized by maxWidth and maxHeight', async () => {
    const cy = liveGraph();
    await renderGraphPng(request(cy));
    const [copy] = copies();
    expect(copy.store.map((e) => e.classes)).toEqual(['concept', 'concept mapping', 'kindOf']);
    expect(copy.options.pixelRatio).toBe(1);
    const [options] = copy.calls.png;
    expect(options.scale).toBeUndefined();
    expect(options.bg).toBe(theme.palette.background.default);
    expect(options.maxWidth).toBeGreaterThan(3840);
    expect(options.maxHeight).toBeGreaterThan(0);
    const image = canvas.made[0].ctx.ops.find((o) => o.op === 'image')!;
    // The copy's CSS size is rounded to whole px, so the drawing may be a few px short.
    expect(image.width!).toBeLessThanOrEqual(options.maxWidth!);
    expect(image.width!).toBeGreaterThan(options.maxWidth! * 0.995);
    // The theme's background covers the whole file: never transparent.
    expect(canvas.made[0].ctx.ops[0]).toMatchObject({ op: 'fillRect', x: 0, y: 0, width: canvas.made[0].width, height: canvas.made[0].height, color: theme.palette.background.default });
  });

  it('takes the background of the dark theme', async () => {
    const dark = createTheme({ palette: { mode: 'dark' } });
    await renderGraphPng(request(liveGraph(), { theme: dark, size: '4k' }));
    expect(copies()[0].calls.png[0].bg).toBe(dark.palette.background.default);
  });

  it('makes the same size whatever the device pixel ratio and the live zoom', async () => {
    const original = window.devicePixelRatio;
    const sizes: unknown[] = [];
    for (const [ratio, zoom] of [[1, 1], [3, 0.08], [2.5, 3]]) {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: ratio });
      const cy = liveGraph();
      cy.zoomLevel = zoom;
      const { width, height } = await renderGraphPng(request(cy));
      sizes.push({ width, height });
    }
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: original });
    expect(sizes[1]).toEqual(sizes[0]);
    expect(sizes[2]).toEqual(sizes[0]);
  });

  const seen = (copy: FakeCy) => {
    const extent = copy.extent();
    return { ...extent, aspect: extent.w / extent.h };
  };

  it('"whole" shows every element, also what is off screen when zoomed in', async () => {
    const cy = liveGraph();
    cy.zoomLevel = 3;
    await renderGraphPng(request(cy));
    const box = seen(copies()[0]);
    expect(box.x1).toBeLessThanOrEqual(-100);
    expect(box.y1).toBeLessThanOrEqual(-50);
    expect(box.x2).toBeGreaterThanOrEqual(1334);
    expect(box.y2).toBeGreaterThanOrEqual(617);
    // and not much more than the diagram with its padding
    expect(box.w).toBeLessThan(1434 * 1.1);
  });

  it('"view" shows the live area and keeps its shape', async () => {
    const cy = liveGraph();
    cy.zoomLevel = 2;
    cy.panPos = { x: -100, y: -60 };
    const live = cy.extent();
    const result = await renderGraphPng(request(cy, { area: 'view', includeFrame: false, size: '4k' }));
    const box = seen(copies()[0]);
    expect(box.x1).toBeCloseTo(live.x1, 0);
    expect(box.y1).toBeCloseTo(live.y1, 0);
    expect(box.w).toBeCloseTo(live.w, 0);
    expect(box.h).toBeCloseTo(live.h, 0);
    expect(result).toMatchObject({ width: 3840, height: 2688 });
  });

  it('paints title above and legend below the drawing, and neither when switched off', async () => {
    await renderGraphPng(request(liveGraph()));
    const framed = canvas.made[0];
    const image = framed.ctx.ops.find((o) => o.op === 'image')!;
    const texts = textsOf(framed.ctx);
    expect(texts.map((t) => t.text)).toEqual(['Asset maintenance', 'Business view', 'Concept', 'No data yet', 'is a kind of']);
    for (const text of texts.slice(0, 2)) expect(text.y).toBeLessThan(image.y);
    for (const text of texts.slice(2)) expect(text.y).toBeGreaterThan(image.y + image.height!);

    await renderGraphPng(request(liveGraph(), { includeFrame: false }));
    expect(textsOf(canvas.made[1].ctx)).toEqual([]);
  });

  it('gives the painter the model-to-file transform, hides the canvas text it owns and applies its style', async () => {
    let info: PaintInfo | undefined;
    const painter: GraphPngPainter = {
      ownsText: (data) => data.id === 'a',
      extraStyle: [{ selector: 'node.x', style: { width: 2 } }],
      paint: (ctx, i) => {
        info = i;
        ctx.fillText('A', 0, 0);
        ctx.fillText('B', 1234, 567);
      },
    };
    await renderGraphPng(request(liveGraph(), { painter, includeFrame: false }));
    const [copy] = copies();
    expect(copy.node('a')!.classes).toBe('concept html-text');
    expect(copy.node('b')!.classes).toBe('concept mapping');
    expect(copy.options.style).toEqual(expect.arrayContaining([painter.extraStyle![0]]));
    const { ctx } = canvas.made[0];
    const image = ctx.ops.find((o) => o.op === 'image')!;
    const [a, b] = textsOf(ctx);
    expect(b.x - a.x).toBeCloseTo(1234 * info!.scale, 0);
    expect(b.y - a.y).toBeCloseTo(567 * info!.scale, 0);
    // Model (0,0) sits where the drawing has it.
    // (to the rounding of the copy's size: 2 px in 7680)
    expect(Math.abs(a.x - (image.x - info!.area.x1 * info!.scale))).toBeLessThan(2);
    expect(Math.abs(a.y - (image.y - info!.area.y1 * info!.scale))).toBeLessThan(2);
    expect(ctx.ops.some((o) => o.op === 'clip')).toBe(true);
  });

  it('grows the whole diagram to hold what the painter draws beside the elements', async () => {
    const painter: GraphPngPainter = { paint: () => {}, extraBounds: () => ({ x1: -500, y1: -400, x2: 0, y2: 0 }) };
    await renderGraphPng(request(liveGraph(), { painter }));
    expect(copies()[0].extent().x1).toBeLessThanOrEqual(-500);
    expect(copies()[0].extent().y1).toBeLessThanOrEqual(-400);
  });

  describe('failures', () => {
    const bigger = (w: number, h: number) => Math.max(w, h) > 3840;

    it.each([
      ['the library cannot draw', () => (pngControl.draw = (cy, o) => (bigger(o.maxWidth!, o.maxHeight!) ? Promise.reject(new Error('out of memory')) : drawPng(cy, o)))],
      ['the drawing is empty', () => (pngControl.draw = (cy, o) => (bigger(o.maxWidth!, o.maxHeight!) ? Promise.resolve(new Blob([])) : drawPng(cy, o)))],
      ['there is no 2D context', () => (canvas.control.noContext = bigger)],
      ['toBlob answers null', () => (canvas.control.blob = (w, h) => (bigger(w, h) ? null : new Blob(['ok'])))],
      ['toBlob answers an empty file', () => (canvas.control.blob = (w, h) => new Blob(bigger(w, h) ? [] : ['ok']))],
    ])('8K when %s: made once in 4K', async (_why, arrange) => {
      arrange();
      const cy = liveGraph();
      const before = stateOf(cy);
      const result = await renderGraphPng(request(cy));
      expect(result.size).toBe('4k');
      expect(Math.max(result.width, result.height)).toBe(3840);
      expect(result.blob.size).toBeGreaterThan(0);
      expectCleanedUp(2);
      expect(stateOf(cy)).toEqual(before);
    });

    it.each([
      ['the library cannot draw', () => (pngControl.draw = () => Promise.reject(new Error('no')))],
      ['there is no 2D context', () => (canvas.control.noContext = () => true)],
      ['toBlob answers null', () => (canvas.control.blob = () => null)],
      ['the file is empty', () => (canvas.control.blob = () => new Blob([]))],
      ['the canvas silently drew nothing', () => (canvas.control.alpha = 0)],
      ['the drawing comes back at another size', () => (pngControl.draw = (cy, o) => drawPng(cy, { ...o, maxWidth: 100, maxHeight: 100 }))],
    ])('rejects when %s at both sizes, leaving nothing behind', async (_why, arrange) => {
      arrange();
      const cy = liveGraph();
      const before = stateOf(cy);
      await expect(renderGraphPng(request(cy))).rejects.toThrow();
      expectCleanedUp(2);
      expect(stateOf(cy)).toEqual(before);
    });

    it('does not retry a 4K picture', async () => {
      pngControl.draw = () => Promise.reject(new Error('no'));
      await expect(renderGraphPng(request(liveGraph(), { size: '4k' }))).rejects.toThrow('no');
      expectCleanedUp(1);
    });

    it('cleans up when the painter throws', async () => {
      const painter: GraphPngPainter = {
        paint: () => {
          throw new Error('paint');
        },
      };
      await expect(renderGraphPng(request(liveGraph(), { painter }))).rejects.toThrow('paint');
      expectCleanedUp(2);
    });

    it('rejects an empty graph', async () => {
      await expect(renderGraphPng(request(new FakeCy({})))).rejects.toThrow('nothing to draw');
      expectCleanedUp(2);
    });
  });

  it('measureWholeGraph gives the box of every element and destroys its copy', () => {
    const snapshot = snapshotGraph(liveGraph() as unknown as Core);
    expect(measureWholeGraph(snapshot, [])).toEqual({ x1: -100, y1: -50, x2: 1334, y2: 617 });
    expectCleanedUp(1);
  });
});

describe('loadGraphFonts', () => {
  it('waits for every font with the characters drawn, and survives one that fails', async () => {
    const load = vi.fn((font: string) => (font.startsWith('700') ? Promise.reject(new Error('offline')) : Promise.resolve([])));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    try {
      const painter: GraphPngPainter = { paint: () => {}, fonts: ['400 11px "JetBrains Mono"'], text: 'Ω' };
      await loadGraphFonts(request(liveGraph(), { painter }));
      const fonts = load.mock.calls.map((c) => c[0]);
      for (const weight of [400, 500, 600, 700]) expect(fonts.some((f) => f.startsWith(`${weight} 16px`))).toBe(true);
      expect(fonts).toContain('400 11px "JetBrains Mono"');
      expect((load.mock.calls[0] as unknown as [string, string])[1]).toContain('Ω');
    } finally {
      delete (document as unknown as { fonts?: unknown }).fonts;
    }
  });
});

describe('saveFile', () => {
  it('saves a Blob as it is, and frees its URL only later', () => {
    vi.useFakeTimers();
    const blob = new Blob(['png'], { type: 'image/png' });
    saveFile({ blob, fileName: 'a.png' });
    expect(canvas.saved).toEqual([{ fileName: 'a.png', blob }]);
    expect(window.URL.createObjectURL).toHaveBeenCalledWith(blob);
    expect(window.URL.revokeObjectURL).not.toHaveBeenCalled();
    expect(document.querySelector('a[download]')).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:stub/0');
  });

  it('still saves text with its content type, freeing the URL at once', () => {
    saveFile({ text: 'a: 1', fileName: 'a.yaml', contentType: 'application/yaml' });
    expect(canvas.saved[0].fileName).toBe('a.yaml');
    expect(canvas.saved[0].blob!.type).toBe('application/yaml');
    expect(window.URL.revokeObjectURL).toHaveBeenCalledWith('blob:stub/0');
  });
});
