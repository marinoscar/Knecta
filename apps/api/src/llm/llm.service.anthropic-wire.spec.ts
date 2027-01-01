/**
 * #1569: the body of each request the Anthropic clients LlmService builds send,
 * for a saved provider and for the one of the environment. The installed
 * clients run as they are, against a fake `fetch`.
 *
 * What each group of models refuses is written out below from the rules of the
 * issue and Anthropic's documentation, never read from
 * `anthropic-capabilities.ts`.
 */
import { AIMessage, AIMessageChunk, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { AnthropicStub, OMITTED_THINKING, REDACTED, THINKING, ordinaryReply } from '../../test/helpers/anthropic-wire';
import { capReached } from '../../test/helpers/budget-gate';
import { setAiBudgetGate, startAiUsage, type AiUsageContext } from '../ai-usage/ai-usage-context';
import { AiUsageRecorder } from '../ai-usage/ai-usage-recorder';
import { TokenBudgetExceededException } from '../ai-usage/token-budget.exception';
import { extractTextContent } from '../data-agent/agent/utils/content-extractor';
import { candidateFromRaw } from '../semantic-models/agent/describe/describe-table';
import { LlmService, type LlmModelConfig } from './llm.service';
import { runProviderChecks } from './provider-test';

// ─── The rules ───────────────────────────────────────────────────────────────

interface Rules {
  /** Only `temperature: 1` is accepted, and no `top_p` or `top_k` (4.7 and later). */
  noSampling?: boolean;
  /** A forced `tool_choice`, whatever the thinking setting. */
  noForcedTool?: boolean;
  /** `thinking: disabled`. */
  noDisabled?: boolean;
  /** `thinking: enabled` with a fixed budget. */
  noBudget?: boolean;
  /** `thinking: adaptive` (4.5). */
  noAdaptive?: boolean;
  /** `output_config.effort`. */
  noEffort?: boolean;
  /** `output_config.format` is there: structured replies need no forced tool. */
  outputFormat: boolean;
}

const LATE: Rules = { noSampling: true, noBudget: true, outputFormat: true };
const ALWAYS_THINKS: Rules = { ...LATE, noForcedTool: true, noDisabled: true };
const OLD: Rules = { noAdaptive: true, outputFormat: true };

const GROUPS: Array<[group: string, model: string, rules: Rules]> = [
  ['4.5', 'claude-sonnet-4-5-20250929', { ...OLD, noEffort: true, outputFormat: false }],
  ['4.5', 'claude-haiku-4-5', { ...OLD, noEffort: true }],
  ['4.5', 'claude-opus-4-5', OLD],
  ['4.6', 'claude-opus-4-6', { outputFormat: true }],
  ['4.6', 'claude-sonnet-4-6', { outputFormat: true }],
  ['4.7 to 5', 'claude-opus-4-7', LATE],
  ['4.7 to 5', 'claude-opus-4-8', LATE],
  ['4.7 to 5', 'claude-opus-5', LATE],
  ['4.7 to 5', 'claude-sonnet-5', LATE],
  ['4.7 to 5', 'claude-haiku-5-5', LATE],
  ['5.5', 'claude-opus-5-5', ALWAYS_THINKS],
  ['5.5', 'claude-sonnet-5-5', ALWAYS_THINKS],
  ['5.6', 'claude-opus-5-6', ALWAYS_THINKS],
  ['5.6', 'claude-sonnet-5-6', ALWAYS_THINKS],
  ['Fable and Mythos', 'claude-fable-5-1', ALWAYS_THINKS],
  ['Fable and Mythos', 'claude-mythos-5-2', ALWAYS_THINKS],
  ['unknown name', 'claude-quartz-7-1', ALWAYS_THINKS],
];

/** Everything in `body` the model would answer with a 400; empty when it takes the request. */
function refused(rules: Rules, body: any): string[] {
  const found: string[] = [];
  const thinking = body.thinking?.type;
  const forced = body.tool_choice?.type === 'tool' || body.tool_choice?.type === 'any';
  const thinks = thinking === 'enabled' || thinking === 'adaptive';
  if (rules.noSampling) {
    if (body.temperature !== undefined && body.temperature !== 1) found.push(`temperature ${body.temperature}`);
    if (body.top_p !== undefined) found.push('top_p');
    if (body.top_k !== undefined) found.push('top_k');
  }
  if (rules.noForcedTool && forced) found.push('forced tool_choice');
  if (rules.noDisabled && thinking === 'disabled') found.push('thinking disabled');
  if (rules.noBudget && (thinking === 'enabled' || body.thinking?.budget_tokens !== undefined)) found.push('thinking budget');
  if (rules.noAdaptive && thinking === 'adaptive') found.push('thinking adaptive');
  if (rules.noEffort && body.output_config?.effort !== undefined) found.push('effort');
  // Refused by every model
  if (forced && thinks) found.push('forced tool_choice with thinking');
  if (thinks && body.temperature !== undefined && body.temperature !== 1) found.push('temperature with thinking');
  if (thinking === 'enabled' && !(body.thinking.budget_tokens >= 1024)) found.push('budget_tokens under 1024');
  if (!(body.max_tokens > 0)) found.push('no max_tokens');
  return found;
}

// ─── The calls ───────────────────────────────────────────────────────────────

const City = z.object({ city: z.string() });
const TOOL = { type: 'function' as const, function: { name: 'look', description: 'd', parameters: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] } } };
const QUESTION = [new SystemMessage('s'), new HumanMessage('q')];

