import {
  metricFragment,
  applyDefaultAggregations,
  checkMetricStatic,
  checkMetrics,
  createValidatedMetricDryRunner,
  MetricCheckContext,
  MetricDryRunner,
  ProposedMetric,
} from '../metric-checks';
import { normaliseMetricAst, parseMetricExpression, tryParseMetricExpression } from '../metric-expression';
import { sanitiseProposedMetrics } from '../propose-metrics-output';
import { readKnectaExtension } from '../../osi/knecta-extensions';
import { withMetricOutcomes } from '../../../elements/metric-elements';
import { MOCK1_KEPT, MOCK1_METRICS, MOCK1_REJECTED, RETAIL_DATASETS, RETAIL_PROFILES, RETAIL_RELATIONSHIPS } from './mock1-fixture';

const ctx: MetricCheckContext = { datasets: RETAIL_DATASETS, relationships: RETAIL_RELATIONSHIPS, profiles: RETAIL_PROFILES };

const metric = (expression: string, name = 'm'): ProposedMetric => ({
  name,
  expression,
  description: '',
  question: 'A question?',
  datasets: [],
  synonyms: [],
});

const check = (expression: string, c: MetricCheckContext = ctx, kept?: Map<string, string>) => checkMetricStatic(metric(expression), c, kept);

const REVENUE = 'SUM(order_lines.quantity * order_lines.unit_price)';
const okRunner: MetricDryRunner = async () => ({ ok: true, rows: 1, firstValueNull: false, ms: 3 });

describe('metric expression parser (SMQ.8)', () => {
  it.each([
    REVENUE,
    "COUNT(DISTINCT orders.order_id) FILTER (WHERE orders.status = 'returned') * 1.0 / NULLIF(COUNT(DISTINCT orders.order_id), 0)",
    'SUM(CASE WHEN orders.status IN (\'a\', \'b\') THEN orders.tax_amount ELSE 0 END)',
    'CAST(SUM(orders.tax_amount) AS numeric(12,2)) / COUNT(*)',
    'SUM(orders.tax_amount)::double precision / NULLIF(COUNT(*), 0)',
    'AVG("orders"."tax_amount") - MIN(orders.tax_amount)',
    "COUNT(*) FILTER (WHERE orders.status NOT LIKE 'x%' AND orders.store_id IS NOT NULL AND orders.tax_amount BETWEEN 1 AND 2)",
  ])('parses %s', (text) => {
    expect(tryParseMetricExpression(text)).toHaveProperty('ast');
  });

  it.each([
    ['SUM(orders.tax_amount', 'unexpected_end'],
    ['SUM(orders.tax_amount ) )', 'unexpected_token'],
    ['SELECT SUM(orders.tax_amount) FROM orders', 'clause_not_allowed'],
    ['SUM(orders.tax_amount); DROP TABLE orders', 'not_a_single_expression'],
    ['SUM(orders.tax_amount) -- note', 'comment_not_allowed'],
    ['orders.tax_amount * 2', 'no_aggregate'],
    ['SUM(SUM(orders.tax_amount))', 'nested_aggregate'],
    ['SUM(orders.tax_amount) OVER (PARTITION BY orders.store_id)', 'window_not_allowed'],
    ['SUM(orders.tax_amount) + orders.store_id', 'column_outside_aggregate'],
    ['SUM((SELECT 1))', 'subquery_not_allowed'],
    ["SUM(orders.tax_amount) + 'unterminated", 'unterminated_string'],
  ])('refuses %s (%s)', (text, reason) => {
    expect(tryParseMetricExpression(text)).toEqual({ error: reason });
  });

  it('normalises case, spacing and keywords', () => {
    const a = normaliseMetricAst(parseMetricExpression('count( distinct ORDERS.order_id )'), (p) => p.join('.').toLowerCase());
    const b = normaliseMetricAst(parseMetricExpression('COUNT(DISTINCT orders.order_id)'), (p) => p.join('.').toLowerCase());
    expect(a).toBe(b);
  });
});

