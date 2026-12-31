/**
 * DA3.4 (#171): the answer numbers check — extraction, support and the narrow fail rule.
 */

import {
  ANSWER_CHECK_MAX_ROW_CHARS,
  buildRowFallbackAnswer,
  checkAnswerNumbers,
  extractNumbers,
  isSupported,
  supportedValues,
} from '../answer-numbers';
import { StepResultData } from '../../types';

const data = (columns: string[], rows: unknown[][], extra: Partial<StepResultData> = {}): StepResultData => ({
  columns,
  rows,
  rowCount: rows.length,
  truncated: false,
  ...extra,
});

const values = (text: string, ignore: string[] = []) => extractNumbers(text, ignore).map((n) => n.value);

describe('extractNumbers', () => {
  it('reads thousands separators and decimals', () => {
    expect(extractNumbers('Revenue was 1,234.5 in total.')).toEqual([
      { raw: '1,234.5', value: 1234.5, step: 0.1, percent: false },
    ]);
  });

  it('reads percent signs and the word percent', () => {
    const [a, b] = extractNumbers('Margin is 12% and growth 3.5 percent.');
    expect(a).toMatchObject({ value: 12, percent: true, step: 1 });
    expect(b).toMatchObject({ value: 3.5, percent: true, step: 0.1 });
  });

  it('reads currency symbols with suffixes', () => {
    const [n] = extractNumbers('Sales reached $3.2M last quarter.');
    expect(n.value).toBeCloseTo(3_200_000);
    expect(n.step).toBeCloseTo(100_000);
  });

  it('reads k suffixes and spelled-out multipliers', () => {
    expect(values('About 4k orders')).toEqual([4000]);
    expect(values('About 1.5 million orders')).toEqual([1_500_000]);
  });

  it('reads numbers in markdown tables and bold text', () => {
    expect(values('| West | **587** |\n| East | 17,999 |')).toEqual([587, 17999]);
  });

  it('ignores four-digit years from 1900 to 2100', () => {
    expect(values('In 2024 revenue was 587, up from 1999.')).toEqual([587]);
    // Not a year: outside the range, or written as an amount
    expect(values('We sold 2500 units for $2024')).toEqual([2500, 2024]);
  });

  it('ignores dates and times', () => {
    expect(values('Between 2024-01-15 and 15/03/2024, on March 5 and 5th of June at 10:30, we had 587.')).toEqual([587]);
  });

  it('ignores ordinals and list numbering', () => {
    expect(values('1. West: 587\n2) East: 412\nThe 21st store ranked 3rd.')).toEqual([587, 412]);
  });

  it('ignores numbers that appear in the question, the SQL or the caveats', () => {
    expect(values('Of the top 25 customers, 587 ordered; showing the first 500 rows.', [
      'Who are the top 25 customers?',
      'SELECT * FROM t LIMIT 25',
      'Step 1: showing the first 500 rows',
    ])).toEqual([587]);
  });

  it('ignores integers 0 to 10', () => {
    expect(values('There are 3 regions and 10 stores; 0 returns; 11 days.')).toEqual([11]);
  });

  it('ignores numbers glued to letters', () => {
    expect(values('Q3 FY2024 v2 grew 10x to 587')).toEqual([587]);
  });

  it('reads negative numbers', () => {
    expect(values('Profit was -45.5 this month')).toEqual([-45.5]);
  });
});

describe('isSupported / supportedValues', () => {
  const sales = data(['region', 'units', 'revenue'], [
    ['West', 12, '588.80'],
    ['East', 30, 411.2],
  ]);
  const support = supportedValues([sales]);
  const ok = (text: string) => extractNumbers(text).every((n) => isSupported(n, support));

  it('supports an exact cell', () => expect(ok('West made 411.2')).toBe(true));
  it('supports a cell rounded to the written precision', () => {
    expect(ok('West made 588.8')).toBe(true);
    expect(ok('West made 589')).toBe(true);
    expect(ok('West made 0.59k')).toBe(true);
  });
  it('supports the row count', () => {
    const many = data(['id', 'v'], Array.from({ length: 37 }, (_, i) => [`r${i}`, 1000 + i * 7]));
    const s = supportedValues([many]);
    expect(extractNumbers('There are 37 rows').every((n) => isSupported(n, s))).toBe(true);
  });
  it('supports a column sum, min, max and average', () => {
    expect(ok('Total revenue was 1,000')).toBe(true);
    expect(ok('42 units in all')).toBe(true);
    expect(ok('an average of 500 per region')).toBe(true);
  });
  it('supports a difference and a ratio in a short result', () => {
    expect(ok('West made 177.6 more than East')).toBe(true);
    expect(ok('East sold 2.5 times as many units')).toBe(true);
    expect(ok('East sold 150% more units')).toBe(true);
    expect(ok('West has 58.9% of revenue')).toBe(true);
  });
  it('supports a ratio between columns of the same row', () => {
    // 588.80 / 12 = 49.07 per unit
    expect(ok('West earned 49.07 per unit')).toBe(true);
  });
  it('a figure 5% off is unsupported', () => {
    // 588.80 * 1.05 = 618.24
    expect(ok('West made 618.24')).toBe(false);
  });
  it('a percent can match a fraction cell', () => {
    const rate = supportedValues([data(['region', 'rate'], [['West', 0.1234], ['East', 0.5]])]);
    expect(extractNumbers('West converts 12.3%').every((n) => isSupported(n, rate))).toBe(true);
  });
  it('does not derive pairwise values for results above 20 rows', () => {
    const rows = Array.from({ length: 21 }, (_, i) => [`r${i}`, 1000 + i * 37]);
    const s = supportedValues([data(['k', 'v'], rows)]);
    // 1000 + 20*37 = 1740; 1740 - 1037 = 703 is a pairwise difference only
    expect(extractNumbers('a gap of 703').every((n) => isSupported(n, s))).toBe(false);
  });
});

