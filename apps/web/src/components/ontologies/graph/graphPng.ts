/**
 * Any graph view as a high definition PNG (#537), made in the browser.
 *
 * The live graph is never touched: its elements are copied into a temporary
 * Cytoscape instance off screen, without the classes that depend on the zoom,
 * the pointer or the selection, drawn there at the size asked for, and the
 * copy is destroyed in every outcome. Text the views draw as HTML (concept
 * cards, domain titles, names) is painted over the picture by the view's
 * painter as vector text, in model coordinates. The title goes above the
 * drawing and the legend below it, so neither covers a concept.
 *
 * The finished file is exactly 3840 or 7680 px on its long edge. When 8K
 * cannot be made (canvas memory, phones most of all) it is made once in 4K.
 */
import cytoscape from 'cytoscape';
import type { Core, ElementDefinition, StylesheetJson } from 'cytoscape';
import type { Theme } from '@mui/material';
import type { GraphLegendItem } from './GraphCanvas';
import { FADED_CLASS, HIGHLIGHTED_CLASS } from './graphHighlight';
import { canvasMeasure } from './graphLabel';
import type { MeasureText } from './graphLabel';
import { graphFontFamily } from './graphStyle';
import { fontOf, paintSwatch, paintText, swatchWidth } from './graphPaint';
import type { Ctx } from './graphPaint';
import { fileStem } from '../business/conceptDetailModel';

export type PngSize = '4k' | '8k';
/** The whole diagram, or the area on screen now. */
export type PngArea = 'whole' | 'view';
export type PngViewSlug = 'physical' | 'domains' | 'business' | 'mapping' | 'overview';

export const PNG_LONG_EDGE: Record<PngSize, number> = { '4k': 3840, '8k': 7680 };
/** Concept text smaller than this in the file is hard to read: the dialog says so. */
export const MIN_FILE_TEXT_PX = 9;
/** Long edge of the off-screen instance, in CSS px; the picture is drawn larger by scale. */
const COPY_EDGE = 1000;
/** Classes that follow the zoom, the pointer, the selection or a search: never in the file. */
const TRANSIENT_CLASSES = new Set(['far', 'html-text', FADED_CLASS, HIGHLIGHTED_CLASS, 'search-hit']);
/** Class that hides the canvas text of an element whose text the painter draws. */
const HTML_TEXT = 'html-text';

export interface ModelBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PaintInfo {
  /** The off-screen copy, with every position as in the live graph. */
  cy: Core;
  /** The model area in the picture. */
  area: ModelBox;
  /** File px per model unit. */
  scale: number;
  /** File px of the long edge (3840 or 7680). */
  longEdge: number;
}

/** What a view adds to the canvas of its graph. */
export interface GraphPngPainter {
  /** Elements whose text the painter draws: their canvas text is hidden. */
  ownsText?: (data: Record<string, unknown>) => boolean;
  /** Rules added after the view's stylesheet, in the copy only. */
  extraStyle?: StylesheetJson;
  /** Fonts the painter uses beyond the theme's (CSS shorthand). */
  fonts?: string[];
  /** Text that is not in the elements, so that its glyphs are loaded too. */
  text?: string;
  /** Model box of what is painted outside the elements (whole diagram). */
  extraBounds?: (info: PaintInfo) => ModelBox | null;
  /** Paint over the drawing; one unit is one model unit, clipped to the area. */
  paint: (ctx: Ctx, info: PaintInfo) => void;
}

/** The live graph at one moment. */
export interface GraphSnapshot {
  elements: ElementDefinition[];
  /** The model box on screen. */
  extent: ModelBox;
}

export interface GraphPngRequest {
  snapshot: GraphSnapshot;
  stylesheet: StylesheetJson;
  theme: Theme;
  area: PngArea;
  size: PngSize;
  /** Title above and legend below. */
  includeFrame: boolean;
  /** Title: the ontology. */
  title: string;
  /** Second line: the view and the date. */
  subtitle: string;
  legend: GraphLegendItem[];
  painter?: GraphPngPainter | null;
}

export interface GraphPngResult {
  blob: Blob;
  /** The size made: 4k when 8k was asked for and failed. */
  size: PngSize;
  width: number;
  height: number;
}

