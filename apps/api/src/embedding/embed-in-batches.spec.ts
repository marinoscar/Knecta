import {
  classifyEmbeddingError,
  EMBEDDING_CONCURRENCY,
  EMBEDDING_MAX_FAILURES_IN_A_ROW,
  EMBEDDING_MAX_WAIT_MS,
  embedInBatches,
  type EmbedInBatchesOptions,
} from './embed-in-batches';
import { WriteRefusedError } from '../common/utils/write-refused-error';

const SECRET = 'text of a customer';
const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (props: Record<string, unknown>) => Object.assign(new Error(SECRET), props);
const numbers = (n: number) => Array.from({ length: n }, (_, i) => i);
const vectorsOf = (texts: string[]) => texts.map((t) => [Number(t)]);

/** Embeds the number `n` as `[n]`; `embed` replaces the provider call. */
function setup(count: number, embed: (texts: string[]) => Promise<number[][]> = async (t) => vectorsOf(t)) {
  const generateEmbeddings = jest.fn((texts: string[], _options?: { retry?: boolean }) => embed(texts));
  const saved = new Map<number, number[]>();
  const waits: number[] = [];
  const options: EmbedInBatchesOptions<number> = {
    provider: { generateEmbeddings },
    items: numbers(count),
    textOf: String,
    batchSize: 10,
    storeBatch: async (items, vectors) => items.forEach((item, i) => saved.set(item, vectors[i])),
    sleep: async (ms) => waits.push(ms),
  };
  return { options, generateEmbeddings, saved, waits };
}