describe('checkAnswerNumbers', () => {
  // NVIDIA's documented case: the prose describes a different query
  const asn = [data(['asn_count', 'total_units'], [[17999, 9550743]])];

  it('fails an answer that cites only unsupported numbers', () => {
    const r = checkAnswerNumbers({ answer: 'There is 1 ASN with a total of 587 units.', steps: asn });
    expect(r).toEqual({ outcome: 'fail', cited: 1, supported: 0 });
  });

  it('passes an answer citing one row value plus an extra figure (the documented trade)', () => {
    const r = checkAnswerNumbers({
      answer: 'There are 17,999 ASNs, roughly 12,345 more than last year.',
      steps: asn,
    });
    expect(r).toEqual({ outcome: 'ok', cited: 2, supported: 1 });
  });

  it('passes an answer that cites no number', () => {
    expect(checkAnswerNumbers({ answer: 'West leads.', steps: asn }).outcome).toBe('ok');
  });

  it('is not applicable without data steps or numeric rows', () => {
    expect(checkAnswerNumbers({ answer: 'It is 587.', steps: [] })).toMatchObject({ outcome: 'not_applicable', reason: 'no_data_steps' });
    expect(checkAnswerNumbers({ answer: 'It is 587.', steps: [data(['name'], [['West'], ['East']])] })).toMatchObject({
      outcome: 'not_applicable',
      reason: 'no_numeric_rows',
    });
  });

  it('is not applicable when the result was truncated at the row cap', () => {
    const r = checkAnswerNumbers({ answer: 'It is 587.', steps: [data(['v'], [[1000]], { truncated: true, rowCount: 500 })] });
    expect(r).toMatchObject({ outcome: 'not_applicable', reason: 'truncated' });
  });

  it('is not applicable when the rows exceed the size limit', () => {
    const rows = Array.from({ length: 400 }, (_, i) => [`a long label for row number ${i} of the result`, i * 1000 + 0.123]);
    expect(JSON.stringify(rows).length).toBeGreaterThan(ANSWER_CHECK_MAX_ROW_CHARS);
    const r = checkAnswerNumbers({ answer: 'It is 587.', steps: [data(['k', 'v'], rows)] });
    expect(r).toMatchObject({ outcome: 'not_applicable', reason: 'oversized' });
  });

  it('counts Python step output as supported', () => {
    const r = checkAnswerNumbers({ answer: 'The forecast is 812.4.', steps: asn, supportedText: ['forecast: 812.4'] });
    expect(r.outcome).toBe('ok');
  });

  it('accepts bigint and numeric-string cells', () => {
    const r = checkAnswerNumbers({ answer: 'Total of 9,550,743 units.', steps: [data(['n'], [[BigInt(9550743)]])] });
    expect(r.outcome).toBe('ok');
  });
});

describe('buildRowFallbackAnswer', () => {
  it('writes a lead, one column = value line per row, at most 10 rows, then the caveats', () => {
    const rows = Array.from({ length: 14 }, (_, i) => [`r${i}`, i * 10]);
    const text = buildRowFallbackAnswer([{ stepId: 1, data: data(['region', 'revenue'], rows) }], ['Caveat A']);
    const lines = text.split('\n');
    expect(lines[0]).toBe('Result of the query:');
    const rowLines = lines.filter((l) => l.startsWith('- region = '));
    expect(rowLines).toHaveLength(10);
    expect(rowLines[0]).toBe('- region = r0, revenue = 0');
    expect(text).toContain('Showing 10 of 14 rows.');
    expect(text.endsWith('**Caveats**\n- Caveat A')).toBe(true);
  });
});

describe('a percent written for a fraction (NF.8)', () => {
  const steps = [{ columns: ['region', 'share'], rows: [['EU', 0.125], ['US', 0.875]], rowCount: 2, truncated: false }];

  it('counts 12.5% as supported by the row value 0.125', () => {
    expect(checkAnswerNumbers({ answer: 'EU holds 12.5% of the total.', steps })).toEqual({ outcome: 'ok', cited: 1, supported: 1 });
  });

  it('counts a fraction with no other support as supported too', () => {
    // One cell only: no sum, difference or ratio could give 12.5
    const one = [{ columns: ['share'], rows: [[0.125]], rowCount: 1, truncated: false }];
    expect(checkAnswerNumbers({ answer: 'The share is 12.5%.', steps: one })).toEqual({ outcome: 'ok', cited: 1, supported: 1 });
  });
});
