/** Period coverage (#855): the period a query asks for against the dates the data has. */
import type { FieldTimeRange } from '../../../../ontologies/value-index/value-index.types';
import {
  asAssumedPeriod,
  assumedPeriodCaveats,
  noDataSentences,
  checkPeriodCoverage,
  combineCoverage,
  coverageOfSteps,
  hasNoData,
  noDataStatement,
  periodCoverageCaveats,
  readPeriods,
} from '../period-coverage';

const TODAY = '2026-12-25';

const dataset = (name: string, source: string, fields: Array<[string, string]>) => ({
  name,
  source,
  yaml: [
    `name: ${name}`,
    'fields:',
    ...fields.flatMap(([field, type]) => [
      `  - name: ${field}`,
      '    expression:',
      '      dialects:',
      `        - { dialect: ANSI_SQL, expression: ${field} }`,
      `    ai_context: { data_type: ${type} }`,
    ]),
  ].join('\n'),
});
const DATASETS = [
  dataset('orders', 'shop.sales.orders', [
    ['order_id', 'integer'],
    ['status', 'varchar'],
    ['order_date', 'date'],
    ['created_at', 'timestamp'],
    ['amount', 'numeric'],
  ]),
  dataset('returns', 'shop.sales.returns', [
    ['return_date', 'date'],
    ['order_id', 'integer'],
  ]),
];
const range = (over: Partial<FieldTimeRange> = {}): FieldTimeRange => ({
  dataset: 'orders',
  field: 'order_date',
  min: '2023-01-02',
  max: '2026-05-31',
  refreshedAt: '2026-12-24T03:00:00.000Z',
  ...over,
});

const sqlOf = (condition: string) => `SELECT SUM(amount) AS revenue FROM sales.orders WHERE ${condition}`;
const check = (condition: string, over: { ranges?: FieldTimeRange[]; databaseType?: string; noData?: boolean; sql?: string } = {}) =>
  checkPeriodCoverage({
    sql: over.sql ?? sqlOf(condition),
    databaseType: over.databaseType ?? 'postgresql',
    datasets: DATASETS,
    timeRanges: over.ranges ?? [range()],
    today: TODAY,
    noData: over.noData ?? false,
  });
/** The one period of a condition, as `from..to`. */
const period = (condition: string, databaseType = 'postgresql') => {
  const { periods, unread } = readPeriods({ sql: sqlOf(condition), databaseType, datasets: DATASETS, timeRanges: [], today: TODAY });
  if (unread) return 'unread';
  expect(periods).toHaveLength(1);
  return periods[0].readable ? `${periods[0].from}..${periods[0].to}` : 'not readable';
};

const LAST_QUARTER =
  "order_date >= DATE_TRUNC('quarter', CURRENT_DATE) - INTERVAL '3 months' AND order_date < DATE_TRUNC('quarter', CURRENT_DATE)";

