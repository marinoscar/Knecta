import { runStepCodeChecks } from '../verifier.node';

/** The reported shape: two levels in one result through CTEs, a level column, joins after the union (#616). */
const SQL = `WITH model_cohorts AS (
  SELECT s.cls, s.manufacturer, s.model, COUNT(*) AS n FROM db.sch.sales AS s GROUP BY 1, 2, 3
), cohorts AS (
  SELECT cls, 'MANUFACTURER_MODEL' AS cohort_level, manufacturer, model, n FROM model_cohorts
  UNION ALL
  SELECT cls, 'MANUFACTURER' AS cohort_level, manufacturer, CAST(NULL AS VARCHAR) AS model, SUM(n) AS n FROM model_cohorts GROUP BY cls, manufacturer
), totals AS (
  SELECT cls, SUM(n) AS total FROM model_cohorts GROUP BY cls
), other AS (
  SELECT cls, MAX(price) AS price FROM db.sch.prices GROUP BY cls
)
SELECT c.cls, c.cohort_level, c.manufacturer, c.model, c.n, t.total, o.price
FROM cohorts AS c
JOIN totals AS t ON c.cls = t.cls
LEFT JOIN other AS o ON c.cls = o.cls
ORDER BY c.cls, c.cohort_level, c.n DESC`;

function nullKeys(models: Array<string | null>, spec: { fullSql: string; repairedSql?: string } = { fullSql: SQL }) {
  const rows = [
    ...models.map((m, i) => ['A', 'MANUFACTURER_MODEL', `F${i}`, m, 1, 9, 2]),
    ['A', 'MANUFACTURER', 'F0', null, 2, 9, 2],
    ['A', 'MANUFACTURER', 'F1', null, 2, 9, 2],
  ];
  const state = {
    databaseType: 'snowflake',
    querySpecs: [{ stepId: 1, fullSql: spec.fullSql, groupByColumns: ['cls', 'cohort_level', 'manufacturer', 'model'] }],
    stepResults: [{ stepId: 1, sqlResult: { rowCount: rows.length }, repairedSql: spec.repairedSql }],
    resultData: { 1: { columns: ['CLS', 'COHORT_LEVEL', 'MANUFACTURER', 'MODEL', 'N', 'TOTAL', 'PRICE'], rows, truncated: false } },
  } as any;
  return runStepCodeChecks(state).find((c) => c.name === 'null_keys')!;
}

describe('null_keys and subtotal rows (#616)', () => {
  it('gives no finding for the subtotal rows of the query', () => {
    const c = nullKeys(['a', 'b', 'c', 'd']);
    expect(c.outcome).toBe('ok');
    expect(c.message).toContain('Subtotal rows were left out for model.');
  });

  it('keeps the finding for nulls in the detail rows', () => {
    const c = nullKeys(['a', null, null, 'd']);
    expect(c.outcome).toBe('finding');
    expect(c.message).toContain('model (50% null outside subtotal rows)');
  });

  it('reads the repaired statement, not the generated one', () => {
    expect(nullKeys(['a', 'b', 'c', 'd'], { fullSql: 'SELECT broken FROM (', repairedSql: SQL }).outcome).toBe('ok');
    expect(nullKeys(['a', 'b', 'c', 'd'], { fullSql: SQL, repairedSql: 'SELECT cls, cohort_level, manufacturer, model FROM t' }).outcome).toBe('finding');
  });
});
