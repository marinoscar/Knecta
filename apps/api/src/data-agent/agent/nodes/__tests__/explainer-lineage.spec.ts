/**
 * DA4.3 (#336) — data lineage from the SQL that ran.
 *
 *  - A repaired query's lineage shows the repaired statement's tables and filters.
 *  - rowCount is the final step's row count, not a sum.
 *  - A statement that cannot be analysed falls back to the plan, with a caveat;
 *    nothing is reported as parsed.
 */

import { AIMessage } from '@langchain/core/messages';
import { createExplainerNode } from '../explainer.node';
import { buildDataLineage } from '../../sql/sql-lineage';
import { DataAgentStateType } from '../../state';
import { PlanArtifact, QuerySpec, StepResult } from '../../types';

function plan(overrides: Partial<PlanArtifact> = {}): PlanArtifact {
  return {
    complexity: 'simple',
    intent: 'Revenue by region',
    metrics: ['revenue'],
    dimensions: ['region'],
    timeWindow: 'last year',
    filters: ['status is open (from the plan)'],
    grain: 'region',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps: [
      { id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' },
    ],
    ...overrides,
  };
}

const spec = (stepId: number, fullSql: string): QuerySpec => ({
  stepId,
  description: `step ${stepId}`,
  fullSql,
  expectedColumns: [],
  notes: '',
  measureDatasets: [],
  groupByColumns: [],
});

const sqlStep = (stepId: number, rowCount: number, extra: Partial<StepResult> = {}): StepResult => ({
  stepId,
  description: `step ${stepId}`,
  strategy: 'sql',
  sqlResult: { rowCount, columns: ['region', 'revenue'], data: 'region | revenue\n--- | ---\nEast | 10\nWest | 20' },
  ...extra,
});

const PACK = [
  { name: 'orders', source: 'shop.public.orders' },
  { name: 'customers', source: 'shop.public.customers' },
  { name: 'regions', source: 'shop.public.regions' },
];

const ORIGINAL_SQL = "SELECT c.region, SUM(o.amount) AS revenue FROM public.orders o JOIN public.customer c ON o.customer_id = c.id WHERE o.state = 'open' GROUP BY 1";
const REPAIRED_SQL =
  "SELECT r.name AS region, SUM(o.amount) AS revenue FROM public.orders o JOIN public.customers c ON o.customer_id = c.id " +
  "JOIN public.regions r ON c.region_id = r.id WHERE o.status = 'open' AND o.amount > 0 GROUP BY 1";

describe('buildDataLineage', () => {
  it("takes a repaired query's tables, joins and filters from the repaired statement", () => {
    const { lineage, unanalysed } = buildDataLineage({
      plan: plan(),
      stepResults: [sqlStep(1, 2, { repaired: true, originalSql: ORIGINAL_SQL, repairedSql: REPAIRED_SQL })],
      querySpecs: [spec(1, ORIGINAL_SQL)],
      joinPlan: null,
      packDatasets: PACK,
      databaseType: 'postgresql',
    });

    expect(unanalysed).toEqual([]);
    expect(lineage.source).toBe('parsed_sql');
    expect(lineage.datasets).toEqual(['orders', 'customers', 'regions']);
    expect(lineage.joins).toEqual([
      { from: 'orders', to: 'customers', on: 'customer_id = id' },
      { from: 'customers', to: 'regions', on: 'region_id = id' },
    ]);
    expect(lineage.filters).toEqual(["orders.status = 'open'", 'orders.amount > 0']);
    // Not the original statement's column or table
    expect(lineage.filters.join(' ')).not.toContain('state');
    expect(lineage.datasets).not.toContain('public.customer');
    // Time window and grain still come from the plan
    expect(lineage.timeWindow).toBe('last year');
    expect(lineage.grain).toBe('region');
  });

  it('rowCount is the final step row count, not a sum', () => {
    const { lineage } = buildDataLineage({
      plan: plan({
        steps: [
          { id: 1, description: 'a', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 't' },
          { id: 2, description: 'b', strategy: 'sql', dependsOn: [1], datasets: ['orders'], expectedOutput: 't' },
        ],
      }),
      stepResults: [sqlStep(1, 40), sqlStep(2, 3)],
      querySpecs: [spec(1, 'SELECT id FROM public.orders'), spec(2, 'SELECT COUNT(*) FROM public.orders')],
      joinPlan: null,
      packDatasets: PACK,
      databaseType: 'postgresql',
    });
    expect(lineage.rowCount).toBe(3);
  });

  it('falls back to the plan when a statement cannot be analysed, and says which step', () => {
    const { lineage, unanalysed } = buildDataLineage({
      plan: plan(),
      stepResults: [sqlStep(1, 2)],
      querySpecs: [spec(1, 'SELEC region FRM orders')],
      joinPlan: { relevantDatasets: [], joinPaths: [{ datasets: ['orders', 'customers'], edges: [{ fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'], relationshipName: 'r' }] }] },
      packDatasets: PACK,
      databaseType: 'postgresql',
    });
    expect(lineage.source).toBe('plan');
    expect(lineage.datasets).toEqual(['orders']);
    expect(lineage.filters).toEqual(['status is open (from the plan)']);
    expect(lineage.joins).toEqual([{ from: 'orders', to: 'customers', on: 'customer_id = id' }]);
    expect(unanalysed).toEqual([{ stepId: 1, reason: expect.stringMatching(/^parse_error/) }]);
  });

  it('falls back to the plan for a connection type with no parser dialect', () => {
    const { lineage, unanalysed } = buildDataLineage({
      plan: plan(),
      stepResults: [sqlStep(1, 2)],
      querySpecs: [spec(1, 'SELECT id FROM orders')],
      joinPlan: null,
      packDatasets: PACK,
      databaseType: 'oracle',
    });
    expect(lineage.source).toBe('plan');
    expect(unanalysed[0].reason).toMatch(/^unsupported_dialect/);
  });
});

// ─── Through the Explainer node ───

function state(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'What is revenue by region?',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: [],
    relevantDatasetDetails: [],
    userPreferences: [],
    clarificationRound: 0,
    plan: plan(),
    joinPlan: null,
    querySpecs: [spec(1, ORIGINAL_SQL)],
    stepResults: [sqlStep(1, 2, { repaired: true, originalSql: ORIGINAL_SQL, repairedSql: REPAIRED_SQL })],
    contextPack: { datasets: PACK.map((d) => ({ ...d, description: '', yaml: '', role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })) },
    verificationReport: null,
    explainerOutput: null,
    cannotAnswer: null,
    currentPhase: null,
    revisionCount: 0,
    revisionDiagnosis: null,
    revisionTarget: null,
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    error: null,
    messages: [],
    ...overrides,
  } as unknown as DataAgentStateType;
}

function explainer() {
  const llm = { invoke: jest.fn().mockResolvedValue(new AIMessage('West leads with 20.')) };
  const tracer = {
    trace: jest.fn(async (_m: unknown, _msgs: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })),
  } as any;
  return createExplainerNode(llm, {} as any, jest.fn(), tracer, null);
}

describe('Explainer — data lineage (DA4.3)', () => {
  it('stores the lineage of the repaired statement in the explainer output', async () => {
    const out = await explainer()(state());
    const lineage = out.explainerOutput!.dataLineage;
    expect(lineage.source).toBe('parsed_sql');
    expect(lineage.datasets).toEqual(['orders', 'customers', 'regions']);
    expect(lineage.filters).toContain("orders.status = 'open'");
    expect(out.explainerOutput!.caveats.join(' ')).not.toContain('come from the plan');
  });

  it('states a caveat when the lineage falls back to the plan', async () => {
    const out = await explainer()(state({ stepResults: [sqlStep(1, 2)], querySpecs: [spec(1, 'SELEC region FRM orders')] }));
    expect(out.explainerOutput!.dataLineage.source).toBe('plan');
    expect(out.explainerOutput!.caveats).toContain(
      'The data lineage and the evidence come from the plan, not from the SQL that ran: step 1 could not be analysed (the SQL parser could not read the statement).',
    );
  });

  it('states the join check caveat of a step checked on its declaration only', async () => {
    const out = await explainer()(
      state({
        joinPlan: {
          version: 2,
          relevantDatasets: [],
          joinPaths: [],
          notes: '',
          steps: [
            {
              stepId: 1,
              strategy: 'sql',
              datasets: ['orders'],
              bridgeDatasets: [],
              status: 'single',
              tree: null,
              alternatives: [],
              droppedDatasets: [],
              warnings: [],
              joinCheckSource: 'declared',
              joinCheckReason: 'parse_error: the SQL parser could not read the statement',
            },
          ],
        },
      }),
    );
    expect(out.explainerOutput!.caveats).toContain(
      'Step 1: the joins were checked against the relationships the query declared, not against the SQL itself: the SQL parser could not read the statement.',
    );
  });
});