describe('checkPeriodCoverage', () => {
  it('last quarter, counted from today, against data that ended before it: none', () => {
    expect(check(LAST_QUARTER, { noData: true })).toEqual({
      overlap: 'none',
      filters: [
        {
          dataset: 'orders',
          field: 'order_date',
          requested: { from: '2026-07-01', to: '2026-09-30' },
          covered: { min: '2023-01-02', max: '2026-05-31' },
          overlap: 'none',
          readOn: '2026-12-24',
        },
      ],
    });
  });

  it('the last 12 months, of which the data has a part: partial', () => {
    const coverage = check("order_date >= CURRENT_DATE - INTERVAL '12 months'");
    expect(coverage).toMatchObject({ overlap: 'partial', filters: [{ requested: { from: '2025-12-25', to: '2026-12-25' } }] });
    expect(periodCoverageCaveats(coverage)[0]).toBe(
      'The data covers only 2025-12-25 to 2026-05-31 of the requested period (2025-12-25 to 2026-12-25).',
    );
  });

  it('a literal range inside the data: full, with no caveat', () => {
    const coverage = check("order_date BETWEEN '2024-01-01' AND '2024-12-31'");
    expect(coverage).toMatchObject({ overlap: 'full' });
    expect(periodCoverageCaveats(coverage)).toEqual([]);
  });

  it.each([
    ['an unknown function', "order_date >= fiscal_start(CURRENT_DATE)"],
    ['a time zone', "order_date >= (CURRENT_DATE AT TIME ZONE 'Europe/Berlin')"],
    ['the latest date of the data', 'order_date >= (SELECT MAX(order_date) - 30 FROM sales.orders)'],
    ['an OR group', "(order_date < '2024-01-01' OR order_date > '2025-01-01')"],
    ['a negation', "order_date NOT BETWEEN '2024-01-01' AND '2024-12-31'"],
    ['a month with no year', 'EXTRACT(MONTH FROM order_date) = 11'],
    ['an unknown column on the same date', "order_date BETWEEN '2024-01-01' AND '2024-12-31' AND unknown_date <= CURRENT_DATE"],
  ])('what it cannot evaluate is inconclusive, never a pass: %s', (_, condition) => {
    expect(check(condition)).toMatchObject({ overlap: 'inconclusive' });
  });

  it('a statement it cannot read, a conditional aggregate and a bound from another SELECT are inconclusive', () => {
    expect(check('', { sql: "SELECT 'open" })).toEqual({ overlap: 'inconclusive', filters: [], reason: 'not_evaluated' });
    expect(check('', { sql: "SELECT SUM(CASE WHEN order_date >= '2026-07-01' THEN amount END) FROM sales.orders" })).toMatchObject({ overlap: 'inconclusive' });
    const sql =
      "WITH p AS (SELECT CURRENT_DATE - 30 AS start_day) SELECT SUM(o.amount) FROM sales.orders o CROSS JOIN p WHERE o.order_date >= p.start_day";
    expect(check('', { sql })).toMatchObject({ overlap: 'inconclusive' });
  });

  it('no date condition: null', () => {
    expect(check("status = 'paid' AND amount > 10 AND order_date IS NOT NULL")).toBeNull();
    expect(check('', { sql: 'SELECT CURRENT_DATE AS as_of, COUNT(*) FROM sales.orders' })).toBeNull();
    expect(check('', { sql: 'SELECT 1 FROM sales.orders o JOIN sales.returns r ON r.order_id = o.order_id AND r.return_date >= o.order_date' })).toBeNull();
  });

  it('no known range is range_unknown, not "no data"', () => {
    const coverage = check(LAST_QUARTER, { ranges: [], noData: true });
    expect(coverage).toMatchObject({ overlap: 'inconclusive', filters: [{ covered: { min: null, max: null }, reason: 'range_unknown' }] });
    expect(noDataStatement(coverage)).toBeNull();
    expect(periodCoverageCaveats(coverage, true)).toEqual(['Whether the data has the requested period could not be checked.']);
    expect(periodCoverageCaveats(coverage)).toEqual([]);
  });

  it('a result with data is never said to have none', () => {
    expect(check(LAST_QUARTER, { noData: false })).toMatchObject({ overlap: 'inconclusive', filters: [{ reason: 'range_outdated' }] });
  });

  it('a placeholder date is no real end of the data', () => {
    const future = check(LAST_QUARTER, { ranges: [range({ max: '9999-12-31' })], noData: true });
    expect(future).toMatchObject({ overlap: 'inconclusive', filters: [{ covered: { min: '2023-01-02', max: null }, reason: 'implausible_range' }] });
    const past = check("order_date < '2022-01-01'", { ranges: [range({ min: '1900-01-01' })], noData: true });
    expect(past).toMatchObject({ overlap: 'inconclusive', filters: [{ covered: { min: null }, reason: 'implausible_range' }] });
    // The other end still tells
    const none = check(LAST_QUARTER, { ranges: [range({ min: '1900-01-01T00:00:00' })], noData: true });
    expect(noDataStatement(none)).toBe('There is no data for 2026-07-01 to 2026-09-30. The data for orders ends on 2026-05-31.');
  });

  it('a range that was current when it was read says nothing about later days', () => {
    const stale = range({ max: '2026-11-30', refreshedAt: '2026-12-01T03:00:00.000Z' });
    expect(check("order_date >= DATE_TRUNC('month', CURRENT_DATE)", { ranges: [stale], noData: true })).toMatchObject({
      overlap: 'inconclusive',
      filters: [{ reason: 'range_outdated' }],
    });
  });

  it('today is not over, and a monthly column stands for whole months', () => {
    expect(check('order_date >= CURRENT_DATE - 30', { ranges: [range({ max: '2026-12-24' })] })).toMatchObject({ overlap: 'full' });
    const monthly = range({ min: '2024-01-01', max: '2026-11-01' });
    expect(check("order_date >= '2026-11-01' AND order_date < '2026-12-01'", { ranges: [monthly] })).toMatchObject({ overlap: 'full' });
  });

  it('compares two periods of a UNION each on its own', () => {
    const part = (from: string, to: string) => sqlOf(`order_date BETWEEN '${from}' AND '${to}'`);
    const coverage = check('', { sql: `${part('2026-07-01', '2026-09-30')} UNION ALL ${part('2026-01-01', '2026-03-31')}` });
    expect(coverage).toMatchObject({ overlap: 'partial', filters: [{ overlap: 'none' }, { overlap: 'full' }] });
    expect(noDataStatement(coverage)).toBeNull();
    expect(periodCoverageCaveats(coverage)[0]).toContain('There is no data for 2026-07-01 to 2026-09-30.');
  });

  it('reads the filter of a CTE and does not take the CTE for the dataset of its name', () => {
    const sql = `WITH orders AS (SELECT DATE_TRUNC('month', o.order_date) AS m, o.amount FROM sales.orders o WHERE ${LAST_QUARTER.replace(/order_date/g, 'o.order_date')}) SELECT m, SUM(amount) FROM orders GROUP BY m`;
    const coverage = check('', { sql, noData: true });
    expect(coverage?.filters).toHaveLength(1);
    expect(coverage).toMatchObject({ overlap: 'none', filters: [{ requested: { from: '2026-07-01', to: '2026-09-30' } }] });
  });

  it('reads the ON of a join', () => {
    const sql = "SELECT COUNT(*) FROM sales.returns r LEFT JOIN sales.orders o ON o.order_id = r.order_id AND o.order_date >= '2026-07-01' WHERE r.order_id > 5";
    expect(check('', { sql, noData: true })).toMatchObject({ overlap: 'none', filters: [{ dataset: 'orders', requested: { from: '2026-07-01', to: TODAY } }] });
  });
});

