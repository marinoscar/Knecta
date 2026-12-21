/**
 * SMQ.8 (#316): propose_metrics and check_metrics in the generation graph,
 * with a stubbed chat model and a stubbed discovery service (no warehouse,
 * no paid call).
 */
import { Logger } from '@nestjs/common';
import { runGeneration } from './helpers/generation-stubs';
import { createProposeMetricsNode } from '../nodes/propose-metrics';
import { createCheckMetricsNode } from '../nodes/check-metrics';
import { readKnectaExtension } from '../osi/knecta-extensions';
import { buildRunReport } from '../report/run-report';
import {
  MOCK1_KEPT,
  MOCK1_METRICS,
  MOCK1_REJECTED,
  RETAIL_DATASETS,
  RETAIL_PROFILES,
  RETAIL_RELATIONSHIPS,
} from '../metrics/__tests__/mock1-fixture';

const metric = (name: string, expression: string, question = `Question for ${name}?`) => ({
  name,
  expression,
  description: null,
  question,
  datasets: ['orders'],
  synonyms: [],
});

const SHOP_METRICS = {
  metrics: [
    metric('revenue_per_customer', 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.customer_id), 0)'),
    metric('order_count', 'COUNT(DISTINCT orders.id)'),
    metric('sum_customer_id', 'SUM(orders.customer_id)'),
    metric('total_amount', 'SUM(orders.amount)'),
    metric('orders_again', 'count(distinct orders.id)'),
  ],
};

function persisted(prisma: any) {
  const model = prisma.semanticModel.create.mock.calls[0]?.[0]?.data;
  const run = prisma.semanticModelRun.update.mock.calls.at(-1)?.[0]?.data;
  const elements = prisma.semanticModelElement.createMany.mock.calls.flatMap((c: any[]) => c[0].data);
  return { model, run, report: run?.report, elements, def: model?.model?.semantic_model?.[0] };
}

