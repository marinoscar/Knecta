import { HttpException } from '@nestjs/common';
import { supportsWebSearch } from '../../../llm/web-search-support';
import { webSearchCaveats, webSearchNotUsed } from '../utils/result-caveats';
import { bindWebSearch, createWebSearchTool, offersWebSearch, webSearchRefused } from './web-search.tool';

describe('web search per provider type', () => {
  it.each([
    ['openai', 'web_search'],
    ['azure_openai', 'web_search'],
    ['azure', 'web_search'],
    ['anthropic', 'web_search_20250305'],
    ['snowflake_cortex', null],
    ['databricks', null],
    ['openai_compatible', null],
    ['unknown', null],
  ])('%s', (provider, type) => {
    expect(supportsWebSearch(provider)).toBe(type !== null);
    expect(createWebSearchTool(provider)?.type ?? null).toBe(type);
  });
});

describe('bindWebSearch', () => {
  const failure = (status: number) => Object.assign(new Error('refused'), { status });
  const chunks = async function* (...values: string[]) {
    yield* values;
  };
  const make = (boundError?: unknown) => {
    const bound = {
      invoke: jest.fn(async () => {
        if (boundError) throw boundError;
        return 'with search';
      }),
      stream: jest.fn(async () =>
        (async function* () {
          if (boundError) throw boundError;
          yield* chunks('a', 'b');
        })(),
      ),
    };
    const llm = { invoke: jest.fn(async () => 'without'), stream: jest.fn(async () => chunks('c')), bindTools: jest.fn(() => bound) };
    return { llm, bound };
  };
  const read = async (stream: AsyncIterable<string>) => {
    const out: string[] = [];
    for await (const chunk of stream) out.push(chunk);
    return out;
  };

  it('without a tool it is the model itself', () => {
    const { llm } = make();
    expect(bindWebSearch(llm, null)).toBe(llm);
    expect(llm.bindTools).not.toHaveBeenCalled();
  });

  it('uses the bound model, for invoke and stream', async () => {
    const { llm } = make();
    const tool = createWebSearchTool('openai')!;
    const model = bindWebSearch(llm, tool);
    expect(await model.invoke('q')).toBe('with search');
    expect(await read(await model.stream('q'))).toEqual(['a', 'b']);
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(webSearchRefused(tool)).toBe(false);
  });

  it.each([400, 403, 404])('runs a call refused with %d again without the tool, records it, and leaves the tool out afterwards', async (status) => {
    const { llm, bound } = make(failure(status));
    const tool = createWebSearchTool('azure_openai')!;
    const model = bindWebSearch(llm, tool);
    expect(await model.invoke('q')).toBe('without');
    expect(webSearchRefused(tool)).toBe(true);
    expect(offersWebSearch(tool)).toBe(false);
    expect(await read(await model.stream('q'))).toEqual(['c']);
    expect(bound.invoke).toHaveBeenCalledTimes(1);
    expect(bound.stream).not.toHaveBeenCalled();
  });

  it('does the same for a stream that fails before its first chunk', async () => {
    const { llm } = make(failure(400));
    const tool = createWebSearchTool('openai')!;
    expect(await read(await bindWebSearch(llm, tool).stream('q'))).toEqual(['c']);
    expect(webSearchRefused(tool)).toBe(true);
  });

  it.each([
    ['a server error', failure(500)],
    ['a rate limit', failure(429)],
    ['a bad key', failure(401)],
    ['an abort', Object.assign(new Error('aborted'), { name: 'AbortError' })],
    ['the token budget', new HttpException({ code: 'TOKEN_BUDGET_EXCEEDED' }, 429)],
    ['an HTTP error of our own', new HttpException('no', 400)],
  ])('passes %s through', async (_name, error) => {
    const { llm } = make(error);
    const tool = createWebSearchTool('openai')!;
    await expect(bindWebSearch(llm, tool).invoke('q')).rejects.toBe(error);
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(webSearchRefused(tool)).toBe(false);
  });

  it('does not blame the tool when the call fails without it too', async () => {
    const { llm } = make(failure(400));
    const other = failure(400);
    llm.invoke.mockRejectedValue(other);
    const tool = createWebSearchTool('openai')!;
    await expect(bindWebSearch(llm, tool).invoke('q')).rejects.toBe(other);
    expect(webSearchRefused(tool)).toBe(false);
  });

  it('a stopped answer is not retried', async () => {
    const { llm } = make(failure(400));
    const controller = new AbortController();
    controller.abort();
    await expect(bindWebSearch(llm, createWebSearchTool('openai')).invoke('q', { signal: controller.signal })).rejects.toThrow('refused');
    expect(llm.invoke).not.toHaveBeenCalled();
  });

  it('with retryWithoutTool off a refusal is recorded and thrown', async () => {
    const error = failure(403);
    const { llm } = make(error);
    const tool = createWebSearchTool('openai')!;
    await expect(bindWebSearch(llm, tool, { retryWithoutTool: false }).invoke('q')).rejects.toBe(error);
    expect(llm.invoke).not.toHaveBeenCalled();
    expect(webSearchRefused(tool)).toBe(true);
  });
});

describe('web search caveats', () => {
  const tool = { type: 'web_search' };
  it('names why there was no web search, and nothing when it was off or in use', () => {
    expect(webSearchNotUsed(false, null, false)).toBeNull();
    expect(webSearchNotUsed(true, tool, false)).toBeNull();
    expect(webSearchNotUsed(true, null, false)).toBe('web_search_unsupported');
    expect(webSearchNotUsed(true, tool, true)).toBe('web_search_refused');
    expect(webSearchCaveats(null)).toEqual([]);
    expect(webSearchCaveats('web_search_unsupported')[0]).toContain('has no web search');
    expect(webSearchCaveats('web_search_refused')[0]).toContain('refused it');
  });
});
