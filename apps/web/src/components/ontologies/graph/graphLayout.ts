/**
 * Layered layout for the graph canvas.
 *
 * Each connected component is laid out on its own with dagre (top to bottom),
 * then the components are shelf-packed into rows whose width follows the
 * canvas shape. Unconnected nodes therefore fill the canvas in rows instead of
 * forming one very wide line. The packing maths (`packComponents`) is pure so
 * it can be tested without a canvas; `runSchemaLayout` applies it to a
 * Cytoscape instance. View-agnostic: any view (datasets, business concepts)
 * can reuse it.
 */
import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import dagre from 'cytoscape-dagre';

cytoscape.use(dagre);

/** Space between packed components, in model pixels. */
export const COMPONENT_GAP = 48;

/** Used when the canvas has no height yet. */
export const DEFAULT_ASPECT = 16 / 9;

export const DAGRE_OPTIONS = {
  name: 'dagre',
  rankDir: 'TB',
  nodeSep: 36,
  rankSep: 90,
  edgeSep: 14,
  animate: false,
  fit: false,
} as const;

export interface PackBox {
  width: number;
  height: number;
}

/** Top-left corner of a packed box. */
export interface PackPlacement {
  x: number;
  y: number;
}

/** Canvas width / height, or the default when either is missing. */
export function canvasAspect(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return DEFAULT_ASPECT;
  return width / height;
}

/**
 * The row width the packing aims for:
 * max(sqrt(totalArea × aspect), widest box), where totalArea sums
 * (w + gap) × (h + gap).
 */
export function targetRowWidth(boxes: PackBox[], aspect: number, gap = COMPONENT_GAP): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : DEFAULT_ASPECT;
  const totalArea = boxes.reduce((sum, b) => sum + (b.width + gap) * (b.height + gap), 0);
  const widest = boxes.reduce((max, b) => Math.max(max, b.width), 0);
  return Math.max(Math.sqrt(totalArea * safeAspect), widest);
}

/**
 * Shelf-pack boxes: sort by height then width (both descending; ties keep the
 * input order, so the result is the same on every load), place left to right
 * and wrap to a new row when the target width would be exceeded.
 * Returns one placement per box, in the input order.
 */
export function packComponents(boxes: PackBox[], aspect: number, gap = COMPONENT_GAP): PackPlacement[] {
  const placements: PackPlacement[] = boxes.map(() => ({ x: 0, y: 0 }));
  if (boxes.length === 0) return placements;

  const rowWidth = targetRowWidth(boxes, aspect, gap);
  const order = boxes
    .map((box, index) => ({ box, index }))
    .sort((a, b) => b.box.height - a.box.height || b.box.width - a.box.width || a.index - b.index);

  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const { box, index } of order) {
    if (x > 0 && x + box.width > rowWidth) {
      y += rowHeight + gap;
      x = 0;
      rowHeight = 0;
    }
    placements[index] = { x, y };
    x += box.width + gap;
    rowHeight = Math.max(rowHeight, box.height);
  }
  return placements;
}

/**
 * Lay out every connected component with dagre, then pack the components
 * into rows that follow `aspect` (canvas width / height). Does not fit the
 * viewport: the canvas decides when to fit.
 */
export function runSchemaLayout(cy: Core, aspect: number): void {
  const components = cy.elements().components();
  if (components.length === 0) return;

  const bounds = components.map((component) => {
    const nodes = component.nodes();
    if (nodes.length > 1) {
      component.layout({ ...DAGRE_OPTIONS } as cytoscape.LayoutOptions).run();
    } else {
      nodes.positions({ x: 0, y: 0 });
    }
    return component.boundingBox({});
  });

  const placements = packComponents(
    bounds.map((bb) => ({ width: bb.w, height: bb.h })),
    aspect,
  );

  cy.batch(() => {
    components.forEach((component, i) => {
      component.nodes().shift({ x: placements[i].x - bounds[i].x1, y: placements[i].y - bounds[i].y1 });
    });
  });
}

