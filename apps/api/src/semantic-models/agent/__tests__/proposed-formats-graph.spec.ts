/**
 * NF.6 (#1490): number formats proposed by the describe and metrics calls of a
 * generation run, with stubbed answers (no warehouse, no paid call).
 */
import { Logger } from '@nestjs/common';
import { NO_PROGRESS } from '../run-progress';
import { buildAgentGraph } from '../graph';
import { readKnectaExtension } from '../osi/knecta-extensions';
import { oneSource, stubDiscovery, stubLlm, stubPrisma, type VerifyAnswers } from './helpers/generation-stubs';

const format = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind,
  decimals: null,
  currency: null,
  percent_scale: null,
  unit: null,
  ...extra,
});
const usd = format('amount', { decimals: 2, currency: 'USD' });

/** Per `table.column` of the shop: what the describe call proposes. */
type Proposals = Record<string, unknown>;

async function generate(proposals: Proposals, opts: { context?: string; metricFormat?: unknown; verify?: VerifyAnswers } = {}) {
  const prisma = stubPrisma();
  prisma.semanticModelContextPart.createMany = jest.fn(async () => ({ count: 1 }));
  const metrics = {
    metrics: [
      {
        name: 'revenue_per_customer',
        expression: 'SUM(orders.amount) / NULLIF(COUNT(DISTINCT orders.customer_id), 0)',
        description: null,
        question: 'What does a customer spend?',
        datasets: ['orders'],
        synonyms: [],
        ...(opts.metricFormat !== undefined ? { number_format: opts.metricFormat } : {}),
      },
    ],
  };
  const llm = stubLlm({}, metrics, opts.verify);
  const base = llm.withStructuredOutput.getMockImplementation()!;
  let calls = 0;
  llm.withStructuredOutput.mockImplementation((schema: unknown, o?: { name?: string }) => {
    const inner = base(schema, o);
    return {
      invoke: jest.fn(async (messages: Array<{ content: unknown }>) => {
        calls += 1;
        const answer: any = await inner.invoke(messages);
        if (o?.name !== 'describe_dataset') return answer;
        const table = answer.parsed.dataset.name;
        return {
          ...answer,
          parsed: {
            ...answer.parsed,
            fields: answer.parsed.fields.map((f: any) =>
              `${table}.${f.name}` in proposals ? { ...f, number_format: proposals[`${table}.${f.name}`] } : f,
            ),
          },
        };
      }),
    };
  });
  const graph = buildAgentGraph(llm as any, stubDiscovery() as any, prisma as any, NO_PROGRESS, 'run-1', jest.fn());
  await graph.invoke({
    ...oneSource(['public.orders', 'public.customers']),
    userId: 'user-1',
    runId: 'run-1',
    modelName: 'Shop',
    instructions: opts.context ?? null,
  });
  const def = (prisma.semanticModel.create.mock.calls[0][0] as any).data.model.semantic_model[0];
  const report = (prisma.semanticModelRun.update.mock.calls.at(-1)![0] as any).data.report;
  const field = (dataset: string, name: string) => def.datasets.find((d: any) => d.name === dataset).fields.find((f: any) => f.name === name);
  return { def, report, field, calls };
}

const stored = (element: unknown) => readKnectaExtension(element).number_format;

describe('number formats proposed at generation (NF.6)', () => {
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

  it('stores the accepted formats on fields and metrics and counts them', async () => {
    const run = await generate(
      { 'orders.amount': usd, 'orders.id': format('code'), 'orders.status': format('number') },
      { context: 'All amounts are in US dollars.', metricFormat: usd },
    );

    expect(stored(run.field('orders', 'amount'))).toEqual({ kind: 'amount', decimals: 2, currency: 'USD' });
    expect(stored(run.field('orders', 'id'))).toEqual({ kind: 'code' });
    // The rest of the Knecta values are still there
    expect(readKnectaExtension(run.field('orders', 'amount')).data_type).toBe('numeric');
    expect(stored(run.def.metrics[0])).toEqual({ kind: 'amount', decimals: 2, currency: 'USD' });
    // A text column takes none; the field is otherwise complete
    expect(stored(run.field('orders', 'status'))).toBeUndefined();
    expect(run.field('orders', 'status')).toMatchObject({ description: 'status column', label: 'status' });
    expect(run.report.numberFormats).toEqual({ fields: 2, metrics: 1, dropped: 1 });
    expect(run.report.describe).not.toHaveProperty('numberFormats');
    expect(run.report.outcome).toBe('completed');
  });

  it('keeps the amount and drops the currency when nothing states it', async () => {
    const run = await generate({ 'orders.amount': usd }, { metricFormat: usd });
    expect(stored(run.field('orders', 'amount'))).toEqual({ kind: 'amount', decimals: 2 });
    expect(stored(run.def.metrics[0])).toEqual({ kind: 'amount', decimals: 2 });
  });

  it('makes no other model call for a proposal, a bad one or none', async () => {
    const none = await generate({});
    const good = await generate({ 'orders.amount': usd }, { metricFormat: usd });
    const bad = await generate({ 'orders.amount': { kind: 'money', decimals: 'two' } }, { metricFormat: 'USD' });

    expect([good.calls, bad.calls]).toEqual([none.calls, none.calls]);
    expect(bad.report.describe.retries).toBe(0);
    expect(stored(bad.field('orders', 'amount'))).toBeUndefined();
    expect(bad.def.metrics.map((m: any) => m.name)).toEqual(['revenue_per_customer']);
    expect(bad.report.numberFormats).toEqual({ fields: 0, metrics: 0, dropped: 2 });
    expect(none.report.numberFormats).toEqual({ fields: 0, metrics: 0, dropped: 0 });
  });

  it('keeps them through the verifier and a repair', async () => {
    const run = await generate(
      { 'orders.amount': usd },
      {
        context: 'USD',
        metricFormat: usd,
        verify: {
          verifier: [
            {
              findings: [
                { elementKey: 'orders.amount', kind: 'wrong_description', message: 'thin', suggestedFix: 'say more' },
                { elementKey: 'revenue_per_customer', kind: 'other', message: 'thin', suggestedFix: 'say more' },
              ],
            },
            { findings: [] },
          ],
          repair: [
            {
              edits: [
                { elementKey: 'orders.amount', description: 'Order amount', label: 'Amount', synonyms: null, instructions: null, is_time: null },
                { elementKey: 'revenue_per_customer', description: 'Revenue per customer', label: null, synonyms: null, instructions: null, is_time: null },
              ],
            },
          ],
        },
      },
    );
    expect(run.report.repairs.applied).toBe(2);
    expect(stored(run.field('orders', 'amount'))).toEqual({ kind: 'amount', decimals: 2, currency: 'USD' });
    expect(stored(run.def.metrics[0])).toEqual({ kind: 'amount', decimals: 2, currency: 'USD' });
  });

  it('puts no profiled value into the report or a log', async () => {
    const run = await generate({ 'orders.amount': format('year'), 'orders.status': usd });
    const out = `${JSON.stringify(run.report)}\n${logs.join('\n')}`;
    expect(out).not.toMatch(/["']open["']|Customer [1-3]/);
    expect(out).not.toMatch(/number_format|"currency"/);
  });
});