describe('the day a stored range was read, in the zone of today (#1160)', () => {
  // The data ended on the 23rd when it was read; the question starts on the 24th
  const coverageIn = (todayZone: string | undefined, refreshedAt: string) =>
    checkPeriodCoverage({
      sql: sqlOf("order_date >= '2026-12-24'"),
      databaseType: 'postgresql',
      datasets: DATASETS,
      timeRanges: [range({ max: '2026-12-23', refreshedAt })],
      today: TODAY,
      ...(todayZone ? { todayZone } : {}),
      noData: true,
    });

  it('a zone behind UTC read it the day before, so newer days may have arrived', () => {
    const at = '2026-12-25T03:00:00.000Z';
    expect(coverageIn('America/Costa_Rica', at)).toMatchObject({ overlap: 'inconclusive', filters: [{ reason: 'range_outdated', readOn: '2026-12-24' }] });
    const utc = coverageIn(undefined, at);
    expect(utc).toMatchObject({ overlap: 'none' });
    expect(utc!.filters[0]).not.toHaveProperty('readOn');
    expect(coverageIn('UTC', at)).toEqual(utc);
  });

  it('a zone ahead of UTC read it today', () => {
    const at = '2026-12-24T20:00:00.000Z';
    const tokyo = coverageIn('Asia/Tokyo', at);
    expect(tokyo).toMatchObject({ overlap: 'none' });
    expect(tokyo!.filters[0]).not.toHaveProperty('readOn');
    expect(coverageIn(undefined, at)).toMatchObject({ overlap: 'inconclusive', filters: [{ readOn: '2026-12-24' }] });
  });
});