/** Space between the cards placed by `arrangeAround`. */
export const AROUND_GAP = { x: 40, y: 64 } as const;
/** The places around the centre replace the layers only when the cards then fit this much larger. */
const AROUND_MIN_GAIN = 1.25;
/** Fewer hidden joins are worth cards down to this share of their size in layers. */
const AROUND_MIN_SHARE = 0.4;
/** Space between two joined cards side by side: the label of the join is on the line between them. */
const LABEL_ROOM = 96;
/** How much wider and higher a part may be than its cards side by side. */
const AROUND_ROOM = 3.1;
/** Distances from the centre that are tried, as shares of the distance at which all cards stand in one frame. Past it only while a join is hidden. */
const AROUND_REACHES = [1, 0.8, 0.6, 0.4, 0.2, 0, 1.5, 2];
/** Above this many cards fewer distances are tried, so that the page does not wait. */
const AROUND_MANY = 60;
const AROUND_REACHES_MANY = [1, 0.6, 1.5];
/** Places looked at when every place hides a join. */
const FALLBACK_PLACES = 400;
/** So many neighbours of the centre may stand this near to it (in rows), within the distance the others keep: at a readable size the centre is then not alone in the view. */
const NEAR = { cards: 8, rows: 2 } as const;
/** A join passes a card at least this far away, in model pixels. */
const JOIN_CLEARANCE = 6;

/** How far a bundle of joins between one pair bends to each side, per join after the first (the library steps the control points by 40). */
const BUNDLE_STEP = 10;

/** A join between two boxes, by index. Several joins of one pair are drawn as a bundle this wide on each side. */
export interface PackJoin {
  from: number;
  to: number;
  spread?: number;
  /** Width kept free between the two boxes side by side, for a name longer than usual. */
  room?: number;
}

/**
 * Whether the line between two points crosses a box (by its centre) grown by
 * `pad` on every side. Called for every place, line and card: it creates no
 * objects, which makes a large part several times faster to arrange.
 */
export function lineCrossesBox(a: PackPlacement, b: PackPlacement, centre: PackPlacement, box: PackBox, pad = 0): boolean {
  // The part of the line, from 0 to 1, that is inside the box: first across, then down.
  let start = 0;
  let end = 1;
  let from = a.x - centre.x;
  let delta = b.x - a.x;
  let half = box.width / 2 + pad;
  if (Math.abs(delta) >= 1e-9) {
    const one = (-half - from) / delta;
    const other = (half - from) / delta;
    start = Math.max(start, Math.min(one, other));
    end = Math.min(end, Math.max(one, other));
    if (start >= end) return false;
  } else if (Math.abs(from) >= half) return false;
  from = a.y - centre.y;
  delta = b.y - a.y;
  half = box.height / 2 + pad;
  if (Math.abs(delta) >= 1e-9) {
    const one = (-half - from) / delta;
    const other = (half - from) / delta;
    start = Math.max(start, Math.min(one, other));
    end = Math.min(end, Math.max(one, other));
    return start < end;
  }
  return Math.abs(from) < half;
}

/** How many times a join passes behind a card that is not one of its ends. */
export function hiddenJoins(boxes: PackBox[], centres: PackPlacement[], joins: PackJoin[], clearance = 0): number {
  let count = 0;
  for (const { from, to, spread = 0 } of joins) {
    boxes.forEach((box, i) => {
      if (i !== from && i !== to && lineCrossesBox(centres[from], centres[to], centres[i], box, clearance + spread)) count += 1;
    });
  }
  return count;
}

/** How large a drawing appears in a canvas of this shape (only for comparing). */
function fitScale(box: { w: number; h: number }, aspect: number): number {
  return Math.min(aspect / Math.max(box.w, 1), 1 / Math.max(box.h, 1));
}

function boundsOf(boxes: PackBox[], centres: PackPlacement[]): { w: number; h: number } {
  const span = (at: (i: number) => number, half: (i: number) => number) =>
    Math.max(...boxes.map((_b, i) => at(i) + half(i))) - Math.min(...boxes.map((_b, i) => at(i) - half(i)));
  return { w: span((i) => centres[i].x, (i) => boxes[i].width / 2), h: span((i) => centres[i].y, (i) => boxes[i].height / 2) };
}

/** A place a card can take. */
interface Place extends PackPlacement {
  /** From the centre, in rows of a canvas-shaped drawing. */
  far: number;
  /** A card or a join is in the way of even the smallest card: only used when nothing else is left. */
  blocked: boolean;
}

