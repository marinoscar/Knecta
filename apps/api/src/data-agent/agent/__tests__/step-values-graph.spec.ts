/**
 * #558 — the reported answer replayed: step 1 finds three classes and steps
 * 2 to 4 depend on them. Every step's SQL is written before any runs, with
 * `{{step1.class}}`; code fills the values in before the warehouse is called.
 * On the simple tier a placeholder is a violation before the dry run.
 *
 * Runs the real graph with real nodes and the real tracer; only the LLM, the
 * warehouse, the join path resolver and Neo4j are mocked.
 */
import { buildDataAgentGraph } from '../graph';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { buildTurnSummary } from '../conversation/turn-summary';
import { DEFAULT_GUARD_SETTINGS } from '../../../common/schemas/settings.schema';

const EDGE = {
  relationshipName: 'failure_equipment',
  fromDataset: 'failures',
  toDataset: 'equipment',
  fromColumns: ['equipment_id'],
  toColumns: ['equipment_id'],
};
const DATASETS = [
  {
    name: 'failures',
    source: 'plant.failures',
    description: 'One row per failure',
    yaml: 'name: failures\nfields:\n  - name: failure_id\n  - name: equipment_id\n  - name: downtime_hours\n  - name: cause\n',
  },
  {
    name: 'equipment',
    source: 'plant.equipment',
    description: 'One row per machine',
    yaml: 'name: equipment\nfields:\n  - name: equipment_id\n  - name: class\n',
  },
];

const CLASSES = ['Pump', "Operator's Crane", 'Conveyor'];
const IN_CLASSES = "IN ('Pump', 'Operator''s Crane', 'Conveyor')";

const FROM = 'FROM plant.failures f JOIN plant.equipment e ON f."equipment_id" = e."equipment_id"';
const STEP1_SQL = `SELECT e."class" AS "class", COUNT(*) AS "failures" ${FROM} GROUP BY e."class" ORDER BY 2 DESC LIMIT 3`;
const dependentSql = (column: string) =>
  `SELECT ${column} AS "key", COUNT(*) AS "failures" ${FROM} WHERE e."class" IN ({{step1.class}}) GROUP BY ${column}`;

const step = (id: number, dependsOn: number[]) => ({
  id,
  description: `Step ${id}`,
  strategy: 'sql',
  dependsOn,
  datasets: ['failures', 'equipment'],
  expectedOutput: 'x',
  chartType: null,
  measureDatasets: ['failures'],
  groupByDatasets: ['equipment'],
});

const PLAN = {
  complexity: 'analytical',
  intent: 'Focus on the three classes contributing the most',
  metrics: [],
  dimensions: ['class'],
  timeWindow: null,
  filters: [],
  grain: 'per class',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  steps: [step(1, []), step(2, [1]), step(3, [1]), step(4, [1])],
};

const query = (stepId: number, fullSql: string, expectedColumns: string[]) => ({
  stepId,
  description: `Step ${stepId}`,
  fullSql,
  expectedColumns,
  notes: '',
  chart: null,
  relationshipsUsed: ['failure_equipment'],
  datasetsUsed: ['failures', 'equipment'],
  measureDatasets: ['failures'],
  groupByColumns: [],
  reconcileSql: null,
});

const QUERIES = {
  queries: [
    query(1, STEP1_SQL, ['class', 'failures']),
    query(2, dependentSql('f."cause"'), ['key', 'failures']),
    query(3, dependentSql('e."equipment_id"'), ['key', 'failures']),
    query(4, dependentSql('e."class"'), ['key', 'failures']),
  ],
};

const raw = { usage_metadata: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
const table = (columns: string[], rows: unknown[][]) => ({
  data: { columns, rows, rowCount: rows.length, truncated: false },
  timings,
});

function build(answers: Record<string, unknown>, opts: { fastPath?: boolean; repair?: string } = {}) {
  const prompts: Record<string, unknown[]> = {};
  const llm = {
    withStructuredOutput: jest.fn((_schema: unknown, o: { name: string }) => ({
      invoke: jest.fn(async (messages: unknown) => {
        (prompts[o.name] ??= []).push(messages);
        if (!(o.name in answers)) throw new Error(`unexpected structured call ${o.name}`);
        return { parsed: answers[o.name], raw };
      }),
    })),
    invoke: jest.fn(async (_messages: unknown) => ({ content: opts.repair ?? 'Pumps fail most.', ...raw })),
    bindTools: jest.fn(),
  };
  const discoveryService = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: jest.fn(async (_c: string, sql: string) =>
      sql.includes('LIMIT 3')
        ? table(['class', 'failures'], CLASSES.map((c, i) => [c, 10 - i]))
        : table(['key', 'failures'], [['wear', 4]]),
    ),
  };
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {
      getTopology: jest.fn().mockResolvedValue({ datasets: ['failures', 'equipment'], edges: [EDGE] }),
      resolve: jest.fn().mockResolvedValue({
        status: 'ok',
        tree: { datasets: ['failures', 'equipment'], bridgeDatasets: [], edges: [EDGE] },
      }),
    },
    discoveryService,
    sandboxService: {
      executeCode: jest.fn().mockResolvedValue({ stdout: '{"passed": true, "checks": []}', stderr: '', returnCode: 0, files: [] }),
    },
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
    fastPath: opts.fastPath === true,
    guards: {
      ...DEFAULT_GUARD_SETTINGS,
      conceptCoverage: { ...DEFAULT_GUARD_SETTINGS.conceptCoverage, enabled: false },
      information: { ...DEFAULT_GUARD_SETTINGS.information, enabled: false },
    },
  });
  const input = {
    userQuestion: 'Focus on the three classes contributing the most',
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: ['failures', 'equipment'],
    relevantDatasetDetails: DATASETS,
    contextPack: {
      datasets: DATASETS.map((d) => ({ ...d, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false })),
      relationships: [EDGE],
      metrics: [],
      retrieval: [],
      valueMatches: [],
      verifiedExamples: [],
    } as any,
    ontologyDatasetNames: ['failures', 'equipment'],
    userPreferences: [],
    clarificationRound: 0,
  };
  return { graph, input, llm, discoveryService, tracer, emit, prompts };
}