async function gather(stream: AsyncIterable<AIMessageChunk>): Promise<AIMessageChunk> {
  let all: AIMessageChunk | undefined;
  for await (const chunk of stream) all = all ? all.concat(chunk) : chunk;
  return all!;
}

/** One turn of a tool, then the answer: the second request carries the first reply. */
async function toolLoop(model: any, turn: (bound: any, messages: BaseMessage[]) => Promise<AIMessage>) {
  const bound = model.bindTools([TOOL]);
  const messages: BaseMessage[] = [...QUESTION];
  const first = await turn(bound, messages);
  messages.push(first, new ToolMessage({ content: 'found', tool_call_id: first.tool_calls![0].id!, name: 'look' }));
  return turn(bound, messages);
}

const CALLS: Record<string, { requests: number; run: (model: any) => Promise<void> }> = {
  plain: {
    requests: 1,
    run: async (m) => expect(extractTextContent((await m.invoke(QUESTION)).content)).toBe('Lima.'),
  },
  streamed: {
    requests: 1,
    run: async (m) => expect(extractTextContent((await gather(await m.stream(QUESTION))).content)).toBe('Lima.'),
  },
  structured: {
    requests: 1,
    run: async (m) => expect(await m.withStructuredOutput(City, { name: 'extract' }).invoke('q')).toEqual({ city: 'Lima' }),
  },
  'structured with the raw reply': {
    requests: 1,
    run: async (m) => expect((await m.withStructuredOutput(City, { name: 'extract', includeRaw: true }).invoke('q')).parsed).toEqual({ city: 'Lima' }),
  },
  tools: {
    requests: 1,
    run: async (m) => expect((await m.bindTools([TOOL]).invoke(QUESTION)).tool_calls).toMatchObject([{ name: 'look', args: { a: 'x' } }]),
  },
  'streamed tools': {
    requests: 1,
    run: async (m) => expect((await gather(await m.bindTools([TOOL]).stream(QUESTION))).tool_calls).toMatchObject([{ name: 'look', args: { a: 'x' } }]),
  },
  'tool loop': {
    requests: 2,
    run: async (m) => expect(extractTextContent((await toolLoop(m, (b, messages) => b.invoke(messages))).content)).toBe('Lima.'),
  },
  'streamed tool loop': {
    requests: 2,
    run: async (m) =>
      expect(extractTextContent((await toolLoop(m, async (b, messages) => gather(await b.stream(messages)))).content)).toBe('Lima.'),
  },
};

// ─── The providers ───────────────────────────────────────────────────────────

const stub = new AnthropicStub();
const baseUrlBefore = process.env.ANTHROPIC_BASE_URL;

beforeEach(() => {
  delete process.env.ANTHROPIC_BASE_URL;
  stub.install();
});
afterEach(() => stub.uninstall());
afterAll(() => {
  if (baseUrlBefore === undefined) delete process.env.ANTHROPIC_BASE_URL;
  else process.env.ANTHROPIC_BASE_URL = baseUrlBefore;
});

const SOURCES = ['saved', 'environment'] as const;
type Source = (typeof SOURCES)[number];

