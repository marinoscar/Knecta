/**
 * The layout of the business graph (#1255): the cards as in the data graph
 * around a centre (`runScopedLayout`, #733), then the relationship names,
 * each on its own line where it covers no card and no other name.
 *
 * The place of a name is kept in the data of its line (`nameAt`, a distance
 * from the source) and drawn by the stylesheet (`edge.named`), so the name
 * follows its line while a card is dragged, and the downloaded picture, which
 * copies data and positions, shows the same.
 */
import type { Core, EdgeSingular } from 'cytoscape';
import { runScopedLayout } from '../graph/graphLayout';
import { placeLineNames } from '../graph/lineNames';
import type { NameBox, Point } from '../graph/lineNames';

/** Class of a line whose name was given a place. */
export const NAMED_CLASS = 'named';
/** Free line shown on each side of a name between two cards side by side. */
const LINE_SHOWN = 18;
/** Points taken on each piece of a curve. */
const CURVE_POINTS = 16;

/** From the centre of a box towards a point, the place where the line leaves the box. */
function leaves(box: NameBox, to: Point): Point {
  const dx = to.x - box.x;
  const dy = to.y - box.y;
  const t = Math.min(box.width / 2 / Math.abs(dx || 1e-9), box.height / 2 / Math.abs(dy || 1e-9), 1);
  return { x: box.x + dx * t, y: box.y + dy * t };
}

/** The curve through control points as the library draws it: quadratic pieces that meet halfway between two of them. */
function curve(start: Point, controls: Point[], end: Point): Point[] {
  const points = [start];
  controls.forEach((c, i) => {
    const from = points[points.length - 1];
    const next = controls[i + 1];
    const to = next ? { x: (c.x + next.x) / 2, y: (c.y + next.y) / 2 } : end;
    for (let k = 1; k <= CURVE_POINTS; k += 1) {
      const t = k / CURVE_POINTS;
      const at = (a: number, b: number, d: number) => (1 - t) ** 2 * a + 2 * (1 - t) * t * b + t ** 2 * d;
      points.push({ x: at(from.x, c.x, to.x), y: at(from.y, c.y, to.y) });
    }
  });
  return points;
}

/** The visible part of a line. Without a drawing (tests), and when its two cards cover each other, straight from card to card. */
function pathOf(cy: Core, edge: EdgeSingular, source: NameBox, target: NameBox): Point[] {
  if (cy.container()) {
    const [start, end, controls] = [edge.sourceEndpoint(), edge.targetEndpoint(), edge.controlPoints() ?? []];
    if ([start, end, ...controls].every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return controls.length > 0 ? curve(start, controls, end) : [start, end];
  }
  return [leaves(source, target), leaves(target, source)];
}

/** Give every relationship name a place on its line. Call it at full detail: a dot is no card. */
export function placeRelationshipNames(cy: Core): void {
  cy.nodes().removeClass('far');
  const cards = new Map<string, NameBox>();
  cy.nodes().forEach((node) => {
    const { cardWidth, cardHeight } = node.data() as Record<string, number>;
    cards.set(node.id(), { ...node.position(), width: cardWidth, height: cardHeight });
  });
  const edges = cy.edges().toArray().map((edge) => {
    const data = edge.data() as Record<string, unknown>;
    const path = pathOf(cy, edge, cards.get(String(data.source))!, cards.get(String(data.target))!);
    return { edge, path, width: Number(data.nameWidth ?? 0), height: Number(data.nameHeight ?? 0) };
  });
  const named = edges.filter((line) => line.width > 0);
  const places = placeLineNames(named, [...cards.values()], edges.filter((line) => line.width === 0).map((line) => line.path));
  cy.batch(() =>
    named.forEach(({ edge }, i) => {
      edge.data({ nameAt: places[i].at });
      edge.addClass(NAMED_CLASS);
    }),
  );
}

/**
 * Lay out the graph around its centre and place the names. What a card shows
 * for the moment (a dot when far away, a thick border when selected) and old
 * places do not count, so the same graph always gives the same picture.
 */
export function layoutBusinessGraph(cy: Core, aspect: number, centreId: string): void {
  const selected = cy.elements(':selected');
  selected.unselect();
  cy.elements().removeClass(NAMED_CLASS);
  cy.nodes().removeClass('far');
  runScopedLayout(cy, aspect, centreId, {
    fewestHidden: true,
    room: (data) => (data.nameWidth ? Number(data.nameWidth) + 2 * LINE_SHOWN : 0),
  });
  placeRelationshipNames(cy);
  selected.select();
}