describe('metrics in the generation graph (SMQ.8)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((msg: any) => {
        logs.push(String(msg));
      }) as any);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('keeps proven metrics, rejects the rest as proposals and records a default aggregation', async () => {
    const { prisma, discovery } = await runGeneration({}, { metrics: SHOP_METRICS });
    const { def, run, report, elements } = persisted(prisma);

    expect(run.status).toBe('completed');
    expect(def.metrics.map((m: any) => m.name)).toEqual(['revenue_per_customer', 'order_count']);
    expect(def.metrics[0].ai_context).toEqual({ examples: ['Question for revenue_per_customer?'] });
    const amount = def.datasets.find((d: any) => d.name === 'orders').fields.find((f: any) => f.name === 'amount');
    expect(readKnectaExtension(amount).default_aggregation).toBe('sum');

    expect(report.metrics).toMatchObject({
      kept: 2,
      rejected: 3,
      proposed: 5,
      answer: 'proposed',
      inconclusive: 0,
      dryRunEnabled: true,
      rejectedByReason: { aggregates_key: 1, plain_aggregate: 1, duplicate: 1 },
      defaultAggregations: ['orders.amount'],
    });
    const phases = Object.fromEntries(report.phases.map((p: any) => [p.name, p]));
    expect(phases.propose_metrics).toMatchObject({ status: 'done' });
    // Two dry runs (validate + execute each)
    expect(phases.check_metrics).toMatchObject({ status: 'done', llmCalls: 0, warehouseQueries: 4 });
    expect(discovery.validateQuery).toHaveBeenCalledTimes(2);
    expect(discovery.executeQuery.mock.calls.every((c: any[]) => c[2] === 1)).toBe(true);

    const metricRows = elements.filter((e: any) => e.kind === 'metric');
    expect(metricRows.map((e: any) => [e.key, e.inModel, e.checkStatus, e.reasonCode, e.reviewStatus])).toEqual([
      ['revenue_per_customer', true, 'passed', null, 'needs_review'],
      ['order_count', true, 'passed', null, 'needs_review'],
      ['sum_customer_id', false, 'failed', 'aggregates_key', 'rejected'],
      ['total_amount', false, 'failed', 'plain_aggregate', 'rejected'],
      ['orders_again', false, 'failed', 'duplicate', 'rejected'],
    ]);
    expect(metricRows[2].proposal).toMatchObject({ kind: 'metric', key: 'sum_customer_id', fragment: { name: 'sum_customer_id' } });
    expect(metricRows[0].evidence).toMatchObject({ checks: { dry_run: 'passed' }, dryRun: { outcome: 'passed', rows: 1 } });
    // Evidence holds no value and no expression
    expect(JSON.stringify(metricRows.map((e: any) => e.evidence))).not.toMatch(/12\.5|SUM\(/);
    // Logs hold names, counts and reason codes: no expression
    expect(logs.join('\n')).not.toMatch(/SUM\(|COUNT\(/i);
  });

  it('gives a valid model with no metrics for an empty answer', async () => {
    const { prisma } = await runGeneration({}, { metrics: { metrics: [] } });
    const { def, run, report } = persisted(prisma);
    expect(run.status).toBe('completed');
    expect(def.metrics).toEqual([]);
    expect(report.metrics).toMatchObject({ kept: 0, rejected: 0, proposed: 0, answer: 'empty' });
    expect(report.phases.find((p: any) => p.name === 'check_metrics').status).toBe('skipped');
  });

  it('gives a valid model with no metrics when the call fails, and the report says so', async () => {
    const { prisma } = await runGeneration({}, { metrics: new Error('provider down') });
    const { def, run, report } = persisted(prisma);
    expect(run.status).toBe('completed');
    expect(def.metrics).toEqual([]);
    expect(report.metrics).toMatchObject({ kept: 0, answer: 'failed', answerReason: 'llm_error' });
    expect(report.outcome).toBe('completed_with_warnings');
    expect(report.phases.find((p: any) => p.name === 'propose_metrics').status).toBe('failed');
  });

  it('treats an answer without a metrics list as failed', async () => {
    const { prisma } = await runGeneration({}, { metrics: { relationships: [] } });
    expect(persisted(prisma).report.metrics).toMatchObject({ kept: 0, answer: 'failed', answerReason: 'invalid_response' });
  });

  it('keeps metrics as inconclusive when the dry run is switched off', async () => {
    const { prisma, discovery } = await runGeneration({}, { metrics: SHOP_METRICS, generationSettings: { metricsDryRunEnabled: false } });
    const { report, elements } = persisted(prisma);
    expect(discovery.executeQuery).not.toHaveBeenCalled();
    expect(report.metrics).toMatchObject({ kept: 2, inconclusive: 2, dryRunEnabled: false });
    expect(report.phases.find((p: any) => p.name === 'check_metrics').status).toBe('partial');
    const kept = elements.filter((e: any) => e.kind === 'metric' && e.inModel);
    expect(kept.map((e: any) => [e.checkStatus, e.reasonCode])).toEqual([
      ['inconclusive', 'dry_run_disabled'],
      ['inconclusive', 'dry_run_disabled'],
    ]);
  });

  it('caps the answer at semanticModel.metrics.maxPerModel', async () => {
    const { prisma } = await runGeneration({}, { metrics: SHOP_METRICS, generationSettings: { metricsMaxPerModel: 2 } });
    expect(persisted(prisma).report.metrics).toMatchObject({ proposed: 2, truncated: 3, kept: 2, rejected: 0 });
  });
});

describe('the mock 1 metrics through propose_metrics and check_metrics (SMQ.8)', () => {
  it('keeps five and rejects five with the reason codes the mock shows', async () => {
    const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
    const prompts: string[] = [];
    const llm: any = {
      withStructuredOutput: jest.fn(() => ({
        invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
          prompts.push(String(messages[0].content));
          return { parsed: { metrics: MOCK1_METRICS.map((m) => ({ ...m, description: null })) }, raw: { content: '', ...usage } };
        }),
      })),
    };
    const service: any = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };
    const state: any = {
      datasets: RETAIL_DATASETS,
      relationships: RETAIL_RELATIONSHIPS,
      tableProfiles: RETAIL_PROFILES,
      foreignKeys: [],
      selectedTables: RETAIL_PROFILES.map((p) => p.table),
      failedTables: [],
      modelName: 'retail_sales',
      databaseName: 'smq',
      instructions: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    };
    const proposed = await createProposeMetricsNode(llm, service, 'run-1', () => undefined, { maxPerModel: 15 })(state);
    expect(proposed.metricsProposal).toMatchObject({ answer: 'proposed', proposed: 10, calls: 1 });
    // The prompt carries flags and types, the rules and the zero-metrics permission; never sample values
    expect(prompts[0]).toContain('returning zero metrics is a valid and good answer');
    expect(prompts[0]).toContain('orders.store_id: integer, foreign key');
    expect(prompts[0]).toContain('at most 15');

    const discovery = {
      validateQuery: jest.fn(async () => ({ data: { ok: true }, timings: { elapsedMs: 1 } })),
      executeQuery: jest.fn(async () => ({ data: { columns: [], rows: [[1]], rowCount: 1 }, timings: { elapsedMs: 1 } })),
    };
    const checked = await createCheckMetricsNode(discovery as any, 'conn-1', 'smq', service, 'run-1', { dryRunEnabled: true })({
      ...state,
      ...proposed,
    });
    const outcomes = checked.metricOutcomes!;
    expect(outcomes.filter((o) => o.kept).map((o) => o.name)).toEqual(MOCK1_KEPT);
    expect(Object.fromEntries(outcomes.filter((o) => !o.kept).map((o) => [o.name, o.reasonCode]))).toEqual(MOCK1_REJECTED);
    expect(checked.modelMetrics!.map((m) => m.name)).toEqual(MOCK1_KEPT);
    expect(outcomes.every((o) => !('normalised' in o))).toBe(true);

    const report = buildRunReport({
      ...state,
      ...proposed,
      ...checked,
      phases: [],
      failedTableDetails: [],
      semanticModel: { semantic_model: [{ metrics: checked.modelMetrics }] },
    });
    expect(report.metrics).toMatchObject({ kept: 5, rejected: 5, proposed: 10 });
    expect(report.metrics.items).toHaveLength(10);
    // Kept and rejected lists of the stubbed run (completion evidence)
    console.info(
      `mock 1: kept ${MOCK1_KEPT.join(', ')}; rejected ${Object.entries(MOCK1_REJECTED)
        .map(([n, r]) => `${n} (${r})`)
        .join(', ')}`,
    );
  });
});