describe('check_metrics: one failing and one passing expression per check (SMQ.8)', () => {
  it('parses → parse_error', () => {
    expect(check('SUM(orders.tax_amount').reasonCode).toBe('parse_error');
    expect(check('SUM(orders.tax_amount').evidence.parseReason).toBe('unexpected_end');
    const ok = check(REVENUE);
    expect(ok.reasonCode).toBeUndefined();
    expect(ok.evidence.checks.parses).toBe('passed');
  });

  it('columns_exist → column_missing (names only, no value)', () => {
    const bad = check('SUM(order_lines.quantity * (order_lines.unit_price - order_lines.unit_cost))');
    expect(bad.reasonCode).toBe('column_missing');
    expect(bad.evidence.missingColumns).toEqual(['order_lines.unit_cost']);
    expect(check('SUM(quantity * unit_price)').reasonCode).toBe('column_missing');
    expect(check('SUM(nowhere.quantity * order_lines.unit_price)').reasonCode).toBe('column_missing');
    expect(check(REVENUE).evidence.checks.columns_exist).toBe('passed');
    // schema.table.column resolves to the dataset by its source table
    expect(check('SUM(retail.order_lines.quantity * retail.order_lines.unit_price)').reasonCode).toBeUndefined();
  });

  it('join_path → no_join_path when no relationship of the model connects the datasets', () => {
    const expr = `${REVENUE} / NULLIF(COUNT(DISTINCT orders.order_id), 0)`;
    const bad = check(expr, { ...ctx, relationships: [] });
    expect(bad.reasonCode).toBe('no_join_path');
    expect(bad.evidence.disconnected).toEqual(['orders']);
    const ok = check(expr);
    expect(ok.evidence.checks.join_path).toBe('passed');
    expect(ok.evidence.datasetsUsed).toEqual(['order_lines', 'orders']);
  });

  it('not_key → aggregates_key for a foreign key, a primary key and a profiled-unique integer', () => {
    expect(check('SUM(orders.store_id)').evidence).toMatchObject({ field: 'orders.store_id', basis: 'foreign_key' });
    expect(check('SUM(orders.store_id)').reasonCode).toBe('aggregates_key');
    expect(check('AVG(orders.order_id) * 2').reasonCode).toBe('aggregates_key');
    const profiles = RETAIL_PROFILES.map((p) =>
      p.name === 'order_lines' ? { ...p, columns: p.columns.map((c) => (c.name === 'quantity' ? { ...c, isUnique: true } : c)) } : p,
    );
    expect(check('SUM(order_lines.quantity) / COUNT(*)', { ...ctx, profiles }).evidence.basis).toBe('profiled_unique');
    // A numeric amount that happens to be unique on the sample is not a key
    const ok = check('SUM(orders.tax_amount) / NULLIF(COUNT(*), 0)');
    expect(ok.evidence.checks.not_key).toBe('passed');
    expect(ok.reasonCode).toBeUndefined();
  });

  it.each(['integer', 'number'])('not_key → aggregates_key for a %s that was unique in the sample and repeats in the table (#775)', (dataType) => {
    const withTicket = {
      ...ctx,
      datasets: RETAIL_DATASETS.map((d) =>
        d.name === 'orders'
          ? { ...d, fields: [...(d.fields ?? []), { name: 'ticket_no', expression: { dialects: [{ dialect: 'ANSI_SQL' as const, expression: 'ticket_no' }] } }] }
          : d,
      ),
      profiles: RETAIL_PROFILES.map((p) =>
        p.name === 'orders'
          ? {
              ...p,
              columns: [...p.columns, { ...p.columns[1], name: 'ticket_no', dataType, isUnique: false }],
              uniqueKeysLeftOut: [{ column: 'ticket_no', reason: 'not_unique' as const }],
            }
          : p,
      ),
    };
    for (const aggregate of ['SUM', 'AVG']) {
      const bad = check(`${aggregate}(orders.ticket_no) / COUNT(*)`, withTicket);
      expect(bad.reasonCode).toBe('aggregates_key');
      expect(bad.evidence).toMatchObject({ field: 'orders.ticket_no', basis: 'profiled_unique' });
    }
    // An amount of the same table can be added up
    expect(check('SUM(orders.tax_amount) / NULLIF(COUNT(*), 0)', withTicket).reasonCode).toBeUndefined();
    // The column repeats, so counting it does not count entities
    expect(check('COUNT(orders.ticket_no)', withTicket).reasonCode).toBe('plain_aggregate');
  });

  it('not_code → aggregates_code for a code by name or a text column', () => {
    const bad = check('AVG(customers.postal_code)');
    expect(bad.reasonCode).toBe('aggregates_code');
    expect(bad.evidence).toMatchObject({ field: 'customers.postal_code', basis: 'name' });
    const withYear = {
      ...ctx,
      datasets: RETAIL_DATASETS.map((d) =>
        d.name === 'orders'
          ? { ...d, fields: [...(d.fields ?? []), { name: 'fiscal_year', expression: { dialects: [{ dialect: 'ANSI_SQL' as const, expression: 'fiscal_year' }] } }] }
          : d,
      ),
    };
    expect(check('SUM(orders.fiscal_year) / COUNT(*)', withYear).reasonCode).toBe('aggregates_code');
    expect(check('SUM(stores.name) / COUNT(*)').evidence.basis).toBe('text_type');
    expect(check(REVENUE).evidence.checks.not_code).toBe('passed');
  });

  it('not_plain_aggregate → plain_aggregate, with the default aggregation of the field', () => {
    const sum = check('SUM(orders.tax_amount)');
    expect(sum.reasonCode).toBe('plain_aggregate');
    expect(sum.evidence.defaultAggregation).toEqual({ field: 'orders.tax_amount', aggregation: 'sum' });
    expect(check('ROUND(AVG(order_lines.unit_price), 2)').evidence.defaultAggregation).toEqual({ field: 'order_lines.unit_price', aggregation: 'avg' });
    expect(check('COUNT(DISTINCT orders.status)').evidence.defaultAggregation).toEqual({ field: 'orders.status', aggregation: 'count_distinct' });
    expect(check('MAX(order_lines.unit_price)').evidence.defaultAggregation).toEqual({ field: 'order_lines.unit_price', aggregation: null });
    // Counting distinct keys counts entities: a measure
    expect(check('COUNT(DISTINCT orders.customer_id)').reasonCode).toBeUndefined();
    expect(check('COUNT(*)').reasonCode).toBeUndefined();
    expect(check("SUM(orders.tax_amount) FILTER (WHERE orders.status = 'paid')").reasonCode).toBeUndefined();
  });

  it('not_duplicate → duplicate of a kept metric with the same normalised expression', () => {
    const kept = new Map<string, string>();
    const first = check('COUNT(DISTINCT orders.order_id)', ctx, kept);
    kept.set(first.normalised!, 'order_count');
    const dup = check(`count( distinct retail.orders.order_id )`, ctx, kept);
    expect(dup.reasonCode).toBe('duplicate');
    expect(dup.evidence.duplicateOf).toBe('order_count');
    expect(check('COUNT(DISTINCT orders.customer_id)', ctx, kept).evidence.checks.not_duplicate).toBe('passed');
  });

  it('dry run → passed, dry_run_failed, returns_null, inconclusive', async () => {
    const run = async (runner: MetricDryRunner | undefined, enabled = true) =>
      (await checkMetrics([metric(REVENUE)], ctx, { dryRunEnabled: enabled, dryRun: runner }))[0];

    const passed = await run(okRunner);
    expect(passed).toMatchObject({ kept: true, checkStatus: 'passed' });
    expect(passed.evidence.dryRun).toEqual({ outcome: 'passed', rows: 1, ms: 3 });

    const failed = await run(async () => ({ ok: false, stage: 'validate', transient: false, ms: 1 }));
    expect(failed).toMatchObject({ kept: false, checkStatus: 'failed', reasonCode: 'dry_run_failed' });

    const nul = await run(async () => ({ ok: true, rows: 1, firstValueNull: true, ms: 1 }));
    expect(nul).toMatchObject({ kept: false, reasonCode: 'returns_null' });
    const none = await run(async () => ({ ok: true, rows: 0, firstValueNull: true, ms: 1 }));
    expect(none.reasonCode).toBe('returns_null');

    const transient = await run(async () => ({ ok: false, stage: 'execute', transient: true, ms: 1 }));
    expect(transient).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: 'dry_run_error' });
    const thrown = await run(async () => {
      throw new Error('boom');
    });
    expect(thrown).toMatchObject({ kept: true, checkStatus: 'inconclusive' });
    expect(await run(okRunner, false)).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: 'dry_run_disabled' });
    expect(await run(undefined)).toMatchObject({ kept: true, checkStatus: 'inconclusive', reasonCode: 'dry_run_unavailable' });
  });

  it('keeps five and rejects five of the mock 1 metrics, with the reason codes the mock shows', async () => {
    const outcomes = await checkMetrics(MOCK1_METRICS, ctx, { dryRunEnabled: true, dryRun: okRunner });
    expect(outcomes.filter((o) => o.kept).map((o) => o.name)).toEqual(MOCK1_KEPT);
    expect(Object.fromEntries(outcomes.filter((o) => !o.kept).map((o) => [o.name, o.reasonCode]))).toEqual(MOCK1_REJECTED);
    // The question goes to ai_context.examples
    expect(outcomes[0].metric.ai_context).toEqual({ examples: ['What was revenue last quarter?'] });
    // Evidence never holds the expression
    expect(JSON.stringify(outcomes.map((o) => o.evidence))).not.toContain('SUM(');
  });

  it('dry-runs only metrics that passed every other check', async () => {
    const runner = jest.fn(okRunner);
    await checkMetrics(MOCK1_METRICS, ctx, { dryRunEnabled: true, dryRun: runner });
    const sent = runner.mock.calls.map(([sql]) => sql);
    expect(sent).toHaveLength(6);
    expect(sent.filter((sql) => /^SELECT \(.+\) AS metric_value FROM /.test(sql))).toHaveLength(5);
    // #1345: one of them joins two datasets, so its rows are counted too
    expect(sent.filter((sql) => /AS joined_1, /.test(sql))).toHaveLength(1);
  });
});

