/**
 * SMC.7 (#642): the context block of a prompt, the size check against a
 * model's window, a provider's refusal for size and the cache mark.
 */
import { CONTEXT_HEADING, contextBlock, lengthWithoutContext, splitAfterContext } from '../context-block';
import {
  ContextExceedsModelWindowError,
  assertContextFits,
  estimateContextTokens,
  isPromptTooLongError,
  marksPromptCache,
  promptMessage,
  runWithContext,
  usesMarkedCache,
} from '../context-window';

const anthropic: any = { _llmType: () => 'anthropic' };
const openai: any = { _llmType: () => 'openai' };

describe('the context block', () => {
  it('is empty without a context', () => {
    for (const c of [undefined, null, '']) {
      expect(contextBlock(c)).toBe('');
      expect(splitAfterContext('prompt', c)).toBeNull();
      expect(lengthWithoutContext('prompt', c)).toBe(6);
    }
  });

  it('splits after the context even when the context holds the closing heading itself', () => {
    const context = 'a\n\n## Task\nb';
    const prompt = `${contextBlock(context)}Do it.`;
    expect(prompt).toBe(`${CONTEXT_HEADING}\n${context}\n\n## Task\nDo it.`);
    expect(splitAfterContext(prompt, context)).toEqual({ prefix: `${CONTEXT_HEADING}\n${context}\n\n`, rest: '## Task\nDo it.' });
    expect(lengthWithoutContext(prompt, context)).toBe('Do it.'.length);
    expect(splitAfterContext('Do it.', context)).toBeNull();
  });
});

describe('assertContextFits', () => {
  const window = { phase: 'describe', model: 'm', windowTokens: 100 };
  const context = 'x'.repeat(200); // 50 tokens

  it('allows exactly the window and refuses one token more', () => {
    expect(() => assertContextFits(window, context, 200)).not.toThrow();
    expect(() => assertContextFits(window, context, 204)).toThrow(ContextExceedsModelWindowError);
    try {
      assertContextFits(window, context, 204);
    } catch (e) {
      expect((e as ContextExceedsModelWindowError).details).toEqual({
        phase: 'describe', model: 'm', contextTokens: 50, promptTokens: 101, modelWindowTokens: 100, refusedByProvider: false,
      });
      expect((e as Error).message).not.toContain('xxx');
    }
  });

  it('checks nothing without a context or a known window, and leaves a prompt too long by itself to the provider', () => {
    expect(() => assertContextFits(window, null, 10_000)).not.toThrow();
    expect(() => assertContextFits({ phase: 'describe', windowTokens: null }, 'x'.repeat(1_000_000), 10)).not.toThrow();
    expect(() => assertContextFits({ phase: 'describe' }, 'x'.repeat(1_000_000), 10)).not.toThrow();
    expect(() => assertContextFits(window, context, 404)).not.toThrow();
    expect(estimateContextTokens(1)).toBe(1);
  });
});

describe('isPromptTooLongError', () => {
  it.each([
    [{ code: 'context_length_exceeded' }],
    [{ error: { code: 'context_length_exceeded' } }],
    [{ error: { type: 'request_too_large' } }],
    [{ name: 'ContextOverflowError' }],
    [new Error("This model's maximum context length is 128000 tokens")],
    [new Error('prompt is too long: 213000 tokens > 200000 maximum')],
    [new Error('Input is too long for requested model')],
  ])('%p is a refusal for size', (err) => expect(isPromptTooLongError(err)).toBe(true));

  it.each([[new Error('rate limit reached')], [new Error('invalid api key')], [null], ['prompt is too long'], [{ code: 429 }]])(
    '%p is not',
    (err) => expect(isPromptTooLongError(err)).toBe(false),
  );
});

describe('runWithContext', () => {
  const context = 'c'.repeat(4_000);
  const prompt = `${contextBlock(context)}Do it.`;
  const call = { phase: 'suggest', model: 'm', windowTokens: null, context };
  const refuse = async () => {
    throw new Error('prompt is too long');
  };

  it('names the context when a provider refuses a prompt the context is part of', async () => {
    await expect(runWithContext(openai, prompt, call, refuse)).rejects.toMatchObject({
      code: 'CONTEXT_EXCEEDS_MODEL_WINDOW',
      details: {
        phase: 'suggest', model: 'm', contextTokens: 1_000, promptTokens: estimateContextTokens(prompt.length),
        modelWindowTokens: null, refusedByProvider: true,
      },
    });
  });

  it('passes on any other error, a refusal without a context, and one a short context did not cause', async () => {
    await expect(runWithContext(openai, 'Do it.', { phase: 'suggest', context: null }, refuse)).rejects.toThrow('prompt is too long');
    await expect(runWithContext(openai, 'Do it.', undefined, refuse)).rejects.not.toBeInstanceOf(ContextExceedsModelWindowError);
    const short = 'short';
    const long = `${contextBlock(short)}${'y'.repeat(10_000)}`;
    await expect(runWithContext(openai, long, { phase: 'suggest', context: short }, refuse)).rejects.not.toBeInstanceOf(
      ContextExceedsModelWindowError,
    );
    const other = runWithContext(openai, prompt, call, async () => {
      throw new Error('overloaded');
    });
    await expect(other).rejects.toThrow('overloaded');
  });

  it('sends nothing when the window is known to be too small', async () => {
    const send = jest.fn();
    await expect(runWithContext(openai, prompt, { ...call, windowTokens: 500 }, send)).rejects.toBeInstanceOf(ContextExceedsModelWindowError);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('the prompt cache mark', () => {
  const context = 'c'.repeat(2_048);
  const prompt = `${contextBlock(context)}Do it.`;
  const call = { phase: 'describe', context, cache: true };
  const bound = (llm: unknown) => ({ bound: { bound: llm } });

  it('only the Anthropic API takes a mark, also through bind()', () => {
    expect(marksPromptCache(anthropic)).toBe(true);
    expect(marksPromptCache(bound(anthropic))).toBe(true);
    expect(marksPromptCache(openai)).toBe(false);
    expect(marksPromptCache({})).toBe(false);
  });

  it('marks from 2,048 characters only, and only when more calls are likely', () => {
    expect(usesMarkedCache(anthropic, context)).toBe(true);
    expect(usesMarkedCache(anthropic, context.slice(1))).toBe(false);
    expect(usesMarkedCache(anthropic, null)).toBe(false);
    expect(usesMarkedCache(openai, context)).toBe(false);
    for (const message of [
      promptMessage(anthropic, prompt, { ...call, cache: false }),
      promptMessage(openai, prompt, call),
      promptMessage(anthropic, `${contextBlock(context.slice(1))}Do it.`, { ...call, context: context.slice(1) }),
      promptMessage(anthropic, 'another prompt', call),
      promptMessage(anthropic, prompt),
    ]) {
      expect(typeof message.content).toBe('string');
    }
  });

  it('the marked blocks rejoined are the prompt', () => {
    const blocks = promptMessage(anthropic, prompt, call).content as any[];
    expect(blocks).toHaveLength(2);
    expect(blocks[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(blocks[1]).not.toHaveProperty('cache_control');
    expect(blocks.map((b) => b.text).join('')).toBe(prompt);
  });
});
