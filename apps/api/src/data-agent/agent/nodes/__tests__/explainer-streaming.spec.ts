/**
 * DA2.10 — the Explainer streams the answer text.
 *
 * Uses the real DataAgentTracer and a fake streaming model, so the events,
 * the final narrative and the recorded traces are what production produces.
 */

import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { createExplainerNode } from '../explainer.node';
import { DataAgentTracer } from '../../utils/data-agent-tracer';
import { DataAgentStateType } from '../../state';
import { PlanArtifact } from '../../types';

function plan(overrides: Partial<PlanArtifact> = {}): PlanArtifact {
  return {
    complexity: 'simple',
    intent: 'Total revenue by region',
    metrics: ['revenue'],
    dimensions: ['region'],
    timeWindow: null,
    filters: [],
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
    querySpecs: null,
    stepResults: [
      {
        stepId: 1,
        description: 'Revenue by region',
        strategy: 'sql',
        sqlResult: { rowCount: 2, columns: ['region', 'revenue'], data: 'region | revenue\n--- | ---\nEast | 10\nWest | 20' },
      },
    ],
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
  } as DataAgentStateType;
}

async function* streamOf(chunks: AIMessageChunk[], failAfter?: number) {
  let i = 0;
  for (const chunk of chunks) {
    if (failAfter !== undefined && i === failAfter) throw new Error('connection reset');
    i++;
    yield chunk;
  }
}

const CHUNKS = () => [
  new AIMessageChunk({ content: [{ type: 'thinking', thinking: 'Let me think', index: 0 } as any] }),
  new AIMessageChunk({ content: [{ type: 'text', text: 'West leads ', index: 1 }] }),
  new AIMessageChunk({ content: [{ type: 'text', text: 'with **20**', index: 1 }] }),
  new AIMessageChunk({ content: [{ type: 'text', text: ', East has 10.', index: 1 }] }),
  new AIMessageChunk({ content: '', usage_metadata: { input_tokens: 400, output_tokens: 12, total_tokens: 412 } }),
];

describe('createExplainerNode — streaming', () => {
  let events: Array<Record<string, any>>;
  let emit: jest.Mock;
  let tracer: DataAgentTracer;

  beforeEach(() => {
    events = [];
    emit = jest.fn((e) => events.push(e));
    tracer = new DataAgentTracer('msg-1', 'anthropic', 'claude', 0, emit);
  });

  it.each([
    ['data narrative', state()],
    ['conversational answer', state({ plan: plan({ complexity: 'conversational', steps: [] }), stepResults: null })],
  ])('emits message_chunk deltas then a final text equal to their concatenation (%s)', async (_label, s) => {
    const llm = {
      stream: jest.fn(async () => streamOf(CHUNKS())),
      invoke: jest.fn(),
    };
    const node = createExplainerNode(llm, {} as any, emit, tracer);

    const result = await node(s);

    const chunks = events.filter((e) => e.type === 'message_chunk').map((e) => e.content);
    expect(chunks).toEqual(['West leads ', 'with **20**', ', East has 10.']);
    const text = events.filter((e) => e.type === 'text');
    expect(text).toHaveLength(1);
    expect(text[0].content).toBe(chunks.join(''));
    expect(result.explainerOutput!.narrative).toBe(chunks.join(''));
    // The final text comes after every chunk
    const lastChunk = events.map((e) => e.type).lastIndexOf('message_chunk');
    expect(events.findIndex((e) => e.type === 'text')).toBeGreaterThan(lastChunk);
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(result.tokensUsed).toEqual({ prompt: 400, completion: 12, total: 412 });
  });

  it('records token usage and time to first token in the trace', async () => {
    const llm = { stream: jest.fn(async () => streamOf(CHUNKS())), invoke: jest.fn() };
    const node = createExplainerNode(llm, {} as any, emit, tracer);

    await node(state());

    const [trace] = tracer.getTraces();
    expect(trace).toMatchObject({
      phase: 'explainer',
      purpose: 'narrative',
      promptTokens: 400,
      completionTokens: 12,
      totalTokens: 412,
      responseContent: 'West leads with **20**, East has 10.',
    });
    expect(trace.timeToFirstTokenMs).toEqual(expect.any(Number));
    expect(trace.error).toBeUndefined();
  });

  it('falls back to one invoke and emits the full text when the stream fails mid-way', async () => {
    const llm = {
      stream: jest.fn(async () => streamOf(CHUNKS(), 2)),
      invoke: jest.fn().mockResolvedValue(
        new AIMessage({
          content: 'West leads with 20, East has 10.',
          usage_metadata: { input_tokens: 400, output_tokens: 11, total_tokens: 411 },
        }),
      ),
    };
    const node = createExplainerNode(llm, {} as any, emit, tracer);

    const result = await node(state());

    // One partial chunk went out before the failure
    expect(events.filter((e) => e.type === 'message_chunk').map((e) => e.content)).toEqual(['West leads ']);
    // The final text replaces it
    const text = events.filter((e) => e.type === 'text');
    expect(text).toHaveLength(1);
    expect(text[0].content).toBe('West leads with 20, East has 10.');
    expect(result.explainerOutput!.narrative).toBe('West leads with 20, East has 10.');
    expect(llm.invoke).toHaveBeenCalledTimes(1);
    expect(result.tokensUsed).toEqual({ prompt: 400, completion: 11, total: 411 });

    const traces = tracer.getTraces();
    expect(traces).toHaveLength(2);
    expect(traces[0].error).toBe('connection reset');
    expect(traces[1].error).toBeUndefined();
  });

  it('uses invoke when the model has no stream interface', async () => {
    const llm = { invoke: jest.fn().mockResolvedValue(new AIMessage({ content: 'Plain answer.' })) };
    const node = createExplainerNode(llm, {} as any, emit, tracer);

    const result = await node(state());

    expect(events.some((e) => e.type === 'message_chunk')).toBe(false);
    expect(events.find((e) => e.type === 'text')!.content).toBe('Plain answer.');
    expect(result.explainerOutput!.narrative).toBe('Plain answer.');
  });

  it('reports an error narrative when both stream and fallback fail', async () => {
    const llm = {
      stream: jest.fn(async () => streamOf(CHUNKS(), 0)),
      invoke: jest.fn().mockRejectedValue(new Error('provider down')),
    };
    const node = createExplainerNode(llm, {} as any, emit, tracer);

    const result = await node(state());

    expect(result.explainerOutput!.narrative).toContain('provider down');
    expect(events.find((e) => e.type === 'text')!.content).toContain('provider down');
  });

  it.each([
    ['data narrative', state()],
    ['conversational answer', state({ plan: plan({ complexity: 'conversational', steps: [] }), stepResults: null })],
  ])('an answer cut at the output limit says so (DA6.1): %s', async (_label, s) => {
    const cut = [...CHUNKS(), new AIMessageChunk({ content: '', additional_kwargs: { stop_reason: 'max_tokens' } })];
    const llm = { stream: jest.fn(async () => streamOf(cut)), invoke: jest.fn() };
    const result = await createExplainerNode(llm, {} as any, emit, tracer)(s);
    expect(result.explainerOutput!.caveats).toContain('The answer was cut at the output limit.');

    const whole = { stream: jest.fn(async () => streamOf(CHUNKS())), invoke: jest.fn() };
    const complete = await createExplainerNode(whole, {} as any, emit, tracer)(s);
    expect(complete.explainerOutput!.caveats).not.toContain('The answer was cut at the output limit.');
  });
});