function service(source: Source, environment: Record<string, unknown> = {}, saved: Record<string, unknown> = {}): LlmService {
  const values: Record<string, unknown> = source === 'environment' ? { 'llm.anthropic.apiKey': 'env-key', ...environment } : {};
  return new LlmService(
    { get: (key: string) => values[key] } as any,
    {
      getDecryptedConfig: async () => (source === 'saved' ? { apiKey: 'saved-key', ...saved } : null),
      getDefaultProviderType: async () => 'anthropic',
      getModelFacts: async () => [],
    } as any,
    undefined,
    undefined,
  );
}

const model = (source: Source, config: LlmModelConfig, client?: Parameters<LlmService['getChatModel']>[2]) =>
  service(source).getChatModel('anthropic', config, { maxRetries: 0, ...client });

const LEVELS: Array<[string, string | undefined]> = [
  ['no reasoning level', undefined],
  ['adaptive', 'adaptive'],
  ['the number 2048', '2048'],
  ['the number 32000', '32000'],
];

// ─── Every request of every group ────────────────────────────────────────────

describe.each(SOURCES)('a provider %s', (source) => {
  describe.each(GROUPS)('%s: %s', (_group, name, rules) => {
    describe.each(LEVELS)('%s', (_level, reasoningLevel) => {
      it.each(Object.keys(CALLS))('%s: nothing the model refuses is sent', async (way) => {
        // The temperature a deployment saved stays out of the requests that cannot carry it
        await CALLS[way].run(await model(source, { model: name, reasoningLevel, temperature: 0.4 }));

        expect(stub.sent).toHaveLength(CALLS[way].requests);
        for (const { url, headers, body } of stub.sent) {
          expect(url).toBe('https://api.anthropic.com/v1/messages');
          expect(headers.get('x-api-key')).toBe(source === 'saved' ? 'saved-key' : 'env-key');
          expect(headers.get('anthropic-beta') ?? '').not.toContain('structured');
          expect(body.model).toBe(name);
          expect(refused(rules, body)).toEqual([]);
        }
      });
    });

    it('asks for a structured reply the way the model takes it', async () => {
      const chat = await model(source, { model: name });
      await chat.withStructuredOutput(City, { name: 'extract' }).invoke('q');
      const { body } = stub.sent[0];
      if (rules.outputFormat) {
        expect(body.output_config.format).toMatchObject({
          type: 'json_schema',
          schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'], additionalProperties: false },
        });
        expect(body.tools).toBeUndefined();
        expect(body.tool_choice).toBeUndefined();
      } else {
        expect(body.tool_choice).toEqual({ type: 'tool', name: 'extract' });
        expect(body.output_config).toBeUndefined();
      }
    });
  });
});

// ─── What a request says ─────────────────────────────────────────────────────

