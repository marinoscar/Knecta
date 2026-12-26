export interface EmbeddingProviderInfo {
  name: string;
  enabled: boolean;
  dimensions: number;
  isDefault: boolean;
}

export interface GenerateEmbeddingsOptions {
  /**
   * False: one attempt, an error is thrown at once. For a caller that retries
   * itself (`embedInBatches`). Default true: the provider's client retries.
   */
  retry?: boolean;
}

export interface EmbeddingsWithUsage {
  /** `vectors[i]` belongs to `texts[i]`. */
  vectors: number[][];
  /** The provider's own count for the call; null when it gave none. */
  tokens: number | null;
}

export interface EmbeddingProvider {
  generateEmbedding(text: string): Promise<number[]>;
  generateEmbeddings(texts: string[], options?: GenerateEmbeddingsOptions): Promise<number[][]>;
  generateEmbeddingsWithUsage(texts: string[], options?: GenerateEmbeddingsOptions): Promise<EmbeddingsWithUsage>;
  getDimensions(): number;
  getProviderName(): string;
  getModelName(): string;
}
