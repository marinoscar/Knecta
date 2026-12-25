import { splitTokenUsage } from '../token-usage';

const reply = (message: Record<string, unknown>, llmOutput?: Record<string, unknown>) => ({ generations: [[{ text: '', message }]], llmOutput });

describe('splitTokenUsage', () => {
  it('splits OpenAI-style usage with cached and reasoning details', () => {
    const usage_metadata = { input_tokens: 100, output_tokens: 50, input_token_details: { cache_read: 30 }, output_token_details: { reasoning: 20 } };
    expect(splitTokenUsage(reply({ usage_metadata }, { tokenUsage: { promptTokens: 9, completionTokens: 9 } }))).toEqual({
      inputTokens: 70, cachedInputTokens: 30, outputTokens: 30, reasoningTokens: 20, estimated: false,
    });
  });

  it('counts the tokens Anthropic writes to its cache as input', () => {
    const usage_metadata = { input_tokens: 1000, output_tokens: 40, input_token_details: { cache_creation: 300, cache_read: 600 } };
    expect(splitTokenUsage(reply({ usage_metadata }))).toEqual({
      inputTokens: 400, cachedInputTokens: 600, outputTokens: 40, reasoningTokens: 0, estimated: false,
    });
  });

  it('takes the cached tokens of an Anthropic stream once, although LangChain adds them up twice', () => {
    const usage_metadata = { input_tokens: 1000, output_tokens: 40, input_token_details: { cache_read: 400 } };
    const response_metadata = { usage: { cache_read_input_tokens: 200 } };
    expect(splitTokenUsage(reply({ usage_metadata, response_metadata }))).toMatchObject({ inputTokens: 800, cachedInputTokens: 200 });
  });

  it('reads llmOutput.tokenUsage when the message has no numbers', () => {
    const usage_metadata = { input_tokens: 0, output_tokens: 0 };
    expect(splitTokenUsage(reply({ usage_metadata }, { tokenUsage: { promptTokens: 12, completionTokens: 3 } }))).toEqual({
      inputTokens: 12, cachedInputTokens: 0, outputTokens: 3, reasoningTokens: 0, estimated: false,
    });
  });

  it.each([
    [{ input_tokens: 12, output_tokens: 3 }],
    [{ prompt_tokens: 12, completion_tokens: 3 }],
  ])('reads llmOutput.usage %j', (usage) => {
    expect(splitTokenUsage(reply({}, { usage }))).toEqual({
      inputTokens: 12, cachedInputTokens: 0, outputTokens: 3, reasoningTokens: 0, estimated: false,
    });
  });

  it('estimates 1 token per 4 characters without any usage, tool calls included', () => {
    expect(splitTokenUsage(reply({ content: 'x'.repeat(9) }), 41)).toEqual({
      inputTokens: 11, cachedInputTokens: 0, outputTokens: 3, reasoningTokens: 0, estimated: true,
    });
    const call = { name: 'find', args: { a: 1 } };
    expect(splitTokenUsage(reply({ content: [{ type: 'text', text: 'four' }], tool_calls: [call] })).outputTokens).toBe(4);
    expect(splitTokenUsage({ generations: [[{ text: 'x'.repeat(8) }]] }).outputTokens).toBe(2);
    expect(splitTokenUsage({ generations: [[undefined]] })).toMatchObject({ inputTokens: 0, outputTokens: 0, estimated: true });
    expect(splitTokenUsage(undefined)).toMatchObject({ inputTokens: 0, outputTokens: 0, estimated: true });
  });

  it('never counts below 0, nor more than the totals, when the details exceed them', () => {
    const usage_metadata = { input_tokens: 10, output_tokens: 5, input_token_details: { cache_read: 25 }, output_token_details: { reasoning: 8 } };
    expect(splitTokenUsage(reply({ usage_metadata }))).toEqual({
      inputTokens: 0, cachedInputTokens: 10, outputTokens: 0, reasoningTokens: 5, estimated: false,
    });
  });
});
