/**
 * Pure helpers of the Overview's HTML layers (#512): which concepts are in
 * view, which names fit without overlapping, the rows of an attribute card
 * and the zoom that brings few enough concepts into view. No DOM, no React.
 */
import type { ConceptAttribute } from '../../../services/businessOntology';
import type { OverviewArrange, OverviewShow } from './overviewLayout';

/** Lines drawn at most (pairs beyond are left out; the concepts stay). */
export const OVERVIEW_MAX_LINES = 5000;
/** Names drawn by the fixed-size name layer at most. */
export const MAX_NAMES_IN_VIEW = 60;
/** Attribute cards show their attributes while at most this many concepts are in view. */
export const MAX_CARDS_IN_VIEW = 60;
/** Attributes listed on a card. */
export const CARD_ATTRIBUTE_ROWS = 4;
/** Font size of the names drawn on the canvas (pills, and cards without attributes). */
export const CANVAS_NAME_FONT = 13;
/** Canvas text smaller than this on screen is not drawn; the fixed-size names take over. */
export const MIN_READABLE_FONT = 8;
/** Below this zoom a pill's own text is too small: it becomes a block of its domain's colour. */
export const NAME_MIN_ZOOM = MIN_READABLE_FONT / CANVAS_NAME_FONT;
/** Below this zoom the text of an attribute card is too small to read. */
export const CARD_MIN_ZOOM = 0.65;
/** Concepts tried for a name per frame (most connected first), so a frame stays cheap at any size. */
export const MAX_NAME_CANDIDATES = 800;