describe('date expressions, counted from 2026-12-25', () => {
  it.each([
    [LAST_QUARTER, '2026-07-01..2026-09-30'],
    ["order_date >= date_trunc('month', now()) - interval '1 month' and order_date < date_trunc('month', now())", '2026-11-01..2026-11-30'],
    ["order_date >= (CURRENT_DATE - INTERVAL '1 year')::date AND order_date <= CURRENT_DATE", '2025-12-25..2026-12-25'],
    ["DATE_TRUNC('year', order_date) = DATE_TRUNC('year', CURRENT_DATE)", '2026-01-01..2026-12-31'],
    ["DATE_TRUNC('month', order_date) >= '2026-01-15'", '2026-02-01..null'],
    ['EXTRACT(YEAR FROM order_date) = EXTRACT(YEAR FROM CURRENT_DATE) - 1', '2025-01-01..2025-12-31'],
    ['EXTRACT(YEAR FROM order_date) = 2025 AND EXTRACT(QUARTER FROM order_date) = 2', '2025-04-01..2025-06-30'],
    ['EXTRACT(YEAR FROM order_date) IN (2024, 2025)', '2024-01-01..2025-12-31'],
    ["order_date > DATE '2024-01-31' AND '2024-03-01' > order_date", '2024-02-01..2024-02-29'],
    ["created_at > '2024-01-31' AND created_at < TIMESTAMP '2024-03-01 12:00:00'", '2024-01-31..2024-03-01'],
    ["order_date >= DATE '2026-03-31' - INTERVAL '1 month'", '2026-02-28..null'],
    ["order_date = make_date(2024, 2, 29)", '2024-02-29..2024-02-29'],
    ["order_date >= date_trunc('week', CURRENT_DATE)", '2026-12-21..null'],
  ])('postgresql: %s', (condition, expected) => expect(period(condition)).toBe(expected));

  it.each([
    [
      "order_date >= DATEADD(quarter, -1, DATE_TRUNC('quarter', CURRENT_DATE())) AND order_date < DATE_TRUNC('quarter', CURRENT_DATE())",
      '2026-07-01..2026-09-30',
    ],
    ["order_date >= DATEADD('month', -12, CURRENT_DATE)", '2025-12-25..null'],
    ['order_date BETWEEN ADD_MONTHS(CURRENT_DATE, -3) AND LAST_DAY(ADD_MONTHS(CURRENT_DATE, -1))', '2026-09-25..2026-11-30'],
    ["TO_DATE(order_date) >= TO_DATE('2024-01-01', 'YYYY-MM-DD')", '2024-01-01..null'],
    ["created_at::DATE >= CURRENT_TIMESTAMP()::DATE - 7", '2026-12-18..null'],
    ['YEAR(order_date) = YEAR(CURRENT_DATE()) - 1', '2025-01-01..2025-12-31'],
    // From the last day of a month the engines go to different days
    ["order_date >= ADD_MONTHS('2026-02-28'::DATE, 1)", 'not readable'],
  ])('snowflake: %s', (condition, expected) => expect(period(condition, 'snowflake')).toBe(expected));

  it.each([
    ['sqlserver', 'order_date >= DATEADD(month, -1, CAST(GETDATE() AS date)) AND order_date < CONVERT(date, GETDATE())', '2026-11-25..2026-12-24'],
    ['sqlserver', 'order_date > EOMONTH(GETDATE(), -2)', '2026-11-01..null'],
    ['sqlserver', "order_date >= DATETRUNC(week, GETDATE())", 'not readable'],
    ['sqlserver', 'order_date >= DATEADD(month, DATEDIFF(month, 0, GETDATE()) - 1, 0)', 'not readable'],
    ['mysql', 'order_date >= DATE_SUB(CURDATE(), INTERVAL 1 MONTH)', '2026-11-25..null'],
    ['mysql', 'order_date >= CURDATE() - 30', 'not readable'],
    ['databricks', 'order_date >= date_sub(current_date(), 7)', '2026-12-18..null'],
    ['s3', "order_date >= today() - INTERVAL 12 MONTH", '2025-12-25..null'],
  ])('%s: %s', (databaseType, condition, expected) => expect(period(condition, databaseType)).toBe(expected));
});