/** The average card but the first, with the gap. */
function cellOf(boxes: PackBox[], gap: { x: number; y: number }): { cellW: number; cellH: number } {
  const n = Math.max(boxes.length - 1, 1);
  const sum = (size: (b: PackBox) => number) => boxes.slice(1).reduce((total, b) => total + size(b), 0);
  return { cellW: sum((b) => b.width) / n + gap.x, cellH: sum((b) => b.height) / n + gap.y };
}

/** Rows on each side of the centre that cards may take: `AROUND_ROOM` times what they need side by side. */
function roomOf(boxes: PackBox[], aspect: number, gap: { x: number; y: number }): number {
  const { cellW, cellH } = cellOf(boxes, gap);
  return Math.ceil((AROUND_ROOM * Math.sqrt((boxes.length * cellW) / (cellH * aspect)) + boxes[0].height / cellH) / 2) + 1;
}

/** One way to arrange: the distance kept from the centre, in rows, and whether its own column stays free. */
interface AroundTry {
  reach: number;
  freeColumn: boolean;
}

/**
 * One arrangement, or null when it hides more than `most` joins or the area is
 * full: the first box in the middle, then each box at the nearest free place
 * whose joins pass no card, and which covers no join; without such a place,
 * where it hides the fewest joins.
 */
function placeAround(
  boxes: PackBox[],
  aspect: number,
  joins: PackJoin[],
  gap: { x: number; y: number },
  { reach, freeColumn }: AroundTry,
  most: number,
  near: number,
): { centres: PackPlacement[]; hidden: number } | null {
  const others = boxes.slice(1);
  const smallest = { width: Math.min(...others.map((b) => b.width)), height: Math.min(...others.map((b) => b.height)) };
  const { cellW, cellH } = cellOf(boxes, gap);
  // Rows of places, half a card apart. The area is limited, so that the cards of a large part do not become dots.
  const rows = roomOf(boxes, aspect, gap);
  const cols = Math.floor((2 * rows * cellH * aspect) / cellW);
  const places: Place[] = [];
  for (let row = -rows; row <= rows; row += 1) {
    for (let col = -cols; col <= cols; col += 1) {
      const x = (col * cellW) / 2;
      const y = row * cellH;
      // Frames of the shape of the canvas; within one, the nearest first.
      const far = Math.max(Math.abs(x) / aspect, Math.abs(y)) + Math.hypot(x / aspect, y) / 1000;
      if (far >= (near > 0 ? Math.min(reach, NEAR.rows) : reach) * cellH - 0.01 && !(freeColumn && col === 0)) places.push({ x, y, far, blocked: false });
    }
  }
  places.sort((a, b) => a.far - b.far || a.y - b.y || a.x - b.x);
  /** The places for the box at hand: only the first `near` boxes may stand nearer than `reach`. */
  let open = places;

  const centres: PackPlacement[] = [];
  const drawn: PackJoin[] = [];
  let hidden = 0;
  const tooClose = (place: PackPlacement, box: PackBox, k: number, gapX: number) =>
    Math.abs(centres[k].x - place.x) < (boxes[k].width + box.width) / 2 + gapX - 0.01 &&
    Math.abs(centres[k].y - place.y) < (boxes[k].height + box.height) / 2 + gap.y - 0.01;
  const covers = (place: PackPlacement, box: PackBox, { from, to, spread = 0 }: PackJoin) =>
    lineCrossesBox(centres[from], centres[to], place, box, JOIN_CLEARANCE + spread);
  /** Put box `i` there; the places it and its joins now cover are blocked for every card. */
  const put = (i: number, at: PackPlacement, own: PackJoin[]) => {
    centres.push({ x: at.x, y: at.y });
    drawn.push(...own);
    for (const place of open) {
      place.blocked = place.blocked || tooClose(place, smallest, i, gap.x) || own.some((join) => covers(place, smallest, join));
    }
  };
  /** The places by their distance from the centre and from a box, per box. */
  const orders = new Map<number, Place[]>();
  const orderFrom = (k: number) => {
    let order = orders.get(k);
    if (!order) {
      order =
        k === 0
          ? open
          : open
              .filter((place) => !place.blocked)
              .map((place) => ({ place, cost: place.far + Math.hypot((place.x - centres[k].x) / aspect, place.y - centres[k].y) }))
              .sort((a, b) => a.cost - b.cost)
              .map(({ place }) => place);
      orders.set(k, order);
    }
    return order;
  };

  /** Places that a card already hides from a box, per box: they stay hidden. */
  const shadows = new Map<number, Set<Place>>();
  const inShadow = (place: Place, k: number) => {
    const shadow = shadows.get(k) ?? new Set<Place>();
    shadows.set(k, shadow);
    if (!shadow.has(place) && centres.some((c, other) => other !== k && lineCrossesBox(centres[k], place, c, boxes[other], JOIN_CLEARANCE))) shadow.add(place);
    return shadow.has(place);
  };

  put(0, { x: 0, y: 0 }, []);
  for (let i = 1; i < boxes.length; i += 1) {
    if (i === near + 1) {
      open = places.filter((place) => place.far >= reach * cellH - 0.01);
      orders.clear();
    }
    const box = boxes[i];
    const own = joins.filter((j) => j.from !== j.to && Math.max(j.from, j.to) === i);
    const ends = own.map((j) => Math.min(j.from, j.to));
    const order = orderFrom(ends.length > 0 ? Math.min(...ends) : 0);
    const rooms = new Map(own.map((j) => [Math.min(j.from, j.to), Math.max(gap.x, LABEL_ROOM, j.room ?? 0)]));
    const free = (place: Place) => centres.every((_c, k) => !tooClose(place, box, k, rooms.get(k) ?? gap.x));
    /** Joins hidden with the box there; counting stops at `limit`. */
    const hides = (place: Place, limit: number) => {
      let count = 0;
      for (const { from, to, spread = 0 } of own) {
        const end = Math.min(from, to);
        for (let k = 0; k < i && count < limit; k += 1) {
          if (k !== end && lineCrossesBox(centres[end], place, centres[k], boxes[k], JOIN_CLEARANCE + spread)) count += 1;
        }
      }
      for (let d = 0; d < drawn.length && count < limit; d += 1) if (covers(place, box, drawn[d])) count += 1;
      return count;
    };
    let best = order.find((place) => !place.blocked && !ends.some((k) => inShadow(place, k)) && hides(place, 1) === 0 && free(place));
    if (!best) {
      let fewest = Infinity;
      let looked = 0;
      for (const place of open) {
        if (!free(place)) continue;
        looked += 1;
        // No free place hides none, or `find` had taken it: one is the fewest there is.
        if (looked > FALLBACK_PLACES || fewest === 1) break;
        const count = hides(place, fewest);
        if (count < fewest) {
          best = place;
          fewest = count;
        }
      }
      hidden += fewest;
      if (!best || hidden > most) return null;
    }
    put(i, best, own);
  }
  return { centres, hidden };
}

