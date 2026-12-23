/** Pure helpers of the HTML layers of "Show every concept" (#512). */
import { describe, it, expect } from 'vitest';
import {
  CARD_ATTRIBUTE_ROWS,
  CARD_MIN_ZOOM,
  MAX_CARDS_IN_VIEW,
  MAX_NAMES_IN_VIEW,
  boxesOverlap,
  cardFooter,
  clampNameToBlock,
  conceptsInView,
  cullLabelOptions,
  cullLabels,
  fitTitle,
  nearestConcept,
  overviewAriaLabel,
  pickCardRows,
  titleRoom,
  zoomForCount,
} from '../../../components/ontologies/business/overviewModel';
import type { ConceptBoxes, ScreenBox } from '../../../components/ontologies/business/overviewModel';
import type { ConceptAttribute } from '../../../services/businessOntology';

const box = (left: number, top: number, width = 10, height = 10): ScreenBox => ({ left, top, width, height });
/** `count` boxes of 10 x 10 in a row, 20 apart, from x = 0. */
const row = (count: number): ConceptBoxes => ({
  x: Array.from({ length: count }, (_, i) => i * 20),
  y: new Array(count).fill(0),
  w: new Array(count).fill(10),
  h: new Array(count).fill(10),
});
const attribute = (name: string, identifier = false): ConceptAttribute => ({ name, identifier, valueType: null });