describe.each(SOURCES)('reasoning levels of a provider %s', (source) => {
  const bodyOf = async (config: LlmModelConfig) => {
    await (await model(source, config)).invoke('q');
    return stub.sent[stub.sent.length - 1].body;
  };

  it.each([
    ['1024', 'low'],
    ['4095', 'low'],
    ['4096', 'medium'],
    ['15999', 'medium'],
    ['16000', 'high'],
    ['64000', 'high'],
  ])('a saved %s on a model without fixed budgets becomes adaptive at %s effort', async (level, effort) => {
    const body = await bodyOf({ model: 'claude-sonnet-5-6', reasoningLevel: level });
    expect(body.thinking).toMatchObject({ type: 'adaptive' });
    expect(body.output_config).toEqual({ effort });
  });

  it('keeps a saved number on a model with fixed budgets, and states room for the answer', async () => {
    await (await model(source, { model: 'claude-sonnet-4-6', reasoningLevel: '32000' }, { maxOutputTokens: 16000 })).invoke('q');
    expect(stub.sent[0].body.thinking).toEqual({ type: 'enabled', budget_tokens: 32000 });
    expect(stub.sent[0].body.max_tokens).toBeGreaterThanOrEqual(36000);
  });

  // Anthropic answers 400 when `max_tokens` is not above the budget. No caller limit: `maxOutputTokens` 0
  it.each(
    ['claude-sonnet-4-5-20250929', 'claude-haiku-4-5', 'claude-opus-4-5', 'claude-sonnet-4-6', 'claude-opus-4-6'].flatMap((name) =>
      ['2048', '32000'].map((level) => [name, level]),
    ),
  )('%s with the number %s and no stated limit: max_tokens is above the budget', async (name, level) => {
    const body = await bodyOf({ model: name, reasoningLevel: level });
    expect(body.max_tokens).toBeGreaterThan(body.thinking.budget_tokens);
  });

  it('gives a 4.5 model a fixed budget for a saved adaptive level', async () => {
    const body = await bodyOf({ model: 'claude-haiku-4-5', reasoningLevel: 'adaptive' });
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
    expect(body.max_tokens).toBeGreaterThan(4096);
  });

  it('sends the effort and the format of a structured reply together', async () => {
    const chat = await model(source, { model: 'claude-sonnet-5-6', reasoningLevel: '2048' });
    await chat.withStructuredOutput(City).invoke('q');
    expect(stub.sent[0].body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
  });

  // Models that worked before get the request they got: no level means no thinking and the saved temperature
  it.each(['claude-sonnet-4-5-20250929', 'claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-6'])(
    '%s without a level: thinking off, and the saved temperature, else 0',
    async (name) => {
      expect(await bodyOf({ model: name, temperature: 0.4 })).toMatchObject({ thinking: { type: 'disabled' }, temperature: 0.4 });
      expect(await bodyOf({ model: name })).toMatchObject({ thinking: { type: 'disabled' }, temperature: 0 });
    },
  );

  it('asks for summarised thinking only when the caller wants summaries', async () => {
    await (await model(source, { model: 'claude-sonnet-5-6' }, { reasoningSummary: true })).invoke('q');
    expect(stub.sent[0].body.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    await (await model(source, { model: 'claude-sonnet-4-6' }, { reasoningSummary: true })).invoke('q');
    expect(stub.sent[1].body.thinking).toEqual({ type: 'disabled' });
  });

  it('keeps the output limit a caller gives', async () => {
    await (await model(source, { model: 'claude-sonnet-5-6' }, { maxOutputTokens: 2000 })).invoke('q');
    expect(stub.sent[0].body.max_tokens).toBe(2000);
  });
});

// ─── Which model, and the quick steps ────────────────────────────────────────

describe('the model and the effort', () => {
  it('a saved provider without a model asks the current default, which is not a retired one', async () => {
    await (await service('saved').getChatModel('anthropic')).invoke('q');
    expect(stub.sent[0].body.model).toBe('claude-sonnet-5-6');
    expect(refused(ALWAYS_THINKS, stub.sent[0].body)).toEqual([]);
  });

  it('so does the environment without ANTHROPIC_MODEL', async () => {
    await (await service('environment').getChatModel('anthropic')).invoke('q');
    expect(stub.sent[0].body.model).toBe('claude-sonnet-5-6');
  });

  it.each(SOURCES)('a model of a provider %s is sent as it was saved, never changed', async (source) => {
    const llm =
      source === 'saved'
        ? service(source, {}, { model: 'claude-sonnet-4-5-20250929' })
        : service(source, { 'llm.anthropic.model': 'claude-sonnet-4-5-20250929' });
    await (await llm.getChatModel('anthropic')).invoke('q');
    expect(stub.sent[0].body.model).toBe('claude-sonnet-4-5-20250929');
  });

  it.each(SOURCES)('quick steps of a provider %s ask for low effort where thinking cannot be switched off', async (source) => {
    const llm = service(source);
    const base = { model: 'claude-sonnet-5-6' };
    for (const phase of ['router', 'chart'] as const) {
      const { config } = await llm.resolvePhaseConfig('anthropic', base, phase);
      const chat = await llm.getChatModel('anthropic', config);
      await chat.withStructuredOutput(City).invoke('q');
    }
    expect(stub.sent.map((s) => s.body.output_config.effort)).toEqual(['low', 'low']);
    for (const { body } of stub.sent) expect(refused(ALWAYS_THINKS, body)).toEqual([]);
  });

  it.each(['claude-sonnet-4-6', 'claude-sonnet-4-5-20250929'])('the steps of the Data Agent on %s get requests it takes', async (name) => {
    const llm = service('saved');
    const rules = GROUPS.find(([, m]) => m === name)![2];
    for (const phase of ['router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart', 'research_scope', 'research_reflect', 'research_investigate'] as const) {
      const { config } = await llm.resolvePhaseConfig('anthropic', { model: name, reasoningLevel: '8000' }, phase);
      const chat = await llm.getChatModel('anthropic', config);
      await chat.withStructuredOutput(City).invoke('q');
    }
    expect(stub.sent.flatMap((s) => refused(rules, s.body))).toEqual([]);
  });
});

// ─── Thinking blocks go back unchanged ───────────────────────────────────────

describe.each(SOURCES)('tool loops of a provider %s', (source) => {
  const replyWith = (thinking: any[]) => {
    const blocks = [
      ...thinking,
      { type: 'text', text: 'Looking.' },
      { type: 'tool_use', id: 'toolu_1', name: 'look', input: { a: 'x' } },
    ];
    stub.reply = (body) => (JSON.stringify(body.messages).includes('"tool_result"') ? ordinaryReply(body) : { content: blocks, stop_reason: 'tool_use' });
    return blocks;
  };

  const TURNS: Array<[string, (bound: any, messages: BaseMessage[]) => Promise<AIMessage>]> = [
    ['not streamed', (b, messages) => b.invoke(messages)],
    ['streamed', async (b, messages) => gather(await b.stream(messages))],
  ];

  describe.each(['claude-sonnet-5-6', 'claude-opus-5-5', 'claude-quartz-7-1'])('%s', (name) => {
    it.each(TURNS)('%s: thinking, redacted and text blocks are sent back as they came', async (_way, turn) => {
      const blocks = replyWith([THINKING, REDACTED]);
      await toolLoop(await model(source, { model: name }), turn);

      const [, assistant, result] = stub.sent[1].body.messages;
      expect(assistant).toStrictEqual({ role: 'assistant', content: blocks });
      expect(result.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'found' }]);
    });

    it.each(TURNS)('%s: a thought whose text is left out keeps its empty text and signature', async (_way, turn) => {
      const blocks = replyWith([OMITTED_THINKING]);
      await toolLoop(await model(source, { model: name }), turn);

      expect(stub.sent[1].body.messages[1]).toStrictEqual({ role: 'assistant', content: blocks });
    });
  });

  it('a 4.6 model with a budget sends them back too', async () => {
    const blocks = replyWith([THINKING]);
    await toolLoop(await model(source, { model: 'claude-sonnet-4-6', reasoningLevel: '2048' }), TURNS[0][1]);
    expect(stub.sent[1].body.messages[1]).toStrictEqual({ role: 'assistant', content: blocks });
  });
});

