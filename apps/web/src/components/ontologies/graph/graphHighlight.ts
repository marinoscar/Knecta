/**
 * Neighbour highlight (BO.17): selecting (or hovering) a node fades every
 * element outside its closed neighbourhood: the node, its edges and the
 * nodes at their other ends. For a relationship node of the business graph
 * (three or more roles) that is the node and every concept playing a role
 * in it, because each role is an edge of that node.
 *
 * Applied on the Cytoscape instance with classes (`faded`, `highlighted`),
 * never by rebuilding elements: no re-layout, no flicker. View-agnostic,
 * like the canvas: it reads only ids, sources and targets.
 */
import type { Core, StylesheetJson } from 'cytoscape';

/** Class of an element outside the highlighted neighbourhood. */
export const FADED_CLASS = 'faded';
/** Class of an edge inside the highlighted neighbourhood. */
export const HIGHLIGHTED_CLASS = 'highlighted';
/** Opacity of a faded element. */
export const FADED_OPACITY = 0.18;

export interface EdgeEnds {
  id: string;
  source: string;
  target: string;
}

/**
 * Ids of the closed neighbourhood of `nodeId`: the node, every edge touching
 * it and the node at each edge's other end. Empty when the node is unknown.
 */
export function closedNeighbourhood(nodeIds: Iterable<string>, edges: Iterable<EdgeEnds>, nodeId: string): Set<string> {
  const known = new Set(nodeIds);
  if (!known.has(nodeId)) return new Set();
  const ids = new Set<string>([nodeId]);
  for (const edge of edges) {
    if (edge.source !== nodeId && edge.target !== nodeId) continue;
    ids.add(edge.id);
    ids.add(edge.source);
    ids.add(edge.target);
  }
  return ids;
}

/**
 * Fade everything outside the closed neighbourhood of `nodeId`, and mark the
 * edges inside it; with null (or an unknown id) restore the full view.
 */
export function applyHighlight(cy: Core, nodeId: string | null): void {
  cy.batch(() => {
    cy.elements().removeClass(FADED_CLASS);
    cy.elements().removeClass(HIGHLIGHTED_CLASS);
    if (!nodeId) return;
    const nodeIds = cy.nodes().map((n) => n.id());
    const edges = cy.edges().map((e) => {
      const d = e.data() as Record<string, unknown>;
      return { id: String(d.id), source: String(d.source), target: String(d.target) };
    });
    const keep = closedNeighbourhood(nodeIds, edges, nodeId);
    if (keep.size === 0) return;
    cy.elements()
      .filter((el) => !keep.has(el.id()))
      .addClass(FADED_CLASS);
    cy.edges()
      .filter((el) => keep.has(el.id()))
      .addClass(HIGHLIGHTED_CLASS);
  });
}

/**
 * The stylesheet rules of the highlight, appended by every view's
 * stylesheet. `edgeWidth` is the width of a highlighted edge (a little
 * thicker than the view's usual line).
 */
export function highlightStyles(edgeWidth: number): StylesheetJson {
  return [
    { selector: `.${FADED_CLASS}`, style: { opacity: FADED_OPACITY } },
    { selector: `edge.${HIGHLIGHTED_CLASS}`, style: { width: edgeWidth } },
  ] as StylesheetJson;
}
