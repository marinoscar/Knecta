import { OpenAIEmbeddings } from '@langchain/openai';
import { EMBEDDING_CONCURRENCY } from '../embed-in-batches';
import { EmbeddingProvider, GenerateEmbeddingsOptions } from './embedding-provider.interface';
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

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  /** The client's defaults: up to 6 retries, 2 calls at a time. */
  private readonly embeddings: OpenAIEmbeddings;
  /** No retry of its own: `embedInBatches` does it, so the two never multiply. */
  private readonly singleAttempt: OpenAIEmbeddings;
  private readonly dimensions = 1536;
  private readonly modelName = 'text-embedding-3-small';

  constructor(apiKey: string) {
    this.embeddings = new OpenAIEmbeddings({
      openAIApiKey: apiKey,
      modelName: this.modelName,
    });
    this.singleAttempt = new OpenAIEmbeddings({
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
    return withinRequest(() => (options?.retry === false ? this.singleAttempt : this.embeddings).embedDocuments(texts));
  }

  getDimensions(): number {
    return this.dimensions;
  }

  getProviderName(): string {
    return 'openai';
  }
}
