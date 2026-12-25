/**
 * #962 and #855 in the pipeline sub-run: a date filter with no data is "there
 * is no data for the period" only when the question stated the period. Real
 * sub-run graph and nodes; the model and the warehouse are stubs.
 */
import { dump } from 'js-yaml';
import { analytical, buildPack, grounding, routerQuery, simple } from '../__tests__/shop-world.fixture';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { noDataStatement } from '../utils/period-coverage';
import { ResearchBudget } from './budget';
import { coverageOfFindings } from './graph';
import { runSubQuestion } from './sub-run';

const TODAY = '2026-10-08';
const SQL = "SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o WHERE o.order_date >= DATE '2026-07-01' AND o.order_date < DATE '2026-10-01' GROUP BY o.customer_id";
const SENTENCE = 'There is no data for 2026-07-01 to 2026-09-30. The data for orders covers 2023-01-02 to 2026-05-31.';
const ASSUMED = 'A query filtered on 2026-07-01 to 2026-09-30, a period the question did not name, and the data has nothing for it. The data for orders covers 2023-01-02 to 2026-05-31.';

async function subRun(periodFromQuestion: boolean | undefined) {
  const { service, resolver } = grounding();
  const built = await buildPack(service, 'Total amount of the orders of each customer');
  const pack = {
    ...built,
    datasets: built.datasets.map((d) =>
      d.name === 'orders'
        ? {
            ...d,
            yaml: dump({
              name: 'orders',
              source: 'public.orders',
              fields: ['id', 'customer_id', 'amount', 'order_date'].map((name) => ({
                name,
                expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
                ...(name === 'order_date' ? { dimension: { is_time: true }, ai_context: { data_type: 'date' } } : {}),
              })),
            }),
          }
        : d,
    ),
    timeRanges: [{ dataset: 'orders', field: 'order_date', min: '2023-01-02', max: '2026-05-31', refreshedAt: `${TODAY}T01:00:00.000Z` }],
  };
  const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
  const llm = {
    withStructuredOutput: (_s: unknown, opts: { name: string }) => ({
      invoke: async () => ({ parsed: opts.name === 'route_question' ? simple(routerQuery({ sql: SQL })) : opts.name === 'repair_query' ? null : analytical(), raw: usage }),
    }),
    invoke: async () => ({ content: 'No rows.', ...usage }),
    bindTools: jest.fn(),
  };
  const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
  const budget = new ResearchBudget({ maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 1, budgetUsd: 2, intermediateRowCap: 10000 });
  return runSubQuestion({ id: 'sq1', text: 'Total per customer', purpose: 'Answer', dependsOn: [], concepts: [] }, { located: { subQuestionId: 'sq1' } as never, pack }, {
    graph: {
      llm,
      structuredLlm: llm,
      neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
      joinPathResolver: resolver,
      discoveryService: {
        validateQuery: jest.fn(async () => ({ data: { ok: true }, timings })),
        executeQuery: jest.fn(async () => ({ data: { columns: ['customer_id', 'total'], rows: [], rowCount: 0, truncated: false }, timings })),
      },
      ontologyId: 'ont-1',
      connectionId: 'conn-ventas',
      databaseName: 'erp',
      databaseType: 'postgresql',
      emit: () => undefined,
      tracer: new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, () => undefined),
    } as never,
    budget,
    rowCap: 500,
    run: { chatId: 'c1', messageId: 'm1', userId: 'u1', userPreferences: [], ontologyDatasetNames: ['orders'], today: TODAY },
    ...(periodFromQuestion === undefined ? {} : { periodFromQuestion }),
  });
}

const asFinding = (r: Awaited<ReturnType<typeof subRun>>) => ({ subQuestionId: 'sq1', outcome: 'answered', stepResults: r.stepResults }) as never;

describe('the pipeline sub-run and the period of its query (#962)', () => {
  it('an assumed window with no data is a caveat of its own: no refusal and no "There is no data for"', async () => {
    const r = await subRun(false);

    expect(r.error).toBeNull();
    expect(r.cannotAnswer).toBeNull();
    expect(r.stepResults[0].periodCoverage).toMatchObject({ overlap: 'none', filters: [{ assumed: true }] });
    expect(r.caveats).toContain(ASSUMED);
    expect(r.caveats.join('\n')).not.toContain('There is no data for');
    expect(noDataStatement(coverageOfFindings([asFinding(r)]))).toBeNull();
  });

  it.each([
    ['not said', undefined],
    ['true', true],
  ])('a stated period with no data is said as before (periodFromQuestion %s)', async (_name, flag) => {
    const r = await subRun(flag);

    expect(r.stepResults[0].periodCoverage!.filters[0]).not.toHaveProperty('assumed');
    expect(r.caveats).toContain(SENTENCE);
    expect(r.caveats).not.toContain(ASSUMED);
    expect(noDataStatement(coverageOfFindings([asFinding(r)]))).toBe(SENTENCE);
  });
});
