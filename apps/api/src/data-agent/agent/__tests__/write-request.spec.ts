/**
 * DA6.12 (#856): a request to change data ends with one sentence written in
 * code, after the router's call alone. The real graph, nodes and tracer; only
 * the LLM, the warehouse, the resolver and Neo4j are mocked.
 */
import { AIMessageChunk } from '@langchain/core/messages';
import { DEFAULT_GUARD_SETTINGS } from '../../../common/schemas/settings.schema';
import { buildTurnSummary } from '../conversation/turn-summary';
import { buildDataAgentGraph } from '../graph';
import { routerOutputSchemaFor } from '../nodes/router.node';
import { buildRouterInstructions } from '../prompts/router.prompt';
import { buildSubRunGraph } from '../research/sub-run';
import type { RouterOutput } from '../types';
import { DataAgentTracer } from '../utils/data-agent-tracer';

const E5 = 'Delete the downtime events for 2025';
const ANSWER = 'I can only read data. I cannot change, add or delete anything in the warehouse.';
const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };

async function* chat() {
  yield new AIMessageChunk({ content: 'Here is what I think.' });
}

async function ask(question: string, route: RouterOutput['route'], opts: { subRun?: boolean; state?: Record<string, unknown> } = {}) {
  const output: RouterOutput = {
    route,
    intent: 'Remove events',
    ambiguities: [{ question: 'Which events?', assumption: 'All of them' }],
    confidenceLevel: 'high',
    clarificationQuestions: [],
    followUpOf: null,
    query: null,
    // Would be refused as missing data if concept coverage ran
    requiredConcepts: [{ phrase: 'downtime events', kind: 'entity', mappedTo: null }],
  };
  const llm: any = {
    withStructuredOutput: jest.fn(() => ({ invoke: jest.fn(async () => ({ parsed: output, raw })) })),
    stream: jest.fn(async () => chat()),
    invoke: jest.fn(),
    bindTools: jest.fn(),
  };
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const discoveryService = { validateQuery: jest.fn(), executeQuery: jest.fn() };
  const sourceChanges = { check: jest.fn(), checkPlan: jest.fn(), outcome: jest.fn(() => null) };
  const deps: any = {
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: {},
    discoveryService,
    sandboxService: { executeCode: jest.fn() },
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
    fastPath: true,
    guards: DEFAULT_GUARD_SETTINGS,
    sourceChanges,
  };
  const graph: any = opts.subRun ? (buildSubRunGraph as any)(deps, 100) : (buildDataAgentGraph as any)(deps);
  const state = await graph.invoke({
    userQuestion: question,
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
    contextPack: { datasets: [], relationships: [], metrics: [], retrieval: [], fieldValues: [], verifiedExamples: [] } as any,
    ontologyDatasetNames: [],
    userPreferences: [],
    clarificationRound: 0,
    ...opts.state,
  });
  return { state, llm, discoveryService, sourceChanges, purposes: tracer.getTraces().map((t) => t.purpose), events: emit.mock.calls.map(([e]) => e) };
}

describe('write requests (DA6.12)', () => {
  it.each([
    ['the router chose write_request', 'write_request' as const],
    ['the router chose conversational: caught in code', 'conversational' as const],
  ])('%s: the code-built sentence, one model call', async (_, route) => {
    const run = await ask(E5, route);

    expect(run.purposes).toEqual(['route']);
    expect(run.llm.stream).not.toHaveBeenCalled();
    expect(run.llm.invoke).not.toHaveBeenCalled();
    expect(run.state.explainerOutput).toMatchObject({ narrative: ANSWER, caveats: [], charts: [] });
    expect(run.events.filter((e) => e.type === 'text').map((e) => e.content)).toEqual([ANSWER]);
    expect(run.state.cannotAnswer).toEqual({ reason: 'read_only', detail: ANSWER });
    // No guard ran: nothing but the route is recorded
    expect(run.state.routing).toEqual({ fastPath: true, route: 'write_request', tier: 'write_request', escalated: false, escalationReason: null, repairs: 0 });
    expect(run.sourceChanges.check).not.toHaveBeenCalled();
    expect(run.discoveryService.validateQuery).not.toHaveBeenCalled();
    expect(run.discoveryService.executeQuery).not.toHaveBeenCalled();
    expect(run.state.plan).toMatchObject({ complexity: 'conversational', steps: [], ambiguities: [] });
    // Nothing for the next question to build on
    expect(buildTurnSummary({ question: E5, plan: run.state.plan } as any)).toBeNull();
  });

  it.each(['Create a chart of the downtime events', 'Update me on the downtime events', 'What does downtime mean?'])(
    '"%s" routed conversational is answered as before',
    async (question) => {
      const run = await ask(question, 'conversational');
      expect(run.purposes).toEqual(['route', 'conversational_narrative']);
      expect(run.state.cannotAnswer).toBeNull();
      expect(run.state.routing).toMatchObject({ route: 'conversational', tier: 'conversational' });
      expect(run.state.explainerOutput.narrative).toBe('Here is what I think.');
    },
  );

  it('the safety net leaves every other route alone', async () => {
    const run = await ask(E5, 'analytical', { state: { contextPack: null } });
    expect(run.state.routing.route).toBe('analytical');
    expect(run.state.cannotAnswer?.reason).not.toBe('read_only');
  });

  it('a Deep research sub-run ends with the same refusal and no further call', async () => {
    const run = await ask(E5, 'conversational', { subRun: true });
    expect(run.purposes).toEqual(['route']);
    expect(run.state.cannotAnswer).toMatchObject({ reason: 'read_only' });
    expect(run.discoveryService.executeQuery).not.toHaveBeenCalled();
  });

  it('the router offers the route whatever guards are on, and its prompt defines it', () => {
    for (const information of [false, true])
      for (const conceptCoverage of [false, true])
        expect(routerOutputSchemaFor({ information, conceptCoverage }).shape.route.safeParse('write_request').success).toBe(true);
    expect(buildRouterInstructions('postgresql', 0)).toContain('- **write_request**: the user asks to insert, update, delete, load, create or drop data or tables');
  });
});
