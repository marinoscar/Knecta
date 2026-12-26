import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OpenAIEmbeddingProvider } from './openai-embedding.provider';

/** The real client against a local server that counts 10 tokens per text (#990). */
describe('OpenAIEmbeddingProvider usage', () => {
  let server: Server;
  let requests: Array<{ model: string; input: string[] }>;
  let usage: boolean;
  let failFirst: boolean;
  const savedUrl = process.env.OPENAI_BASE_URL;
  const vectorOf = (text: string) => [text.length, Number(text.replace(/\D/g, ''))];
  /** As the client asks for it: 32-bit floats in base64. */
  const encode = (vector: number[]) => Buffer.from(new Float32Array(vector).buffer).toString('base64');
  const texts = (count: number) => Array.from({ length: count }, (_, i) => `text ${i}`);

  beforeEach(async () => {
    requests = [];
    usage = true;
    failFirst = false;
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const request = JSON.parse(body);
        const input: string[] = [request.input].flat();
        requests.push({ model: request.model, input });
        const failed = failFirst && requests.length === 1;
        // The larger request answers last
        setTimeout(() => {
          res.writeHead(failed ? 500 : 200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              data: input.map((text, index) => ({ index, embedding: encode(vectorOf(text)) })),
              ...(usage ? { usage: { prompt_tokens: input.length * 10, total_tokens: input.length * 10 } } : {}),
            }),
          );
        }, input.length / 10);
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

  it("gives the provider's own count, and the vectors and requests of a call without it", async () => {
    const provider = new OpenAIEmbeddingProvider('test-key');
    // More than the client sends in one request (512)
    const plain = await provider.generateEmbeddings(texts(600));
    const sent = requests.splice(0);
    const counted = await provider.generateEmbeddingsWithUsage(texts(600));

    expect(counted.tokens).toBe(6000);
    expect(counted.vectors).toEqual(plain);
    expect(counted.vectors).toEqual(texts(600).map(vectorOf));
    expect(requests).toEqual(sent);
    expect(requests.map((r) => [r.model, r.input.length])).toEqual([['text-embedding-3-small', 512], ['text-embedding-3-small', 88]]);
    expect((await provider.generateEmbeddingsWithUsage(['text 7'])).vectors[0]).toEqual(await provider.generateEmbedding('text 7'));
  });

  it.each([[true], [false]])('keeps the counts of calls at the same time apart (retry: %s)', async (retry) => {
    const provider = new OpenAIEmbeddingProvider('test-key');
    const results = await Promise.all([30, 1, 7].map((n) => provider.generateEmbeddingsWithUsage(texts(n), { retry })));
    expect(results.map((r) => r.tokens)).toEqual([300, 10, 70]);
  });

  it('counts a request once when the client retried it', async () => {
    failFirst = true;
    expect(await new OpenAIEmbeddingProvider('test-key').generateEmbeddingsWithUsage(['text 1'])).toEqual({ vectors: [vectorOf('text 1')], tokens: 10 });
    expect(requests).toHaveLength(2);
    failFirst = true;
    requests.length = 0;
    await expect(new OpenAIEmbeddingProvider('test-key').generateEmbeddingsWithUsage(['text 1'], { retry: false })).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it('gives null when the response has no count', async () => {
    usage = false;
    expect(await new OpenAIEmbeddingProvider('test-key').generateEmbeddingsWithUsage(['text 1'])).toEqual({ vectors: [vectorOf('text 1')], tokens: null });
  });
});
