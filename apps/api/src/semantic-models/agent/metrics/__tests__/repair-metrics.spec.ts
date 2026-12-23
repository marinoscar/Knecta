import { oneSource } from '../../__tests__/helpers/generation-stubs';
import { Logger } from '@nestjs/common';
import { createCheckMetricsNode } from '../../nodes/check-metrics';
import { RETAIL_DATASETS, RETAIL_PROFILES, RETAIL_RELATIONSHIPS } from './mock1-fixture';

const metric = (name: string, expression: string) => ({ name, expression, description: '', question: 'Q?', datasets: [], synonyms: [] });

async function check(proposedMetrics: any[], answer: unknown) {
  const prompts: string[] = [];
  const llm: any = {
    withStructuredOutput: () => ({
      invoke: async (m: any[]) => {
        prompts.push(String(m[0].content));
        if (answer instanceof Error) throw answer;
        return { parsed: answer, raw: { content: '', usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } };
      },
    }),
  };
  const discovery: any = {
    validateQuery: async (_c: string, sql: string) => ({ data: /bad_fn/i.test(sql) ? { ok: false, error: `Unknown function BAD_FN near 'SECRET' ${'x'.repeat(900)}` } : { ok: true } }),
    executeQuery: async () => ({ data: { columns: [], rows: [[1]], rowCount: 1 } }),
  };
  const state: any = {
    proposedMetrics,
    metricsProposal: { answer: 'proposed' },
    datasets: RETAIL_DATASETS,
    relationships: RETAIL_RELATIONSHIPS,
    tableProfiles: RETAIL_PROFILES,
    foreignKeys: [],
    ...oneSource([], { database: 'db', dbType: 'snowflake' }),
    failedTables: [],
    tokensUsed: { prompt: 1, completion: 1, total: 2 },
  };
  const service: any = { updateRunProgress: jest.fn().mockResolvedValue(undefined) };
  const node = createCheckMetricsNode(discovery, service, 'run', { dryRunEnabled: true }, { llm, emitProgress: jest.fn() });
  return { out: (await node(state)) as any, prompts };
}

describe('the one repair of check_metrics (#563)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const l of ['log', 'warn'] as const) jest.spyOn(Logger.prototype, l).mockImplementation(((m: any) => void logs.push(String(m))) as any);
  });
  afterEach(() => jest.restoreAllMocks());

  const BAD = [
    metric('fixed', 'SUM(bad_fn(order_lines.quantity) * order_lines.unit_price)'),
    metric('other_columns', 'SUM(bad_fn(order_lines.quantity) * 2)'),
    metric('filtered', 'COUNT(DISTINCT orders.order_id) FILTER (WHERE orders.order_id > 1)'),
  ];

  it('repairs in one call, refuses other columns, and counts tokens', async () => {
    const { out, prompts } = await check(BAD, {
      metrics: [
        { name: 'fixed', expression: 'SUM(order_lines.quantity * order_lines.unit_price)' },
        { name: 'other_columns', expression: 'SUM(order_lines.unit_price * 2)' },
      ],
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Snowflake');
    expect(prompts[0]).not.toContain('filtered');
    expect(prompts[0]).not.toContain('x'.repeat(500));
    expect(out.metricOutcomes.map((o: any) => [o.name, o.kept, o.reasonCode, o.evidence.repaired])).toEqual([
      ['fixed', true, undefined, true],
      ['other_columns', false, 'dry_run_failed', false],
      ['filtered', true, undefined, true],
    ]);
    expect(out.metricsProposal).toMatchObject({ repairAttempted: 2, repaired: 1 });
    expect(out.tokensUsed).toEqual({ prompt: 11, completion: 6, total: 17 });
    expect(JSON.stringify([out, logs])).not.toMatch(/SECRET|Unknown function/);
  });

  it('a failed call leaves the metrics rejected', async () => {
    const { out } = await check(BAD, new Error('down'));
    expect(out.metricOutcomes.map((o: any) => o.kept)).toEqual([false, false, true]);
    expect(out.metricsProposal).toMatchObject({ repairAttempted: 2, repaired: 0 });
  });
});
