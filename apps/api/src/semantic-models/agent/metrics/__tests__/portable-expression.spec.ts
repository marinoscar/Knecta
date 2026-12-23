import { portableMetricExpression } from '../portable-expression';
import { tryParseMetricExpression } from '../metric-expression';

describe('portableMetricExpression (#563)', () => {
  it.each([
    ["COUNT(*) FILTER (WHERE orders.status = 'returned')", "COUNT(CASE WHEN orders.status = 'returned' THEN 1 END)"],
    [
      "COUNT(DISTINCT orders.order_id) FILTER (WHERE orders.status = 'returned') * 1.0 / NULLIF(COUNT(DISTINCT orders.order_id), 0)",
      "COUNT(DISTINCT CASE WHEN orders.status = 'returned' THEN orders.order_id END) * 1.0 / NULLIF(COUNT(DISTINCT orders.order_id), 0)",
    ],
    ['Sum( o."Net Amount" )  filter ( where o.a OR o.b )::numeric', 'Sum( CASE WHEN o.a OR o.b THEN o."Net Amount" END)::numeric'],
    [
      'SUM(l.q * l.p) FILTER (WHERE l.x IS NOT NULL) / NULLIF(SUM(l.q) FILTER (WHERE l.x IN (1, 2)), 0)',
      'SUM(CASE WHEN l.x IS NOT NULL THEN l.q * l.p END) / NULLIF(SUM(CASE WHEN l.x IN (1, 2) THEN l.q END), 0)',
    ],
    [
      "COALESCE(AVG(CASE WHEN o.a = 1 THEN o.b ELSE 0 END) FILTER (WHERE o.c <> 'it''s FILTER (WHERE x)'), 0)",
      "COALESCE(AVG(CASE WHEN o.c <> 'it''s FILTER (WHERE x)' THEN CASE WHEN o.a = 1 THEN o.b ELSE 0 END END), 0)",
    ],
    ['count_if(o.a OR o.b) FILTER (WHERE o.c)', 'count_if((o.a OR o.b) AND (o.c))'],
  ])('rewrites %s', (from, to) => {
    expect(portableMetricExpression(from)).toBe(to);
    expect(tryParseMetricExpression(to)).toHaveProperty('ast');
    expect(portableMetricExpression(to)).toBe(to);
  });

  it.each([
    ['no filter', 'SUM(o.a)  /  COUNT( * )'],
    ['the words in a string', "COUNT(CASE WHEN o.a = 'FILTER (WHERE b)' THEN 1 END)"],
    ['several arguments', 'COUNT(DISTINCT o.a, o.b) FILTER (WHERE o.c = 1)'],
    ['one filter with no exact form', 'SUM(o.a) FILTER (WHERE o.c = 1) + COUNT(o.a, o.b) FILTER (WHERE o.c = 1)'],
    ['text that does not parse', 'SUM(o.a) FILTER (WHERE o.c = (SELECT 1))'],
    ['a window', 'SUM(o.a) FILTER (WHERE o.c = 1) OVER ()'],
    ['empty', ''],
  ])('leaves %s unchanged', (_name, text) => {
    expect(portableMetricExpression(text)).toBe(text);
  });
});

const REPORTED: Array<[string, string, string]> = [
  [
    'cost per work order',
    'SUM(WORK_ORDER.TOTAL_COST_USD) / NULLIF(COUNT(DISTINCT WORK_ORDER.WORK_ORDER_ID) FILTER (WHERE WORK_ORDER.TOTAL_COST_USD IS NOT NULL), 0)',
    'SUM(WORK_ORDER.TOTAL_COST_USD) / NULLIF(COUNT(DISTINCT CASE WHEN WORK_ORDER.TOTAL_COST_USD IS NOT NULL THEN WORK_ORDER.WORK_ORDER_ID END), 0)',
  ],
  [
    'cost variance',
    'SUM(P.COSTCALC - P.ESTCOST) FILTER (WHERE P.COSTCALC IS NOT NULL AND P.ESTCOST IS NOT NULL)',
    'SUM(CASE WHEN P.COSTCALC IS NOT NULL AND P.ESTCOST IS NOT NULL THEN P.COSTCALC - P.ESTCOST END)',
  ],
  [
    'on-time rate',
    'COUNT(DISTINCT W.ID) FILTER (WHERE W.END_TS IS NOT NULL AND W.DUE IS NOT NULL AND CAST(W.END_TS AS DATE) <= W.DUE) * 1.0 / NULLIF(COUNT(DISTINCT W.ID) FILTER (WHERE W.END_TS IS NOT NULL AND W.DUE IS NOT NULL), 0)',
    'COUNT(DISTINCT CASE WHEN W.END_TS IS NOT NULL AND W.DUE IS NOT NULL AND CAST(W.END_TS AS DATE) <= W.DUE THEN W.ID END) * 1.0 / NULLIF(COUNT(DISTINCT CASE WHEN W.END_TS IS NOT NULL AND W.DUE IS NOT NULL THEN W.ID END), 0)',
  ],
  ['average failure hours', 'AVG(F.HOURS) FILTER (WHERE F.IS_FAIL = TRUE)', 'AVG(CASE WHEN F.IS_FAIL = TRUE THEN F.HOURS END)'],
  ['total failure hours', 'SUM(F.HOURS) FILTER (WHERE F.IS_FAIL = TRUE)', 'SUM(CASE WHEN F.IS_FAIL = TRUE THEN F.HOURS END)'],
];