describe('overview model', () => {
  it('lists the concepts whose box touches the view, in index order', () => {
    const boxes = row(5);
    // Concept 1 spans 15..25 and concept 3 spans 55..65: both touch the edges.
    expect(conceptsInView(boxes, { x1: 25, y1: -100, x2: 55, y2: 100 })).toEqual([1, 2, 3]);
    expect(conceptsInView(boxes, { x1: 26, y1: -100, x2: 54, y2: 100 })).toEqual([2]);
    expect(conceptsInView(boxes, { x1: -100, y1: 6, x2: 100, y2: 100 })).toEqual([]);
  });

  it('knows when two boxes overlap, with an optional pad', () => {
    expect(boxesOverlap(box(0, 0), box(5, 5))).toBe(true);
    expect(boxesOverlap(box(0, 0), box(10, 0))).toBe(false);
    expect(boxesOverlap(box(0, 0), box(11, 0), 2)).toBe(true);
    expect(boxesOverlap(box(0, 0), box(12, 0), 2)).toBe(false);
    expect(boxesOverlap(box(0, 0), box(0, 20))).toBe(false);
  });

  it('keeps labels in order of importance, skipping overlaps and occupied places, up to the maximum', () => {
    const a = box(0, 0);
    const b = box(5, 0);
    const c = box(40, 0);
    const d = box(80, 0);
    expect(cullLabels([a, b, c, d])).toEqual([a, c, d]);
    expect(cullLabels([a, b, c, d], [box(42, 0)])).toEqual([a, d]);
    expect(cullLabels([a, b, c, d], [], 2)).toEqual([a, c]);
    const many = Array.from({ length: 100 }, (_, i) => box(i * 30, 0));
    expect(cullLabels(many)).toHaveLength(MAX_NAMES_IN_VIEW);
  });

  it('takes the first place of a label that is free, or leaves the label out', () => {
    const first = box(0, 0);
    const above = box(5, 0);
    const below = box(5, 30);
    expect(cullLabelOptions([[first], [above, below]])).toEqual([first, below]);
    expect(cullLabelOptions([[above, below]], [box(0, 0)])).toEqual([below]);
    expect(cullLabelOptions([[first], [above]])).toEqual([first]);
    expect(cullLabelOptions([[box(0, 0)], [box(40, 0)]], [], 1)).toHaveLength(1);
  });

  it('keeps a name inside its block', () => {
    const block = { left: 100, width: 200 };
    expect(clampNameToBlock(200, 40, null, false)).toBe(180);
    expect(clampNameToBlock(200, 40, block, false)).toBe(180);
    expect(clampNameToBlock(100, 40, block, false)).toBe(102);
    expect(clampNameToBlock(300, 40, block, false)).toBe(258);
    // Wider than the block: only the most connected concept keeps it, centred on the block.
    expect(clampNameToBlock(100, 250, block, false)).toBeNull();
    expect(clampNameToBlock(100, 250, block, true)).toBe(75);
  });

  it('gives a title the room up to the next title of its row', () => {
    const titles = [{ left: 0, top: 0 }, { left: 300, top: 2 }, { left: 100, top: 50 }, { left: 180, top: 0 }];
    expect(titleRoom(titles, 0)).toBe(168);
    expect(titleRoom(titles, 3)).toBe(108);
    expect(titleRoom(titles, 1)).toBe(Infinity);
    expect(titleRoom(titles, 2)).toBe(Infinity);
  });

  it('drops the count of a title before cutting its name', () => {
    expect(fitTitle(100, 60, 200)).toEqual({ width: 168, showCount: true });
    expect(fitTitle(100, 60, 168)).toEqual({ width: 168, showCount: true });
    expect(fitTitle(100, 60, 150)).toEqual({ width: 100, showCount: false });
    expect(fitTitle(100, 60, 80)).toEqual({ width: 80, showCount: false });
  });

  it('lists identifiers first on a card, at most four, and counts what is left out', () => {
    expect(CARD_ATTRIBUTE_ROWS).toBe(4);
    const attributes = [attribute('a'), attribute('b'), attribute('id', true), attribute('c'), attribute('key', true), attribute('d')];
    const picked = pickCardRows(attributes, 20);
    expect(picked.rows.map((r) => r.name)).toEqual(['id', 'key', 'a', 'b']);
    expect(picked.more).toBe(16);
    expect(pickCardRows([attribute('a')], 1)).toEqual({ rows: [attribute('a')], more: 0 });
    expect(pickCardRows([], 0)).toEqual({ rows: [], more: 0 });
    // A total smaller than what was sent never gives a negative or short count.
    expect(pickCardRows(attributes, 0).more).toBe(2);
  });

  it('writes the last line of a card', () => {
    expect(cardFooter(9, 5, true)).toBe('+5 more attributes');
    expect(cardFooter(5, 1, true)).toBe('+1 more attribute');
    expect(cardFooter(3, 0, true)).toBe('3 attributes');
    expect(cardFooter(1, 0, true)).toBe('1 attribute');
    expect(cardFooter(0, 0, true)).toBe('No attributes');
    expect(cardFooter(9, 5, false)).toBe('Not connected \u00b7 9 attributes');
    expect(cardFooter(1, 0, false)).toBe('Not connected \u00b7 1 attribute');
    expect(cardFooter(0, 0, false)).toBe('Not connected \u00b7 No attributes');
  });

  it('zooms in until 60 concepts or fewer are in view', () => {
    const boxes = row(500);
    const centre = { x: 5000, y: 0 };
    const zoom = zoomForCount(boxes, centre, 1000, 700, 0.1);
    const count = (z: number) => conceptsInView(boxes, { x1: centre.x - 500 / z, y1: -350 / z, x2: centre.x + 500 / z, y2: 350 / z }).length;
    expect(zoom).toBeGreaterThanOrEqual(CARD_MIN_ZOOM);
    expect(count(zoom)).toBeLessThanOrEqual(MAX_CARDS_IN_VIEW);
    // The smallest step that does it.
    expect(count(zoom / 1.1)).toBeGreaterThan(MAX_CARDS_IN_VIEW);
  });

  it('keeps the zoom between the limits', () => {
    expect(zoomForCount(row(3), { x: 0, y: 0 }, 1000, 700, 0.1)).toBe(CARD_MIN_ZOOM);
    expect(zoomForCount(row(3), { x: 0, y: 0 }, 1000, 700, 2)).toBe(2);
    expect(zoomForCount(row(3), { x: 0, y: 0 }, 1000, 700, 9)).toBe(3);
    expect(zoomForCount(row(500), { x: 0, y: 0 }, 100000, 700, 1, { maxZoom: 2 })).toBe(2);
  });

  it('finds the nearest concept', () => {
    expect(nearestConcept(row(5), { x: 45, y: 3 })).toBe(2);
    expect(nearestConcept(row(0), { x: 0, y: 0 })).toBe(-1);
  });

  it('names the drawing with its count, arrangement and detail', () => {
    expect(overviewAriaLabel('13 of 13 concepts', 2, 'domain', 'names')).toBe(
      'Every concept of the ontology, each as its name, grouped by domain: 13 of 13 concepts, in 2 domains',
    );
    expect(overviewAriaLabel('1 of 1 concepts', 1, 'flow', 'attributes')).toBe(
      'Every concept of the ontology, each as a card with its attributes, in columns along their links: 1 of 1 concepts, in 1 domain',
    );
    expect(overviewAriaLabel('x', 2, 'grid', 'dots')).toContain('each as a dot, in a grid per domain, in name order');
  });
});