describe('createValidatedMetricDryRunner', () => {
  const discovery = (opts: { validate?: any; execute?: any } = {}) => ({
    validateQuery: jest.fn(async () => opts.validate ?? { data: { ok: true }, timings: { elapsedMs: 1, connectMs: 0, reused: true } }),
    executeQuery: jest.fn(async () => opts.execute ?? { data: { columns: [], rows: [[42]], rowCount: 1, truncated: false }, timings: { elapsedMs: 1, connectMs: 0, reused: true } }),
  });

  it('dry-runs, then runs for one row, and returns no value', async () => {
    const d = discovery();
    const res = await createValidatedMetricDryRunner(d as any, 'conn-1', 'db')('SELECT (SUM(x)) AS metric_value FROM t AS t');
    expect(res).toMatchObject({ ok: true, rows: 1, firstValueNull: false });
    expect(JSON.stringify(res)).not.toContain('42');
    expect(d.validateQuery).toHaveBeenCalledWith('conn-1', expect.any(String), 'db');
    expect(d.executeQuery).toHaveBeenCalledWith('conn-1', expect.any(String), 1, 'db');
  });

  it('never executes a query whose dry run failed, and never repairs it', async () => {
    const d = discovery({ validate: { data: { ok: false, error: 'column "x" does not exist' }, timings: { elapsedMs: 1 } } });
    const res = await createValidatedMetricDryRunner(d as any, 'conn-1')('SELECT 1');
    expect(res).toMatchObject({ ok: false, stage: 'validate', transient: false });
    expect(d.executeQuery).not.toHaveBeenCalled();
  });

  it('marks timeouts and permission errors transient, and reads null values', async () => {
    const d = discovery({ validate: { data: { ok: false, error: 'permission denied for table orders' }, timings: { elapsedMs: 1 } } });
    expect(await createValidatedMetricDryRunner(d as any, 'c')('SELECT 1')).toMatchObject({ ok: false, transient: true });
    const n = discovery({ execute: { data: { columns: [], rows: [{ metric_value: null }], rowCount: 1 }, timings: { elapsedMs: 1 } } });
    expect(await createValidatedMetricDryRunner(n as any, 'c')('SELECT 1')).toMatchObject({ ok: true, firstValueNull: true });
  });
});

