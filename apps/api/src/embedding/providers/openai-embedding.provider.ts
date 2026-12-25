import { AsyncLocalStorage } from 'async_hooks';
import { OpenAIEmbeddings, type OpenAIClient } from '@langchain/openai';
import { EMBEDDING_CONCURRENCY } from '../embed-in-batches';
import { EmbeddingProvider, EmbeddingsWithUsage, GenerateEmbeddingsOptions } from './embedding-provider.interface';
import { onBudgetEnd, requestBudgetSignal, throwIfBudgetEnded } from '../../common/request-budget';

/** Time limit of one single-attempt call; the client's own default is 10 minutes. */
const SINGLE_ATTEMPT_TIMEOUT_MS = 60_000;

/** The client takes no signal: a request that ran out of time stops waiting, and starts no further call (#828). */
async function withinRequest<T>(call: () => Promise<T>): Promise<T> {
  throwIfBudgetEnded();
  const signal = requestBudgetSignal();
  if (!signal) return call();
  let stop: (() => void) | undefined;
  const ended = new Promise<never>((_, reject) => {
    stop = onBudgetEnd(() => reject(signal.reason));
  });
  try {
    return await Promise.race([call(), ended]);
  } finally {
    stop?.();
  }
}

/**
 * The client, which gives back the vectors only, also telling what a call used
 * (#990): each answered request of the call passes `embeddingWithRetry`, the
 * retries of the client below it.
 */
class CountingEmbeddings extends OpenAIEmbeddings {
  private readonly counts = new AsyncLocalStorage<Array<number | null>>();

  async embedDocumentsWithUsage(texts: string[]): Promise<EmbeddingsWithUsage> {
    const counts: Array<number | null> = [];
    const vectors = await this.counts.run(counts, () => this.embedDocuments(texts));
    const isCounted = counts.length > 0 && !counts.includes(null);
    return { vectors, tokens: isCounted ? counts.reduce<number>((sum, n) => sum + (n ?? 0), 0) : null };
  }

  protected async embeddingWithRetry(request: OpenAIClient.EmbeddingCreateParams) {
    const counts = this.counts.getStore();
    const response = await super.embeddingWithRetry(request);
    const tokens: unknown = response.usage?.total_tokens;
    counts?.push(typeof tokens === 'number' && tokens > 0 ? tokens : null);
    return response;
  }
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  /** The client's defaults: up to 6 retries, 2 calls at a time. */
  private readonly embeddings: CountingEmbeddings;
  /** No retry of its own: `embedInBatches` does it, so the two never multiply. */
  private readonly singleAttempt: CountingEmbeddings;
  private readonly dimensions = 1536;
  private readonly modelName = 'text-embedding-3-small';

  constructor(apiKey: string) {
    this.embeddings = new CountingEmbeddings({
      openAIApiKey: apiKey,
      modelName: this.modelName,
    });
    this.singleAttempt = new CountingEmbeddings({
      openAIApiKey: apiKey,
      modelName: this.modelName,
      maxRetries: 0,
      maxConcurrency: EMBEDDING_CONCURRENCY,
      timeout: SINGLE_ATTEMPT_TIMEOUT_MS,
    });
  }

  async generateEmbedding(text: string): Promise<number[]> {
    return withinRequest(() => this.embeddings.embedQuery(text));
  }

  async generateEmbeddings(texts: string[], options?: GenerateEmbeddingsOptions): Promise<number[][]> {
    return withinRequest(() => this.client(options).embedDocuments(texts));
  }

  async generateEmbeddingsWithUsage(texts: string[], options?: GenerateEmbeddingsOptions): Promise<EmbeddingsWithUsage> {
    return withinRequest(() => this.client(options).embedDocumentsWithUsage(texts));
  }

  private client(options?: GenerateEmbeddingsOptions): CountingEmbeddings {
    return options?.retry === false ? this.singleAttempt : this.embeddings;
  }

  getDimensions(): number {
    return this.dimensions;
  }

  getProviderName(): string {
    return 'openai';
  }

  getModelName(): string {
    return this.modelName;
  }
}
