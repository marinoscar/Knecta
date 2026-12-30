/**
 * BM.20 (#257): a trial of an ontology suite through the TrialExecutor.
 *
 * The fake `executeAgent` does what the real one does with the verified
 * examples: it builds the context pack with the real GroundingService (and
 * the real `VerifiedQueriesService.findSimilar` on an in-memory table), passing
 * the options it received, then runs the real Planner node against a fake LLM
 * provider that records the prompt it was given. So the assertion is on the
 * prompt the provider received, not on a mock's arguments.
 *
 * Also: the reference SQL runs first through `runValidatedQuery` (a failing
 * one is an `error` with the validation error, and no model is called); no
 * result value reaches the logs, the trial row or an audit event; and a
 * switched-off ontology runs.
 */
import { Logger } from '@nestjs/common';
import { TrialExecutor } from '../../trials/trial-executor.service';
import type { BenchmarkArm } from '../../benchmarks.schemas';
import { GroundingService } from '../../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../../ontologies/join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../../../ontologies/join-paths/fake-graph-versions.fixture';
import { VerifiedQueriesService } from '../../../ontologies/verified-queries/verified-queries.service';
import type { GroundingCatalogDataset } from '../../../ontologies/neo-ontology.service';
import { createPlannerNode } from '../../../data-agent/agent/nodes/planner.node';
import type { DataAgentStateType } from '../../../data-agent/agent/state';
import { toSuiteQuestion } from '../ontology-suite';
import { testAnswerModel } from '../../../../test/helpers/answer-model';

const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const USER_ID = '00000000-0000-0000-0000-0000000000a1';
/** The model of the ontology: two tables, no query dataset. */
const OWN_MODEL = {
  model: { semantic_model: [{ datasets: ['orders', 'regions'].map((name) => ({ name, source: `warehouse.public.${name}`, fields: [] })) }] },
  sources: [{ key: 'main', connectionId: 'conn-own', databaseName: 'warehouse', connection: { name: 'Own', dbType: 'postgresql' } }],
};
const TARGET = { connectionId: 'conn-own', ontologyId: ONTOLOGY, databaseName: 'warehouse' };
const ARM: BenchmarkArm = { ref: 'a1', label: 'OpenAI', provider: 'openai', model: 'gpt-5-mini', mode: 'ontology' };

/** Two verified queries with the same question embedding: without a hold-out both are examples. */
const UNDER_TEST = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  question: 'What was revenue by region last quarter?',
  sql: "SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.regions r ON o.region_id = r.region_id WHERE o.flag = 'HELD_OUT_MARKER' GROUP BY 1",
  notes: null,
  embedding: [1, 0],
};
const OTHER = {
  id: 'aaaaaaaa-0000-4000-8000-000000000002',
  question: 'What was revenue by region last year?',
  sql: "SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.regions r ON o.region_id = r.region_id WHERE o.flag = 'OTHER_MARKER' GROUP BY 1",
  notes: null,
  embedding: [0.99, Math.sqrt(1 - 0.99 * 0.99)],
};
const QUESTION = toSuiteQuestion(UNDER_TEST);

/** A warehouse value: it must never leave the comparison. */
const SECRET = 'SECRET_ROW_VALUE_8675309';

const ds = (name: string, fields: string[]): GroundingCatalogDataset => ({
  name,
  label: name,
  source: `shop.public.${name}`,
  description: `${name} table`,
  synonyms: [],
  primaryKey: [fields[0]],
  embedded: true,
  fields: fields.map((f) => ({ name: f, label: f, synonyms: [], isTime: false })),
});