describe('the five formulas of the report (#563)', () => {
  it.each(REPORTED)('%s becomes CASE WHEN and parses', (_name, from, to) => {
    expect(portableMetricExpression(from)).toBe(to);
    expect(to).not.toMatch(/\bFILTER\b/i);
    expect(tryParseMetricExpression(to)).toHaveProperty('ast');
  });
});

let duckdb: typeof import('duckdb') | null = null;
try {
  duckdb = require('duckdb');
} catch {
  duckdb = null;
}

(duckdb ? describe : describe.skip)('rewritten formulas give the same result on DuckDB (#563)', () => {
  let db: any;
  const all = (sql: string) =>
    new Promise<any[]>((resolve, reject) => db.all(sql, (e: Error | null, rows: any[]) => (e ? reject(e) : resolve(rows))));

  // NULLs, duplicate ids and values, false and NULL flags
  const DATA: Record<string, [string, string]> = {
    WORK_ORDER: ['WORK_ORDER_ID INT, TOTAL_COST_USD DOUBLE', '(1, 10), (1, 10), (2, NULL), (3, 5), (NULL, 7), (4, 0)'],
    P: ['COSTCALC DOUBLE, ESTCOST DOUBLE', '(10, 4), (10, 4), (NULL, 3), (8, NULL), (NULL, NULL), (1, 9)'],
    W: [
      'ID INT, END_TS TIMESTAMP, DUE DATE',
      "(1, '2024-01-02 23:00:00', '2024-01-02'), (1, '2024-01-02 23:00:00', '2024-01-02'), (2, '2024-01-05 00:00:00', '2024-01-01'), (3, NULL, '2024-01-01'), (4, '2024-01-01 00:00:00', NULL)",
    ],
    F: ['HOURS DOUBLE, IS_FAIL BOOLEAN', '(2, TRUE), (2, TRUE), (NULL, TRUE), (9, FALSE), (4, NULL)'],
    T: ['"Net Amount" DOUBLE, a BOOLEAN, b BOOLEAN, s VARCHAR', "(1, TRUE, FALSE, 'x'), (1, FALSE, TRUE, 'FILTER (WHERE y)'), (3, NULL, TRUE, NULL), (NULL, TRUE, TRUE, 'x'), (5, FALSE, NULL, 'x')"],
  };
  const OTHERS: Array<[string, string]> = [
    ['T', 'SUM(T."Net Amount") FILTER (WHERE T.a OR T.b)'],
    ['T', 'COUNT(*) FILTER (WHERE T.a OR T.b)'],
    ['T', 'COUNT(*) FILTER (WHERE T."Net Amount" > 100)'],
    ['T', "COUNT(*) FILTER (WHERE T.s <> 'FILTER (WHERE y)')"],
    ['T', 'COUNT(DISTINCT T."Net Amount") FILTER (WHERE T.b) + SUM(T."Net Amount") FILTER (WHERE T.a)'],
    ['T', "COALESCE(MAX(T.\"Net Amount\") FILTER (WHERE T.s = 'none'), -1)"],
  ];
  const CASES: Array<[string, string]> = [...REPORTED.map(([, from]) => [from.match(/\b(WORK_ORDER|P|W|F)\./)![1], from] as [string, string]), ...OTHERS];

  beforeAll(async () => {
    db = new duckdb!.Database(':memory:');
    for (const [name, [columns, values]] of Object.entries(DATA)) {
      await all(`CREATE TABLE ${name} (${columns})`);
      await all(`INSERT INTO ${name} VALUES ${values}`);
    }
  });
  afterAll((done) => db.close(() => done()));

  // DuckDB's count_if is NULL over no rows, so this one is not identical there:
  // where the filter leaves no row, the rewrite counts 0 (as COUNT_IF on Snowflake does)
  it('count_if with a filter differs only where no row is left: 0 instead of NULL', async () => {
    const from = 'count_if(T.a) FILTER (WHERE T.b)';
    const to = portableMetricExpression(from);
    expect(to).toBe('count_if((T.a) AND (T.b))');
    expect(await all(`SELECT ${to} AS v FROM T`)).toEqual(await all(`SELECT ${from} AS v FROM T`));
    const allFalse = 'FROM T WHERE T.b = FALSE';
    expect(await all(`SELECT ${from} AS v ${allFalse}`)).toEqual([{ v: null }]);
    expect(await all(`SELECT ${to} AS v ${allFalse}`)).toEqual([{ v: 0n }]);
  });

  it.each(CASES)('%s: %s', async (table, from) => {
    const to = portableMetricExpression(from);
    expect(to).not.toBe(from);
    // All rows, no row at all, and groups that may hold no matching row
    for (const tail of [`FROM ${table}`, `FROM ${table} WHERE 1 = 0`]) {
      expect(await all(`SELECT ${to} AS v ${tail}`)).toEqual(await all(`SELECT ${from} AS v ${tail}`));
    }
    const column = DATA[table][0].split(/ (?:INT|DOUBLE)/)[0];
    const grouped = (e: string) => `SELECT ${column} AS g, ${e} AS v FROM ${table} GROUP BY 1 ORDER BY 1 NULLS LAST`;
    expect(await all(grouped(to))).toEqual(await all(grouped(from)));
  });
});