describe('embedInBatches', () => {
  afterEach(() => jest.restoreAllMocks());

  it('gives every item its own vector, whatever the order the batches finish in', async () => {
    const { options, saved, generateEmbeddings } = setup(95, async (texts) => {
      await tick(Number(texts[0]) % 40 === 0 ? 20 : 1);
      return vectorsOf(texts);
    });
    const progress: number[] = [];
    const result = await embedInBatches({ ...options, onProgress: (done, total) => progress.push(done, total) });

    expect(result).toEqual({ total: 95, stored: 95, failed: 0, failedBatches: 0, stopped: false });
    numbers(95).forEach((n) => expect(saved.get(n)).toEqual([n]));
    const done = progress.filter((_, i) => i % 2 === 0);
    expect(done).toHaveLength(10);
    expect(done).toEqual([...done].sort((a, b) => a - b));
    expect(done.at(-1)).toBe(95);
    generateEmbeddings.mock.calls.forEach((call) => expect(call[1]).toEqual({ retry: false }));
  });

  it('a refusal before a store ends the run, stores nothing more and is thrown', async () => {
    const { options, saved, generateEmbeddings } = setup(500);
    const refusal = new Error('not yours');
    let stores = 0;
    const beforeStore = async () => {
      if (++stores > 2) throw refusal;
    };
    await expect(embedInBatches({ ...options, beforeStore })).rejects.toBe(refusal);
    expect(saved.size).toBe(20);
    // The batches under way end; no new one is sent
    expect(generateEmbeddings.mock.calls.length).toBeLessThanOrEqual(2 + 2 * EMBEDDING_CONCURRENCY);
  });

  it('a store that is refused ends the run and is thrown; it is not tried again', async () => {
    const { options, saved } = setup(500);
    const refusal = new WriteRefusedError('not yours');
    const storeBatch = jest.fn(async (items: number[], vectors: number[][]) => {
      if (saved.size >= 20) throw refusal;
      await options.storeBatch(items, vectors);
    });
    await expect(embedInBatches({ ...options, storeBatch })).rejects.toBe(refusal);
    expect(saved.size).toBe(20);
    expect(storeBatch.mock.calls.length).toBeLessThanOrEqual(2 + EMBEDDING_CONCURRENCY);
  });

  it('does nothing for no items', async () => {
    const { options, generateEmbeddings } = setup(0);
    expect(await embedInBatches(options)).toEqual({ total: 0, stored: 0, failed: 0, failedBatches: 0, stopped: false });
    expect(generateEmbeddings).not.toHaveBeenCalled();
  });

  it('embeds 4 batches at once, never more, and is about 4 times as fast', async () => {
    let running = 0;
    let peak = 0;
    const { options } = setup(400, async (texts) => {
      peak = Math.max(peak, ++running);
      await tick(30);
      running--;
      return vectorsOf(texts);
    });
    const started = Date.now();
    await embedInBatches(options);
    expect(peak).toBe(EMBEDDING_CONCURRENCY);
    expect(Date.now() - started).toBeLessThan((40 * 30) / 2);
  });

  it('keeps the vectors of the running batches only, and builds texts batch by batch', async () => {
    let held = 0;
    let peakHeld = 0;
    let textsBuilt = 0;
    let stored = 0;
    let peakAhead = 0;
    const { options } = setup(200, async (texts) => {
      peakHeld = Math.max(peakHeld, ++held);
      return vectorsOf(texts);
    });
    await embedInBatches({
      ...options,
      textOf: (n) => {
        textsBuilt++;
        peakAhead = Math.max(peakAhead, textsBuilt - stored);
        return String(n);
      },
      storeBatch: async () => {
        await tick(2);
        held--;
        stored += 10;
      },
    });
    expect(peakHeld).toBeLessThanOrEqual(EMBEDDING_CONCURRENCY);
    expect(textsBuilt).toBe(200);
    expect(peakAhead).toBeLessThanOrEqual(EMBEDDING_CONCURRENCY * 10);
  });

  it.each([
    [undefined, 1],
    [false, EMBEDDING_CONCURRENCY],
  ])('with serializeStore %s stores at most %i batches at once', async (serializeStore, expected) => {
    const { options } = setup(200);
    let running = 0;
    let peak = 0;
    await embedInBatches({
      ...options,
      serializeStore,
      storeBatch: async () => {
        peak = Math.max(peak, ++running);
        await tick(3);
        running--;
      },
    });
    expect(peak).toBe(expected);
  });

  it('stores a batch that works on the second try', async () => {
    let failures = 0;
    const { options, waits } = setup(30, async (texts) => {
      if (texts[0] === '10' && failures++ === 0) throw fail({ status: 429 });
      return vectorsOf(texts);
    });
    expect(await embedInBatches(options)).toMatchObject({ stored: 30, failed: 0, stopped: false });
    expect(waits).toHaveLength(1);
  });

  it('gives up on a batch after 4 attempts with growing waits, and stores the others', async () => {
    const { options, waits, saved, generateEmbeddings } = setup(100, async (texts) => {
      if (texts[0] === '20') throw fail({ status: 503 });
      return vectorsOf(texts);
    });
    const progress: number[] = [];
    const result = await embedInBatches({ ...options, onProgress: (done) => progress.push(done) });

    expect(result).toEqual({
      total: 100, stored: 90, failed: 10, failedBatches: 1, stopped: false, errorKind: 'server_error',
    });
    expect(generateEmbeddings.mock.calls.filter(([texts]) => texts[0] === '20')).toHaveLength(4);
    expect(saved.has(20)).toBe(false);
    expect(progress.at(-1)).toBe(90);
    expect(waits).toHaveLength(3);
    [1000, 2000, 4000].forEach((base, i) => {
      expect(waits[i]).toBeGreaterThanOrEqual(base);
      expect(waits[i]).toBeLessThanOrEqual(base * 1.25);
    });
  });

  it.each([
    ['seconds in Headers', () => new Headers({ 'retry-after': '20' }), 20_000, 25_000],
    ['milliseconds', () => ({ 'retry-after-ms': '9000' }), 9_000, 11_250],
    ['a date', () => ({ 'retry-after': new Date(Date.now() + 30_000).toUTCString() }), 28_000, 37_500],
    ['too long a time', () => ({ 'retry-after': '3600' }), EMBEDDING_MAX_WAIT_MS, EMBEDDING_MAX_WAIT_MS],
    ['an unreadable value', () => ({ 'retry-after': 'soon' }), 1_000, 1_250],
  ])('respects retry-after given as %s', async (_name, headers, min, max) => {
    let calls = 0;
    const { options, waits } = setup(5, async (texts) => {
      if (calls++ === 0) throw fail({ status: 429, headers: headers() });
      return vectorsOf(texts);
    });
    await embedInBatches(options);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toBeGreaterThanOrEqual(min);
    expect(waits[0]).toBeLessThanOrEqual(max);
  });

  it.each([
    [{ status: 401 }, 'refused_key'],
    [{ status: 400 }, 'invalid_request'],
    [{ name: 'InsufficientQuotaError' }, 'quota_exhausted'],
  ])('stops at once on %j, and keeps what the running batches stored', async (props, kind) => {
    const { options, waits, generateEmbeddings } = setup(400, async (texts) => {
      if (texts[0] === '0') throw fail(props);
      await tick(5);
      return vectorsOf(texts);
    });
    const result = await embedInBatches(options);
    expect(result).toEqual({
      total: 400, stored: 30, failed: 370, failedBatches: 37, stopped: true, errorKind: kind,
    });
    expect(generateEmbeddings).toHaveBeenCalledTimes(EMBEDDING_CONCURRENCY);
    expect(waits).toHaveLength(0);
  });

  it('cuts a waiting retry short on a fatal error, and reports the fatal kind', async () => {
    const { options } = setup(20, async (texts) => {
      if (texts[0] === '0') throw fail({ status: 429, headers: { 'retry-after': '50' } });
      await tick(10);
      throw fail({ status: 401 });
    });
    const started = Date.now();
    const result = await embedInBatches({ ...options, sleep: undefined }); // the real wait
    expect(result).toMatchObject({ stored: 0, failedBatches: 2, stopped: true, errorKind: 'refused_key' });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('stops after 5 failed batches in a row, and counts the batches never sent as failed', async () => {
    const { options, generateEmbeddings } = setup(4000, async (texts) => {
      if (Number(texts[0]) < 100) return vectorsOf(texts);
      await tick(5); // the good batches are stored by then
      throw fail({ status: 503 });
    });
    expect(await embedInBatches(options)).toEqual({
      total: 4000, stored: 100, failed: 3900, failedBatches: 390, stopped: true, errorKind: 'server_error',
    });
    const sent = new Set(generateEmbeddings.mock.calls.map(([texts]) => texts[0])).size - 10;
    expect(sent).toBeGreaterThanOrEqual(EMBEDDING_MAX_FAILURES_IN_A_ROW);
    // The batches under way when it stopped are the only ones above 5.
    expect(sent).toBeLessThan(EMBEDDING_MAX_FAILURES_IN_A_ROW + EMBEDDING_CONCURRENCY);
  });

  it('goes on when failed batches are not in a row', async () => {
    const { options } = setup(1000, async (texts) => {
      if (Number(texts[0]) % 50 === 0) throw fail({});
      return vectorsOf(texts);
    });
    expect(await embedInBatches(options)).toMatchObject({ stored: 800, failedBatches: 20, stopped: false });
  });

  it('fails a batch with a wrong vector count, without a retry', async () => {
    const { options, saved, generateEmbeddings } = setup(30, async (texts) =>
      vectorsOf(texts[0] === '10' ? texts.slice(1) : texts),
    );
    expect(await embedInBatches(options)).toMatchObject({
      stored: 20, failedBatches: 1, stopped: false, errorKind: 'vector_count',
    });
    expect(saved.has(11)).toBe(false);
    expect(generateEmbeddings).toHaveBeenCalledTimes(3);
  });

  it('stores again after a passing store error, without embedding again', async () => {
    const { options, generateEmbeddings } = setup(10);
    const storeBatch = jest
      .fn()
      .mockRejectedValueOnce(fail({ code: 'Neo.TransientError.Transaction.DeadlockDetected' }))
      .mockResolvedValue(undefined);
    expect(await embedInBatches({ ...options, storeBatch })).toMatchObject({ stored: 10, failed: 0 });
    expect(storeBatch).toHaveBeenCalledTimes(2);
    expect(generateEmbeddings).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ code: 'Neo.ClientError.Statement.SyntaxError' }, 1],
    [{ code: 'ServiceUnavailable' }, 2],
    [{ status: 401 }, 1], // a store error is never read as a provider error
  ])('fails only the batch when its store fails with %j', async (props, attempts) => {
    const { options } = setup(50);
    const storeBatch = jest.fn(async (items: number[]) => {
      if (items[0] === 10) throw fail(props);
    });
    expect(await embedInBatches({ ...options, storeBatch })).toEqual({
      total: 50, stored: 40, failed: 10, failedBatches: 1, stopped: false, errorKind: 'store_failed',
    });
    expect(storeBatch.mock.calls.filter(([items]) => items[0] === 10)).toHaveLength(attempts);
  });

  it('never returns the text of an error, and survives a progress callback that throws', async () => {
    const { options } = setup(20, async (texts) => {
      if (texts[0] === '0') throw fail({});
      return vectorsOf(texts);
    });
    const result = await embedInBatches({
      ...options,
      onProgress: () => {
        throw new Error('progress');
      },
    });
    expect(result).toMatchObject({ stored: 10, failedBatches: 1, errorKind: 'unknown' });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });
});

describe('classifyEmbeddingError', () => {
  it.each([
    [{ status: 403 }, 'refused_key'],
    [{ status: 404 }, 'invalid_request'],
    [{ status: 408 }, 'timeout'],
    [{ status: 429, error: { code: 'insufficient_quota' } }, 'quota_exhausted'],
    [{ response: { status: 500 } }, 'server_error'],
    [{ name: 'TimeoutError' }, 'timeout'],
    [{ cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } }, 'timeout'],
    [{ cause: { code: 'ECONNRESET' } }, 'connection'],
    [{}, 'unknown'],
  ])('reads %j as %s', (props, kind) => {
    expect(classifyEmbeddingError(fail(props))).toBe(kind);
  });
});