describe('combined coverage', () => {
  const none = check(LAST_QUARTER, { noData: true });
  const full = check("order_date >= '2024-01-01' AND order_date < '2025-01-01'");

  it('is none only when no query found data', () => {
    expect(combineCoverage([none, none])?.overlap).toBe('none');
    expect(combineCoverage([none, full])?.overlap).toBe('partial');
    expect(combineCoverage([none, null])?.overlap).toBe('partial');
    expect(combineCoverage([null])).toBeNull();
    expect(combineCoverage([full, { overlap: 'inconclusive', filters: [], reason: 'not_evaluated' }])).toMatchObject({ overlap: 'inconclusive' });
  });

  it('a result of several connections has the coverage of its parts', () => {
    const sqlResult = {} as never;
    expect(
      coverageOfSteps([
        { stepId: 1, sqlResult, partOf: 3, periodCoverage: none! },
        { stepId: 2, sqlResult, partOf: 3 },
        { stepId: 3, sqlResult, combine: {} as never },
      ])?.overlap,
    ).toBe('none');
    // A step that failed has no result to speak of
    expect(coverageOfSteps([{ stepId: 1, periodCoverage: none! }])).toBeNull();
  });

  it('says two empty periods of one field in one sentence', () => {
    const other = check("order_date BETWEEN '2026-10-01' AND '2026-11-30'", { noData: true });
    expect(noDataStatement(combineCoverage([none, other]))).toBe(
      'There is no data for 2026-07-01 to 2026-09-30 or 2026-10-01 to 2026-11-30. The data for orders covers 2023-01-02 to 2026-05-31.',
    );
  });
});

describe('hasNoData', () => {
  const sql = 'SELECT name, COALESCE(SUM(amount), 0) AS revenue FROM t GROUP BY name';
  it('takes a list of names with only zeros for no data', () => {
    expect(hasNoData(sql, ['name', 'revenue'], [['A', 0], ['B', null], ['C', '0.00']], ['name'])).toBe(true);
    expect(hasNoData(sql, ['name', 'revenue'], [['A', 0], ['B', 3]], ['name'])).toBe(false);
    expect(hasNoData(sql, ['name'], [['A']], ['name'])).toBe(false);
    expect(hasNoData(sql, ['name', 'open'], [['A', false]], ['name'])).toBe(false);
  });
});

describe('a period the question did not state (#962)', () => {
  const none = () => check(LAST_QUARTER, { noData: true })!;
  const stated = 'There is no data for 2026-07-01 to 2026-09-30. The data for orders covers 2023-01-02 to 2026-05-31.';

  it('marks every filter assumed, keeps the comparison, and leaves null and the original alone', () => {
    const original = none();
    const assumed = asAssumedPeriod(original);
    expect(assumed.overlap).toBe('none');
    expect(assumed.filters).toEqual(original.filters.map((f) => ({ ...f, assumed: true })));
    expect(original.filters[0]).not.toHaveProperty('assumed');
    expect(asAssumedPeriod(null)).toBeNull();
  });

  it('says it as a caveat, never as "there is no data for the period"', () => {
    const assumed = asAssumedPeriod(none());
    const sentence =
      'A query filtered on 2026-07-01 to 2026-09-30, a period the question did not name, and the data has nothing for it. The data for orders covers 2023-01-02 to 2026-05-31.';
    expect(noDataSentences(assumed)).toEqual([]);
    expect(noDataStatement(assumed)).toBeNull();
    expect(assumedPeriodCaveats(assumed)).toEqual([sentence]);
    expect(periodCoverageCaveats(assumed, true)).toContain(sentence);
    expect(periodCoverageCaveats(assumed, true).join(' ')).not.toContain('There is no data for');
  });

  it('a stated period is unchanged', () => {
    expect(noDataStatement(none())).toBe(stated);
    expect(assumedPeriodCaveats(none())).toEqual([]);
  });

  it('combined with a stated one, only the stated filter is a "no data" sentence', () => {
    const other = asAssumedPeriod(check("order_date >= DATE '2027-01-01'", { noData: true })!);
    const combined = combineCoverage([none(), other])!;
    expect(noDataStatement(combined)).toBe(stated);
    expect(assumedPeriodCaveats(combined)).toHaveLength(1);
  });
});
