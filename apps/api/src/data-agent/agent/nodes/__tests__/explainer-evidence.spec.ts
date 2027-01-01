/**
 * DA4.4 (#337) — the evidence receipt and the metric conformance guard in the Explainer.
 *
 *  - A data answer carries `evidence`; conversational, information and
 *    cannot-answer answers do not.
 *  - The metric conformance guard: an adapted metric adds the caveat and the
 *    outcome; an unparsed statement is `checked: false`; off, nothing is
 *    recorded and no caveat is added.
 *  - `dataAgent.evidence.inPrompt`: off, the prompt is the one before DA4.4;
 *    on, it gains the "Definitions used" block.
 */
import { AIMessage, BaseMessage } from '@langchain/core/messages';
import { createExplainerNode, ExplainerGuardOptions } from '../explainer.node';
import { buildExplainerPrompt } from '../../prompts/explainer.prompt';
import { DataAgentStateType } from '../../state';
import { PlanArtifact, QuerySpec, StepResult } from '../../types';
import { SQL_GENERATION_FAILED } from '../sql-builder.node';

const NET_REVENUE = "SUM(CASE WHEN orders.status <> 'cancelled' THEN order_items.line_total ELSE 0 END)";
const VERBATIM_SQL =
  "SELECT o.region, SUM(CASE WHEN o.status <> 'cancelled' THEN oi.line_total ELSE 0 END) AS net_revenue " +
  'FROM public.order_items oi JOIN public.orders o ON oi.order_id = o.order_id GROUP BY o.region';
const ADAPTED_SQL =
  'SELECT o.region, SUM(oi.line_total) AS net_revenue FROM public.order_items oi JOIN public.orders o ON oi.order_id = o.order_id GROUP BY o.region';

