import { anthropicLimitFields, isOutputLimitError, outputLimitReached, outputTokenLimit } from './output-limit';

const named = (model: string | undefined, statedWindow: number | null = null, provider?: string) => ({ provider, model, statedWindow });

describe('outputTokenLimit', () => {
  it('sends nothing for 0 or absent, and the setting for a model without a lower maximum', () => {
    expect(outputTokenLimit(named('gpt-5.2'), 0)).toBeUndefined();
    expect(outputTokenLimit(named('gpt-5.2'), undefined)).toBeUndefined();
    expect(outputTokenLimit(named(undefined), 16000)).toBe(16000);
    for (const model of ['gpt-5.2', 'gpt-6.3-astra', 'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-sonnet-5-5', 'my-deployment', 'llama3.1-70b']) {
      expect(outputTokenLimit(named(model), 128000)).toBe(128000);
    }
  });

  it.each([
    ['gpt-3.5-turbo', 4096],
    ['gpt-4-turbo-2024-04-09', 4096],
    ['gpt-4o', 16384],
    ['gpt-4o-mini', 16384],
    ['gpt-4o-2024-05-13', 4096],
    ['gpt-5-chat-latest', 16384],
    ['openai-gpt-4.1', 32768],
    ['o3', 100000],
    ['claude-3-haiku-20240307', 4096],
    ['claude-3-5-sonnet-20241022', 8192],
    ['databricks-claude-3-7-sonnet', 64000],
    ['claude-opus-4-20250514', 32000],
    ['claude-opus-4-1-20250805', 32000],
    ['claude-opus-4-1', 32000],
    ['claude-4-sonnet', 64000],
    ['claude-sonnet-4-20250514', 64000],
    ['claude-sonnet-4-5-20250929', 64000],
    ['claude-haiku-4-5', 64000],
    ['claude-opus-4-5-20251101', 64000],
  ])('%s: lowered to the model maximum (%i)', (model, maximum) => {
    expect(outputTokenLimit(named(model), 128000)).toBe(maximum);
    expect(outputTokenLimit(named(model), 1000)).toBe(1000);
  });
});

describe('outputTokenLimit with a stated window (#1455)', () => {
  it.each([
    [16_384, 4_096],
    [32_768, 8_192],
    [64_000, 16_000],
    [200_000, 16_000],
    // Rounded down
    [10_003, 2_500],
    // A window that small keeps the least a structured reply needs
    [1_024, 256],
    [1_000, 256],
    [1, 256],
  ])('a window of %d asks for at most %d', (window, limit) => {
    expect(outputTokenLimit(named('m', window), 16_000)).toBe(limit);
  });

  it('is never more than the setting or the maximum of the model, and none stays none', () => {
    expect(outputTokenLimit(named('m', 16_384), 1_000)).toBe(1_000);
    expect(outputTokenLimit(named('gpt-4-turbo', 64_000), 16_000)).toBe(4_096);
    expect(outputTokenLimit(named('gpt-4-turbo', 8_000), 16_000)).toBe(2_000);
    expect(outputTokenLimit(named('m', 16_384), 0)).toBeUndefined();
  });

  it('a name on a server of one\'s own lowers nothing, its stated window does', () => {
    expect(outputTokenLimit(named('gpt-4-turbo', null, 'openai_compatible'), 16_000)).toBe(16_000);
    expect(outputTokenLimit(named('gpt-4-turbo', 32_768, 'openai_compatible'), 16_000)).toBe(8_192);
  });
});

describe('anthropicLimitFields', () => {
  it('stays above a fixed thinking budget', () => {
    expect(anthropicLimitFields(16000, { type: 'enabled', budget_tokens: 20000 }, 1000)).toEqual({ maxTokens: 24000 });
    expect(anthropicLimitFields(16000, { type: 'enabled', budget_tokens: 2000 }, 1000)).toEqual({ maxTokens: 16000 });
    expect(anthropicLimitFields(16000, { type: 'adaptive' }, 1000)).toEqual({ maxTokens: 16000 });
  });

  it('states a time limit when the caller has none, else the client refuses a large non-streamed request', () => {
    expect(anthropicLimitFields(16000, undefined, undefined)).toEqual({ maxTokens: 16000, clientOptions: { timeout: 600000 } });
    expect(anthropicLimitFields(undefined, undefined, undefined)).toEqual({});
  });
});

describe('outputLimitReached', () => {
  it.each([
    ['Chat Completions', { response_metadata: { finish_reason: 'length' } }],
    ['Anthropic', { response_metadata: { stop_reason: 'max_tokens' } }],
    ['Anthropic, streamed', { response_metadata: {}, additional_kwargs: { stop_reason: 'max_tokens' } }],
    ['Responses', { response_metadata: { incomplete_details: { reason: 'max_output_tokens' } } }],
  ])('%s: true', (_name, message) => {
    expect(outputLimitReached(message)).toBe(true);
  });

  it('false for a complete reply, another reason and no message', () => {
    expect(outputLimitReached({ response_metadata: { finish_reason: 'stop', incomplete_details: null } })).toBe(false);
    expect(outputLimitReached({ response_metadata: { stop_reason: 'tool_use' } })).toBe(false);
    expect(outputLimitReached({ response_metadata: { incomplete_details: { reason: 'content_filter' } } })).toBe(false);
    expect(outputLimitReached({ content: 'x' })).toBe(false);
    expect(outputLimitReached(undefined)).toBe(false);
  });

  it('knows the error of the OpenAI client for a cut parsed reply', () => {
    expect(isOutputLimitError(new Error('Could not parse response content as the length limit was reached'))).toBe(true);
    expect(isOutputLimitError(new Error('429 rate limited'))).toBe(false);
  });
});