/** `<ontology>_<view>_<yyyy-mm-dd>_<4k|8k>.png`, with the local date. */
export function pngFileName(ontologyName: string, view: PngViewSlug, size: PngSize, date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${fileStem(ontologyName)}_${view}_${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}_${size}.png`;
}

// --- Size of the file --------------------------------------------------------

export interface Frame {
  width: number;
  height: number;
  /** The drawing in the file, padding included, in px. */
  diagram: { x: number; y: number; w: number; h: number };
  /** File px per model unit. */
  scale: number;
  /** Heights of the title band and of the legend band. */
  top: number;
  bottom: number;
}

/**
 * The size of the file and the place of the drawing in it, so that the long
 * edge of the finished file, title and legend included, is exactly
 * `longEdge`. `bands` gives the height of the title and the legend for a file
 * width (the legend wraps); `minWidth` keeps room for them on a tall drawing.
 */
export function solveFrame(options: {
  longEdge: number;
  /** Size of the area in model units. */
  area: { w: number; h: number };
  /** Space around the area in the drawing, in px. */
  padding?: number;
  bands?: (width: number) => { top: number; bottom: number };
  minWidth?: number;
}): Frame {
  const { longEdge, padding = 0, bands = () => ({ top: 0, bottom: 0 }), minWidth = 1 } = options;
  const w = Math.max(options.area.w, 1e-6);
  const h = Math.max(options.area.h, 1e-6);
  const inner = (px: number) => Math.max(px - 2 * padding, 1);
  const heightFor = (width: number) => {
    const { top, bottom } = bands(width);
    return Math.max(1, Math.round(top + bottom + 2 * padding + (inner(width) * h) / w));
  };
  let width = longEdge;
  let height = heightFor(longEdge);
  if (height > longEdge) {
    // Taller than wide: the widest file whose height still is within the long edge.
    height = longEdge;
    let low = Math.min(longEdge, Math.max(1, Math.ceil(minWidth), 2 * padding + 1));
    let high = longEdge;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (heightFor(middle) <= longEdge) low = middle;
      else high = middle - 1;
    }
    width = low;
  }
  const { top, bottom } = bands(width);
  const roomH = Math.max(height - top - bottom, 1);
  const scale = Math.min(inner(width) / w, inner(roomH) / h);
  const dw = Math.min(width, Math.max(1, Math.round(w * scale + 2 * padding)));
  const dh = Math.min(roomH, Math.max(1, Math.round(h * scale + 2 * padding)));
  return {
    width,
    height,
    diagram: { x: Math.round((width - dw) / 2), y: Math.round(top + (roomH - dh) / 2), w: dw, h: dh },
    scale,
    top,
    bottom,
  };
}

// --- Title and legend ----------------------------------------------------------

/** Sizes of the title and the legend, for a file 1920 px on its long edge. */
const BAND = {
  margin: 24,
  title: { size: 22, lineHeight: 30, weight: 600 },
  subtitle: { size: 14, lineHeight: 20, weight: 400 },
  titleTop: 16,
  titleBottom: 14,
  legend: { size: 13, row: 24, gap: 22, swatchGap: 8, top: 12, bottom: 12 },
} as const;
/** The narrowest file that has a title and a legend, as a share of its long edge. */
const MIN_FRAMED_WIDTH = 0.25;
/** Space kept around the whole diagram. */
const AREA_PADDING = 28;

export interface LegendRow {
  items: Array<{ item: GraphLegendItem; x: number; labelWidth: number }>;
}

/** Legend entries in rows no wider than `width`; an entry wider than a row is cut to it. */
export function layoutLegend(items: readonly GraphLegendItem[], width: number, measure: MeasureText): LegendRow[] {
  const { gap, swatchGap } = BAND.legend;
  const rows: LegendRow[] = [];
  let x = 0;
  for (const item of items) {
    const lead = swatchWidth(item.swatch) + swatchGap;
    const labelWidth = Math.min(Math.ceil(measure(item.label)) + 1, Math.max(width - lead, 1));
    const own = lead + labelWidth;
    if (rows.length === 0 || (x > 0 && x + own > width)) {
      rows.push({ items: [] });
      x = 0;
    }
    rows[rows.length - 1].items.push({ item, x, labelWidth });
    x += own + gap;
  }
  return rows;
}

function framing(request: Pick<GraphPngRequest, 'includeFrame' | 'legend' | 'theme' | 'area'>, longEdge: number) {
  const unit = longEdge / 1920;
  const family = graphFontFamily(request.theme);
  const { legend } = BAND;
  const measure = canvasMeasure(fontOf({ size: legend.size, family }), legend.size);
  const legendRows = (width: number) => layoutLegend(request.legend, width / unit - 2 * BAND.margin, measure);
  const bands = (width: number) => {
    if (!request.includeFrame) return { top: 0, bottom: 0 };
    const rows = legendRows(width).length;
    return {
      top: Math.ceil((BAND.titleTop + BAND.title.lineHeight + BAND.subtitle.lineHeight + BAND.titleBottom) * unit),
      bottom: rows === 0 ? 0 : Math.ceil((legend.top + rows * legend.row + legend.bottom) * unit),
    };
  };
  return {
    unit,
    family,
    legendRows,
    solve: (box: ModelBox) =>
      solveFrame({
        longEdge,
        area: { w: box.x2 - box.x1, h: box.y2 - box.y1 },
        padding: request.area === 'whole' ? AREA_PADDING * unit : 0,
        bands,
        minWidth: request.includeFrame ? longEdge * MIN_FRAMED_WIDTH : 1,
      }),
  };
}

/** File px per model unit for an area, before the file is made (the small-text notice). */
export function estimateScale(request: Pick<GraphPngRequest, 'includeFrame' | 'legend' | 'theme' | 'area' | 'size'>, box: ModelBox): number {
  return framing(request, PNG_LONG_EDGE[request.size]).solve(box).scale;
}

function paintFrame(ctx: Ctx, request: GraphPngRequest, frame: Frame, longEdge: number): void {
  const { unit, family, legendRows } = framing(request, longEdge);
  const p = request.theme.palette;
  const width = frame.width / unit;
  const line = (y: number) => {
    ctx.fillStyle = p.divider;
    ctx.fillRect(0, y, width, 1);
  };
  ctx.save();
  ctx.setTransform(unit, 0, 0, unit, 0, 0);
  const text = { x: BAND.margin, maxWidth: width - 2 * BAND.margin, family };
  paintText(ctx, request.title, { ...text, ...BAND.title, top: BAND.titleTop, color: p.text.primary });
  paintText(ctx, request.subtitle, { ...text, ...BAND.subtitle, top: BAND.titleTop + BAND.title.lineHeight, color: p.text.secondary });
  line(frame.top / unit - 1);
  if (frame.bottom > 0) {
    const { legend } = BAND;
    const start = (frame.height - frame.bottom) / unit;
    line(start);
    legendRows(frame.width).forEach((row, i) => {
      const top = start + legend.top + i * legend.row;
      for (const { item, x, labelWidth } of row.items) {
        const left = BAND.margin + x;
        paintSwatch(ctx, item.swatch, left, top + legend.row / 2);
        paintText(ctx, item.label, {
          x: left + swatchWidth(item.swatch) + legend.swatchGap,
          top,
          lineHeight: legend.row,
          size: legend.size,
          family,
          color: p.text.primary,
          maxWidth: labelWidth,
        });
      }
    });
  }
  ctx.restore();
}

// --- The off-screen copy -------------------------------------------------------

/** The live graph as elements to draw again: same data and positions, no transient class, nothing selected. */
export function snapshotGraph(cy: Core): GraphSnapshot {
  const elements = cy.elements().map((el): ElementDefinition => {
    const classes = (el.classes() as unknown as string[]).filter((name) => !TRANSIENT_CLASSES.has(name));
    const data = { ...(el.data() as Record<string, unknown>) } as ElementDefinition['data'];
    if (el.isNode()) return { group: 'nodes', data, classes: classes.join(' '), position: { ...el.position() } };
    return { group: 'edges', data, classes: classes.join(' ') };
  });
  const { x1, y1, x2, y2 } = cy.extent();
  return { elements, extent: { x1, y1, x2, y2 } };
}

interface GraphCopy {
  cy: Core;
  /** Give the copy the shape of an area and point it at that area; returns its size in CSS px. */
  show: (box: ModelBox, width: number, height: number) => { w: number; h: number; zoom: number };
  dispose: () => void;
}

function createCopy(snapshot: GraphSnapshot, stylesheet: StylesheetJson, painter?: GraphPngPainter | null): GraphCopy {
  const container = document.createElement('div');
  container.setAttribute('aria-hidden', 'true');
  container.dataset.testid = 'graph-png-copy';
  Object.assign(container.style, {
    position: 'fixed',
    left: '-20000px',
    top: '0',
    width: `${COPY_EDGE}px`,
    height: `${COPY_EDGE}px`,
    pointerEvents: 'none',
  });
  document.body.appendChild(container);
  let cy: Core | null = null;
  const dispose = () => {
    try {
      cy?.destroy();
    } finally {
      container.remove();
    }
  };
  try {
    const elements = painter?.ownsText
      ? snapshot.elements.map((el) =>
          el.group === 'nodes' && painter.ownsText?.(el.data as Record<string, unknown>) ? { ...el, classes: `${el.classes ?? ''} ${HTML_TEXT}`.trim() } : el,
        )
      : snapshot.elements;
    const instance = cytoscape({
      container,
      elements,
      style: [
        ...(stylesheet as object[]),
        ...((painter?.extraStyle as object[] | undefined) ?? []),
        // Every label is drawn, however small: the size of the file decides what is readable.
        { selector: '*', style: { 'min-zoomed-font-size': 0 } },
      ] as StylesheetJson,
      layout: { name: 'preset', fit: false } as never,
      minZoom: 1e-6,
      maxZoom: 1e6,
      pixelRatio: 1,
      userZoomingEnabled: false,
      userPanningEnabled: false,
      boxSelectionEnabled: false,
      autoungrabify: true,
      autounselectify: true,
    });
    cy = instance;
    return {
      cy: instance,
      dispose,
      show: (box, width, height) => {
        const ratio = COPY_EDGE / Math.max(width, height);
        const w = Math.max(1, Math.round(width * ratio));
        const h = Math.max(1, Math.round(height * ratio));
        container.style.width = `${w}px`;
        container.style.height = `${h}px`;
        instance.resize();
        const zoom = Math.min(w / (box.x2 - box.x1), h / (box.y2 - box.y1));
        instance.viewport({ zoom, pan: { x: w / 2 - ((box.x1 + box.x2) / 2) * zoom, y: h / 2 - ((box.y1 + box.y2) / 2) * zoom } });
        return { w, h, zoom };
      },
    };
  } catch (err) {
    dispose();
    throw err;
  }
}

function boundsOf(cy: Core): ModelBox {
  const { x1, y1, x2, y2 } = cy.elements().boundingBox();
  if (![x1, y1, x2, y2].every(Number.isFinite) || cy.elements().length === 0) throw new Error('There is nothing to draw');
  return { x1, y1, x2: Math.max(x2, x1 + 1), y2: Math.max(y2, y1 + 1) };
}

function union(a: ModelBox, b: ModelBox | null | undefined): ModelBox {
  if (!b) return a;
  return { x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) };
}

/** The model box of every element, labels included, at full detail (whatever the live zoom). */
export function measureWholeGraph(snapshot: GraphSnapshot, stylesheet: StylesheetJson): ModelBox {
  const copy = createCopy(snapshot, stylesheet);
  try {
    return boundsOf(copy.cy);
  } finally {
    copy.dispose();
  }
}

// --- Fonts and images -----------------------------------------------------------

/** Wait for every font the file uses, with the characters it draws; a font that does not load falls back as on screen. */
export async function loadGraphFonts(request: Pick<GraphPngRequest, 'snapshot' | 'theme' | 'painter' | 'title' | 'subtitle' | 'legend'>): Promise<void> {
  const fonts = typeof document === 'undefined' ? undefined : (document as Document & { fonts?: FontFaceSet }).fonts;
  if (typeof fonts?.load !== 'function') return;
  const chars = new Set<string>(request.title + request.subtitle + (request.painter?.text ?? ''));
  const add = (value: unknown) => {
    if (typeof value === 'string') for (const ch of value) chars.add(ch);
    else if (Array.isArray(value)) value.forEach(add);
  };
  request.legend.forEach((item) => add(item.label));
  for (const el of request.snapshot.elements) {
    const data = el.data as Record<string, unknown>;
    ['label', 'name', 'title', 'description', 'sources'].forEach((key) => add(data[key]));
  }
  const text = [...chars].join('') || ' ';
  const family = graphFontFamily(request.theme);
  const wanted = [
    ...[400, 500, 600, 700].map((weight) => `${weight} 16px ${family}`),
    ...[400, 500].map((weight) => `italic ${weight} 16px ${family}`),
    ...(request.painter?.fonts ?? []),
  ];
  await Promise.all(wanted.map((font) => Promise.resolve(fonts.load(font, text)).catch(() => undefined)));
}

interface DecodedImage {
  image: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decode(blob: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The drawing could not be read'));
      image.src = url;
    });
    return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => undefined };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob && blob.size > 0 ? resolve(blob) : reject(new Error('The picture is empty'))), 'image/png');
  });
}

// --- The file ---------------------------------------------------------------------

async function renderAt(request: GraphPngRequest, size: PngSize): Promise<GraphPngResult> {
  const longEdge = PNG_LONG_EDGE[size];
  const { snapshot, painter, theme } = request;
  const background = theme.palette.background.default;
  const { solve } = framing(request, longEdge);
  const copy = createCopy(snapshot, request.stylesheet, painter);
  let canvas: HTMLCanvasElement | null = null;
  try {
    let area = request.area === 'view' ? snapshot.extent : boundsOf(copy.cy);
    if (request.area === 'whole' && painter?.extraBounds) {
      // What is painted beside the elements has a size of its own in the file: settle it in two passes.
      const base = area;
      for (let pass = 0; pass < 2; pass += 1) {
        area = union(base, painter.extraBounds({ cy: copy.cy, area, scale: solve(area).scale, longEdge }));
      }
    }
    const frame = solve(area);
    const { diagram } = frame;
    // The drawing holds its padding: the model box it shows is a little larger than the area.
    const grow = { x: (diagram.w / frame.scale - (area.x2 - area.x1)) / 2, y: (diagram.h / frame.scale - (area.y2 - area.y1)) / 2 };
    const shown = { x1: area.x1 - grow.x, y1: area.y1 - grow.y, x2: area.x2 + grow.x, y2: area.y2 + grow.y };
    const css = copy.show(shown, diagram.w, diagram.h);

    const drawn = await copy.cy.png({ output: 'blob-promise', full: false, bg: background, maxWidth: diagram.w, maxHeight: diagram.h });
    if (!drawn || drawn.size === 0) throw new Error('The drawing is empty');

    canvas = document.createElement('canvas');
    canvas.width = frame.width;
    canvas.height = frame.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot make a picture of this size');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, frame.width, frame.height);

    // As the library scales it: the copy's size to the size asked for.
    const ratio = Math.min(diagram.w / css.w, diagram.h / css.h);
    const image = await decode(drawn);
    try {
      if (Math.abs(image.width - css.w * ratio) > 2 || Math.abs(image.height - css.h * ratio) > 2) throw new Error('The drawing has the wrong size');
      ctx.drawImage(image.image, diagram.x, diagram.y);
    } finally {
      image.release();
    }

    if (painter) {
      const scale = css.zoom * ratio;
      const pan = copy.cy.pan();
      ctx.save();
      ctx.beginPath();
      ctx.rect(diagram.x, diagram.y, diagram.w, diagram.h);
      ctx.clip();
      ctx.setTransform(scale, 0, 0, scale, diagram.x + pan.x * ratio, diagram.y + pan.y * ratio);
      painter.paint(ctx, { cy: copy.cy, area: shown, scale, longEdge });
      ctx.restore();
    }
    if (request.includeFrame) paintFrame(ctx, request, frame, longEdge);

    // A canvas past the browser's limit can draw nothing without an error: its background is then transparent.
    if (ctx.getImageData(0, 0, 1, 1).data[3] === 0) throw new Error('The picture is empty');
    return { blob: await toPng(canvas), size, width: frame.width, height: frame.height };
  } finally {
    copy.dispose();
    // Frees the memory now, not at the next collection.
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

/** Make the PNG; an 8K picture that cannot be made is made once in 4K. Rejects when neither works. */
export async function renderGraphPng(request: GraphPngRequest): Promise<GraphPngResult> {
  await loadGraphFonts(request);
  try {
    return await renderAt(request, request.size);
  } catch (err) {
    if (request.size !== '8k') throw err;
    return renderAt(request, '4k');
  }
}
