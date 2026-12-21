import { describe, it, expect } from 'vitest';
import { canvasMeasure, estimateMeasure, fitCardText, wrapText } from '../../../components/ontologies/graph/graphLabel';

/** 10 px per character: easy to reason about. */
const measure = (text: string) => text.length * 10;

describe('graphLabel', () => {
  describe('wrapText', () => {
    it('keeps short text on one line', () => {
      expect(wrapText('orders', 100, 2, measure)).toEqual(['orders']);
    });

    it('wraps at word boundaries to the width', () => {
      expect(wrapText('total revenue by month', 140, 3, measure)).toEqual(['total revenue', 'by month']);
    });

    it('clamps to maxLines and ends the last line with an ellipsis', () => {
      const lines = wrapText('one two three four five six seven', 90, 2, measure);
      expect(lines).toHaveLength(2);
      expect(lines[1].endsWith('\u2026')).toBe(true);
      lines.forEach((line) => expect(measure(line)).toBeLessThanOrEqual(90));
    });

    it('breaks a single word longer than the line', () => {
      const lines = wrapText('customer_lifetime_value', 100, 3, measure);
      expect(lines[0]).toBe('customer_l');
      lines.forEach((line) => expect(measure(line)).toBeLessThanOrEqual(100));
    });

    it('collapses whitespace and returns nothing for empty text', () => {
      expect(wrapText('  a   b  ', 100, 1, measure)).toEqual(['a b']);
      expect(wrapText('   ', 100, 2, measure)).toEqual([]);
      expect(wrapText('text', 100, 0, measure)).toEqual([]);
    });
  });

  describe('fitCardText', () => {
    const metrics = { fontSize: 10, lineHeight: 1.5, padding: 8, maxTextWidth: 120, minWidth: 60 };

    it('joins the lines with newlines and sizes the card around them', () => {
      const card = fitCardText(
        [
          { text: 'Order items', maxLines: 2 },
          { text: 'order_items', maxLines: 1 },
        ],
        metrics,
        measure,
      );
      expect(card.label).toBe('Order items\norder_items');
      expect(card.lines).toHaveLength(2);
      expect(card.width).toBe(110 + 16);
      expect(card.height).toBe(Math.ceil(2 * 10 * 1.5) + 16);
    });

    it('clamps a long description to its line budget (title + 2-line description + status)', () => {
      const card = fitCardText(
        [
          { text: 'Customer', maxLines: 1 },
          { text: 'A person or company that has placed at least one order with us in any channel', maxLines: 2 },
          { text: 'Mapped', maxLines: 1 },
        ],
        metrics,
        measure,
      );
      expect(card.lines).toHaveLength(4);
      expect(card.lines[2].endsWith('\u2026')).toBe(true);
      expect(card.lines[3]).toBe('Mapped');
      expect(card.width).toBeLessThanOrEqual(120 + 16);
    });

    it('never makes a card narrower than minWidth', () => {
      expect(fitCardText([{ text: 'id', maxLines: 1 }], metrics, measure).width).toBe(60);
    });
  });

  describe('measures', () => {
    it('estimates width from the font size', () => {
      expect(estimateMeasure(10)('abcd')).toBeCloseTo(4 * 5.8);
    });

    it('falls back to the estimate where the canvas has no 2D context (jsdom)', () => {
      const m = canvasMeasure('600 12px Inter', 12);
      expect(m('abc')).toBeGreaterThan(0);
    });
  });
});
