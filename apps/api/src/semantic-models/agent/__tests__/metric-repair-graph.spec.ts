/**
 * #563: the portable rewrite and the one repair in the generation graph, with
 * a stubbed model and a stubbed warehouse that, like Snowflake, has no FILTER.
 */
import { Logger } from '@nestjs/common';
import { buildAgentGraph } from '../graph';
import { service, stubDiscovery, stubLlm, stubPrisma } from './helpers/generation-stubs';

/** Stands for a warehouse value quoted in an error. */
const SENTINEL = 'SENTINEL_VALUE';

const metric = (name: string, expression: string) => ({
  name,
  expression,
  description: null,
  question: `Question for ${name}?`,
  datasets: ['orders'],
  synonyms: [],
});

const FILTERED = metric(
  'returned_share',
  `COUNT(DISTINCT orders.id) FILTER (WHERE orders.status = 'returned') * 1.0 / NULLIF(COUNT(DISTINCT orders.id), 0)`,
);
const WRONG = [
  metric('amount_per_order', 'SUM(nope_fn(orders.amount)) / NULLIF(COUNT(DISTINCT orders.id), 0)'),
  metric('amount_per_customer', 'SUM(nope_fn(orders.amount)) / NULLIF(COUNT(DISTINCT orders.customer_id), 0)'),
];
const FIXED = {
  metrics: [
    { name: 'amount_per_order', expression: 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.id), 0)' },
    // Other columns than the original: refused
    { name: 'amount_per_customer', expression: 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.id), 0) * 2' },
  ],
};

async function generate(metrics: unknown[], repairAnswer: unknown) {
  const prisma = stubPrisma();
  const discovery: any = stubDiscovery();
  discovery.validateQuery = jest.fn(async (_c: string, sql: string) => ({
    data: /filter\s*\(|nope_fn/i.test(sql) ? { ok: false, error: `syntax error near '${SENTINEL}'` } : { ok: true },
    timings: { elapsedMs: 1, connectMs: 0, reused: true },
  }));
  const llm = stubLlm({}, { metrics });
  const base = llm.withStructuredOutput.getMockImplementation()!;
  const repairPrompts: string[] = [];
  llm.withStructuredOutput.mockImplementation((schema: unknown, opts?: { name?: string }) => {
    if (opts?.name !== 'repair_metrics') return base(schema, opts);
    return {
      invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
        repairPrompts.push(String(messages[0].content));
        if (repairAnswer instanceof Error) throw repairAnswer;
        return { parsed: repairAnswer, raw: { content: '', usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } };
      }),
    };
  });
  const events: unknown[] = [];
  const graph = buildAgentGraph(
    llm as any, discovery, prisma as any, service as any, 'conn-1', 'user-1', 'shop', ['public'],
    ['public.orders', 'public.customers'], 'run-1', (e) => void events.push(e), { databaseType: 'snowflake' },
  );
  await graph.invoke({
    connectionId: 'conn-1', userId: 'user-1', databaseName: 'shop', selectedSchemas: ['public'],
    selectedTables: ['public.orders', 'public.customers'], runId: 'run-1', modelName: 'Shop',
  });
  const run = prisma.semanticModelRun.update.mock.calls.at(-1)![0].data;
  const def = prisma.semanticModel.create.mock.calls[0][0].data.model.semantic_model[0];
  const rows: any[] = prisma.semanticModelElement.createMany.mock.calls
    .flatMap((c: any[]) => c[0].data)
    .filter((e: any) => e.kind === 'metric');
  const formulas: Record<string, string> = Object.fromEntries(def.metrics.map((m: any) => [m.name, m.expression.dialects[0].expression]));
  return { run, rows, formulas, repairPrompts, events };
}

describe('metrics a warehouse without FILTER runs (#563)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    service.updateRunProgress.mockClear();
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((...args: unknown[]) => void logs.push(args.map(String).join(' '))) as any);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  /** Everything a run leaves behind that may hold neither a formula nor an error. */
  const clean = (t: Awaited<ReturnType<typeof generate>>) => {
    const out = JSON.stringify([logs, t.rows.map((r) => r.evidence), t.run.report, service.updateRunProgress.mock.calls, t.events]);
    expect(out).not.toMatch(new RegExp(`${SENTINEL}|syntax error`));
    expect(out).not.toMatch(/(SUM|COUNT)\(/i);
  };

  it('keeps a FILTER formula in its portable form with no repair call', async () => {
    const t = await generate([FILTERED], new Error('must not be called'));
    expect(t.repairPrompts).toHaveLength(0);
    expect(t.formulas.returned_share).toBe(
      `COUNT(DISTINCT CASE WHEN orders.status = 'returned' THEN orders.id END) * 1.0 / NULLIF(COUNT(DISTINCT orders.id), 0)`,
    );
    expect(t.rows[0]).toMatchObject({ inModel: true, checkStatus: 'passed', evidence: { repaired: true } });
    expect(t.run.report.metrics).not.toHaveProperty('repairAttempted');
    clean(t);
  });

  it('repairs all refused formulas in one call and refuses one that changes columns', async () => {
    const t = await generate([FILTERED, ...WRONG], FIXED);
    expect(t.repairPrompts).toHaveLength(1);
    expect(t.repairPrompts[0]).toContain('Snowflake');
    for (const name of ['amount_per_order', 'amount_per_customer']) expect(t.repairPrompts[0]).toContain(name);
    expect(t.repairPrompts[0]).not.toContain('returned_share');
    expect(t.formulas.amount_per_order).toBe(FIXED.metrics[0].expression);
    expect(Object.keys(t.formulas)).toEqual(['returned_share', 'amount_per_order']);
    expect(t.rows.map((r) => [r.key, r.inModel, r.checkStatus, r.reasonCode, r.evidence.repaired])).toEqual([
      ['returned_share', true, 'passed', null, true],
      ['amount_per_order', true, 'passed', null, true],
      ['amount_per_customer', false, 'failed', 'dry_run_failed', false],
    ]);
    expect(t.run.status).toBe('completed');
    expect(t.run.report.metrics).toMatchObject({ kept: 2, rejected: 1, repairAttempted: 2, repaired: 1 });
    clean(t);
  });

  it('a repair call that throws leaves the run ok and the metrics rejected', async () => {
    const t = await generate([FILTERED, ...WRONG], new Error(`provider down ${SENTINEL}`));
    expect(t.repairPrompts).toHaveLength(1);
    expect(t.run.status).toBe('completed');
    expect(Object.keys(t.formulas)).toEqual(['returned_share']);
    expect(t.run.report.metrics).toMatchObject({ kept: 1, rejected: 2, repairAttempted: 2, repaired: 0 });
    clean(t);
  });
});
