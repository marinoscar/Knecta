/**
 * Where to write the names of the lines of a graph, once its cards stand
 * (#1255). A name stays on its own line, as near to the middle as it can be
 * without covering a card or another name and, where there is room, without
 * another line running under it. Pure: paths and boxes in, distances along
 * the paths out. The same input gives the same places.
 */
import { lineCrossesBox } from './graphLayout';

export interface Point {
  x: number;
  y: number;
}

/** A box by its centre. */
export interface NameBox extends Point {
  width: number;
  height: number;
}

export interface NamedLine {
  /** The visible part of the line, from its source to its target: two points, or more for a curve. */
  path: Point[];
  /** Size of the name as drawn, its frame included. */
  width: number;
  height: number;
}

export interface NamePlace extends NameBox {
  /** Distance from the start of the path. */
  at: number;
}

/** Space kept between a name and a card, another name or another line. */
export const NAME_GAP = 4;
/** Distance between two places tried on a line, and the most places tried. */
const STEP = 6;
const MOST_PLACES = 60;

/** The area two boxes share when `NAME_GAP` is kept between them. */
function overlap(a: NameBox, b: NameBox): number {
  const w = (a.width + b.width) / 2 + NAME_GAP - Math.abs(a.x - b.x);
  const h = (a.height + b.height) / 2 + NAME_GAP - Math.abs(a.y - b.y);
  return w > 1e-6 && h > 1e-6 ? w * h : 0;
}

const covered = (box: NameBox, others: NameBox[]) => others.reduce((sum, other) => sum + overlap(box, other), 0);

/** The point at a distance from the start of a path. */
export function pointAt(path: Point[], distance: number): Point {
  let left = distance;
  for (let i = 1; i < path.length; i += 1) {
    const [a, b] = [path[i - 1], path[i]];
    const size = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= size) return { x: a.x + ((b.x - a.x) * left) / (size || 1), y: a.y + ((b.y - a.y) * left) / (size || 1) };
    left -= size;
  }
  return path[path.length - 1];
}

/** The places a name can take on its line, from the middle outwards. */
function placesOn({ path, width, height }: NamedLine): NamePlace[] {
  const length = path.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.y - path[i].y), 0);
  const step = Math.max(STEP, length / MOST_PLACES);
  const distances = [length / 2];
  for (let away = step; away <= length / 2; away += step) distances.push(length / 2 + away, length / 2 - away);
  return distances.map((at) => ({ ...pointAt(path, at), width, height, at }));
}

/** The box around everything a name can cover from its line. */
function reachOf({ path, width, height }: NamedLine): NameBox {
  const [xs, ys] = [path.map((p) => p.x), path.map((p) => p.y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left + width, height: bottom - top + height };
}

/**
 * A place for each name, in the order of the lines. The names with the fewest
 * places free of cards choose first. A name without room gets the place that
 * covers the least. `unnamed` are the other lines of the drawing.
 */
export function placeLineNames(lines: NamedLine[], cards: NameBox[], unnamed: Point[][] = []): NamePlace[] {
  const pieces = [...lines.map((line) => line.path), ...unnamed].flatMap((path, line) => path.slice(1).map((to, i) => ({ line, from: path[i], to })));
  const names = lines.map((line, i) => {
    const reach = reachOf(line);
    const near = cards.filter((card) => overlap(reach, card) > 0);
    const places = placesOn(line).map((place) => ({ place, onCards: covered(place, near) }));
    return { i, reach, places, free: places.filter((p) => p.onCards === 0).length };
  });

  const result: NamePlace[] = [];
  const taken: NameBox[] = [];
  for (const { i, reach, places } of names.sort((a, b) => a.free - b.free || a.i - b.i)) {
    const others = taken.filter((name) => overlap(reach, name) > 0);
    const near = pieces.filter(({ line, from, to }) => line !== i && lineCrossesBox(from, to, reach, reach, NAME_GAP));
    const tried = places.map(({ place, onCards }) => ({ place, cover: onCards + covered(place, others) }));
    const least = tried.reduce((min, { cover }) => Math.min(min, cover), Infinity);
    const best = tried.filter(({ cover }) => cover === least).map(({ place }) => place);
    const place = best.find((p) => !near.some(({ from, to }) => lineCrossesBox(from, to, p, p, NAME_GAP))) ?? best[0];
    taken.push(place);
    result[i] = place;
  }
  return result;
}