// ─── Replies that are not used ───────────────────────────────────────────────

describe.each(['claude-sonnet-4-6', 'claude-sonnet-5-6', 'claude-quartz-7-1'])('structured replies of %s', (name) => {
  /** A reply that parses, so that only its stop reason can keep it from being used. */
  const stopped = (stop_reason: string) => {
    stub.reply = (body) => ({ ...ordinaryReply(body), stop_reason });
  };
  const structured = async (includeRaw: boolean) =>
    ((await model('saved', { model: name })) as any).withStructuredOutput(City, { name: 'extract', includeRaw });

  it.each(['refusal', 'schema_enforcement_failed', 'max_tokens'])('a reply that ended with %s is not used', async (reason) => {
    stopped(reason);
    await expect((await structured(false)).invoke('q')).rejects.toThrow();
    const raw: any = await (await structured(true)).invoke('q');
    expect(raw.parsed).toBeNull();
    expect(raw.raw.response_metadata.stop_reason).toBe(reason);
  });

  it.each(['refusal', 'schema_enforcement_failed'])('the description step reads no answer from a %s', async (reason) => {
    stopped(reason);
    const raw: any = await (await structured(true)).invoke('q');
    expect(candidateFromRaw(raw.raw)).toBeNull();
  });

  it('a reply that does not fit the schema is not used', async () => {
    stub.reply = (body) => ordinaryReply(body, { city: 7 });
    const raw: any = await (await structured(true)).invoke('q');
    expect(raw.parsed).toBeNull();
  });

  it('a reply of thought only is not used', async () => {
    stub.reply = () => ({ content: [THINKING] });
    const raw: any = await (await structured(true)).invoke('q');
    expect(raw.parsed).toBeNull();
  });
});

// ─── A model Anthropic does not offer ────────────────────────────────────────

const RETIRED = 'claude-sonnet-4-5-20250929';
const SENTENCE =
  `Anthropic does not offer the model "${RETIRED}": it is retired or its name is not known. ` +
  'An administrator can choose another model under Administration, LLM providers.';

