/**
 * Camera actions shared by every graph view's toolbar: fit, zoom around the
 * canvas centre, centre on a node. Thin wrappers over the Cytoscape instance,
 * so each toolbar button calls one function.
 */
import type { Core } from 'cytoscape';
import { GRAPH_MAX_ZOOM, GRAPH_MIN_ZOOM, fitView } from './GraphCanvas';

/** Zoom step of the toolbar buttons. */
export const ZOOM_STEP = 1.25;
/** Zoom used when centring on a node chosen in search, when the view is further out. */
export const READABLE_ZOOM = 1;

/** Fit the drawing to the view. With `maxZoom`, never zoom in past it (a small drawing keeps its real size). */
export function fitGraph(cy: Core | null, options: { maxZoom?: number; padding?: number } = {}): void {
  if (cy) fitView(cy, options.maxZoom, undefined, options.padding);
}

export function clampZoom(level: number): number {
  return Math.min(GRAPH_MAX_ZOOM, Math.max(GRAPH_MIN_ZOOM, level));
}

/** Zoom by `factor` around the canvas centre, within the zoom limits. */
export function zoomBy(cy: Core | null, factor: number): void {
  if (!cy) return;
  cy.zoom({
    level: clampZoom(cy.zoom() * factor),
    renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
  });
}

/** Select a node and animate the view to centre on it at a readable zoom. */
export function centreOnNode(cy: Core | null, id: string): void {
  if (!cy) return;
  const node = cy.getElementById(id);
  if (!node || node.length === 0) return;
  cy.elements(':selected').unselect();
  node.select();
  cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), READABLE_ZOOM), duration: 250 } as never);
}