function plan(overrides: Partial<PlanArtifact> = {}): PlanArtifact {
  return {
    complexity: 'simple',
    intent: 'Net revenue by region',
    metrics: ['net_revenue'],
    dimensions: ['region'],
    timeWindow: null,
    filters: [],
    grain: 'region',
    ambiguities: [],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'high',
    steps: [{ id: 1, description: 'Net revenue by region', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' }],
    ...overrides,
  };
}

const spec = (fullSql: string): QuerySpec => ({
  stepId: 1,
  description: 'step 1',
  fullSql,
  expectedColumns: [],
  notes: '',
  measureDatasets: [],
  groupByColumns: [],
});

const step = (extra: Partial<StepResult> = {}): StepResult => ({
  stepId: 1,
  description: 'Net revenue by region',
  strategy: 'sql',
  sqlResult: { rowCount: 2, columns: ['region', 'net_revenue'], data: 'region | net_revenue\n--- | ---\nEast | 10\nWest | 20' },
  ...extra,
});

const PACK = {
  datasets: ['orders', 'order_items'].map((name) => ({
    name,
    source: `shop.public.${name}`,
    description: '',
    yaml: '',
    role: 'candidate',
    matchedFields: [],
    score: 1,
    reasons: ['retrieved'],
    trimmed: false,
  })),
  metrics: [{ name: 'net_revenue', expression: NET_REVENUE, expressions: { ANSI_SQL: NET_REVENUE }, description: '', synonyms: [], aiContext: '', datasets: [], unresolved: false, matched: true }],
  relationships: [
    { relationshipName: 'order_items_order', fromDataset: 'order_items', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'] },
  ],
  valueMatches: [],
  verifiedExamples: [],
  warnings: [],
};

function state(overrides: Partial<DataAgentStateType> = {}): DataAgentStateType {
  return {
    userQuestion: 'What is net revenue by region?',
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
    querySpecs: [spec(VERBATIM_SQL)],
    stepResults: [step()],
    contextPack: PACK,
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
    ...overrides,
  } as unknown as DataAgentStateType;
}

function explainer(options: ExplainerGuardOptions = { metricConformance: true }) {
  const prompts: string[] = [];
  const llm = {
    invoke: jest.fn(async (messages: BaseMessage[]) => {
      prompts.push(String(messages[0].content));
      return new AIMessage('West leads with 20.');
    }),
  };
  const tracer = {
    trace: jest.fn(async (_m: unknown, _msgs: unknown, fn: () => Promise<unknown>) => ({ response: await fn() })),
  } as any;
  return { node: createExplainerNode(llm, {} as any, jest.fn(), tracer, null, options), prompts };
}

const NOT_APPLIED = "net_revenue was not applied as defined: the query computes it differently from the ontology's definition.";

describe('Explainer — evidence receipt (DA4.4)', () => {
  it('a data answer carries evidence built from the SQL that ran, with the final caveats', async () => {
    const out = (await explainer().node(state())).explainerOutput!;
    expect(out.evidence).toBeDefined();
    expect(out.evidence!.source).toBe('parsed_sql');
    expect(out.evidence!.datasets).toEqual(['order_items', 'orders']);
    expect(out.evidence!.joins).toEqual([
      { relationship: 'order_items_order', from: 'order_items', to: 'orders', on: 'order_items.order_id = orders.order_id' },
    ]);
    expect(out.evidence!.metrics).toEqual([expect.objectContaining({ name: 'net_revenue', usage: 'verbatim' })]);
    expect(out.evidence!.queries).toHaveLength(1);
    expect(out.evidence!.caveats).toEqual(out.caveats);
  });

  it.each([
    ['a conversational answer', state({ plan: plan({ complexity: 'conversational', steps: [] }), stepResults: null, querySpecs: null })],
    ['a cannot-answer', state({ cannotAnswer: { reason: 'The ontology has no supplier data' } })],
    ['a failed SQL generation', state({ cannotAnswer: { reason: SQL_GENERATION_FAILED } })],
  ])('%s carries no evidence and no guard outcome', async (_label, s) => {
    const out = (await explainer().node(s)).explainerOutput!;
    expect(out.evidence).toBeUndefined();
    expect(out.metricConformance).toBeUndefined();
  });

  it('carries the verified query that the SQL matched, with who verified it and when', async () => {
    const out = (
      await explainer().node(
        state({
          contextPack: {
            ...PACK,
            verifiedExamples: [
              { id: 'vq-1', question: 'Net revenue by region?', sql: VERBATIM_SQL.replace('cancelled', 'void'), notes: null, score: 0.9, datasets: [], verifiedBy: 'Ana', verifiedAt: '2026-11-02T08:00:00.000Z' },
            ],
          } as any,
        }),
      )
    ).explainerOutput!;
    expect(out.evidence!.verifiedQuery).toEqual({ id: 'vq-1', question: 'Net revenue by region?', verifiedBy: 'Ana', verifiedAt: '2026-11-02T08:00:00.000Z' });
  });
});

describe('Explainer — SQL generation failed for a model Anthropic does not serve (#1569)', () => {
  const sentence =
    'Anthropic does not offer the model "claude-sonnet-4-5-20250929": it is retired or its name is not known. ' +
    'An administrator can choose another model under Administration, LLM providers.';
  const narrativeOf = async (detail: string) =>
    (await explainer().node(state({ cannotAnswer: { reason: SQL_GENERATION_FAILED, detail } }))).explainerOutput!.narrative;

  it.each([sentence, `SQL Builder error: ${sentence}`])('says the sentence instead of the advice to try again: %s', async (detail) => {
    expect(await narrativeOf(detail)).toBe(
      `I could not generate a query for this question, so no data was queried and I have no answer to give.\n\n${sentence}`,
    );
  });

  it('keeps the advice, and shows none of the error, for any other failure', async () => {
    const narrative = await narrativeOf('the key k-secret was refused');
    expect(narrative).toContain('**Suggestion**: Try asking again');
    expect(narrative).not.toContain('k-secret');
  });
});

describe('Explainer — metric conformance guard (DA4.4)', () => {
  it('an adapted metric adds the caveat and records the outcome', async () => {
    const out = (await explainer().node(state({ querySpecs: [spec(ADAPTED_SQL)] }))).explainerOutput!;
    expect(out.metricConformance).toEqual({ checked: true, verbatim: 0, adapted: ['net_revenue'] });
    expect(out.caveats).toContain(NOT_APPLIED);
    expect(out.evidence!.caveats).toContain(NOT_APPLIED);
    expect(out.evidence!.checks).toContainEqual({ name: 'metric_conformance', outcome: 'finding' });
  });

  it('a metric applied verbatim passes with no caveat', async () => {
    const out = (await explainer().node(state())).explainerOutput!;
    expect(out.metricConformance).toEqual({ checked: true, verbatim: 1, adapted: [] });
    expect(out.caveats.join(' ')).not.toContain('was not applied as defined');
    expect(out.evidence!.checks).toContainEqual({ name: 'metric_conformance', outcome: 'ok' });
  });

  it('an unparsed statement is checked: false, never a pass', async () => {
    const out = (await explainer().node(state({ querySpecs: [spec('SELEC region, SUM(x) AS net_revenue FRM orders')] }))).explainerOutput!;
    expect(out.metricConformance).toEqual({ checked: false, verbatim: 0, adapted: [], reason: 'not_parsed: a statement could not be parsed' });
    expect(out.caveats.join(' ')).not.toContain('was not applied as defined');
    expect(out.evidence!.checks).toContainEqual({ name: 'metric_conformance', outcome: 'inconclusive', detail: 'a statement could not be parsed' });
  });

  it('with the guard off nothing is recorded and no caveat is added', async () => {
    const out = (await explainer({ metricConformance: false }).node(state({ querySpecs: [spec(ADAPTED_SQL)] }))).explainerOutput!;
    expect(out.metricConformance).toBeUndefined();
    expect(out.caveats.join(' ')).not.toContain('was not applied as defined');
    expect(out.evidence!.checks.map((c) => c.name)).not.toContain('metric_conformance');
    // The evidence still says how the metric was used
    expect(out.evidence!.metrics).toEqual([expect.objectContaining({ name: 'net_revenue', usage: 'adapted' })]);
  });

  it('states a conformance repair the executor made', async () => {
    const out = (
      await explainer().node(
        state({ stepResults: [step({ metricRepair: { metrics: ['net_revenue'], outcome: 'repaired' }, originalSql: ADAPTED_SQL, repairedSql: VERBATIM_SQL })], querySpecs: [spec(ADAPTED_SQL)] }),
      )
    ).explainerOutput!;
    expect(out.metricConformance).toEqual({ checked: true, verbatim: 1, adapted: [], repairRequested: ['net_revenue'] });
    expect(out.caveats).toContain('Step 1: the query was sent back once to apply the definition of net_revenue; the repaired query ran.');
  });
});

describe('Explainer — "Definitions used" (dataAgent.evidence.inPrompt, DA4.4)', () => {
  const expectedOff = (s: DataAgentStateType, caveats: string[]) =>
    buildExplainerPrompt(s.userQuestion, s.plan!, s.stepResults!, s.verificationReport, s.conversationContext, s.userPreferences, false, caveats);

  it('off: the prompt is exactly the prompt before DA4.4', async () => {
    const { node, prompts } = explainer({ metricConformance: true, evidenceInPrompt: false });
    const s = state();
    await node(s);
    expect(prompts[0]).toBe(expectedOff(s, []));
    expect(prompts[0]).not.toContain('Definitions used');
  });

  it('on: the prompt gains the metric names and expressions the query used', async () => {
    const { node, prompts } = explainer({ metricConformance: true, evidenceInPrompt: true });
    await node(state());
    expect(prompts[0]).toContain('## Definitions used');
    expect(prompts[0]).toContain(`- **net_revenue**: \`${NET_REVENUE}\``);
    expect(prompts[0]).toContain('state it only from this list');
  });

  it('on, with no metric used: the prompt is unchanged', async () => {
    const { node, prompts } = explainer({ evidenceInPrompt: true });
    const s = state({ querySpecs: [spec('SELECT o.region FROM public.orders o')] });
    await node(s);
    expect(prompts[0]).toBe(expectedOff(s, []));
  });
});