/**
 * Places around the first box, following `aspect`, so that no join passes
 * behind a card that is not one of its ends (as few as possible when the
 * joins do not allow it). For a hub with many neighbours, which layers would
 * put in one very wide line. The more neighbours, the further the nearest of
 * them must stand from the centre, so that the lines have room between them:
 * several distances are tried, and the largest drawing that hides the fewest
 * joins wins. The first `near` boxes may stand nearer than that distance.
 * Returns the centre of each box, in the input order; the same on every load.
 */
export function arrangeAround(boxes: PackBox[], aspect: number, joins: PackJoin[] = [], gap: { x: number; y: number } = AROUND_GAP, near = 0): PackPlacement[] {
  if (boxes.length <= 1) return boxes.map(() => ({ x: 0, y: 0 }));
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : DEFAULT_ASPECT;
  // Far enough for one frame that holds every card: no card is then behind another. Nearer ones make a larger drawing.
  const { cellW, cellH } = cellOf(boxes, gap);
  const furthest = Math.min(Math.ceil(boxes.length / (4 + (4 * cellH * safeAspect) / cellW)), roomOf(boxes, safeAspect, gap) - 1);
  const reaches = [...new Set((boxes.length > AROUND_MANY ? AROUND_REACHES_MANY : AROUND_REACHES).map((share) => Math.round(share * furthest)))];
  let best: { centres: PackPlacement[]; hidden: number; scale: number } | null = null;
  for (const reach of reaches) {
    if (reach > furthest && best?.hidden === 0) break;
    for (const freeColumn of [false, true]) {
      const tried = placeAround(boxes, safeAspect, joins, gap, { reach, freeColumn }, best?.hidden ?? Infinity, near);
      if (!tried) continue;
      const scale = fitScale(boundsOf(boxes, tried.centres), safeAspect);
      if (!best || tried.hidden < best.hidden || scale > best.scale) best = { ...tried, scale };
    }
  }
  return best?.centres ?? [];
}

