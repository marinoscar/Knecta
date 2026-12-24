import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { embedInBatches } from '../embed-in-batches';
import { OpenAIEmbeddingProvider } from './openai-embedding.provider';

/** The real client against a local server: who retries, and how often, is what matters here. */
describe('OpenAIEmbeddingProvider retries', () => {
  let server: Server;
  let requests: number;
  let running: number;
  let peak: number;
  let answer: (n: number) => { status: number; headers?: Record<string, string>; code?: string };
  const savedUrl = process.env.OPENAI_BASE_URL;

  beforeEach(async () => {
    requests = running = peak = 0;
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const { status, headers, code } = answer(++requests);
        peak = Math.max(peak, ++running);
        setTimeout(() => {
          running--;
          res.writeHead(status, { 'content-type': 'application/json', ...headers });
          const input = JSON.parse(body).input;
          const count = Array.isArray(input) ? input.length : 1;
          res.end(
            JSON.stringify(
              status === 200
                ? { data: Array.from({ length: count }, (_, index) => ({ index, embedding: [1, 2] })) }
                : { error: { message: 'no', code } },
            ),
          );
        }, 20);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });

  afterEach(async () => {
    if (savedUrl === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = savedUrl;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const run = (count: number, waits: number[] = []) =>
    embedInBatches({
      provider: new OpenAIEmbeddingProvider('test-key'),
      items: Array.from({ length: count }, (_, i) => `t${i}`),
      textOf: (t) => t,
      batchSize: 1,
      storeBatch: async () => undefined,
      sleep: async (ms) => waits.push(ms),
    });

  it('makes one request with retry: false', async () => {
    answer = () => ({ status: 500 });
    await expect(new OpenAIEmbeddingProvider('test-key').generateEmbeddings(['a'], { retry: false })).rejects.toThrow();
    expect(requests).toBe(1);
  });

  it('still retries by itself for the other callers', async () => {
    answer = (n) => ({ status: n === 1 ? 500 : 200 });
    expect(await new OpenAIEmbeddingProvider('test-key').generateEmbeddings(['a'])).toHaveLength(1);
    expect(requests).toBe(2);
  });

  it('sends a failing batch 4 times in all, and reads the retry-after header', async () => {
    answer = () => ({ status: 429, headers: { 'retry-after': '7' } });
    const waits: number[] = [];
    expect(await run(1, waits)).toMatchObject({ stored: 0, errorKind: 'rate_limit', stopped: false });
    expect(requests).toBe(4);
    expect(waits).toHaveLength(3);
    waits.forEach((ms) => expect(ms).toBeGreaterThanOrEqual(7000));
  });

  it.each([
    [401, undefined, 'refused_key'],
    [400, undefined, 'invalid_request'],
    [429, 'insufficient_quota', 'quota_exhausted'],
  ])('sends a batch refused with %i %s once', async (status, code, errorKind) => {
    answer = () => ({ status, code });
    expect(await run(1)).toMatchObject({ stored: 0, errorKind, stopped: true });
    expect(requests).toBe(1);
  });

  it('really has 4 requests under way', async () => {
    answer = () => ({ status: 200 });
    expect(await run(12)).toMatchObject({ stored: 12, failed: 0 });
    expect(peak).toBe(4);
  });

  it('reads a lost connection as one', async () => {
    process.env.OPENAI_BASE_URL = 'http://127.0.0.1:1/v1';
    expect(await run(1)).toMatchObject({ stored: 0, errorKind: 'connection' });
  });
});
