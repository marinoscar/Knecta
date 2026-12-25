import { HumanMessage } from '@langchain/core/messages';
import { outputLimitReached } from './output-limit';
import { createOpenAiChatModel } from './openai-chat-factory';

/**
 * These tests build real ChatOpenAI clients (no network) and read the
 * request parameters the client would send, for both the Chat Completions
 * and the Responses API paths.
 */
function build(model: string, reasoningLevel?: string, temperature?: number, effortIsDefault?: boolean, azure = false) {
  return createOpenAiChatModel({
    fields: azure
      ? {
          openAIApiKey: 'sk-test',
          maxRetries: 0,
          configuration: {
            baseURL: 'https://example.openai.azure.com/openai/deployments/prod',
            defaultQuery: { 'api-version': '2025-01-01' },
            defaultHeaders: { 'api-key': 'sk-test' },
          },
        }
      : { openAIApiKey: 'sk-test', modelName: model, maxRetries: 0 },
    capabilityModel: model,
    reasoningLevel,
    temperature,
    effortIsDefault,
  });
}

function completionsParams(m: any) {
  return m.completions.invocationParams({});
}
function responsesParams(m: any) {
  return m.responses.invocationParams({});
}

describe('createOpenAiChatModel', () => {
  it.each([
    ['gpt-5', 'high', 'high'],
    ['gpt-5-mini', 'low', 'low'],
    ['gpt-5.1', 'none', 'none'],
    ['gpt-5.2', 'xhigh', 'xhigh'],
    ['gpt-5.5', 'medium', 'medium'],
    ['gpt-6.3-astra', 'max', 'max'],
    ['gpt-6-luna', 'high', 'high'],
    ['gpt-6.2-sol', 'low', 'low'],
    ['o3', 'medium', 'medium'],
  ])('%s: sends an explicit effort on both APIs (%s)', (model, level, expected) => {
    const { model: chat } = build(model, level);
    expect(completionsParams(chat).reasoning_effort).toBe(expected);
    expect(responsesParams(chat).reasoning).toEqual({ effort: expected });
  });

  it('sends the effort for GPT-6 models that @langchain/openai does not recognise as reasoning models', () => {
    const { model: chat } = build('gpt-6.1-terra', 'high');
    expect(completionsParams(chat).reasoning_effort).toBe('high');
    expect(responsesParams(chat).reasoning).toEqual({ effort: 'high' });
  });

  it('sends the effort on Azure, where the client has no model name', () => {
    const { model: chat } = build('gpt-5.2', 'low', undefined, false, true);
    expect(completionsParams(chat).reasoning_effort).toBe('low');
  });

  it('sends the model default effort explicitly when nothing is configured', () => {
    expect(completionsParams(build('gpt-5').model).reasoning_effort).toBe('medium');
    expect(completionsParams(build('gpt-5.2').model).reasoning_effort).toBe('none');
    expect(completionsParams(build('gpt-6.3-astra').model).reasoning_effort).toBe('medium');
  });

  it('maps an effort the model does not accept to the nearest accepted one', () => {
    expect(completionsParams(build('gpt-6.3-astra', 'none').model).reasoning_effort).toBe('low');
    expect(completionsParams(build('gpt-5', 'none').model).reasoning_effort).toBe('minimal');
    expect(completionsParams(build('gpt-5.1', 'xhigh').model).reasoning_effort).toBe('high');
  });

  it('does not send temperature to GPT-5 class models at any effort', () => {
    for (const model of ['gpt-5', 'gpt-5.1', 'gpt-5.5', 'gpt-6.3-astra', 'gpt-6-luna', 'o3']) {
      const { model: chat } = build(model, 'low', 0);
      expect(completionsParams(chat).temperature).toBeUndefined();
      expect(responsesParams(chat).temperature).toBeUndefined();
    }
  });

  it('sends temperature to GPT-5.2 only at effort none', () => {
    expect(completionsParams(build('gpt-5.2', 'none', 0).model).temperature).toBe(0);
    expect(completionsParams(build('gpt-5.2', 'low', 0).model).temperature).toBeUndefined();
  });

  it('sends temperature and no effort to non-reasoning models', () => {
    const { model: chat } = build('gpt-4o', 'high', 0.3);
    const params = completionsParams(chat);
    expect(params.temperature).toBe(0.3);
    expect(params.reasoning_effort).toBeUndefined();
  });

  it('sends neither effort nor temperature to an unknown model unless the admin set an effort', () => {
    const unknownDefault = completionsParams(build('my-deployment', 'low', 0, true).model);
    expect(unknownDefault.reasoning_effort).toBeUndefined();
    expect(unknownDefault.temperature).toBeUndefined();

    const unknownExplicit = completionsParams(build('my-deployment', 'high', 0, false).model);
    expect(unknownExplicit.reasoning_effort).toBe('high');
    expect(unknownExplicit.temperature).toBeUndefined();
  });

  describe('output-token limit (DA6.1)', () => {
    const limited = (model: string, maxTokens?: number, azureVersion?: string) =>
      createOpenAiChatModel({
        fields: {
          openAIApiKey: 'sk-test',
          maxRetries: 0,
          ...(maxTokens ? { maxTokens } : {}),
          ...(azureVersion
            ? { configuration: { baseURL: 'https://x/openai/deployments/d', defaultQuery: { 'api-version': azureVersion } } }
            : { modelName: model }),
        },
        capabilityModel: model,
      }).model as any;

    it.each(['gpt-5.2', 'gpt-6.3-astra', 'o3'])('%s: max_completion_tokens on Chat Completions, max_output_tokens on Responses', (name) => {
      const m = limited(name, 16000);
      expect(completionsParams(m).max_completion_tokens).toBe(16000);
      expect(completionsParams(m)).not.toHaveProperty('max_tokens');
      expect(responsesParams(m).max_output_tokens).toBe(16000);
    });

    it('the request body of a reasoning model', () => {
      const body = (p: any) => JSON.parse(JSON.stringify(p));
      const m = limited('gpt-6.3-astra', 16000);
      expect(body(completionsParams(m))).toEqual({
        model: 'gpt-6.3-astra',
        stream: false,
        reasoning_effort: 'medium',
        max_completion_tokens: 16000,
      });
      expect(body(responsesParams(m))).toMatchObject({ model: 'gpt-6.3-astra', max_output_tokens: 16000, reasoning: { effort: 'medium' } });
    });

    it.each(['gpt-5.2', 'gpt-6.3-astra', 'gpt-4o'])('%s: no limit, no field', (name) => {
      const m = limited(name);
      expect(completionsParams(m).max_completion_tokens).toBeUndefined();
      expect(completionsParams(m).max_tokens).toBeUndefined();
      expect(responsesParams(m).max_output_tokens).toBeUndefined();
    });

    it('Azure: the name the API version takes; a reasoning model always gets the new one', () => {
      expect(completionsParams(limited('my-deployment', 16000, '2024-12-01-preview')).max_completion_tokens).toBe(16000);
      const old = completionsParams(limited('my-deployment', 16000, '2024-02-01'));
      expect(old.max_tokens).toBe(16000);
      expect(old.max_completion_tokens).toBeUndefined();
      expect(completionsParams(limited('gpt-5.2', 16000, '2024-02-01')).max_completion_tokens).toBe(16000);
    });

    it('a streamed Responses reply cut at the limit keeps its reason and usage', async () => {
      const m = limited('gpt-5.2', 16000);
      const response = {
        id: 'r', model: 'gpt-5.2', status: 'incomplete', output: [], incomplete_details: { reason: 'max_output_tokens' },
        usage: { input_tokens: 5, output_tokens: 16000, total_tokens: 16005 },
        text: { format: { type: 'json_schema' } },
      };
      m.responses._getClientOptions = () => ({});
      m.responses.client = {
        responses: {
          create: async () =>
            (async function* () {
              yield { type: 'response.output_text.delta', delta: '{"a":', content_index: 0 };
              yield { type: 'response.incomplete', response };
            })(),
        },
      };
      let last: any;
      for await (const chunk of m.responses._streamResponseChunks([new HumanMessage('q')], {})) last = last ? last.concat(chunk) : chunk;
      expect(outputLimitReached(last.message)).toBe(true);
      expect(last.message.usage_metadata.output_tokens).toBe(16000);
    });
  });
});
