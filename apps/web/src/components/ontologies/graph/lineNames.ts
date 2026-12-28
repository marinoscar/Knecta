/**
 * Where to write the names of the lines of a graph, once its cards stand
 * (#1255). A name stays on its own line and moves along it until it covers no
 * card and no other name, and, where there is room, no other line. Pure: it
 * takes paths and boxes and gives distances along the paths, so it is tested
 * without a canvas. The same input gives the same places.
 */

import { shareInBox } from './graphLayout';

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
  /** Size of the name as drawn, its padding included. */
  width: number;
  height: number;
  /** Where the name should be when nothing is in the way, as a share of the line; default the middle. */
  prefer?: number;
}

export interface NamePlace extends Point {
  /** Distance from the start of the path. */
  at: number;
  /** The same as a share of the length of the path. */
  share: number;
  /** False when the line has no room: the place then covers as little as possible. */
  clear: boolean;
}

/** Space kept between a name and a card or another name. */
export const NAME_GAP = 4;
/** With more room than that around cards, the end of the line and its arrow stay in sight. */
const EASY_GAP = 12;
/** What a place closer to a card costs, as length of another line under the name. */
const TIGHT = 8;
/** Space kept to other lines. */
const LINE_GAP = 2;
/** Distance between two places tried on a line. */
const STEP = 6;
/** Most places tried on one line. */
const MOST_PLACES = 60;

function overlap(a: NameBox, b: NameBox, gap = 0): number {
  const w = (a.width + b.width) / 2 + gap - Math.abs(a.x - b.x);
  const h = (a.height + b.height) / 2 + gap - Math.abs(a.y - b.y);
  return w > 1e-6 && h > 1e-6 ? w * h : 0;
}

export function pathLength(path: Point[]): number {
  let length = 0;
  for (let i = 1; i < path.length; i += 1) length += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  return length;
}

/** The point at a distance from the start of a path. */
export function pointAt(path: Point[], distance: number): Point {
  let left = distance;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1];
    const b = path[i];
    const size = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= size || i === path.length - 1) {
      const t = size === 0 ? 0 : Math.min(Math.max(left / size, 0), 1);
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    left -= size;
  }
  return path[0] ?? { x: 0, y: 0 };
}

interface Candidate extends NameBox {
  at: number;
  /** Area of cards under the name. */
  onCards: number;
  /** Closer than `EASY_GAP` to a card. */
  tight: boolean;
}

/** The box that holds the name at every place of its line. */
function reachOf(line: NamedLine): NameBox {
  const xs = line.path.map((p) => p.x);
  const ys = line.path.map((p) => p.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left + line.width, height: bottom - top + line.height };
}

function candidatesOf(line: NamedLine, cards: NameBox[]): Candidate[] {
  const length = pathLength(line.path);
  const prefer = Math.min(Math.max(line.prefer ?? 0.5, 0), 1) * length;
  const step = Math.max(STEP, length / MOST_PLACES);
  // Outwards from the preferred place, the end side first.
  const distances = [prefer];
  for (let away = step; away <= length; away += step) {
    if (prefer + away <= length) distances.push(prefer + away);
    if (prefer - away >= 0) distances.push(prefer - away);
  }
  // Cards the name could reach from any place of its line.
  const reach = reachOf(line);
  const near = cards.filter((card) => overlap(reach, card, EASY_GAP) > 0);
  return distances.map((at) => {
    const box = { ...pointAt(line.path, at), width: line.width, height: line.height };
    return { ...box, at, onCards: near.reduce((sum, card) => sum + overlap(box, card, NAME_GAP), 0), tight: near.some((card) => overlap(box, card, EASY_GAP) > 0) };
  });
}

/**
 * A place for each name, in the order of the lines. The names with the fewest
 * places that cover no card choose first. A name without a clear place gets
 * the one that covers the least (`clear: false`). `others` are lines without a
 * name, which names avoid as well.
 */
export function placeLineNames(lines: NamedLine[], cards: NameBox[], others: Point[][] = []): NamePlace[] {
  const paths = [...lines.map((line) => line.path), ...others];
  const candidates = lines.map((line) => candidatesOf(line, cards));
  const room = candidates.map((list) => list.filter((c) => c.onCards === 0).length);
  const order = lines.map((_line, i) => i).sort((a, b) => room[a] - room[b] || a - b);
  const placed: NameBox[] = [];
  const places: NamePlace[] = [];

  /** Pieces of the other lines that a name could cover from its own. */
  const piecesNear = (own: number) => {
    const { x, y, width, height } = reachOf(lines[own]);
    const pieces: { a: Point; b: Point; length: number }[] = [];
    paths.forEach((path, i) => {
      if (i === own) return;
      for (let k = 1; k < path.length; k += 1) {
        const [a, b] = [path[k - 1], path[k]];
        if (shareInBox(a, b, { x, y }, width / 2 + LINE_GAP, height / 2 + LINE_GAP) > 0) pieces.push({ a, b, length: Math.hypot(b.x - a.x, b.y - a.y) });
      }
    });
    return pieces;
  };

  for (const i of order) {
    const free = candidates[i].filter((c) => c.onCards === 0 && !placed.some((name) => overlap(c, name, NAME_GAP) > 0));
    const pieces = free.length > 0 ? piecesNear(i) : [];
    let best: Candidate | undefined;
    let fewest = Infinity;
    for (const candidate of free) {
      // Another line under the name: it could be read as the name of that one.
      let cost = candidate.tight ? TIGHT : 0;
      for (const { a, b, length } of pieces) cost += length * shareInBox(a, b, candidate, candidate.width / 2 + LINE_GAP, candidate.height / 2 + LINE_GAP);
      if (cost < fewest) {
        best = candidate;
        fewest = cost;
      }
      if (cost === 0) break;
    }
    if (!best) {
      let least = Infinity;
      for (const candidate of candidates[i]) {
        const covered = candidate.onCards + placed.reduce((sum, name) => sum + overlap(candidate, name, NAME_GAP), 0);
        if (covered < least) {
          best = candidate;
          least = covered;
        }
      }
    }
    if (!best) continue;
    placed.push(best);
    const length = pathLength(lines[i].path);
    places[i] = { x: best.x, y: best.y, at: best.at, share: length === 0 ? 0.5 : best.at / length, clear: free.length > 0 };
  }
  return places;
}
