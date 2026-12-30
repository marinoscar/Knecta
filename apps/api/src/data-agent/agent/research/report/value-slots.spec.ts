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
  SLOT_HEAD_ROWS,
  TEXT_SLOT_MAX_CHARS,
  UNKNOWN_SLOT_MARK,
  withoutSlots,
} from './value-slots';
import type { NumberFormat } from '../../../../common/format/number-format';
import { columnFormatsOf } from '../../utils/column-formats';

const USD: NumberFormat = { kind: 'amount', decimals: 2, currency: 'USD', source: 'model' };
const YEAR: NumberFormat = { kind: 'year', source: 'sql' };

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

    it('writes a value in its format, and without one as before', () => {
      expect(formatValue(2023, YEAR)).toBe('2023');
      expect(formatValue(12480350.75, USD)).toBe('$12,480,350.75');
      expect(formatValue(-30, USD)).toBe('-$30.00');
      expect(formatValue(0.125, { kind: 'percent', decimals: 1, percentScale: 'fraction', source: 'model' })).toBe('12.5%');
      expect(formatValue(40, { kind: 'unit', unit: 'kg', decimals: 0, source: 'model' })).toBe('40 kg');
      expect(formatValue(1234567.891)).toBe('1,234,567.89');
      expect(formatPercentChange(25)).toBe('+25%');
      expect(formatPercentChange(-3.04)).toBe('-3%');
    });

    /** The report's slots for a result, with the formats code works out from its SQL (NF.1). */
    const fromSql = (sql: string, columns: string[], rows: unknown[][]) =>
      buildValueSlots({
        findingId: 'f1',
        data: { columns, rows, rowCount: rows.length, truncated: false },
        formats: columnFormatsOf({ columns, rows, sql, databaseType: 'postgresql' }),
      });

    it('margin_pct from a plain division has no %, and from 100.0 * a / b it has', () => {
      const plain = fromSql('SELECT region, SUM(profit) / SUM(revenue) AS margin_pct FROM sales GROUP BY region', ['region', 'margin_pct'], [['EU', 0.125]]);
      expect(plain.byId.get('f1.r1.margin_pct')!.formatted).toBe('0.125');

      const hundred = fromSql('SELECT region, 100.0 * SUM(profit) / SUM(revenue) AS margin_pct FROM sales GROUP BY region', ['region', 'margin_pct'], [['EU', 12.5]]);
      expect(hundred.byId.get('f1.r1.margin_pct')!.formatted).toBe('12.5%');

      const unread = buildValueSlots({ findingId: 'f1', data: { columns: ['margin_pct'], rows: [[12.5]], rowCount: 1, truncated: false } });
      expect(unread.byId.get('f1.r1.margin_pct')!.formatted).toBe('12.5');
    });

    it('a year column is a label: cells, min and max, no sum, avg or comparison', () => {
      const t = fromSql(
        'SELECT EXTRACT(YEAR FROM ordered_at) AS order_year, SUM(amount) AS total FROM sales GROUP BY 1 ORDER BY 1',
        ['order_year', 'total'],
        [[2023, 100], [2024, 150]],
      );

      expect(t.byId.get('f1.r1.order_year')!.formatted).toBe('2023');
      expect(t.byId.get('f1.order_year.min')!.formatted).toBe('2023');
      expect(t.byId.get('f1.order_year.max')!.formatted).toBe('2024');
      for (const id of ['order_year.sum', 'order_year.avg', 'order_year.diff', 'order_year.ratio', 'order_year.pct_change']) {
        expect(t.byId.has(`f1.${id}`)).toBe(false);
      }
      expect(t.slots.some((s) => s.id.includes('_vs_'))).toBe(false);
      // The measure keeps its two-row comparison, and the year names the rows
      expect(t.byId.get('f1.total.diff')!.value).toBe(50);
      expect(t.byId.get('f1.total.diff')!.label).toContain('(order_year = 2023) to row 2 (order_year = 2024)');
      expect(t.byId.get('f1.r2.total')!.label).toBe('row 2, total (order_year = 2024)');
      expect(t.byId.get('f1.r2.order_year')!.label).toBe('row 2, order_year');
    });

    it('two measures beside a year are still compared', () => {
      const t = buildValueSlots({
        findingId: 'f1',
        data: { columns: ['order_year', 'cost', 'revenue'], rows: [[2023, 80, 100]], rowCount: 1, truncated: false },
        formats: [YEAR, USD, USD],
      });

      expect(t.byId.get('f1.r1.revenue_vs_cost.diff')!.formatted).toBe('$20.00');
      expect(t.slots.some((s) => s.id.includes('order_year_vs') || s.id.includes('vs_order_year'))).toBe(false);
    });

    it('a code column is a label, and a long code keeps every digit', () => {
      const t = buildValueSlots({
        findingId: 'f1',
        data: { columns: ['account_id', 'orders'], rows: [['90071992547409931', 2], ['10452', 3]], rowCount: 2, truncated: false },
        formats: [{ kind: 'code', source: 'name' }, { kind: 'count', decimals: 0, source: 'sql' }],
      });

      expect(t.byId.get('f1.r1.account_id')!.formatted).toBe('90071992547409931');
      expect(t.byId.has('f1.account_id.sum')).toBe(false);
      expect(t.byId.has('f1.account_id.diff')).toBe(false);
      expect(t.byId.has('f1.orders_vs_account_id.diff')).toBe(false);
    });

    it('an average of a count, or of whole numbers by default, has at most 2 decimals', () => {
      for (const format of [
        { kind: 'count', decimals: 0, source: 'sql' },
        { kind: 'number', decimals: 0, source: 'default' },
      ] as NumberFormat[]) {
        const t = buildValueSlots({
          findingId: 'f1',
          data: { columns: ['n'], rows: [[1000], [1001], [1001]], rowCount: 3, truncated: false },
          formats: [format],
        });
        expect(t.byId.get('f1.n.avg')!.formatted).toBe('1,000.67');
        expect(t.byId.get('f1.n.sum')!.formatted).toBe('3,002');
      }
    });

    it('columns of different kinds are compared without a format', () => {
      const t = buildValueSlots({
        findingId: 'f1',
        data: { columns: ['orders', 'revenue'], rows: [[2, 100.5]], rowCount: 1, truncated: false },
        formats: [{ kind: 'count', decimals: 0, source: 'sql' }, USD],
      });

      expect(t.byId.get('f1.r1.revenue_vs_orders.diff')!.formatted).toBe('98.5');
    });

    it('slot keys are lower case and safe', () => {
      expect(slotKey('Total Revenue ($)')).toBe('total_revenue');
      expect(slotKey('')).toBe('col');
    });
  });

  describe('derived values', () => {
    const t = buildValueSlots({ findingId: 'f2', data: TWO_ROWS, formats: [null, USD] });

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

    it('a truncated result of few rows offers only its row count', () => {
      const tr = buildValueSlots({ findingId: 'f1', data: { ...TWO_ROWS, truncated: true } });
      expect(tr.slots.map((s) => s.id)).toEqual(['f1.row_count']);
      expect(tr.slots[0].label).toContain('cut at its row cap');
    });

    it('a text cell cannot inject a slot id', () => {
      const inj = buildValueSlots({ findingId: 'f1', data: { columns: ['name'], rows: [['{{f1.row_count}}']], rowCount: 1, truncated: false } });
      expect(inj.byId.get('f1.r1.name')!.formatted).toBe('f1.row_count');
    });
  });

  describe('a result of more than 20 rows (#960)', () => {
    const COLUMNS = ['supplier', 'issues', 'cost', 'share_pct'];
    const LONG_NAME = `Supplier 02 ${'x'.repeat(200)}`;
    const rowsOf = (n: number) =>
      Array.from({ length: n }, (_, i) => [i === 1 ? LONG_NAME : `Supplier ${String(i + 1).padStart(2, '0')}`, n - i, (n - i) * 1000, 1.5]);
    const tableOf = (n: number, over: { truncated?: boolean; rowCount?: number } = {}) =>
      buildValueSlots({ findingId: 'f1', data: { columns: COLUMNS, rows: rowsOf(n), rowCount: n, truncated: false, ...over } });
    const cellRows = (t: ReturnType<typeof tableOf>) =>
      [...new Set(t.slots.filter((s) => s.kind === 'cell').map((s) => Number(/^f1\.r(\d+)\./.exec(s.id)![1])))];
    const firstRows = Array.from({ length: SLOT_HEAD_ROWS }, (_, i) => i + 1);

    it('36 rows, 4 columns: aggregates, the row counts and the cells of the first 10 rows only', () => {
      const t = tableOf(36);

      expect(t.byId.get('f1.row_count')!.value).toBe(36);
      expect(t.byId.get('f1.issues.sum')!.value).toBe((36 * 37) / 2);
      // Aggregates cover all rows, not only the listed ones
      expect(t.byId.get('f1.issues.min')!.value).toBe(1);
      expect(t.byId.get('f1.issues.max')!.value).toBe(36);
      expect(t.byId.get('f1.cost.avg')!.value).toBe(18500);
      expect(t.byId.get('f1.rows.count')!.formatted).toBe('36');
      expect(t.byId.get('f1.rows.shown')!.formatted).toBe('10');
      expect(t.byId.get('f1.rows.not_shown')!.formatted).toBe('26');
      expect(t.head).toEqual({ shown: 10, total: 36, notShown: 26, truncated: false });

      expect(SLOT_HEAD_ROWS).toBe(10);
      expect(cellRows(t)).toEqual(firstRows);
      expect(t.slots.filter((s) => s.kind === 'cell')).toHaveLength(40);
      expect(t.slots.some((s) => s.id.startsWith('f1.r11.'))).toBe(false);
      // The statement's order is kept
      expect(t.byId.get('f1.r1.supplier')!.formatted).toBe('Supplier 01');
      expect(t.byId.get('f1.r10.supplier')!.formatted).toBe('Supplier 10');
      expect(t.byId.get('f1.r1.cost')!.value).toBe(36000);
      expect(t.byId.get('f1.r1.share_pct')!.formatted).toBe('1.5');
      // No row-to-row or column-to-column comparison
      expect(t.slots.some((s) => ['diff', 'ratio', 'pct_change'].includes(s.kind))).toBe(false);
    });

    it('cuts a long text cell of a listed row at the text limit', () => {
      const cell = tableOf(36).byId.get('f1.r2.supplier')!;
      expect(cell.formatted).toBe(`${LONG_NAME.slice(0, TEXT_SLOT_MAX_CHARS)}…`);
      expect(cell.value).toBeNull();
    });

    it('starts above 20 rows: 21 rows are shown in part, 20 rows are as before', () => {
      expect(SLOT_CELL_MAX_ROWS).toBe(20);
      expect(tableOf(21).head).toEqual({ shown: 10, total: 21, notShown: 11, truncated: false });

      const small = tableOf(20);
      expect(small.head).toBeUndefined();
      expect(small.slots.some((s) => s.id.startsWith('f1.rows.'))).toBe(false);
      expect(cellRows(small)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      expect(small.slots.filter((s) => s.kind === 'cell')).toHaveLength(80);
    });

    it('a result cut at its row cap: the first rows, with the cut stated, and no aggregate', () => {
      const t = tableOf(25, { truncated: true });

      expect(t.head).toEqual({ shown: 10, total: 25, notShown: 15, truncated: true });
      expect(t.byId.get('f1.row_count')!.label).toContain('cut at its row cap');
      expect(t.byId.get('f1.rows.count')!.label).toBe('rows returned (the result was cut at its row cap: more rows exist)');
      expect(t.byId.get('f1.rows.not_shown')!.label).toContain('cut at its row cap');
      expect(cellRows(t)).toEqual(firstRows);
      expect(t.slots.some((s) => ['sum', 'min', 'max', 'avg'].includes(s.kind))).toBe(false);
    });

    it('takes the total from the row count when fewer rows were kept', () => {
      expect(tableOf(30, { truncated: true, rowCount: 500 }).head).toEqual({ shown: 10, total: 500, notShown: 490, truncated: true });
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
