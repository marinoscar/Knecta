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

/** Space between the cards of a row, and between the rows, of `arrangeAround`. */
export const AROUND_GAP = { x: 40, y: 64 } as const;
/** The rows replace the layers only when the cards then fit this much larger. */
const AROUND_MIN_GAIN = 1.25;

/**
 * Centred rows around the first box, following `aspect`: the first box sits
 * in the middle and the next ones take the free places nearest to it. For a
 * hub with many neighbours, which layers would put in one very wide line.
 * Returns the centre of each box, in the input order.
 */
export function arrangeAround(boxes: PackBox[], aspect: number, gap: { x: number; y: number } = AROUND_GAP): PackPlacement[] {
  if (boxes.length === 0) return [];
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : DEFAULT_ASPECT;
  const cellW = boxes.reduce((sum, b) => sum + b.width, 0) / boxes.length + gap.x;
  const cellH = boxes.reduce((sum, b) => sum + b.height, 0) / boxes.length + gap.y;
  // An odd number of rows and columns, so that there is a middle place.
  const reach = (n: number) => Math.max(0, Math.ceil((n - 1) / 2));
  const cols = Math.sqrt((boxes.length * cellH * safeAspect) / cellW);
  const right = reach(cols);
  const down = reach(boxes.length / (2 * right + 1));
  const places: { row: number; col: number; far: number }[] = [];
  for (let row = -down; row <= down; row += 1) {
    for (let col = -right; col <= right; col += 1) {
      places.push({ row, col, far: Math.hypot((col * cellW) / safeAspect, row * cellH) });
    }
  }
  places.sort((a, b) => a.far - b.far || a.row - b.row || a.col - b.col);

  const rows = new Map<number, { index: number; col: number }[]>();
  boxes.forEach((_box, index) => {
    const { row, col } = places[index];
    rows.set(row, [...(rows.get(row) ?? []), { index, col }]);
  });
  const placements: PackPlacement[] = boxes.map(() => ({ x: 0, y: 0 }));
  let top = 0;
  for (const row of [...rows.keys()].sort((a, b) => a - b)) {
    const cards = (rows.get(row) ?? []).sort((a, b) => a.col - b.col);
    const height = Math.max(...cards.map(({ index }) => boxes[index].height));
    let x = -(cards.reduce((sum, { index }) => sum + boxes[index].width + gap.x, 0) - gap.x) / 2;
    for (const { index } of cards) {
      placements[index] = { x: x + boxes[index].width / 2, y: top + height / 2 };
      x += boxes[index].width + gap.x;
    }
    top += height + gap.y;
  }
  return placements;
}

/** How large a drawing appears in a canvas of this shape (only for comparing). */
function fitScale(box: { w: number; h: number }, aspect: number): number {
  return Math.min(aspect / Math.max(box.w, 1), 1 / Math.max(box.h, 1));
}

/**
 * The layout of the part around one node (#698): layers as in
 * `runSchemaLayout`, or rows around the centre when the layers would be so
 * wide that the cards could not be read. The nearest nodes come first.
 */
export function runScopedLayout(cy: Core, aspect: number, centreId: string): void {
  runSchemaLayout(cy, aspect);
  const centre = cy.getElementById(centreId);
  if (centre.empty()) return;

  const layers = cy.elements().boundingBox({});
  let ordered = centre.union(cy.collection());
  let ring = ordered;
  while (ring.nonempty()) {
    ring = ring.neighborhood().nodes().difference(ordered);
    ordered = ordered.union(ring);
  }
  const nodes = ordered.union(cy.nodes()).nodes().toArray();
  const before = nodes.map((node) => ({ ...node.position() }));
  const placements = arrangeAround(
    nodes.map((node) => ({ width: node.outerWidth(), height: node.outerHeight() })),
    aspect,
  );
  const place = (positions: PackPlacement[]) => cy.batch(() => nodes.forEach((node, i) => node.position(positions[i])));
  place(placements);
  if (fitScale(cy.elements().boundingBox({}), aspect) < AROUND_MIN_GAIN * fitScale(layers, aspect)) place(before);
}
