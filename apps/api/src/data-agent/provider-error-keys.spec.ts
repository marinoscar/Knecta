/**
 * #1370: a provider quotes the key it refused. Wherever a Data Agent answer
 * fails on such an error, the status stays and the key is in no event, stored
 * message, trace or log: Standard, Deep research, business-only answers, the
 * stream route, embeddings and the benchmark control arm. The generation run is
 * in `semantic-models/runs/__tests__/provider-failure-run.spec.ts`.
 */
import { randomBytes } from 'crypto';
import { inspect } from 'util';
import { Logger } from '@nestjs/common';
import { ControlArmService } from '../benchmarks/control/control-arm.service';
import { EmbeddingService } from '../embedding/embedding.service';
import { traceErrorText } from '../llm/credential-redaction';
import { AgentStreamController } from './agent-stream.controller';
import { shop, silenceAndFix, wire, type Case } from './agent/__tests__/business-first-unchanged.fixture';
import { ask } from './agent/business-only/__tests__/purchasing.fixture';
import { testAnswerModel } from '../../test/helpers/answer-model';
import { ENVIRONMENT_CHOICE } from '../../test/helpers/model-choice';
import { asAdmin } from '../../test/helpers/people';

const KEY = `sk-proj-${randomBytes(24).toString('hex')}`;
const refused = () => Object.assign(new Error(`401 Incorrect API key provided: ${KEY}.`), { status: 401 });
const HIDDEN = '401 Incorrect API key provided: [hidden]';

/** Every line any logger wrote, with stacks and objects in full. */
const logs = () =>
  (['log', 'warn', 'error', 'debug', 'verbose'] as const)
    .map((level) => inspect((Logger.prototype[level] as jest.Mock).mock?.calls ?? [], { depth: 8, breakLength: Infinity, maxStringLength: Infinity, maxArrayLength: Infinity }))
    .join('\n');

/** The key is nowhere in `kept`, and the status is still told there. */
function expectHidden(...kept: unknown[]) {
  const text = inspect(kept, { depth: 12, breakLength: Infinity, maxStringLength: Infinity, maxArrayLength: Infinity });
  expect(text).not.toContain(KEY);
  expect(text).not.toContain(KEY.slice(8, 24));
  expect(text).toContain('401');
}

const rejecting = async () => Promise.reject(refused());
const failingModel = { invoke: rejecting, stream: rejecting, withStructuredOutput: () => ({ invoke: rejecting, stream: rejecting }), bindTools: () => ({ invoke: rejecting }) };
const failPhases = (keep: string[] = []) => (models: Record<string, any>) => {
  for (const phase of Object.keys(models)) if (!keep.includes(phase)) models[phase] = failingModel;
};

describe('an answer of the Data Agent with a refused key', () => {
  silenceAndFix();

  async function answer(spec: Partial<Case>) {
    const w = wire({ world: shop, question: 'Revenue of the clients by region', script: {}, ...spec } as Case, true);
    await w.service.executeAgent('chat-1', 'msg-1', 'Revenue of the clients by region', 'user-1', (e) => void w.events.push(e), testAnswerModel(), false, spec.mode ? { mode: spec.mode } : {});
    await new Promise((resolve) => setImmediate(resolve));
    return { ...w, seen: w.captured() };
  }

  it.each([['Standard', undefined], ['Deep research', 'deep_research' as const]])('%s: every model call fails', async (_name, mode) => {
    const w = await answer({ mode, models: failPhases() });

    expectHidden(w.events, w.stored, logs());
    expect(inspect([w.events, w.stored], { depth: 12, breakLength: Infinity, maxStringLength: Infinity })).toContain('[hidden]');
  });

  it('Deep research: the brief is written and every later call fails', async () => {
    const brief = {
      interpretation: 'Revenue by region',
      concepts: [{ name: 'Client', role: 'entity' }],
      population: null,
      timeScope: null,
      periodWords: null,
      subQuestions: [{ id: 'sq1', text: 'Revenue of the clients by region', purpose: 'revenue', dependsOn: [], concepts: ['Client'] }],
      noData: [],
      assumptions: [],
      alternatives: [],
    };
    for (const investigation of ['tools', 'pipeline']) {
      const w = await answer({
        mode: 'deep_research',
        script: { structured: { write_research_brief: [brief] } },
        dataAgent: { research: { investigation: { mode: investigation } } },
        models: failPhases(['research_scope']),
      });
      expect(w.events.map((e) => e.type)).toContain('research_brief');
      expectHidden(w.events, w.stored, logs());
    }
  });

  it('a failure outside the nodes: the answer fails with the status and no key', async () => {
    const w = wire({ world: shop, question: 'q', script: { structured: {} }, models: failPhases() } as Case, true);
    w.dataAgentService.updateAssistantMessage = jest.fn(w.dataAgentService.updateAssistantMessage).mockRejectedValueOnce(refused() as never);

    await w.service.executeAgent('chat-1', 'msg-1', 'Revenue by region', 'user-1', (e) => void w.events.push(e), testAnswerModel());

    expect(w.stored.at(-1)).toMatchObject({ status: 'failed', metadata: { error: HIDDEN } });
    expect(w.events.at(-1)).toEqual({ type: 'message_error', message: HIDDEN });
    expectHidden(w.events, w.stored, logs());
  });
});