describe.each(SOURCES)('a retired model of a provider %s', (source) => {
  beforeEach(() => {
    stub.reply = (body) => AnthropicStub.notFound(body.model);
  });

  it.each(['plain', 'streamed', 'structured', 'tools', 'streamed tools'])('%s: fails with the plain sentence', async (way) => {
    await expect(CALLS[way].run(await model(source, { model: RETIRED }))).rejects.toThrow(SENTENCE);
    expect(stub.sent).toHaveLength(1);
  });

  it('keeps any other 404 as it is', async () => {
    stub.reply = () =>
      new Response(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'file not found' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    const error = await (await model(source, { model: RETIRED })).invoke('q').catch((e: Error) => e);
    expect((error as Error).message).not.toContain('does not offer');
  });
});

describe('the provider test', () => {
  const answers = (body: any) => {
    if (body.output_config?.format || body.tool_choice?.type === 'tool') return ordinaryReply(body, { ok: true });
    if (body.tools) return { content: [{ type: 'tool_use', id: 'toolu_1', name: 'echo', input: { text: 'hello' } }], stop_reason: 'tool_use' };
    return ordinaryReply(body);
  };
  const test = (name: string) =>
    runProviderChecks(
      service('saved').getProviderTestModels('anthropic', { apiKey: 'k', model: name }, undefined, { maxRetries: 0, timeoutMs: 30_000, maxOutputTokens: 2_000 }),
      (text) => text,
    );

  it.each(GROUPS)('%s, %s: passes with requests the model takes', async (_group, name, rules) => {
    stub.reply = answers;
    expect(await test(name)).toMatchObject({
      success: true,
      checks: { connection: { status: 'passed' }, structuredOutput: { status: 'passed' }, toolCalling: { status: 'passed' } },
    });
    expect(stub.sent).toHaveLength(3);
    expect(stub.sent.flatMap((s) => refused(rules, s.body))).toEqual([]);
  });

  it('fails for a retired model, naming it', async () => {
    stub.reply = (body) => AnthropicStub.notFound(body.model);
    const result = await test(RETIRED);
    expect(result.success).toBe(false);
    expect(result.message).toContain(RETIRED);
    expect(result.message).toContain('retired');
    expect(result.checks.connection.status).toBe('failed');
    expect(result.checks.structuredOutput.status).toBe('skipped');
    expect(result.checks.toolCalling.status).toBe('skipped');
  });
});

// ─── Usage and caps ──────────────────────────────────────────────────────────

describe.each(SOURCES)('usage of a provider %s', (source) => {
  const context: AiUsageContext = { userId: 'user-1', feature: 'data_agent', sourceType: 'data_chat_message', sourceId: 'message-1' };
  const create = jest.fn();
  beforeEach(() => create.mockReset().mockResolvedValue({ id: 'row' }));
  afterEach(() => setAiBudgetGate(null));

  const recorded = (name: string) => {
    const values: Record<string, unknown> = source === 'environment' ? { 'llm.anthropic.apiKey': 'env-key' } : {};
    return new LlmService(
      { get: (key: string) => values[key] } as any,
      { getDecryptedConfig: async () => (source === 'saved' ? { apiKey: 'k' } : null), getDefaultProviderType: async () => 'anthropic', getModelFacts: async () => [] } as any,
      new AiUsageRecorder({ aiUsageEvent: { create } } as any),
    ).getChatModel('anthropic', { model: name }, { maxRetries: 0 });
  };

  describe.each(['claude-sonnet-4-6', 'claude-sonnet-5-6', 'claude-quartz-7-1'])('%s', (name) => {
    it.each(Object.keys(CALLS))('%s: one row per call, with the cached tokens and the thinking in the output', async (way) => {
      const chat = await recorded(name);
      await startAiUsage(context, () => CALLS[way].run(chat));

      const rows = create.mock.calls.map(([{ data }]) => data);
      expect(rows).toHaveLength(CALLS[way].requests);
      for (const row of rows) {
        expect(row).toMatchObject({
          userId: 'user-1', feature: 'data_agent', provider: 'anthropic', model: name, countsTowardCap: true, estimated: false,
          // 60 new and 10 written to the cache, 30 read from it; Anthropic counts thinking inside the output
          inputTokens: 70, cachedInputTokens: 30, outputTokens: 50, totalTokens: 150,
        });
      }
    });

    it('a structured call of a background job is refused at the daily cap: no request and no row', async () => {
      capReached(0);
      const chat = await recorded(name);
      await expect(
        startAiUsage({ ...context, checkEachCall: true }, () => chat.withStructuredOutput(City).invoke('q')),
      ).rejects.toBeInstanceOf(TokenBudgetExceededException);
      expect(stub.sent).toHaveLength(0);
      expect(create).not.toHaveBeenCalled();
    });
  });
});
