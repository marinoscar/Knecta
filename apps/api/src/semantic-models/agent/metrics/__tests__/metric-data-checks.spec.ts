/**
 * #1345: the two checks that count rows after a dry run that passed,
 * `fan_out` and `filter_values`, with a runner that answers the counts.
 */
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../../common/schemas/settings.schema';
import { buildFanOutSql, buildFilterValuesSql } from '../../../../benchmarks/generated/semantic-model-score';
import {
  checkMetric,
  CheckMetricsOptions,
  MAX_FILTER_VALUES_CHECKED,
  MetricCheckContext,
  MetricDryRunner,
  ProposedMetric,
} from '../metric-checks';
import { RETAIL_DATASETS, RETAIL_PROFILES, RETAIL_RELATIONSHIPS } from './mock1-fixture';

const ctx: MetricCheckContext = { datasets: RETAIL_DATASETS, relationships: RETAIL_RELATIONSHIPS, profiles: RETAIL_PROFILES };

const metric = (expression: string): ProposedMetric => ({ name: 'm', expression, description: '', question: 'q?', datasets: [], synonyms: [] });

/** Repeats rows of `orders` when joined to its lines; counting the key of a line is no sum of it. */
const PER_LINE = 'SUM(CASE WHEN order_lines.quantity > 0 THEN orders.tax_amount END)';
const PRODUCT = 'SUM(orders.tax_amount * order_lines.quantity)';
const byStatus = (values: string) => `COUNT(DISTINCT CASE WHEN orders.status IN (${values}) THEN orders.order_id END)`;

/** `counts` answers a counting statement; the dry run of the formula gives `value`. */
function warehouse(counts: (sql: string) => number[] | 'fails' | 'no_row' | 'throws', value: 'value' | 'null' = 'value') {
  const sent: string[] = [];
  const run: MetricDryRunner = async (sql, _datasets, onRow) => {
    sent.push(sql);
    if (/AS metric_value FROM /.test(sql)) return { ok: true, rows: 1, firstValueNull: value === 'null', ms: 1 };
    const answer = counts(sql);
    if (answer === 'throws') throw new Error('connection lost near SECRET');
    if (answer === 'fails') return { ok: false, stage: 'execute', transient: true, ms: 1, error: 'timeout near SECRET' };
    if (answer !== 'no_row') onRow?.(answer.map(String));
    return { ok: true, rows: 1, firstValueNull: false, ms: 2 };
  };
  const statements = () => sent.filter((s) => !/AS metric_value FROM /.test(s));
  return { run, sent, statements };
}

const check = (expression: string, run: MetricDryRunner, opts: Partial<CheckMetricsOptions> = {}, context = ctx) =>
  checkMetric(metric(expression), context, { dryRunEnabled: true, dryRun: run, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS, ...opts });

describe('the fan-out check (#1345)', () => {
  it('counts the measured dataset joined to the others without dropping a row, against its own rows', () => {
    const built = buildFanOutSql(
      { semantic_model: [{ name: 'm', datasets: RETAIL_DATASETS, relationships: RETAIL_RELATIONSHIPS, metrics: [] }] },
      { name: 'm', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(order_lines.quantity) + COUNT(customers.postal_code)' }] } },
      ['customers'],
    );
    // From `customers` outwards, although the metric is evaluated from `order_lines`
    expect(built).toEqual({
      sql:
        'SELECT (SELECT COUNT(*) FROM retail.customers AS customers ' +
        'LEFT JOIN retail.orders AS orders ON orders.customer_id = customers.customer_id ' +
        'LEFT JOIN retail.order_lines AS order_lines ON order_lines.order_id = orders.order_id) AS joined_1, ' +
        '(SELECT COUNT(*) FROM retail.customers AS customers) AS measured_1',
    });
  });

  it('fails a metric whose measured rows are repeated, with both counts', async () => {
    const w = warehouse(() => [25, 10]);
    const outcome = await check(PER_LINE, w.run);
    expect(outcome).toMatchObject({ kept: false, checkStatus: 'failed', reasonCode: 'fan_out' });
    expect(outcome.evidence.checks.fan_out).toBe('failed');
    expect(outcome.evidence.fanOut).toEqual({ outcome: 'failed', dataset: 'orders', joinedRows: 25, measuredRows: 10, ms: 2 });
    expect(w.statements()).toHaveLength(1);
  });

  it('passes a metric whose join repeats nothing', async () => {
    const outcome = await check(PER_LINE, warehouse(() => [10, 10]).run);
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'passed' });
    expect(outcome.evidence.fanOut).toMatchObject({ outcome: 'passed', dataset: 'orders', joinedRows: 10, measuredRows: 10 });
  });

  it('passes an aggregate over two datasets when one of them is not repeated, and fails when both are', async () => {
    // Counts in the order the formula names them: orders (joined, own), order_lines (joined, own)
    const one = await check(PRODUCT, warehouse(() => [25, 10, 25, 25]).run);
    expect(one).toMatchObject({ kept: true, checkStatus: 'passed' });
    expect(one.evidence.fanOut).toMatchObject({ dataset: 'order_lines', joinedRows: 25, measuredRows: 25 });
    const both = await check(PRODUCT, warehouse(() => [25, 10, 30, 25]).run);
    expect(both).toMatchObject({ kept: false, reasonCode: 'fan_out' });
    // The less repeated of the two is told
    expect(both.evidence.fanOut).toMatchObject({ dataset: 'order_lines', joinedRows: 30, measuredRows: 25 });
  });

  it('sends nothing for one dataset, or for aggregates a repeated row does not change', async () => {
    for (const expression of ['SUM(CASE WHEN orders.order_id > 0 THEN orders.tax_amount END)', 'COUNT(DISTINCT CASE WHEN order_lines.quantity > 0 THEN orders.order_id END) + MAX(orders.tax_amount)']) {
      const w = warehouse(() => 'fails');
      const outcome = await check(expression, w.run);
      expect(outcome.evidence.checks.fan_out).toBe('passed');
      expect(outcome.checkStatus).toBe('passed');
      expect(w.statements()).toEqual([]);
    }
  });

  it.each(['fails', 'no_row', 'throws'] as const)('is inconclusive, never passed, when the count %s', async (how) => {
    const outcome = await check(PER_LINE, warehouse(() => how).run);
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: 'fan_out_not_checked' });
    expect(outcome.evidence.fanOut).toEqual({ outcome: 'inconclusive', reason: 'dry_run_error' });
    expect(JSON.stringify(outcome.evidence)).not.toContain('SECRET');
  });
});