/** A model or screen rectangle by its corners. */
export interface Extent {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Positions and boxes per concept (the layout's arrays, or the live positions after a drag). */
export interface ConceptBoxes {
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  w: ArrayLike<number>;
  h: ArrayLike<number>;
}

/** Indices of the concepts whose box touches the visible model box, in index order. */
export function conceptsInView(boxes: ConceptBoxes, extent: Extent): number[] {
  const out: number[] = [];
  for (let i = 0; i < boxes.x.length; i += 1) {
    const hw = boxes.w[i] / 2;
    const hh = boxes.h[i] / 2;
    if (boxes.x[i] + hw < extent.x1 || boxes.x[i] - hw > extent.x2 || boxes.y[i] + hh < extent.y1 || boxes.y[i] - hh > extent.y2) continue;
    out.push(i);
  }
  return out;
}

/** A label on screen: its top-left corner and size, in px. */
export interface ScreenBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function boxesOverlap(a: ScreenBox, b: ScreenBox, pad = 0): boolean {
  return a.left < b.left + b.width + pad && b.left < a.left + a.width + pad && a.top < b.top + b.height + pad && b.top < a.top + a.height + pad;
}

/** Side of a cell of the label index, in px. */
const LABEL_CELL = 64;

/** Boxes by the cells they touch, so that an overlap test looks at its neighbours only. */
class LabelIndex {
  private readonly cells = new Map<string, ScreenBox[]>();

  constructor(
    private readonly pad: number,
    boxes: readonly ScreenBox[],
  ) {
    boxes.forEach((box) => this.add(box));
  }

  private keys(box: ScreenBox, pad: number): string[] {
    const cell = (v: number) => Math.floor(v / LABEL_CELL);
    const keys: string[] = [];
    for (let cx = cell(box.left - pad); cx <= cell(box.left + box.width + pad); cx += 1) {
      for (let cy = cell(box.top - pad); cy <= cell(box.top + box.height + pad); cy += 1) keys.push(`${cx}:${cy}`);
    }
    return keys;
  }

  add(box: ScreenBox): void {
    for (const key of this.keys(box, 0)) {
      const own = this.cells.get(key);
      if (own) own.push(box);
      else this.cells.set(key, [box]);
    }
  }

  overlaps(box: ScreenBox): boolean {
    return this.keys(box, this.pad).some((key) => this.cells.get(key)?.some((other) => boxesOverlap(box, other, this.pad)));
  }
}

/**
 * Greedy collision culling: the candidates in their order (most important
 * first), each kept unless its box overlaps one already placed or an
 * `occupied` box, up to `max`.
 */
export function cullLabels<T extends ScreenBox>(candidates: readonly T[], occupied: readonly ScreenBox[] = [], max = MAX_NAMES_IN_VIEW, pad = 2): T[] {
  return cullLabelOptions(
    candidates.map((candidate) => [candidate]),
    occupied,
    max,
    pad,
  );
}

/**
 * Greedy culling with alternatives: each candidate is a list of boxes in
 * order of preference (for example above the dot, then below it); the first
 * one that overlaps nothing placed or `occupied` is kept, up to `max`.
 */
export function cullLabelOptions<T extends ScreenBox>(candidates: readonly (readonly T[])[], occupied: readonly ScreenBox[] = [], max = MAX_NAMES_IN_VIEW, pad = 2): T[] {
  const index = new LabelIndex(pad, occupied);
  const placed: T[] = [];
  for (const options of candidates) {
    if (placed.length >= max) break;
    const fit = options.find((box) => !index.overlaps(box));
    if (!fit) continue;
    placed.push(fit);
    index.add(fit);
  }
  return placed;
}

/**
 * Where a name of `width` px, centred on `centre`, starts so that it stays
 * inside its block (`block.left` to `block.left + block.width`, less `inset`
 * on each side). Without a block the name is centred on the concept. A name
 * wider than its block is centred on the block for the block's most connected
 * concept (`hub`) and left out (null) for every other.
 */
export function clampNameToBlock(centre: number, width: number, block: { left: number; width: number } | null, hub: boolean, inset = 2): number | null {
  const left = centre - width / 2;
  if (!block) return left;
  const room = block.width - 2 * inset;
  if (width > room) return hub ? block.left + (block.width - width) / 2 : null;
  return Math.min(Math.max(left, block.left + inset), block.left + block.width - inset - width);
}

/**
 * The px a title at `boxes[index]` may use: up to the next title that starts
 * to its right on the same row (tops within `rowTolerance`), less `gap`;
 * Infinity when it is the last of its row.
 */
export function titleRoom(boxes: readonly { left: number; top: number }[], index: number, rowTolerance = 4, gap = 12): number {
  const own = boxes[index];
  let next = Infinity;
  for (let j = 0; j < boxes.length; j += 1) {
    if (j === index) continue;
    const other = boxes[j];
    if (Math.abs(other.top - own.top) <= rowTolerance && other.left > own.left && other.left < next) next = other.left;
  }
  return next - own.left - gap;
}

/** A title in `room` px: with its count when both fit, else the name alone, cut only when it still does not fit. */
export function fitTitle(nameWidth: number, countWidth: number, room: number, gap = 8): { width: number; showCount: boolean } {
  const full = nameWidth + gap + countWidth;
  if (full <= room) return { width: full, showCount: true };
  return { width: Math.min(nameWidth, room), showCount: false };
}

/** The attributes a card lists: identifiers first, at most `max`; `more` is how many it leaves out. */
export function pickCardRows(attributes: readonly ConceptAttribute[], total: number, max = CARD_ATTRIBUTE_ROWS): { rows: ConceptAttribute[]; more: number } {
  const ordered = [...attributes.filter((a) => a.identifier), ...attributes.filter((a) => !a.identifier)];
  const rows = ordered.slice(0, max);
  return { rows, more: Math.max(0, Math.max(total, attributes.length) - rows.length) };
}

const attributesText = (n: number) => (n === 0 ? 'No attributes' : `${n} ${n === 1 ? 'attribute' : 'attributes'}`);

/** The last line of a card: what is left out, and whether the concept has links. */
export function cardFooter(total: number, more: number, linked: boolean): string {
  if (!linked) return `Not connected \u00b7 ${attributesText(total)}`;
  return more > 0 ? `+${more} more ${more === 1 ? 'attribute' : 'attributes'}` : attributesText(total);
}

/**
 * The smallest zoom, from `zoom` upward in steps, at which at most `maxCount`
 * concepts are in a `viewWidth` x `viewHeight` px view centred on `centre`
 * (never below `minZoom`, never above `maxZoom`).
 */
export function zoomForCount(
  boxes: ConceptBoxes,
  centre: { x: number; y: number },
  viewWidth: number,
  viewHeight: number,
  zoom: number,
  options: { maxCount?: number; minZoom?: number; maxZoom?: number; step?: number } = {},
): number {
  const { maxCount = MAX_CARDS_IN_VIEW, minZoom = CARD_MIN_ZOOM, maxZoom = 3, step = 1.1 } = options;
  let z = Math.min(maxZoom, Math.max(zoom, minZoom));
  for (let guard = 0; guard < 80 && z < maxZoom; guard += 1) {
    const halfW = viewWidth / z / 2;
    const halfH = viewHeight / z / 2;
    const count = conceptsInView(boxes, { x1: centre.x - halfW, y1: centre.y - halfH, x2: centre.x + halfW, y2: centre.y + halfH }).length;
    if (count <= maxCount) break;
    z = Math.min(maxZoom, z * step);
  }
  return z;
}

/** The concept nearest to a model point; -1 without concepts. */
export function nearestConcept(boxes: ConceptBoxes, point: { x: number; y: number }): number {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < boxes.x.length; i += 1) {
    const d = (boxes.x[i] - point.x) ** 2 + (boxes.y[i] - point.y) ** 2;
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  return best;
}

export const ARRANGE_LABELS: Record<OverviewArrange, string> = { domain: 'Domain', flow: 'Flow', grid: 'Grid' };
export const SHOW_LABELS: Record<OverviewShow, string> = { dots: 'Dots', names: 'Names', attributes: 'Attributes' };

const ARRANGE_WORDS: Record<OverviewArrange, string> = {
  domain: 'grouped by domain',
  flow: 'in columns along their links',
  grid: 'in a grid per domain, in name order',
};
const SHOW_WORDS: Record<OverviewShow, string> = { dots: 'a dot', names: 'its name', attributes: 'a card with its attributes' };

/** The accessible name of the drawing: the count, the arrangement and the detail. */
export function overviewAriaLabel(countText: string, domains: number, arrange: OverviewArrange, show: OverviewShow): string {
  return `Every concept of the ontology, each as ${SHOW_WORDS[show]}, ${ARRANGE_WORDS[arrange]}: ${countText}, in ${domains} ${domains === 1 ? 'domain' : 'domains'}`;
}