const sqls = (mock: jest.Mock) => mock.mock.calls.map((c) => c[1] as string);

describe('#558 replay: dependent steps use the values step 1 found', () => {
  it('runs every step with literals, with no repair call and no error', async () => {
    const t = build({ create_plan: PLAN, generate_queries: QUERIES });

    const state = await t.graph.invoke(t.input);

    const executed = sqls(t.discoveryService.executeQuery);
    expect(executed).toHaveLength(4);
    for (const sql of executed.slice(1)) expect(sql).toContain(`e."class" ${IN_CLASSES}`);
    for (const sql of [...executed, ...sqls(t.discoveryService.validateQuery)]) expect(sql).not.toMatch(/\{\{|:class|<CLASS/);

    // One planner call and one SQL Builder call: nothing was sent back or repaired
    expect(t.tracer.getTraces().map((c) => c.purpose)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/retry|repair/)]),
    );
    expect(state.stepResults!.map((r: any) => r.error)).toEqual([undefined, undefined, undefined, undefined]);
    expect(state.stepResults!.map((r: any) => r.stepValues)).toEqual([
      undefined,
      [{ stepId: 1, column: 'class', count: 3 }],
      [{ stepId: 1, column: 'class', count: 3 }],
      [{ stepId: 1, column: 'class', count: 3 }],
    ]);
    expect(state.stepResults!.some((r: any) => r.repaired)).toBe(false);
    // The statements were checked as parsed SQL, tokens included
    expect(state.joinPlan!.steps!.map((s: any) => s.joinCheckSource)).toEqual(['parsed_sql', 'parsed_sql', 'parsed_sql', 'parsed_sql']);

    // What the later phases and the turn summary read is the SQL that ran
    expect(state.querySpecs!.slice(1).every((q: any) => q.fullSql.includes(IN_CLASSES))).toBe(true);
    const summary = buildTurnSummary({
      question: t.input.userQuestion,
      plan: state.plan,
      joinPlan: state.joinPlan,
      querySpecs: state.querySpecs,
      stepResults: state.stepResults,
    });
    expect(summary!.sql).toHaveLength(4);
    expect(summary!.sql.join('\n')).toContain(IN_CLASSES);
    expect(summary!.sql.join('\n')).not.toContain('{{');
    expect(JSON.stringify(t.llm.invoke.mock.calls)).not.toContain('{{step1');
    expect(state.explainerOutput?.narrative).toBe('Pumps fail most.');
  });
});

describe('#558 simple tier: a placeholder is a violation before the dry run', () => {
  const SQL = `SELECT e."class" AS "class", COUNT(*) AS "failures" ${FROM} WHERE e."class" = :class_1 GROUP BY e."class"`;
  const route = (sql: string) => ({
    route: 'simple',
    intent: 'Failures of a class',
    ambiguities: [],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: {
      sql,
      description: 'Failures of a class',
      datasetsUsed: ['failures', 'equipment'],
      relationshipsUsed: ['failure_equipment'],
      measureDatasets: ['failures'],
      groupByColumns: ['class'],
      expectedColumns: ['class', 'failures'],
      reconcileSql: null,
      chart: null,
      assumptions: [],
      timeWindow: null,
      filters: [],
    },
  });

  it.each([
    [':class_1', SQL],
    ["'<CLASS_1_FROM_STEP_1>'", SQL.replace(':class_1', "'<CLASS_1_FROM_STEP_1>'")],
    ['{{step1.class}}', SQL.replace(':class_1', '{{step1.class}}')],
  ])('%s never reaches the warehouse and is sent to the one repair', async (placeholder, sql) => {
    const fixed = SQL.replace(':class_1', "'Pump'");
    const t = build(
      { route_question: route(sql), repair_query: route(fixed).query },
      { fastPath: true },
    );

    const state = await t.graph.invoke(t.input);

    expect(sqls(t.discoveryService.validateQuery)).toEqual([fixed]);
    expect(sqls(t.discoveryService.executeQuery)).toEqual([fixed]);
    expect(state.routing?.violations?.join(' ')).toContain(`nothing fills in: ${placeholder}`);
    expect(JSON.stringify(t.prompts.repair_query)).toContain('nothing fills in');
  });
});
