import { describe, it, expect } from 'vitest';
import { NAME_GAP, placeLineNames, pointAt } from '../../../components/ontologies/graph/lineNames';
import type { NameBox, NamedLine, Point } from '../../../components/ontologies/graph/lineNames';
import { lineCrossesBox } from '../../../components/ontologies/graph/graphLayout';

const name = (path: Point[], width = 60): NamedLine => ({ path, width, height: 20 });
const line = (x1: number, y1: number, x2: number, y2: number): Point[] => [{ x: x1, y: y1 }, { x: x2, y: y2 }];
const apart = (a: NameBox, b: NameBox) =>
  Math.abs(a.x - b.x) >= (a.width + b.width) / 2 + NAME_GAP - 0.01 || Math.abs(a.y - b.y) >= (a.height + b.height) / 2 + NAME_GAP - 0.01;
const allApart = (boxes: NameBox[]) => boxes.every((a, i) => boxes.slice(i + 1).every((b) => apart(a, b)));
/** A bow from one point to another: `bend` px to the side. */
const bow = (length: number, bend: number): Point[] =>
  Array.from({ length: 17 }, (_, i) => ({ x: (length * i) / 16, y: 4 * bend * (i / 16) * (1 - i / 16) }));

describe('placeLineNames', () => {
  it('writes a name in the middle of a free line', () => {
    expect(placeLineNames([name(line(0, 0, 300, 0))], [])).toEqual([{ x: 150, y: 0, width: 60, height: 20, at: 150 }]);
    expect(placeLineNames([], [])).toEqual([]);
  });

  it('gives the point of the line at the distance it returns', () => {
    const path = bow(300, 90);
    const [place] = placeLineNames([name(path)], [{ x: 150, y: 90, width: 80, height: 30 }]);
    expect(pointAt(path, place.at)).toEqual({ x: place.x, y: place.y });
    expect(pointAt(path, 1e6)).toEqual(path[16]);
  });

  it('moves two names apart where their lines cross in the middle', () => {
    const places = placeLineNames([name(line(0, 0, 300, 200)), name(line(0, 200, 300, 0))], []);
    expect(allApart(places)).toBe(true);
  });

  it('moves a name off a card that covers the middle of its line', () => {
    const card = { x: 150, y: 0, width: 100, height: 60 };
    const [place] = placeLineNames([name(line(0, 0, 300, 0), 40)], [card]);
    expect(apart(place, card)).toBe(true);
    expect(place.at).toBeGreaterThan(0);
  });

  it('prefers a place that no other line runs under, named or not', () => {
    const across = line(150, -100, 150, 100);
    const own = name(line(0, 0, 300, 0));
    for (const [place] of [placeLineNames([own], [], [across]), placeLineNames([own, name(across)], [])]) {
      expect(lineCrossesBox(across[0], across[1], place, place)).toBe(false);
    }
  });

  it('places every name of a bundle of curves between the same two cards', () => {
    const places = placeLineNames([0, 40, -40, 80].map((bend) => name(bow(400, bend))), [
      { x: -50, y: 0, width: 100, height: 60 },
      { x: 450, y: 0, width: 100, height: 60 },
    ]);
    expect(places).toHaveLength(4);
    expect(allApart(places)).toBe(true);
  });

  it('keeps the name of a loop off its own card', () => {
    const card = { x: 0, y: 0, width: 200, height: 80 };
    const loop = [{ x: 40, y: -40 }, { x: 60, y: -120 }, { x: 150, y: -90 }, { x: 100, y: -20 }];
    expect(apart(placeLineNames([name(loop)], [card])[0], card)).toBe(true);
  });

  it('lets the name with the least room choose first', () => {
    // The short line has room in its middle only; the long one goes elsewhere, although it comes first.
    const cards = [{ x: 65, y: 100, width: 60, height: 40 }, { x: 235, y: 100, width: 60, height: 40 }];
    const [long, short] = placeLineNames([name(line(150, -200, 150, 400)), name(line(95, 100, 205, 100), 70)], cards);
    expect(short.at).toBe(55);
    expect(apart(long, short)).toBe(true);
  });

  it('still gives a place, the least covered one, to a name without room', () => {
    const cards = [{ x: -50, y: 0, width: 100, height: 60 }, { x: 80, y: 0, width: 100, height: 60 }];
    const [place] = placeLineNames([name(line(0, 0, 30, 0))], cards);
    expect(place).toMatchObject({ x: 15, y: 0, at: 15 });
    // Two cards that touch: a line without length.
    expect(placeLineNames([name(line(0, 0, 0, 0))], cards)[0]).toMatchObject({ x: 0, y: 0, at: 0 });
  });

  it('gives the same places for the same lines', () => {
    const lines = Array.from({ length: 12 }, (_, i) => name(line((i * 53) % 400, 0, (i * 131) % 400, 300)));
    expect(placeLineNames(lines, [])).toEqual(placeLineNames(lines, []));
  });
});
