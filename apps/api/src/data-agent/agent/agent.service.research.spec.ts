/**
 * The Deep research branch of `DataAgentAgentService.executeAgent` (DA4.15,
 * #348): run with default settings (#540), the research
 * graph's events streamed in order, `metadata.research` stored, "Answer now"
 * reaching the run's signal, and Standard untouched.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { DataAgentAgentService } from './agent.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService } from '../../llm/llm.service';
import { GroundingService } from '../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../ontologies/join-paths/join-path-resolver.service';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SandboxService } from '../../sandbox/sandbox.service';
import { DataAgentService } from '../data-agent.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { BusinessOntologyReadService } from '../../ontologies/business/business-ontology-read.service';
import { BusinessSlicesService } from '../../ontologies/business/business-slices.service';
import { BusinessSearchService } from '../../ontologies/business/business-search.service';
import { oneConceptBusiness } from './research/one-concept-business.fixture';
import { LiveAnswersService } from '../live-answers.service';
import { StubChatModel } from './utils/__tests__/stub-chat-model';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';
import { CONVERSATION_NOT_USED_CAVEAT } from './utils/result-caveats';

jest.mock('./graph', () => ({ buildDataAgentGraph: jest.fn() }));
jest.mock('./research/graph', () => ({ buildResearchGraph: jest.fn() }));

import { buildDataAgentGraph } from './graph';
import { buildResearchGraph } from './research/graph';
import { testAnswerModel } from '../../../test/helpers/answer-model';

const chatId = 'chat-1';
const messageId = 'msg-1';
const userId = 'user-1';

const chat = {
  id: chatId,
  ontologyId: 'ont-1',
  ownerId: userId,
  ontology: {
    id: 'ont-1',
    name: 'O',
    status: 'ready',
    semanticModelId: 'sm-1',
    semanticModel: { id: 'sm-1', sources: [{ key: 'main', connectionId: 'conn-1', databaseName: null, connection: { name: 'Main', dbType: 'postgresql' } }] },
  },
};

const pack = {
  ontologyId: 'ont-1',
  datasets: [{ name: 'orders', source: 'public.orders', description: '', yaml: 'name: orders', role: 'candidate', matchedFields: [], score: 1, reasons: [], trimmed: false }],
  joins: { status: 'ok', tree: { datasets: ['orders'], bridgeDatasets: [], edges: [] } },
  relationships: [],
  metrics: [],
  modelContext: null,
  model: null,
  graphVersion: 1,
  valueMatches: [],
  verifiedExamples: [],
  preferences: [],
  timings: { embeddingMs: 1, retrievalMs: 1, resolveMs: 1, yamlFetchMs: 1, totalMs: 4 },
  retrieval: [],
  retrievalMode: 'datasets',
  trimming: { applied: false, budgetTokens: 30000, estimatedTokensBefore: 1, estimatedTokensAfter: 1, trimmedDatasets: [] },
  ontologyDatasetCount: 1,
  warnings: [],
};

const brief = {
  interpretation: 'Revenue by region',
  concepts: [],
  population: null,
  timeScope: null,
  subQuestions: [{ id: 'sq1', text: 'Revenue by region', purpose: 'p', dependsOn: [], concepts: [] }],
  noData: [],
  assumptions: [],
  dropped: { concepts: 0, subQuestions: 0 },
  toolCalls: 1,
};

const evidence = {
  concepts: [],
  path: [],
  mappings: [],
  metrics: [],
  datasets: ['orders'],
  columns: [],
  joins: [],
  filters: [],
  timeWindow: null,
  grain: 'region',
  queries: [{ queryId: 'q1', sql: 'SELECT region, SUM(amount) FROM orders GROUP BY 1', engine: 'warehouse', rowCount: 3, truncated: false, executedAt: 'x' }],
  checks: [],
  caveats: [],
  source: 'parsed_sql',
};

const report = {
  answer: 'Revenue is highest in the EU.',
  findings: [
    { id: 'f1', subQuestionId: 'sq1', statement: 'EU leads', status: 'confirmed', primary: true, columns: ['region', 'revenue'], rowCount: 3, truncated: false, evidence },
  ],
  unanswered: [],
  assumptions: [],
  stoppedBy: null,
  totals: { subQuestions: 1, plannedSubQuestions: 1, queries: 1, llmCalls: 3, durationMs: 10, costUsd: null, costKnown: false },
  writer: 'model',
  slots: { placed: 1, unknown: 0 },
  outsideContext: null,
};

const toolModel = { model: {}, withoutReasoning: null };
const toolModelCalls = jest.fn().mockResolvedValue(toolModel);

function runResult(over: Record<string, unknown> = {}) {
  return {
    outcome: 'report',
    scope: { outcome: 'brief', brief, caveats: [], toolCalls: [{ tool: 'search_concepts', outcome: 'ok', concepts: ['Revenue'], truncated: false, used: 1, max: 15, startedAt: 0, completedAt: 1, durationMs: 1 }], llmCalls: 1, tokensUsed: { prompt: 1, completion: 1, total: 2 }, durationMs: 1 },
    brief,
    located: [],
    reflections: [],
    droppedSubQuestions: [],
    findingsRaw: [],
    findings: report.findings,
    corroboration: [],
    report: { report, evidence, caveats: ['Corroboration inconclusive'], cannotAnswer: null, tokensUsed: { prompt: 1, completion: 1, total: 2 }, llmCalls: 1, durationMs: 1 },
    stoppedBy: null,
    executedQueries: [{ id: 'q1', stepId: 1, kind: 'step', sql: 'SELECT 1', executedAt: 'x' }],
    budget: { snapshot: () => ({ subQuestions: 1, maxSubQuestions: 8, queries: 1, maxQueries: 20, llmCalls: 3, maxLlmCalls: 40, elapsedSeconds: 1, costUsd: null, costKnown: false }) },
    tokensUsed: { prompt: 5, completion: 5, total: 10 },
    durationMs: 10,
    ...over,
  };
}

describe('DataAgentAgentService — Deep research (DA4.15)', () => {
  let service: DataAgentAgentService;
  /** What the owner can ask of the answer being written: the two signals of `LiveAnswersService.whileAnswering`. */
  let stop: AbortController;
  let answerNow: AbortController;
  /** The answers whose work is under way. */
  let writing: Set<string>;
  let liveAnswers: { whileAnswering: jest.Mock };
  let dataAgentService: { updateAssistantMessage: jest.Mock; failAnswer: jest.Mock; getEffectivePreferences: jest.Mock; createPreference: jest.Mock; persistTraces: jest.Mock };
  let storedSettings: Record<string, unknown>;
  let researchDeps: any;
  let invoke: jest.Mock;
  let modelFacts: jest.Mock;
  let prisma: ReturnType<typeof createMockPrismaService>;
  let grounding: { buildContextPack: jest.Mock };

  beforeEach(async () => {
    storedSettings = {}; // default settings
    prisma = createMockPrismaService();
    grounding = { buildContextPack: jest.fn().mockResolvedValue(pack) };
    prisma.dataChat.findFirst.mockResolvedValue(chat as any);
    prisma.dataChatMessage.findMany.mockResolvedValue([] as any);
    dataAgentService = {
      updateAssistantMessage: jest.fn().mockResolvedValue(undefined),
      failAnswer: jest.fn().mockResolvedValue(undefined),
      getEffectivePreferences: jest.fn().mockResolvedValue([]),
      createPreference: jest.fn(),
      persistTraces: jest.fn().mockResolvedValue(undefined),
    };
    const llm = {
      getChatModel: jest.fn().mockReturnValue({}),
      getPhaseModels: jest.fn().mockResolvedValue({ models: { default: {} }, info: { default: { model: 'm' } } }),
      getToolCallingModel: toolModelCalls,
      getDefaultProvider: jest.fn().mockReturnValue('openai'),
      modelFacts: (modelFacts = jest.fn().mockResolvedValue([])),
      resolveModelName: jest.fn().mockResolvedValue('m'),
    };
    const settings = {
      getSettings: jest.fn(async () => storedSettings),
    };
    stop = new AbortController();
    answerNow = new AbortController();
    writing = new Set();
    liveAnswers = {
      whileAnswering: jest.fn(async (id: string, work: (signal: AbortSignal, answerNow: AbortSignal) => Promise<unknown>) => {
        writing.add(id);
        try {
          return await work(stop.signal, answerNow.signal);
        } finally {
          writing.delete(id);
        }
      }),
    };
    invoke = jest.fn(async () => {
      // The graph's own events, in stage order, while the answer is being written
      researchDeps.graph.emit({ type: 'phase_start', phase: 'research_scope' });
      researchDeps.graph.emit({ type: 'research_brief', brief });
      researchDeps.graph.emit({ type: 'sub_question_start', subQuestionId: 'sq1', index: 0, total: 1 });
      researchDeps.graph.emit({ type: 'sub_question_complete', subQuestionId: 'sq1', findingId: 'f1', status: 'confirmed' });
      researchDeps.graph.emit({ type: 'finding', subQuestionId: 'sq1', finding: report.findings[0] });
      researchDeps.graph.emit({ type: 'report', report });
      return runResult();
    });
    (buildResearchGraph as jest.Mock).mockImplementation((deps) => {
      researchDeps = deps;
      return { invoke };
    });
    (buildDataAgentGraph as jest.Mock).mockReturnValue({
      invoke: jest.fn().mockResolvedValue({
        explainerOutput: { narrative: 'Standard answer', dataLineage: null, caveats: [], charts: [] },
        toolCalls: [],
        tokensUsed: { prompt: 1, completion: 1, total: 2 },
        plan: null,
        revisionCount: 0,
      }),
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataAgentAgentService,
        { provide: PrismaService, useValue: prisma },
        { provide: LlmService, useValue: llm },
        { provide: GroundingService, useValue: grounding },
        { provide: JoinPathResolverService, useValue: { getTopology: jest.fn().mockResolvedValue({ datasets: ['orders'], edges: [] }) } },
        { provide: NeoOntologyService, useValue: { listDatasets: jest.fn().mockResolvedValue([{ name: 'orders' }]) } },
        { provide: DiscoveryService, useValue: {} },
        { provide: SandboxService, useValue: {} },
        { provide: DataAgentService, useValue: dataAgentService },
        { provide: SystemSettingsService, useValue: settings },
        { provide: BusinessOntologyReadService, useValue: { getLayerVersion: jest.fn().mockResolvedValue(9) } },
        { provide: BusinessSlicesService, useValue: {} },
        { provide: BusinessSearchService, useValue: {} },
        { provide: LiveAnswersService, useValue: liveAnswers },
      ],
    }).compile();
    service = module.get(DataAgentAgentService);
  });

  afterEach(() => jest.clearAllMocks());

  const run = (mode?: 'standard' | 'deep_research', events: any[] = []) =>
    service.executeAgent(chatId, messageId, 'Why is EU revenue highest?', userId, (e) => events.push(e), testAnswerModel(), false, mode ? { mode } : undefined);

  it('streams the research events in order and stores metadata.research, the evidence and the turn summary', async () => {
    const events: any[] = [];
    await run('deep_research', events);

    expect(buildDataAgentGraph).not.toHaveBeenCalled();
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('message_start');
    expect(types.slice(types.indexOf('phase_start'))).toEqual([
      'phase_start',
      'research_brief',
      'sub_question_start',
      'sub_question_complete',
      'finding',
      'report',
      'message_complete',
    ]);
    expect(types.indexOf('discovery_complete')).toBeLessThan(types.indexOf('research_brief'));

    const [id, content, metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(id).toBe(messageId);
    expect(status).toBe('complete');
    expect(content).toBe(report.answer);
    expect(metadata.mode).toBe('deep_research');
    expect(metadata.answerModel).toEqual({ id: null, name: 'test-model', provider: 'openai' });
    expect(metadata.research).toMatchObject({ brief, report, scopeOutcome: 'brief', reflections: [], located: [] });
    expect(metadata.research.limits).not.toHaveProperty('maxParallel');
    expect(metadata.research.budget).toMatchObject({ queries: 1, maxQueries: 20 });
    expect(metadata.evidence).toBe(evidence);
    expect(metadata.caveats).toEqual(['Corroboration inconclusive']);
    expect(metadata.executedQueries).toHaveLength(1);
    expect(metadata.datasetsUsed).toEqual(['orders']);
    expect(metadata.turnSummary).toMatchObject({ datasets: ['orders'], grain: 'region' });
    // Concept tool calls are recorded by name and outcome only
    expect(metadata.toolCalls).toEqual([{ phase: 'research_scope', name: 'search_concepts', args: {}, result: 'ok: 1 concepts' }]);
    // The work on the answer is over once the run ends
    expect(liveAnswers.whileAnswering).toHaveBeenCalledWith(messageId, expect.any(Function));
    expect(writing.size).toBe(0);
  });

  it('prices a run as stated for the models of its provider, read once (#1390)', async () => {
    const own = { provider: 'openai', model: 'own', inputPerMTok: 1, outputPerMTok: 2 };
    const setting = { ...own, inputPerMTok: 9 };
    storedSettings = { benchmarks: { prices: [setting] } };
    await run('deep_research');
    expect(researchDeps.priceOverrides).toEqual([setting]);

    modelFacts.mockClear();
    modelFacts.mockResolvedValue([{ provider: 'openai', model: 'own', contextWindow: null, prices: { inputPerMTok: 1, outputPerMTok: 2 } }]);
    const as = (id: string | null) =>
      service.executeAgent(chatId, messageId, 'Why?', userId, () => undefined, { ...testAnswerModel(), id }, false, { mode: 'deep_research' });
    await as('0c0a8010-0000-4000-8000-000000000001');
    expect(researchDeps.priceOverrides).toEqual([own]);
    expect(modelFacts).toHaveBeenCalledTimes(1);
    // A benchmark arm: the settings come first
    await as(null);
    expect(researchDeps.priceOverrides).toEqual([setting, { ...own, fallback: true }]);
  });

  it('gives the research graph the asker\'s day and zone, and stores the day without the zone (#1160)', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-26T03:00:00.000Z'));
    try {
      prisma.userSettings.findUnique.mockResolvedValue({ value: { timeZone: 'America/Costa_Rica' } } as any);
      const events: any[] = [];
      await run('deep_research', events);

      expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ today: '2026-12-25', todayKind: 'local_differs', todayZone: 'America/Costa_Rica' }));
      const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
      expect(metadata.today).toEqual({ day: '2026-12-25', source: 'profile' });
      expect(JSON.stringify(metadata)).not.toContain('Costa_Rica');
      expect(JSON.stringify(events)).not.toContain('Costa_Rica');
    } finally {
      now.mockRestore();
    }
  });

  it('gives the graph the tool-calling model and stores why the concept tools could not run (#848)', async () => {
    const scope = { ...runResult().scope, toolsUnavailable: { code: 'tools_not_supported' } };
    invoke.mockResolvedValueOnce(runResult({ scope }));
    await run('deep_research');
    expect(researchDeps.graph.toolModels).toEqual({ research_scope: toolModel, research_investigate: toolModel });
    // The tool client has the run's output limit too (#845)
    expect(toolModelCalls.mock.calls.at(-1)![3]).toMatchObject({ maxRetries: 0, maxOutputTokens: 16000 });
    const [, , metadata] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(metadata.research.scope).toEqual({ toolsUnavailable: { code: 'tools_not_supported' } });
    expect(metadata.diagnostics.signals).toContainEqual({
      code: 'fallback_taken',
      phase: 'research_scope',
      name: 'concept_tools_unavailable',
    });
  });

  it('stores metadata.periodCoverage of a research answer, and omits it when the run has none (#855)', async () => {
    const periodCoverage = { overlap: 'partial', filters: [{ dataset: 'orders', column: 'ordered_on', requested: { from: '2026-04-01', to: '2026-06-30' }, covered: { min: '2026-01-01', max: '2026-05-31' } }] };
    invoke.mockResolvedValueOnce(runResult({ periodCoverage }));
    await run('deep_research');
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2].periodCoverage).toEqual(periodCoverage);

    invoke.mockResolvedValueOnce(runResult());
    await run('deep_research');
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2]).not.toHaveProperty('periodCoverage');
  });

  it('stores how each sub-question was investigated, by counts and codes (#859)', async () => {
    const investigation = { mode: 'tools', toolCalls: 4, retrieves: 1, probes: 1, submits: 2, rejected: [{ code: 'join_not_declared' }] };
    const pipeline = { mode: 'pipeline', toolCalls: 0, retrieves: 0, probes: 0, submits: 0, rejected: [], fallback: 'pipeline' };
    const raw = { subQuestionId: 'sq1', findingId: 'f1', outcome: 'answered' };
    invoke.mockResolvedValueOnce(
      runResult({ findingsRaw: [{ ...raw, investigation, exploration: [{ tool: 'probe_sql', sql: 'SELECT 1' }] }, { ...raw, subQuestionId: 'sq2', investigation: pipeline }, { ...raw, subQuestionId: 'sq3' }] }),
    );
    await run('deep_research');
    const [, , metadata] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(metadata.research.subQuestions).toEqual([
      { subQuestionId: 'sq1', investigation },
      { subQuestionId: 'sq2', investigation: pipeline },
    ]);
    expect(metadata.diagnostics.signals).toEqual(
      expect.arrayContaining([
        { code: 'submit_rejected', phase: 'research_investigate' },
        { code: 'fallback_taken', phase: 'research_investigate', name: 'investigation_pipeline' },
      ]),
    );
  });

  it('stores the nearest measure, the substitutions and the restated sub-questions (#1140)', async () => {
    const investigation = { mode: 'tools', toolCalls: 1, retrieves: 0, probes: 0, submits: 1, rejected: [] };
    const nearest = { what: 'production per 1,000 ft', basis: 'gas equivalent' };
    const substitutedMeasure = [{ subQuestionId: 'sq2', substitutesFor: 'sq1', asked: 'oil benchmark', used: nearest.what, basis: nearest.basis, source: 'nearest' }];
    const restatedSubQuestions = [{ subQuestionId: 'sq3', without: ['sq1'] }];
    const findingsRaw = [
      { subQuestionId: 'sq1', findingId: 'f1', outcome: 'not_answerable', investigation, nearest },
      { subQuestionId: 'sq2', findingId: 'f2', outcome: 'answered', investigation },
    ];
    invoke.mockResolvedValueOnce(runResult({ findingsRaw, substitutedMeasure, restatedSubQuestions }));
    await run('deep_research');
    const { research } = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
    expect(research.subQuestions).toEqual([{ subQuestionId: 'sq1', investigation, nearest }, { subQuestionId: 'sq2', investigation }]);
    expect(research.substitutedMeasure).toEqual(substitutedMeasure);
    expect(research.restatedSubQuestions).toEqual(restatedSubQuestions);

    invoke.mockResolvedValueOnce(runResult({ substitutedMeasure: [], restatedSubQuestions: [] }));
    await run('deep_research');
    const empty = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2].research;
    expect(empty).not.toHaveProperty('substitutedMeasure');
    expect(empty).not.toHaveProperty('restatedSubQuestions');
  });

  it('lists the investigations in the order of the plan, not in the order the parallel sub-questions ended (#859)', async () => {
    const investigation = { mode: 'tools', toolCalls: 1, retrieves: 0, probes: 0, submits: 1, rejected: [] };
    const ended = ['sq3', 'sq9', 'sq2', 'sq1'].map((subQuestionId) => ({ subQuestionId, findingId: `f-${subQuestionId}`, outcome: 'answered', investigation }));
    const base = runResult();
    const brief = { ...base.brief, subQuestions: ['sq1', 'sq2', 'sq3'].map((id) => ({ id, text: id, purpose: 'p', dependsOn: [] })) };
    invoke.mockResolvedValueOnce(runResult({ brief, findingsRaw: ended }));
    await run('deep_research');
    const [, , metadata] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(metadata.research.subQuestions.map((s: any) => s.subQuestionId)).toEqual(['sq1', 'sq2', 'sq3', 'sq9']);
  });

  it('stores metadata.diagnostics with context and signals on a finished research answer (DIAG.1, #515)', async () => {
    invoke.mockResolvedValueOnce(
      runResult({ report: { ...runResult().report, report: { ...report, stoppedBy: 'maxQueries' } } }),
    );
    await run('deep_research');
    const [, , metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(status).toBe('complete');
    expect(metadata.diagnostics.context).toMatchObject({
      schemaVersion: 1,
      mode: 'deep_research',
      provider: 'openai',
      modelsByPhase: { default: { model: 'm' } },
      settings: { dataAgent: { research: { maxQueries: 20, budgetUsd: 2 } } },
    });
    expect(metadata.diagnostics.signals).toContainEqual({ code: 'budget_exhausted', name: 'maxQueries' });
  });

  it('stores the decisions of each located sub-question and the versions, and sends neither in an event before the answer (DIAG2.1, #543)', async () => {
    const located = [{ subQuestionId: 'sq1', concepts: [], mappings: [], datasets: ['orders'], metrics: [], joinStatus: 'none_needed', warnings: [], decisions: { datasets: [{ name: 'orders', reasons: ['retrieved'] }] } }];
    invoke.mockResolvedValueOnce(runResult({ located }));
    const events: any[] = [];
    await run('deep_research', events);
    const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
    expect(metadata.research.located).toEqual(located);
    expect(metadata.diagnostics.context.versions).toEqual({
      semanticModelId: 'sm-1',
      semanticModelVersion: null,
      ontologySourceModelHash: null,
      ontologyOutOfDate: null,
      businessLayerVersion: 9,
      graphVersion: 1,
    });
    expect(JSON.stringify(events.filter((e) => e.type !== 'message_complete'))).not.toContain('decisions');
  });

  it('F1 (#850): "Use your assumptions." researches the original question, and the turn summary keeps it', async () => {
    const original = 'Why is EU revenue highest?';
    const reply = 'Use your assumptions.';
    const clarification = {
      role: 'assistant',
      content: 'I have a question before I start the research',
      status: 'clarification_needed',
      metadata: { clarificationQuestions: [{ question: 'Which reading?', assumption: 'Net revenue', options: [] }] },
    };
    // The stored history, newest first: it ends with the reply itself
    prisma.dataChatMessage.findMany.mockResolvedValueOnce([
      { role: 'user', content: reply, status: 'complete', metadata: {} },
      clarification,
      { role: 'user', content: original, status: 'complete', metadata: {} },
    ] as any);

    await service.executeAgent(chatId, messageId, reply, userId, () => undefined, testAnswerModel(), false, { mode: 'deep_research' });

    const question = `${original}\n\nAssumptions to use: Net revenue`;
    expect(grounding.buildContextPack.mock.calls[0][1]).toBe(question);
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        question,
        searchText: original,
        clarificationReply: 'use your assumptions; Net revenue',
        clarificationRound: 1,
      }),
    );
    const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
    expect(metadata.turnSummary.question).toBe(original);
    expect(metadata.resolvedQuestion).toEqual({ isReply: true, rounds: 1 });
  });

  it('gives the graph the reading a reply picks and stores how it was settled (#961)', async () => {
    const original = 'Why is EU revenue highest?';
    const net = { label: 'Net revenue', interpretation: 'after refunds' };
    const gross = { label: 'Gross revenue', interpretation: 'before refunds' };
    const clarification = {
      role: 'assistant',
      content: 'I have a question before I start the research',
      status: 'clarification_needed',
      metadata: { clarificationQuestions: [{ question: 'Which reading?', assumption: net.interpretation, options: [net, gross] }] },
    };
    prisma.dataChatMessage.findMany.mockResolvedValueOnce([
      { role: 'user', content: 'the second', status: 'complete', metadata: {} },
      clarification,
      { role: 'user', content: original, status: 'complete', metadata: {} },
    ] as any);
    invoke.mockResolvedValueOnce(runResult({ scope: { ...runResult().scope, clarificationResolved: 'ordinal' } }));

    await service.executeAgent(chatId, messageId, 'the second', userId, () => undefined, testAnswerModel(), false, { mode: 'deep_research' });

    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ chosenReading: gross, chosenHow: 'ordinal', shownOptions: [net, gross], clarificationRound: 1 }),
    );
    const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
    expect(metadata.research.scope).toEqual({ clarificationResolved: 'ordinal' });
  });

  it('records a removed period at metadata.research.scope.periodDropped (#962)', async () => {
    invoke.mockResolvedValueOnce(runResult({ scope: { ...runResult().scope, periodDropped: true } }));
    await run('deep_research');
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2].research.scope).toEqual({ periodDropped: true });
  });

  it('gives the graph no reading for a new question, and keeps both scope details (#961)', async () => {
    const scope = { ...runResult().scope, clarificationResolved: 'repeated', toolsUnavailable: { code: 'model_error' } };
    invoke.mockResolvedValueOnce(runResult({ scope }));
    await run('deep_research');
    const input = invoke.mock.calls.at(-1)![0];
    for (const key of ['chosenReading', 'chosenHow', 'shownOptions']) expect(input).not.toHaveProperty(key);
    const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
    expect(metadata.research.scope).toEqual({ toolsUnavailable: { code: 'model_error' }, clarificationResolved: 'repeated' });

    await run('deep_research');
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2].research).not.toHaveProperty('scope');
  });

  it('gives the run a signal that "Answer now" aborts', async () => {
    invoke.mockImplementationOnce(async () => {
      expect(researchDeps.signal.aborted).toBe(false);
      answerNow.abort();
      expect(researchDeps.signal.aborted).toBe(true);
      expect(stop.signal.aborted).toBe(false);
      return runResult({ stoppedBy: { cap: 'user', limit: null, used: null, message: 'stopped' }, report: { ...runResult().report, report: { ...report, stoppedBy: 'user' } } });
    });
    await run('deep_research');
    const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
    expect(metadata.research.report.stoppedBy).toBe('user');
    expect(writing.size).toBe(0);
  });

  /** The next run uses the real research graph, on a model whose calls end only when aborted. */
  function realGraph() {
    const model = new StubChatModel({ replies: {}, hang: true });
    const actual = jest.requireActual<typeof import('./research/graph')>('./research/graph');
    (buildResearchGraph as jest.Mock).mockImplementationOnce((deps) =>
      actual.buildResearchGraph({
        ...deps,
        graph: { ...deps.graph, llm: model, structuredLlm: model, phaseModels: undefined },
        business: oneConceptBusiness(),
      }),
    );
    return model;
  }

  it('"Answer now" during a model call aborts it, and the report is written (#847)', async () => {
    const model = realGraph();
    const events: any[] = [];
    const running = run('deep_research', events);
    while (model.requests.generate + model.requests.stream === 0) await new Promise((r) => setTimeout(r, 5));
    answerNow.abort();
    await running;

    expect(model.aborted).toBe(1);
    const [, content, metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(status).toBe('complete');
    expect(content).toContain('Stopped at your request.');
    expect(metadata.research.report.stoppedBy).toBe('user');
    expect(events.map((e) => e.type)).toContain('report');
    expect(JSON.stringify([events, metadata])).not.toContain('llm_timeout');
  });

  it('"Answer now" asked before the run began still ends complete with a report (#1422)', async () => {
    const model = realGraph();
    answerNow.abort();
    const events: any[] = [];

    await run('deep_research', events);

    // Nothing was asked of the model: every call of the investigation was refused before it was sent
    expect(model.requests.generate + model.requests.stream).toBe(0);
    const [, content, metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(status).toBe('complete');
    expect(content).toContain('Stopped at your request.');
    expect(metadata.research.report.stoppedBy).toBe('user');
    expect(events.map((e) => e.type)).toContain('report');
    expect(events.map((e) => e.type)).not.toContain('message_error');
    expect(events.at(-1)).toMatchObject({ type: 'message_complete' });
    expect(writing.size).toBe(0);
  });

  it('a stored research.enabled: false does not turn the mode off, and the stored caps still apply (#540)', async () => {
    storedSettings = { dataAgent: { research: { enabled: false, maxQueries: 7, budgetUsd: 0.5 } } };
    const events: any[] = [];
    await run('deep_research', events);

    expect(buildResearchGraph).toHaveBeenCalledTimes(1);
    expect(buildDataAgentGraph).not.toHaveBeenCalled();
    const [, , metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(status).toBe('complete');
    expect(metadata.research.limits).toMatchObject({ maxQueries: 7, budgetUsd: 0.5 });
    expect(events.map((e) => e.type)).not.toContain('message_error');
    expect(events.at(-1)).toMatchObject({ type: 'message_complete' });
  });

  it('stores a research clarification with its options and status clarification_needed', async () => {
    const questions = [{ question: 'Which revenue?', assumption: 'Net revenue', options: [{ label: 'Net', interpretation: 'after refunds' }, { label: 'Gross', interpretation: 'before refunds' }] }];
    invoke.mockResolvedValueOnce(runResult({ outcome: 'clarification', report: null, clarificationQuestions: questions, executedQueries: [] }));
    const events: any[] = [];
    await run('deep_research', events);

    const [, content, metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(status).toBe('clarification_needed');
    expect(content).toContain('Gross');
    expect(metadata.clarificationQuestions).toEqual(questions);
    expect(metadata.research.scopeOutcome).toBe('brief');
    expect(events.map((e) => e.type)).toContain('clarification_requested');
  });

  it('marks the message failed when the scope stage fails', async () => {
    invoke.mockResolvedValueOnce(runResult({ outcome: 'failed', report: null, error: 'scope_failed' }));
    const events: any[] = [];
    await run('deep_research', events);
    const [, , metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(status).toBe('failed');
    expect(metadata.error).toBe('research_failed');
    expect(metadata.answerModel).toEqual({ id: null, name: 'test-model', provider: 'openai' });
    expect(events.at(-1)).toMatchObject({ type: 'message_error', code: 'research_failed' });
    expect(writing.size).toBe(0);
  });

  it('says that the model is retired when the research plan failed for it (#1569)', async () => {
    const sentence =
      'Anthropic does not offer the model "claude-sonnet-4-5-20250929": it is retired or its name is not known. ' +
      'An administrator can choose another model under Administration, LLM providers.';
    invoke.mockResolvedValueOnce(runResult({ outcome: 'failed', report: null, error: `Research scope failed: ${sentence}` }));
    const events: any[] = [];

    await run('deep_research', events);

    const message = `The research could not start. ${sentence} No data was queried.`;
    expect(events.at(-1)).toMatchObject({ type: 'message_error', code: 'research_failed', message });
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![1]).toBe(message);
  });

  it('a scope model call past its time limit fails the message with llm_timeout (DA5.1)', async () => {
    const real = (service as any).activityOptions.bind(service);
    jest.spyOn(service as any, 'activityOptions').mockImplementation((...args: unknown[]) => ({ ...real(...args), callTimeoutMs: 30, maxRetries: 0 }));
    invoke.mockImplementationOnce(async () => {
      const silent = {
        invoke: (_m: unknown, o?: { signal?: AbortSignal }) =>
          new Promise((_r, reject) => o?.signal?.addEventListener('abort', () => reject(new Error('AbortError')))),
      };
      await researchDeps.graph.tracer.traceStructuredStream({ phase: 'research_scope', purpose: 'research_brief', structuredOutput: true }, [], silent);
      return runResult();
    });
    const events: any[] = [];
    await run('deep_research', events);
    const [, content, metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(status).toBe('failed');
    expect(content).toContain('while scoping the research');
    expect(metadata).toMatchObject({ mode: 'deep_research', error: 'llm_timeout', reason: 'llm_timeout', failedPhase: 'research_scope' });
    expect(events.at(-1)).toMatchObject({ type: 'message_error', code: 'llm_timeout', phase: 'research_scope' });
    expect((metadata as any).diagnostics.signals).toContainEqual({ code: 'llm_timeout', phase: 'research_scope' });
    expect(events.filter((e) => e.type === 'activity').map((e) => e.kind)).toEqual(
      expect.arrayContaining(['llm_sent', 'llm_timeout']),
    );
    expect(writing.size).toBe(0);
  });

  it('source changes guard (OD.17): one guard for the run; stores the outcome, the caveat and the broken elements of a refusal', async () => {
    storedSettings = { dataAgent: { guards: { sourceChanges: { enabled: true } } } };
    invoke.mockImplementationOnce(async () => {
      // As a sub-question does: without a DoctorReadService the read fails and nothing is refused
      expect(await researchDeps.graph.sourceChanges.check({ datasets: ['orders'] })).toBeNull();
      return runResult();
    });
    await run('deep_research');
    const [, , metadata] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect(metadata.guards).toEqual({
      sourceChanges: { checked: false, matched: [], findingCodes: [], runId: null, ageHours: null, reason: 'diagnosis_unavailable' },
    });
    expect(metadata.caveats).toEqual([
      'Corroboration inconclusive',
      'It was not checked whether the data this question needs changed in the source: the last check-up of the Ontology Doctor could not be read.',
    ]);
  });

  it('source changes guard off (the default): the research graph gets no guard and nothing is stored', async () => {
    await run('deep_research');
    expect(researchDeps.graph).not.toHaveProperty('sourceChanges');
    expect(dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2]).not.toHaveProperty('guards');
  });

  describe('part of the conversation not used (#1107)', () => {
    const history = (n: number) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}`, status: 'complete', metadata: {} }));
    const storedMetadata = () => dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];

    it('stores the caveat beside those of the report, and the counts', async () => {
      prisma.dataChatMessage.findMany.mockResolvedValueOnce(history(10) as any);
      prisma.dataChatMessage.count.mockResolvedValue(14 as any);

      await run('deep_research');

      expect(storedMetadata().mode).toBe('deep_research');
      expect(storedMetadata().conversation).toEqual({ read: 10, dataTurns: 0, droppedMessages: 0, droppedTurns: 0, olderMessages: 4 });
      expect(storedMetadata().caveats).toEqual(['Corroboration inconclusive', CONVERSATION_NOT_USED_CAVEAT]);
    });

    it('stores neither when all of the conversation was used', async () => {
      prisma.dataChatMessage.findMany.mockResolvedValueOnce(history(3) as any);

      await run('deep_research');

      expect(prisma.dataChatMessage.count).not.toHaveBeenCalled();
      expect(storedMetadata()).not.toHaveProperty('conversation');
      expect(storedMetadata().caveats).toEqual(['Corroboration inconclusive']);
    });
  });

  it('does not give Standard the "Answer now" signal: the answer completes as usual (#1422)', async () => {
    answerNow.abort();
    await run();
    expect(buildResearchGraph).not.toHaveBeenCalled();
    const [, content, , status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
    expect([content, status]).toEqual(['Standard answer', 'complete']);
  });

  it('leaves Standard unchanged: no research graph, no mode in the metadata', async () => {
    await run();
    expect(buildResearchGraph).not.toHaveBeenCalled();
    expect(buildDataAgentGraph).toHaveBeenCalled();
    const metadata = dataAgentService.updateAssistantMessage.mock.calls.at(-1)![2];
    expect(metadata).not.toHaveProperty('mode');
    expect(metadata).not.toHaveProperty('research');
  });
});