/** From this many cards on, with this many joins per card, layers hide many joins (all but a regular grid did) and take longest: they are not tried. */
const LAYERS_MANY = { cards: 50, joinsPerCard: 1.2 } as const;

export interface ScopedLayoutOptions {
  /** Leave the layers only to hide fewer joins, however wide they are (#1255). */
  fewestHidden?: boolean;
  /** Width a join needs between two cards side by side, from its data (its name). */
  room?: (data: Record<string, unknown>) => number;
}

/**
 * The layout of the part around one node (#698): layers as in
 * `runSchemaLayout`, or places around the centre when the layers would be so
 * wide that the cards could not be read, or would hide more joins behind
 * cards. The nearest nodes come first.
 */
export function runScopedLayout(cy: Core, aspect: number, centreId: string, { fewestHidden, room }: ScopedLayoutOptions = {}): void {
  const centre = cy.getElementById(centreId);
  if (centre.empty()) {
    runSchemaLayout(cy, aspect);
    return;
  }

  // Each ring in the order of the nodes, not of the joins: loading a dataset re-orders the joins, and the cards must stay.
  const rank = new Map(cy.nodes().map((node, i) => [node.id(), i]));
  let ordered = centre.union(cy.collection());
  let ring = ordered;
  const nodes = centre.nodes().toArray();
  while (ring.nonempty()) {
    ring = ring.neighborhood().nodes().difference(ordered);
    ordered = ordered.union(ring);
    nodes.push(...ring.nodes().toArray().sort((a, b) => (rank.get(a.id()) ?? 0) - (rank.get(b.id()) ?? 0)));
  }
  nodes.push(...cy.nodes().difference(ordered).nodes().toArray());
  const boxes = nodes.map((node) => ({ width: node.outerWidth(), height: node.outerHeight() }));
  const index = new Map(nodes.map((node, i) => [node.id(), i]));
  const joins = new Map<string, PackJoin & { count: number }>();
  cy.edges().forEach((edge) => {
    const ends = [index.get(String(edge.data().source)) ?? 0, index.get(String(edge.data().target)) ?? 0].sort((a, b) => a - b);
    const [from, to] = ends;
    if (from === to) return;
    const same = joins.get(ends.join());
    const count = (same?.count ?? 0) + 1;
    joins.set(ends.join(), { from, to, count, spread: (count - 1) * BUNDLE_STEP, room: Math.max(same?.room ?? 0, room?.(edge.data()) ?? 0) });
  });
  const lines = [...joins.values()];
  const layered = !fewestHidden || nodes.length < LAYERS_MANY.cards || lines.length < nodes.length * LAYERS_MANY.joinsPerCard;
  if (layered) runSchemaLayout(cy, aspect);
  const layers = nodes.map((node) => ({ ...node.position() }));
  const hiddenInLayers = layered ? hiddenJoins(boxes, layers, lines) : Infinity;
  if (fewestHidden && hiddenInLayers === 0) return;
  const near = fewestHidden ? Math.min(NEAR.cards, lines.filter((line) => line.from === 0).length) : 0;
  const around = arrangeAround(boxes, aspect, lines, AROUND_GAP, near);
  const fewerHidden = hiddenJoins(boxes, around, lines) < hiddenInLayers;
  if (fewestHidden) {
    if (!fewerHidden) return;
  } else {
    const scale = (centres: PackPlacement[]) => fitScale(boundsOf(boxes, centres), aspect);
    const gain = scale(around) / scale(layers);
    if (gain < AROUND_MIN_GAIN && !(fewerHidden && gain >= AROUND_MIN_SHARE)) return;
  }
  cy.batch(() => nodes.forEach((node, i) => node.position(around[i])));
}