function realGrounding() {
  const table = [UNDER_TEST, OTHER];
  const prisma: any = {
    dataAgentVerifiedQuery: {
      // Applies `where.id.notIn` like PostgreSQL would
      findMany: jest.fn().mockImplementation(async ({ where }: any) =>
        table.filter((r) => !(where?.id?.notIn ?? []).includes(r.id)),
      ),
    },
    ontology: { findUnique: jest.fn().mockResolvedValue({ id: ONTOLOGY, semanticModel: OWN_MODEL }) },
  };
  const verified = new VerifiedQueriesService(prisma, {} as any, {} as any);
  const catalog = [ds('orders', ['order_id', 'region_id', 'amount', 'flag']), ds('regions', ['region_id', 'region_name'])];
  const neoOntology: any = {
    getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: catalog, fieldCount: 6, embeddedFieldCount: 6 }),
    getModelContext: jest.fn().mockResolvedValue({ name: 'Shop', description: '', aiContext: '', graphVersion: 2 }),
    listMetrics: jest.fn().mockResolvedValue([]),
    getDatasetsByNames: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
      names.map((n) => ({ name: n, description: '', source: `shop.public.${n}`, yaml: `name: ${n}` })),
    ),
  };
  const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
  jest.spyOn(resolver, 'getTopology').mockResolvedValue({
    datasets: ['orders', 'regions'],
    edges: [{ relationshipName: 'order_region', fromDataset: 'orders', toDataset: 'regions', fromColumns: ['region_id'], toColumns: ['region_id'] }],
  });
  const grounding = new GroundingService(
    neoOntology,
    { searchScoped: jest.fn().mockResolvedValue([]) } as any,
    { getProvider: () => ({ generateEmbedding: jest.fn().mockResolvedValue([1, 0]) }) } as any,
    resolver,
    { getSettings: jest.fn().mockResolvedValue({}) } as any,
    undefined,
    verified,
  );
  return { grounding, prisma };
}

