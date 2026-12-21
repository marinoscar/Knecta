/**
 * DA4.14 (#347): value slots of the research report and the sentence buffer.
 */
import { SentenceBuffer } from './sentence-buffer';
import {
  buildValueSlots,
  formatNumber,
  formatPercentChange,
  formatValue,
  placeSlots,
  slotIndex,
  slotKey,
  SLOT_CELL_MAX_ROWS,
  UNKNOWN_SLOT_MARK,
  withoutSlots,
} from './value-slots';

const TWO_ROWS = {
  columns: ['segment', 'Total Revenue'],
  rows: [
    ['Consumer', '1200000.5'],
    ['Corporate', 1500000],
  ],
  rowCount: 2,
  truncated: false,
};

describe('value slots (DA4.14)', () => {
  describe('formatting', () => {
    it('uses thousands separators and few decimals', () => {
      expect(formatNumber(1234567)).toBe('1,234,567');
      expect(formatNumber(1234567.891)).toBe('1,234,567.89');
      expect(formatNumber(0.12345)).toBe('0.123');
      expect(formatNumber(-0)).toBe('0');
    });

    it('applies a known unit', () => {
      expect(formatValue(12.345, { kind: 'percent' })).toBe('12.35%');
      expect(formatValue(1200.5, { kind: 'currency', symbol: '$' })).toBe('$1,200.50');
      expect(formatValue(-30, { kind: 'currency', symbol: '$' })).toBe('-$30');
      expect(formatValue(40, { kind: 'unit', symbol: 'kg' })).toBe('40 kg');
      expect(formatPercentChange(25)).toBe('+25%');
      expect(formatPercentChange(-3.04)).toBe('-3%');
    });

    it('reads a percent column from its name', () => {
      const t = buildValueSlots({ findingId: 'f1', data: { columns: ['region', 'margin_pct'], rows: [['EU', 12.5]], rowCount: 1, truncated: false } });
      expect(t.byId.get('f1.r1.margin_pct')!.formatted).toBe('12.5%');
    });

    it('slot keys are lower case and safe', () => {
      expect(slotKey('Total Revenue ($)')).toBe('total_revenue');
      expect(slotKey('')).toBe('col');
    });
  });

  describe('derived values', () => {
    const t = buildValueSlots({ findingId: 'f2', data: TWO_ROWS, units: { 'Total Revenue': { kind: 'currency', symbol: '$' } } });

    it('has the row count, aggregates and every cell', () => {
      expect(t.byId.get('f2.row_count')!.formatted).toBe('2');
      expect(t.byId.get('f2.total_revenue.sum')!.value).toBeCloseTo(2700000.5);
      expect(t.byId.get('f2.total_revenue.sum')!.formatted).toBe('$2,700,000.50');
      expect(t.byId.get('f2.total_revenue.min')!.value).toBe(1200000.5);
      expect(t.byId.get('f2.total_revenue.max')!.value).toBe(1500000);
      expect(t.byId.get('f2.total_revenue.avg')!.value).toBeCloseTo(1350000.25);
      expect(t.byId.get('f2.r1.segment')!.formatted).toBe('Consumer');
      expect(t.byId.get('f2.r2.total_revenue')!.label).toContain('segment = Corporate');
      // A text column has no aggregates
      expect(t.byId.has('f2.segment.sum')).toBe(false);
    });

    it('compares two rows: difference, ratio and percent change from row 1 to row 2', () => {
      expect(t.byId.get('f2.total_revenue.diff')!.value).toBeCloseTo(299999.5);
      expect(t.byId.get('f2.total_revenue.ratio')!.formatted).toBe('1.25');
      expect(t.byId.get('f2.total_revenue.pct_change')!.formatted).toBe('+25%');
    });

    it('compares two numeric columns per row and on the sums', () => {
      const c = buildValueSlots({
        findingId: 'f3',
        data: { columns: ['region', 'rev_2023', 'rev_2024'], rows: [['EU', 100, 120], ['US', 200, 150], ['APAC', 50, 50]], rowCount: 3, truncated: false },
      });
      expect(c.byId.get('f3.r1.rev_2024_vs_rev_2023.diff')!.value).toBe(20);
      expect(c.byId.get('f3.r2.rev_2024_vs_rev_2023.pct_change')!.formatted).toBe('-25%');
      expect(c.byId.get('f3.rev_2024_vs_rev_2023.ratio')!.value).toBeCloseTo(320 / 350);
      // Three rows: no row-to-row comparison
      expect(c.byId.has('f3.rev_2023.diff')).toBe(false);
    });

    it('a ratio over zero is not offered', () => {
      const z = buildValueSlots({ findingId: 'f1', data: { columns: ['k', 'n'], rows: [['a', 0], ['b', 5]], rowCount: 2, truncated: false } });
      expect(z.byId.has('f1.n.diff')).toBe(true);
      expect(z.byId.has('f1.n.ratio')).toBe(false);
      expect(z.byId.has('f1.n.pct_change')).toBe(false);
    });

    it('over 20 rows: aggregates only, no cell', () => {
      const rows = Array.from({ length: SLOT_CELL_MAX_ROWS + 1 }, (_, i) => [`s${i}`, i]);
      const big = buildValueSlots({ findingId: 'f1', data: { columns: ['s', 'n'], rows, rowCount: rows.length, truncated: false } });
      expect(big.byId.get('f1.n.sum')!.value).toBe(210);
      expect(big.slots.some((s) => s.kind === 'cell')).toBe(false);
    });

    it('a truncated result offers only its row count', () => {
      const tr = buildValueSlots({ findingId: 'f1', data: { ...TWO_ROWS, truncated: true } });
      expect(tr.slots.map((s) => s.id)).toEqual(['f1.row_count']);
      expect(tr.slots[0].label).toContain('cut at its row cap');
    });

    it('a text cell cannot inject a slot id', () => {
      const inj = buildValueSlots({ findingId: 'f1', data: { columns: ['name'], rows: [['{{f1.row_count}}']], rowCount: 1, truncated: false } });
      expect(inj.byId.get('f1.r1.name')!.formatted).toBe('f1.row_count');
    });
  });

  describe('placing', () => {
    const index = slotIndex([buildValueSlots({ findingId: 'f2', data: TWO_ROWS })]);

    it('replaces known ids, and removes and flags an unknown id', () => {
      const out = placeSlots('Corporate grew {{f2.total_revenue.pct_change}} over {{ f2.row_count }} segments. Margin was {{f2.margin.sum}}.', index);
      expect(out.text).toBe(`Corporate grew +25% over 2 segments. Margin was ${UNKNOWN_SLOT_MARK}.`);
      expect(out.placed).toBe(2);
      expect(out.unknown).toBe(1);
    });

    it('never leaves braces of a malformed id', () => {
      const out = placeSlots('A {{f2 total}} and {{f2.row_count', index);
      expect(out.text).not.toMatch(/\{\{|\}\}/);
      expect(out.unknown).toBe(1);
    });

    it('withoutSlots blanks every id', () => {
      expect(withoutSlots('x {{f2.row_count}} y')).toBe('x   y');
    });
  });
});

describe('SentenceBuffer (DA4.14)', () => {
  const index = slotIndex([buildValueSlots({ findingId: 'f2', data: TWO_ROWS })]);
  const place = (t: string) => placeSlots(t, index).text;

  it('holds text until a sentence ends and never sends a raw slot id split over deltas', () => {
    const buf = new SentenceBuffer(place);
    const out: string[] = [];
    for (const d of ['Revenue rose ', '{{f2.total', '_revenue.pct', '_change}}. Next', ' sentence {', '{f2.row_count}} rows.\n', 'Tail {{f2.']) {
      const r = buf.push(d);
      if (r) out.push(r);
    }
    out.push(buf.flush());
    expect(out.join('')).toBe('Revenue rose +25%. Next sentence 2 rows.\nTail f2.');
    for (const chunk of out) expect(chunk).not.toMatch(/\{\{|\}\}/);
    expect(out[0]).toBe('Revenue rose +25%.');
  });
});