describe('the filter values check (#1345)', () => {
  it('counts each value over the whole table, with the functions around the column', () => {
    const built = buildFilterValuesSql(
      { semantic_model: [{ name: 'm', datasets: RETAIL_DATASETS }] },
      [{ dataset: 'orders', column: 'status', wrappers: ['lower', 'trim'], value: "o'neil" }],
    );
    expect(built).toEqual({ sql: "SELECT (SELECT COUNT(*) FROM retail.orders WHERE LOWER(TRIM(status)) = 'o''neil') AS value_1" });
  });

  it('passes a value the column holds', async () => {
    const w = warehouse(() => [7]);
    const outcome = await check(byStatus("'returned'"), w.run);
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'passed' });
    expect(outcome.evidence.filterValues).toEqual({ outcome: 'passed', checked: 1, unknown: 0, ms: 2 });
    expect(w.statements()).toHaveLength(1);
  });

  it('keeps a metric with a value the column does not hold, as inconclusive, and never records the value', async () => {
    const outcome = await check(byStatus("'returned', 'SECRET'"), warehouse(() => [7, 0]).run);
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: 'filter_value_unknown' });
    expect(outcome.evidence.checks.filter_values).toBe('inconclusive');
    expect(outcome.evidence.filterValues).toEqual({ outcome: 'inconclusive', checked: 2, unknown: 1, fields: ['orders.status'], ms: 2 });
    expect(JSON.stringify(outcome.evidence)).not.toContain('SECRET');
  });

  it('fails a metric that returns nothing because of such a value', async () => {
    const unknown = await check(byStatus("'SECRET'"), warehouse(() => [0], 'null').run);
    expect(unknown).toMatchObject({ kept: false, checkStatus: 'failed', reasonCode: 'filter_value_unknown' });
    const known = await check(byStatus("'returned'"), warehouse(() => [7], 'null').run);
    expect(known).toMatchObject({ kept: false, reasonCode: 'returns_null' });
  });

  it('is inconclusive when the values could not be looked up', async () => {
    const outcome = await check(byStatus("'returned'"), warehouse(() => 'throws').run);
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: 'filter_values_not_checked' });
    expect(outcome.evidence.filterValues).toEqual({ outcome: 'inconclusive', reason: 'dry_run_error', checked: 0, unknown: 0, notChecked: 1 });
    expect(JSON.stringify(outcome.evidence)).not.toContain('SECRET');
  });

  it('reads no column that a deny pattern names, none without patterns, and none that is not text', async () => {
    const cases: Array<[string, Partial<CheckMetricsOptions>]> = [
      ["COUNT(DISTINCT CASE WHEN customers.postal_code = '28001' THEN customers.customer_id END)", { denyPatterns: ['postal'] }],
      [byStatus("'returned'"), { denyPatterns: undefined }],
      ["COUNT(DISTINCT CASE WHEN orders.tax_amount = '1' THEN orders.order_id END)", {}],
      // A backslash is an escape on some warehouses and a character on others
      [byStatus("'a\\b'"), {}],
    ];
    for (const [expression, opts] of cases) {
      const w = warehouse(() => 'fails');
      const outcome = await check(expression, w.run, opts);
      expect(outcome.evidence.filterValues).toEqual({ outcome: 'not_run', checked: 0, unknown: 0, notChecked: 1 });
      expect(outcome.evidence.checks.filter_values).toBe('not_run');
      expect(w.statements()).toEqual([]);
    }
  });

  it(`looks up at most ${MAX_FILTER_VALUES_CHECKED} values and says how many it left`, async () => {
    const values = Array.from({ length: MAX_FILTER_VALUES_CHECKED + 3 }, (_, i) => `'v${i}'`).join(', ');
    const w = warehouse((sql) => Array.from({ length: sql.match(/AS value_/g)!.length }, () => 1));
    const outcome = await check(byStatus(values), w.run);
    expect(w.statements()).toHaveLength(1);
    expect(w.statements()[0].match(/AS value_/g)).toHaveLength(MAX_FILTER_VALUES_CHECKED);
    expect(outcome.evidence.filterValues).toMatchObject({ outcome: 'passed', checked: MAX_FILTER_VALUES_CHECKED, notChecked: 3 });
  });

  it('sends nothing for a formula without a text filter', async () => {
    const w = warehouse(() => 'fails');
    const outcome = await check("COUNT(DISTINCT CASE WHEN orders.status <> '' THEN orders.order_id END)", w.run);
    expect(outcome.evidence.filterValues).toBeUndefined();
    expect(outcome.evidence.checks.filter_values).toBe('passed');
    expect(w.statements()).toEqual([]);
  });
});