/** A fake LLM provider: records every system prompt it receives. */
function recordingProvider() {
  const prompts: string[] = [];
  const llm = {
    withStructuredOutput: () => ({
      invoke: jest.fn().mockImplementation(async (messages: any[]) => {
        prompts.push(messages.map((m) => String(m.content)).join('\n'));
        return {
          parsed: {
            complexity: 'simple',
            intent: 'revenue by region',
            metrics: [],
            dimensions: [],
            timeWindow: null,
            filters: [],
            grain: 'region',
            ambiguities: [],
            acceptanceChecks: [],
            shouldClarify: false,
            clarificationQuestions: [],
            confidenceLevel: 'high',
            steps: [{ id: 1, description: 'q', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table', chartType: null }],
          },
          raw: { usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
        };
      }),
    }),
  };
  return { llm, prompts };
}

const tracer = {
  trace: jest.fn().mockImplementation(async (_meta: any, _msgs: any, fn: () => any) => ({ response: await fn() })),
} as any;

function plannerState(question: string, contextPack: any): DataAgentStateType {
  return {
    userQuestion: question,
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: USER_ID,
    ontologyId: ONTOLOGY,
    connectionId: TARGET.connectionId,
    databaseName: TARGET.databaseName,
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: ['orders', 'regions'],
    relevantDatasetDetails: [],
    userPreferences: [],
    clarificationRound: 0,
    plan: null,
    joinPlan: null,
    querySpecs: null,
    stepResults: null,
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
    contextPack,
  } as unknown as DataAgentStateType;
}

type Emit = (event: { type: string; [k: string]: any }) => void;

function answerEvents(emit: Emit, sql: string) {
  emit({ type: 'message_start' });
  emit({ type: 'discovery_complete', packDatasets: [{ name: 'orders', source: 'public.orders' }, { name: 'regions', source: 'public.regions' }] });
  emit({
    type: 'phase_artifact',
    phase: 'grounding',
    artifact: {
      version: 2,
      relevantDatasets: [],
      joinPaths: [],
      notes: '',
      steps: [{ stepId: 1, strategy: 'sql', datasets: ['orders'], bridgeDatasets: [], status: 'single', tree: null, alternatives: [], droppedDatasets: [], warnings: [] }],
    },
  });
  emit({ type: 'llm_call_end', phase: 'planner', callIndex: 0, promptTokens: 10, completionTokens: 5, totalTokens: 15 });
  emit({ type: 'phase_artifact', phase: 'sql_builder', artifact: [{ stepId: 1, description: 'q', fullSql: sql, expectedColumns: [], notes: '', relationshipsUsed: [], datasetsUsed: ['orders'], measureDatasets: [], groupByColumns: [] }] });
  emit({ type: 'tool_start', name: 'query_database', stepId: 1, args: { sql } });
  emit({ type: 'tool_end', name: 'query_database', stepId: 1, result: '2 rows returned' });
  emit({ type: 'text', content: 'Two regions.' });
  emit({ type: 'message_complete', content: 'Two regions.', metadata: { revisionsUsed: 0 } });
}

function setup(opts: {
  warehouse?: (sql: string) => { columns: string[]; rows: unknown[][] } | Error;
  validate?: (sql: string) => { ok: true } | { ok: false; error: string };
  finalSql?: string;
} = {}) {
  const { grounding, prisma: vqPrisma } = realGrounding();
  const provider = recordingProvider();
  const prisma: any = {
    user: { upsert: jest.fn().mockResolvedValue({ id: USER_ID }) },
    benchmarkSuiteInstall: { findUnique: jest.fn() },
    // The model of the ontology, read for its query datasets (#674): this one has none
    ontology: { findUnique: jest.fn().mockResolvedValue({ semanticModel: OWN_MODEL }) },
    benchmarkTrial: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findFirst: jest.fn().mockResolvedValue(null) },
    dataChat: { findFirst: jest.fn() },
    dataChatMessage: { findUnique: jest.fn().mockResolvedValue({ metadata: { caveats: [] } }) },
    llmTrace: {
      findMany: jest.fn().mockResolvedValue([
        { phase: 'planner', purpose: 'plan', provider: 'openai', model: 'gpt-5-mini', promptTokens: 10, completionTokens: 5, totalTokens: 15, durationMs: 5, startedAt: new Date(), responseContent: '{}', toolCalls: null, error: null },
      ]),
    },
    auditEvent: { create: jest.fn() },
  };
  const dataAgentService = {
    createChat: jest.fn().mockResolvedValue({ id: 'chat-1' }),
    createMessagePair: jest.fn().mockResolvedValue({ userMessage: { id: 'um-1' }, assistantMessage: { id: 'msg-1' } }),
  };
  const agentService = {
    namedAnswerModel: async (provider: string, config: object) => testAnswerModel(provider, config),
    executeAgent: jest.fn().mockImplementation(
      async (_c: string, _m: string, question: string, _u: string, onEvent: Emit, _model: unknown, _ws: boolean, options?: { excludeVerifiedQueryIds?: string[] }) => {
        // What executeAgent does with its options: ground, then prompt the model.
        const pack = await grounding.buildContextPack(
          ONTOLOGY,
          question,
          [],
          [],
          options?.excludeVerifiedQueryIds?.length
            ? { databaseType: 'postgresql', excludeVerifiedQueryIds: options.excludeVerifiedQueryIds }
            : { databaseType: 'postgresql' },
        );
        await createPlannerNode(provider.llm, jest.fn(), tracer)(plannerState(question, pack));
        answerEvents(onEvent, opts.finalSql ?? 'SELECT region_name, SUM(amount) AS revenue FROM public.orders GROUP BY 1');
      },
    ),
  };
  const discoveryService = {
    validateQuery: jest.fn().mockImplementation(async (_conn: string, sql: string) => ({
      data: opts.validate ? opts.validate(sql) : { ok: true },
      timings: { elapsedMs: 1, connectMs: 0, reused: true },
    })),
    executeQuery: jest.fn().mockImplementation(async (_conn: string, sql: string) => {
      const r = opts.warehouse ? opts.warehouse(sql) : { columns: ['region_name', 'revenue'], rows: [[SECRET, 10], ['West', 20]] };
      if (r instanceof Error) throw r;
      return { data: { ...r, rowCount: r.rows.length, truncated: false }, timings: { elapsedMs: 1, connectMs: 0, reused: true } };
    }),
  };
  const executor = new TrialExecutor(
    prisma,
    dataAgentService as any,
    agentService as any,
    discoveryService as any,
    { getSettings: jest.fn().mockResolvedValue({ agentConfigs: { dataAgent: {} }, benchmarks: { prices: [] } }) } as any,
    { run: jest.fn() } as any,
  );
  (executor as any).traceWaitIntervalMs = 0;
  return { executor, prisma, vqPrisma, provider, agentService, dataAgentService, discoveryService };
}

const trial = { id: 't-1', questionId: UNDER_TEST.id, armRef: 'a1', trialIndex: 1 };
const ownCtx = (held: string[] = [UNDER_TEST.id]) => ({
  startedBy: { id: 'starter-1', roles: ['admin'] },
  benchmark: { id: 'b-1', suiteKey: `ontology:${ONTOLOGY}`, settingsSnapshot: null },
  arm: ARM,
  question: QUESTION,
  timeoutMs: 5_000,
  suite: TARGET,
  ownOntology: { heldOutVerifiedQueryIds: held },
});
const saved = (prisma: any) => prisma.benchmarkTrial.updateMany.mock.calls.at(-1)[0].data;

describe('ontology suite trials (BM.20)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(' '));
      });
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('the held-out query never appears in the prompt of its own trial', async () => {
    const { executor, provider, agentService } = setup();

    const result = await executor.run(trial, ownCtx());

    expect(result.grade.verdict).toBe('pass');
    expect(agentService.executeAgent.mock.calls[0][7]).toEqual({ excludeVerifiedQueryIds: [UNDER_TEST.id], todayZone: 'UTC' });
    expect(provider.prompts.length).toBeGreaterThan(0);
    const prompt = provider.prompts.join('\n');
    // The other verified query is still offered as an example...
    expect(prompt).toContain('## Verified question and SQL pairs for this ontology');
    expect(prompt).toContain('OTHER_MARKER');
    // ...but the query under test, its SQL and its question as an example, never
    expect(prompt).not.toContain('HELD_OUT_MARKER');
    expect(prompt).not.toContain(`Question: ${UNDER_TEST.question}`);
  });

  it('control: without the hold-out the same query would reach the prompt', async () => {
    const { executor, provider } = setup();
    await executor.run(trial, { ...ownCtx([]) });
    expect(provider.prompts.join('\n')).toContain('HELD_OUT_MARKER');
  });

  it('never changes a stored verified query', async () => {
    const { executor, vqPrisma } = setup();
    await executor.run(trial, ownCtx());
    expect(Object.keys(vqPrisma.dataAgentVerifiedQuery)).toEqual(['findMany']);
  });

  it('runs the reference SQL through the dry run first, then the full query, on the ontology connection', async () => {
    const { executor, discoveryService } = setup();
    await executor.run(trial, ownCtx());
    expect(discoveryService.validateQuery.mock.calls[0]).toEqual([TARGET.connectionId, UNDER_TEST.sql, TARGET.databaseName]);
    expect(discoveryService.executeQuery.mock.calls[0][0]).toBe(TARGET.connectionId);
    expect(discoveryService.executeQuery.mock.calls[0][1]).toBe(UNDER_TEST.sql);
    // The validated reference ran before the agent's final SQL
    expect(discoveryService.validateQuery.mock.invocationCallOrder[0]).toBeLessThan(
      discoveryService.executeQuery.mock.invocationCallOrder[1],
    );
  });

  it('a failing reference SQL is an error with the validation error, and no model is called', async () => {
    const { executor, agentService, dataAgentService, provider, prisma } = setup({
      validate: (sql) => (sql === UNDER_TEST.sql ? { ok: false, error: 'column o.flag does not exist' } : { ok: true }),
    });

    const result = await executor.run(trial, ownCtx());

    expect(result.grade.verdict).toBe('error');
    expect(result.grade.failureReason).toBe('reference_error');
    expect(agentService.executeAgent).not.toHaveBeenCalled();
    expect(dataAgentService.createChat).not.toHaveBeenCalled();
    expect(provider.prompts).toEqual([]);
    const data = saved(prisma);
    expect(data).toMatchObject({ status: 'completed', verdict: 'error', failureReason: 'reference_error' });
    expect(data.checks).toEqual([
      { name: 'reference', pass: false, detail: 'reference SQL failed (validate): column o.flag does not exist' },
    ]);
  });

  it('a reference that reads a table that is no dataset is an error, never sent, and no model is called (#736)', async () => {
    const { executor, agentService, discoveryService, prisma } = setup();
    const question = toSuiteQuestion({ ...UNDER_TEST, sql: 'SELECT s.pay FROM hr.salaries s' });
    const result = await executor.run(trial, { ...ownCtx(), question });
    expect(result.grade).toMatchObject({ verdict: 'error', failureReason: 'reference_error' });
    expect(saved(prisma).checks[0]).toMatchObject({ name: 'reference', pass: false, detail: expect.stringContaining('hr.salaries') });
    expect(discoveryService.validateQuery).not.toHaveBeenCalled();
    expect(discoveryService.executeQuery).not.toHaveBeenCalled();
    expect(agentService.executeAgent).not.toHaveBeenCalled();
  });

  it('the same reference failure is an error for every arm', async () => {
    const verdicts: string[] = [];
    for (const arm of [ARM, { ...ARM, ref: 'a2', label: 'Claude', provider: 'anthropic' }]) {
      const { executor } = setup({ validate: () => ({ ok: false, error: 'syntax error at or near "FORM"' }) });
      const r = await executor.run({ ...trial, armRef: arm.ref }, { ...ownCtx(), arm });
      verdicts.push(`${r.grade.verdict}:${r.grade.failureReason}`);
    }
    expect(verdicts).toEqual(['error:reference_error', 'error:reference_error']);
  });

  it('a reference that fails while running is redacted: a quoted value it read is not kept', async () => {
    const { executor, prisma } = setup({
      warehouse: () => new Error(`invalid input syntax for type integer: "${SECRET}"`),
    });
    const result = await executor.run(trial, ownCtx());
    expect(result.grade.failureReason).toBe('reference_error');
    expect(JSON.stringify(saved(prisma))).not.toContain(SECRET);
    expect(logs.join('\n')).not.toContain(SECRET);
  });

  it('no result value appears in the logs, the trial row or an audit event', async () => {
    // Wrong answer: the agent's rows differ, so the mismatch path runs too.
    const { executor, prisma } = setup({
      finalSql: 'SELECT region_name, SUM(amount) AS revenue FROM public.orders WHERE 1 = 0 GROUP BY 1',
      warehouse: (sql) =>
        sql.includes('1 = 0')
          ? { columns: ['region_name', 'revenue'], rows: [['East', 99]] }
          : { columns: ['region_name', 'revenue'], rows: [[SECRET, 10], ['West', 20]] },
    });

    const result = await executor.run(trial, ownCtx());

    expect(result.grade.verdict).toBe('fail');
    const data = saved(prisma);
    expect(data.resultSummary).toEqual({ expectedRowCount: 2, actualRowCount: 1, mismatchKind: 'row_count' });
    const everything = JSON.stringify(prisma.benchmarkTrial.updateMany.mock.calls) + JSON.stringify(result);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain('West');
    expect(logs.join('\n')).not.toContain(SECRET);
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('works on an ontology switched off for the Data Agent: the chat is created with the benchmark bypass', async () => {
    const { executor, dataAgentService } = setup();
    const result = await executor.run(trial, ownCtx());
    expect(result.grade.verdict).toBe('pass');
    expect(dataAgentService.createChat).toHaveBeenCalledWith(
      expect.objectContaining({ ontologyId: ONTOLOGY }),
      { id: 'starter-1', roles: ['admin'] },
      expect.objectContaining({ benchmarkId: 'b-1', ownerId: USER_ID }),
    );
    expect(dataAgentService.createChat.mock.calls[0][2]).toMatchObject({ ['allow' + 'Disabled']: true });
  });
});