describe('default aggregation and element rows', () => {
  it('records the default aggregation of a plain aggregate in the field extension, without overwriting', async () => {
    const outcomes = await checkMetrics(MOCK1_METRICS, ctx, { dryRunEnabled: false });
    const { datasets, recorded } = applyDefaultAggregations(RETAIL_DATASETS, outcomes);
    expect(recorded).toEqual(['orders.tax_amount']);
    const tax = datasets.find((d) => d.name === 'orders')!.fields!.find((f) => f.name === 'tax_amount');
    expect(readKnectaExtension(tax)).toEqual({ data_type: 'numeric', default_aggregation: 'sum' });
    // The input is not mutated, and a second application keeps the first value
    expect(readKnectaExtension(RETAIL_DATASETS[0].fields![4]).default_aggregation).toBeUndefined();
    const again = applyDefaultAggregations(datasets, outcomes);
    expect(again.recorded).toEqual([]);
  });

  it('turns outcomes into kept rows with checks and rejected proposals with the reason', async () => {
    const outcomes = await checkMetrics(MOCK1_METRICS, ctx, { dryRunEnabled: true, dryRun: okRunner });
    const docRows = MOCK1_KEPT.map((key) => ({ kind: 'metric' as const, key, origin: 'generated' as const, evidence: {} }));
    const rows = withMetricOutcomes(docRows, outcomes);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toMatchObject({ key: 'total_revenue', checkStatus: 'passed', reasonCode: null });
    const tax = rows.find((r) => r.key === 'total_tax')!;
    expect(tax).toMatchObject({ inModel: false, reviewStatus: 'rejected', checkStatus: 'failed', reasonCode: 'plain_aggregate' });
    expect(tax.proposal).toMatchObject({ kind: 'metric', key: 'total_tax', index: 5, fragment: { name: 'total_tax' } });
  });
});

