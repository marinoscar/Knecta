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
import type { NameBox, NamedLine, Point } from '../graph/lineNames';

/** Class of a line whose name was given a place. */
export const NAMED_CLASS = 'named';
/** Free line shown on each side of a name between two cards side by side. */
const LINE_SHOWN = 18;
/** Points taken on a curved line. */
const CURVE_POINTS = 16;

interface NameSize {
  width: number;
  height: number;
}

function nameSize(data: Record<string, unknown>): NameSize | null {
  const width = Number(data.nameWidth ?? 0);
  const height = Number(data.nameHeight ?? 0);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** From the centre of a box towards a point, the place where the line leaves the box. */
function leaves(box: NameBox, to: Point): Point {
  const dx = to.x - box.x;
  const dy = to.y - box.y;
  const t = Math.min(dx === 0 ? 1 : box.width / 2 / Math.abs(dx), dy === 0 ? 1 : box.height / 2 / Math.abs(dy), 1);
  return { x: box.x + dx * t, y: box.y + dy * t };
}

/** The curve through control points as the library draws it: quadratic pieces that meet halfway between two of them. */
function curve(start: Point, controls: Point[], end: Point): Point[] {
  const points = [start];
  let from = start;
  controls.forEach((control, i) => {
    const next = controls[i + 1];
    const to = next ? { x: (control.x + next.x) / 2, y: (control.y + next.y) / 2 } : end;
    for (let k = 1; k <= CURVE_POINTS; k += 1) {
      const t = k / CURVE_POINTS;
      const s = 1 - t;
      points.push({
        x: s * s * from.x + 2 * s * t * control.x + t * t * to.x,
        y: s * s * from.y + 2 * s * t * control.y + t * t * to.y,
      });
    }
    from = to;
  });
  return points;
}

/** The visible part of a line between two cards. */
function pathOf(edge: EdgeSingular, source: NameBox, target: NameBox, alone: boolean): Point[] {
  if (alone) return [leaves(source, target), leaves(target, source)];
  // Several lines between the same two cards, and a line back to its own card, are curves: where, only the library knows.
  // Without a drawing (`headless`) it knows none.
  const controls = (edge.cy() as Core & { headless: () => boolean }).headless() ? [] : (edge.controlPoints() ?? []);
  if (controls.length === 0) return [leaves(source, target), leaves(target, source)];
  return curve(edge.sourceEndpoint(), controls, edge.targetEndpoint());
}

/**
 * Give every relationship name a place on its line. With `keep` (after a
 * drag), a name stays where it is on its line unless something is in the way.
 */
export function placeRelationshipNames(cy: Core, keep = false): void {
  const cards: NameBox[] = cy.nodes().toArray().map((node) => {
    const { cardWidth, cardHeight } = node.data() as Record<string, unknown>;
    return { ...node.position(), width: Number(cardWidth ?? 0), height: Number(cardHeight ?? 0) };
  });
  const index = new Map(cy.nodes().map((node, i) => [node.id(), i]));
  const edges = cy.edges().toArray() as unknown as EdgeSingular[];
  const pairOf = (data: Record<string, unknown>) => [String(data.source), String(data.target)].sort().join('\n');
  const perPair = new Map<string, number>();
  edges.forEach((edge) => perPair.set(pairOf(edge.data()), (perPair.get(pairOf(edge.data())) ?? 0) + 1));

  const named: EdgeSingular[] = [];
  const lines: NamedLine[] = [];
  const others: Point[][] = [];
  for (const edge of edges) {
    const data = edge.data() as Record<string, unknown>;
    const source = cards[index.get(String(data.source)) ?? -1];
    const target = cards[index.get(String(data.target)) ?? -1];
    if (!source || !target) continue;
    const path = pathOf(edge, source, target, source !== target && perPair.get(pairOf(data)) === 1);
    const size = nameSize(data);
    if (!size) {
      others.push(path);
      continue;
    }
    named.push(edge);
    lines.push({ ...size, path, prefer: keep && typeof data.nameShare === 'number' ? data.nameShare : undefined });
  }
  const places = placeLineNames(lines, cards, others);
  cy.batch(() => {
    named.forEach((edge, i) => {
      edge.data({ nameAt: places[i].at, nameShare: places[i].share });
      edge.addClass(NAMED_CLASS);
    });
  });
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
    keepClearLayers: true,
    room: (data) => {
      const size = nameSize(data);
      return size ? size.width + 2 * LINE_SHOWN : 0;
    },
  });
  placeRelationshipNames(cy);
  selected.select();
}

