import { capReached } from '../../../test/helpers/budget-gate';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { recordingEmbeddings, fakeEmbeddingProvider } from '../../../test/helpers/recording-embeddings';
import { EMBEDDING_CONCURRENCY, embedInBatches } from '../../embedding/embed-in-batches';
import { EmbeddingService } from '../../embedding/embedding.service';
import { setAiBudgetGate, startAiUsage } from '../ai-usage-context';
import { AiUsageRecorder } from '../ai-usage-recorder';
import { RecordingEmbeddingProvider } from '../recording-embedding-provider';

const USER = 'user-1';
const vectorOf = (text: string) => [text.length, text.charCodeAt(0)];

describe('RecordingEmbeddingProvider (#990)', () => {
  it('writes one row for one request, with the count of the provider in embedding_tokens only', async () => {
    const provider = fakeEmbeddingProvider(vectorOf);
    provider.generateEmbeddingsWithUsage = async (texts) => ({ vectors: texts.map(vectorOf), tokens: 77 });
    const { embeddings, rows } = recordingEmbeddings(provider);
    const vector = await startAiUsage({ userId: USER, feature: 'ontology_build' }, () => embeddings.getProvider().generateEmbedding('Cliente'));

    expect(vector).toEqual(vectorOf('Cliente'));
    expect(rows).toEqual([
      expect.objectContaining({
        kind: 'embedding', provider: 'openai', model: 'text-embedding-3-small', userId: USER, feature: 'ontology_build',
        embeddingTokens: 77, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 77,
        estimated: false, countsTowardCap: true,
      }),
    ]);
  });

  it('estimates 1 token per 4 characters of all the texts without a count', async () => {
    const provider = fakeEmbeddingProvider();
    provider.generateEmbeddingsWithUsage = async (texts) => ({ vectors: texts.map(() => [1]), tokens: null });
    const { embeddings, rows } = recordingEmbeddings(provider);
    await startAiUsage({ userId: USER, feature: 'ontology_build' }, () => embeddings.getProvider().generateEmbeddings(['12345', '6789']));
    expect(rows).toEqual([expect.objectContaining({ embeddingTokens: 3, totalTokens: 3, estimated: true })]);
  });

  it('embedInBatches: a row per answered request, a retried batch included; vectors and order as without it', async () => {
    const items = Array.from({ length: 10 }, (_, i) => `${'x'.repeat(i)}text`);
    const run = async (record: boolean) => {
      const provider = fakeEmbeddingProvider(vectorOf);
      let calls = 0;
      const failOnce = <A extends unknown[], T>(call: (...args: A) => Promise<T>) => async (...args: A) => {
        if (++calls === 2) throw Object.assign(new Error('busy'), { status: 429 });
        return call(...args);
      };
      provider.generateEmbeddings = failOnce(provider.generateEmbeddings);
      provider.generateEmbeddingsWithUsage = failOnce(provider.generateEmbeddingsWithUsage);
      const { embeddings, rows } = recordingEmbeddings(provider);
      const stored = new Map<string, number[]>();
      await startAiUsage({ userId: USER, feature: 'ontology_build' }, () =>
        embedInBatches({
          provider: record ? embeddings.getProvider() : provider,
          items,
          textOf: (t) => t,
          batchSize: 3,
          storeBatch: async (batch, vectors) => batch.forEach((t, i) => stored.set(t, vectors[i])),
          sleep: async () => undefined,
        }),
      );
      return { calls, rows, stored: items.map((t) => stored.get(t)) };
    };
    const [plain, recorded] = [await run(false), await run(true)];
    expect(recorded.calls).toBe(5);
    expect(recorded.rows.map((r) => r.embeddingTokens).sort()).toEqual([1, 3, 3, 3]);
    expect(recorded.rows.every((r) => r.userId === USER)).toBe(true);
    expect(recorded.stored).toEqual(plain.stored);
    expect(recorded.stored).toEqual(items.map(vectorOf));
  });

  it('writes nothing for no text, and nothing when the request fails', async () => {
    const provider = fakeEmbeddingProvider();
    const { embeddings, rows } = recordingEmbeddings(provider);
    await expect(embeddings.getProvider().generateEmbeddings([])).resolves.toEqual([]);
    provider.generateEmbeddingsWithUsage = async () => {
      throw new Error('down');
    };
    await expect(embeddings.getProvider().generateEmbedding('a')).rejects.toThrow('down');
    expect(rows).toEqual([]);
  });

  it('EmbeddingService wraps the provider, and only getting one records nothing; a row that fails does not fail the call', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const create = jest.fn().mockRejectedValue(new Error('database down'));
    const recorder = new AiUsageRecorder({ aiUsageEvent: { create } } as any);
    const config = { get: (key: string) => (key === 'llm.openai.apiKey' ? 'test-key' : undefined) } as unknown as ConfigService;
    const provider = new EmbeddingService(config, recorder).getProvider();
    expect(provider).toBeInstanceOf(RecordingEmbeddingProvider);
    expect(provider.getDimensions()).toBe(1536);
    expect(create).not.toHaveBeenCalled();

    const failing = new RecordingEmbeddingProvider(fakeEmbeddingProvider(), recorder);
    await expect(startAiUsage({ userId: USER, feature: 'ontology_build' }, () => failing.generateEmbedding('a'))).resolves.toEqual([0.1, 0.2]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('in a background job the daily cap stops embedInBatches before the next request, without a retry (#991)', async () => {
    const gate = capReached(2);
    const provider = fakeEmbeddingProvider(vectorOf);
    const sent = jest.spyOn(provider, 'generateEmbeddingsWithUsage');
    const { embeddings, rows } = recordingEmbeddings(provider);
    const items = Array.from({ length: 100 }, (_, i) => `t${i}`);
    const stored: string[] = [];
    const result = await startAiUsage({ userId: USER, feature: 'ontology_build', checkEachCall: true }, () =>
      embedInBatches({
        provider: embeddings.getProvider(), items, textOf: (t) => t, batchSize: 2,
        storeBatch: async (batch) => void stored.push(...batch), sleep: async () => { throw new Error('retried'); },
      }),
    );
    setAiBudgetGate(null);
    expect(result).toMatchObject({ total: 100, stored: 4, failed: 96, stopped: true, errorKind: 'budget_exceeded' });
    expect(stored).toHaveLength(4);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(rows).toHaveLength(2);
    // The batches under way are each refused once; no other is tried
    expect(gate.mock.calls.length).toBeLessThanOrEqual(2 + 2 * EMBEDDING_CONCURRENCY);
  });
});
