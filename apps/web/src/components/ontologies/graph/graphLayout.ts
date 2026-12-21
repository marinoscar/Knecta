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