describe('sanitiseProposedMetrics', () => {
  const entry = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    expression: 'COUNT(*)',
    description: null,
    question: 'Q?',
    datasets: ['orders'],
    synonyms: [' a ', 'a', ''],
    ...extra,
  });

  it('accepts an empty answer', () => {
    expect(sanitiseProposedMetrics({ metrics: [] }, 15)).toEqual({ ok: true, metrics: [], dropped: 0, truncated: 0, renamed: 0, numberFormatsDropped: 0 });
  });

  it('refuses an answer without a metrics list', () => {
    expect(sanitiseProposedMetrics({ relationships: [] }, 15)).toMatchObject({ ok: false });
  });

  it('drops entries without a question, renames clashes and caps the count', () => {
    const v = sanitiseProposedMetrics(
      { metrics: [entry('Order Count'), entry('order_count'), entry('x', { question: '' }), entry('third'), entry('fourth')] },
      3,
    );
    expect(v.ok && v.metrics.map((m) => m.name)).toEqual(['order_count', 'order_count_2', 'third']);
    expect(v).toMatchObject({ dropped: 1, truncated: 1, renamed: 2 });
    expect(v.ok && v.metrics[0]).toMatchObject({ renamedFrom: 'Order Count', synonyms: ['a'], description: '' });
  });
});

describe('a plain aggregate a person asked for (#620)', () => {
  it('is a warning with plainAggregate warn, and a failure by default', () => {
    const failed = checkMetricStatic(metric('SUM(orders.tax_amount)'), ctx);
    expect(failed.reasonCode).toBe('plain_aggregate');
    expect(failed.evidence.checks.not_plain_aggregate).toBe('failed');
    expect(failed.evidence).not.toHaveProperty('warnings');

    const warned = checkMetricStatic(metric('SUM(orders.tax_amount)'), ctx, new Map(), 'warn');
    expect(warned.reasonCode).toBeUndefined();
    expect(warned.evidence.checks.not_plain_aggregate).toBe('warning');
    expect(warned.evidence.warnings).toEqual(['plain_aggregate']);
  });

  it('the dry run still runs, and the other checks still fail the metric', async () => {
    const runner = jest.fn(okRunner);
    const [outcome] = await checkMetrics([metric('SUM(orders.tax_amount)')], ctx, { dryRunEnabled: true, dryRun: runner, plainAggregate: 'warn' });
    expect(outcome).toMatchObject({ kept: true, checkStatus: 'passed', evidence: { checks: { dry_run: 'passed' }, warnings: ['plain_aggregate'] } });
    expect(runner).toHaveBeenCalledTimes(1);
    expect(checkMetricStatic(metric('SUM(orders.store_id)'), ctx, new Map(), 'warn').reasonCode).toBe('aggregates_key');
  });

  it('generation (no option) rejects it without a dry run', async () => {
    const runner = jest.fn(okRunner);
    const [outcome] = await checkMetrics([metric('SUM(orders.tax_amount)')], ctx, { dryRunEnabled: true, dryRun: runner });
    expect(outcome).toMatchObject({ kept: false, checkStatus: 'failed', reasonCode: 'plain_aggregate' });
    expect(runner).not.toHaveBeenCalled();
  });
});

describe('the number format of a proposed metric (NF.6)', () => {
  const entry = (name: string, number_format: unknown) => ({
    name,
    expression: 'SUM(orders.amount)',
    description: null,
    question: 'How much?',
    datasets: ['orders'],
    synonyms: [],
    number_format,
  });

  it('keeps what is accepted, counts what is not, and never drops the metric', () => {
    const accept = (proposed: unknown) => (proposed === 'good' ? ({ kind: 'number' } as const) : null);
    const out = sanitiseProposedMetrics({ metrics: [entry('a', 'good'), entry('b', 'bad'), entry('c', null)] }, 15, [], accept);
    if (!out.ok) throw new Error(out.error);
    expect(out.metrics.map((m) => m.numberFormat)).toEqual([{ kind: 'number' }, undefined, undefined]);
    expect(out.numberFormatsDropped).toBe(1);
    expect(metricFragment(out.metrics[0]).custom_extensions).toEqual([
      { vendor_name: 'COMMON', data: JSON.stringify({ knecta: { number_format: { kind: 'number' } } }) },
    ]);
    expect(metricFragment(out.metrics[1]).custom_extensions).toBeUndefined();
  });
});