describe('the other places a provider error ends up', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a business-only answer: a failed model call', async () => {
    const r = await ask({ question: 'What is a vendor?', script: { first: refused() } });
    const errors = logs();

    expect(inspect(r.traces)).toContain(HIDDEN);
    expectHidden(r.events, r.stored, r.traces, r.logged, errors);
  });

  it('a business-only answer that cannot go on', async () => {
    const r = await ask({ question: 'What is a vendor?', readError: refused() });
    const errors = logs();

    expect(r.answer).toMatchObject({ status: 'failed', metadata: { error: HIDDEN } });
    expect(r.events.at(-1)).toEqual({ type: 'message_error', message: HIDDEN });
    expectHidden(r.events, r.stored, r.logged, errors);
  });

  it('the stream route: an agent that rejects', async () => {
    const dataAgentService = {
      findChatById: jest.fn().mockResolvedValue({ id: 'chat-1', ontologyId: 'ont-1' }),
      assertOntologyAvailableForAgent: jest.fn().mockResolvedValue({ id: 'ont-1' }),
      claimMessage: jest.fn().mockResolvedValue(true),
      getLastUserMessage: jest.fn().mockResolvedValue({ content: 'Revenue by month?' }),
      getMessageMode: jest.fn().mockResolvedValue('standard'),
      modelForAnswer: jest.fn().mockResolvedValue(ENVIRONMENT_CHOICE),
      failAnswer: jest.fn().mockResolvedValue(undefined),
    };
    const settings = { getSettings: jest.fn().mockResolvedValue({ features: {}, agentConfigs: {} }) };
    const controller = new AgentStreamController(dataAgentService as any, { resolveAnswerModel: jest.fn().mockResolvedValue(testAnswerModel()), executeAgent: jest.fn().mockRejectedValue(refused()) } as any, settings as any, {} as any);
    const written: string[] = [];
    const raw = { writableEnded: false, writeHead: jest.fn(), write: (chunk: string) => written.push(chunk), end: jest.fn() };

    await controller.streamResponse('chat-1', 'msg-1', asAdmin('user-1') as never, { hijack: jest.fn(), raw } as never);

    expect(written.join('')).toContain(HIDDEN);
    expectHidden(written, logs());
    // The stack is logged too, redacted
    expect(logs()).toContain('Stream error');
  });

  it('the control arm of a benchmark', async () => {
    const dataAgentService = { persistTraces: jest.fn().mockResolvedValue(undefined), updateAssistantMessage: jest.fn().mockResolvedValue({}) };
    const llm = {
      resolvePhaseConfig: jest.fn().mockResolvedValue({ config: {}, info: { model: 'fake-model' } }),
      getChatModel: jest.fn().mockResolvedValue({ invoke: rejecting }),
    };
    const service = new ControlArmService(
      { dataConnection: { findUnique: jest.fn().mockResolvedValue({ dbType: 'postgresql' }) } } as any,
      llm as any,
      {} as any,
      dataAgentService as any,
      { load: () => ({ schemaDump: 'TABLE t' }) } as any,
    );
    const events: unknown[] = [];

    await service.run({ suiteKey: 'knecta-fixture', messageId: 'msg-1', question: 'q', connectionId: 'c', model: testAnswerModel(), onEvent: (e: unknown) => void events.push(e) } as any);

    expect(dataAgentService.updateAssistantMessage.mock.calls[0][1]).toBe(`LLM call failed: ${HIDDEN}`);
    expectHidden(events, dataAgentService.updateAssistantMessage.mock.calls, dataAgentService.persistTraces.mock.calls, logs());
  });

  it('an embedding call: a key of no known shape is hidden once the provider was built with it', () => {
    const key = randomBytes(12).toString('hex').replace(/\d/g, 'a');
    const embeddings = new EmbeddingService({ get: (name: string) => (name === 'llm.openai.apiKey' ? key : undefined) } as never);
    embeddings.getProvider();

    const text = traceErrorText(new Error(`401 the value ${key} is not accepted`));

    expect(text).toBe('401 the value [hidden] is not accepted');
  });
});
