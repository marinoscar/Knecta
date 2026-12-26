import type {
  EmbeddingProvider,
  EmbeddingsWithUsage,
  GenerateEmbeddingsOptions,
} from '../embedding/providers/embedding-provider.interface';
import { assertAiBudgetForCall } from './ai-usage-context';
import type { AiUsageRecorder } from './ai-usage-recorder';
import { estimateTokens } from './token-usage';

/**
 * An embedding provider that writes a usage row for each request it answered
 * (#990). `EmbeddingService.getProvider` wraps every provider in one, so no
 * caller can forget it. In a background job a request over the daily cap is refused before it is sent (#991). Every call passes `generateEmbeddingsWithUsage`.
 */
export class RecordingEmbeddingProvider implements EmbeddingProvider {
  constructor(
    private readonly provider: EmbeddingProvider,
    private readonly recorder: Pick<AiUsageRecorder, 'record'>,
  ) {}

  async generateEmbedding(text: string): Promise<number[]> {
    return (await this.generateEmbeddingsWithUsage([text])).vectors[0];
  }

  async generateEmbeddings(texts: string[], options?: GenerateEmbeddingsOptions): Promise<number[][]> {
    return (await this.generateEmbeddingsWithUsage(texts, options)).vectors;
  }

  async generateEmbeddingsWithUsage(texts: string[], options?: GenerateEmbeddingsOptions): Promise<EmbeddingsWithUsage> {
    if (texts.length > 0) await assertAiBudgetForCall();
    const result = await this.provider.generateEmbeddingsWithUsage(texts, options);
    // Without a text nothing was sent
    if (texts.length > 0) {
      await this.recorder.record({
        kind: 'embedding',
        provider: this.provider.getProviderName(),
        model: this.provider.getModelName(),
        embeddingTokens: result.tokens ?? estimateTokens(texts.reduce((sum, text) => sum + text.length, 0)),
        estimated: result.tokens === null,
      });
    }
    return result;
  }

  getDimensions(): number {
    return this.provider.getDimensions();
  }

  getProviderName(): string {
    return this.provider.getProviderName();
  }

  getModelName(): string {
    return this.provider.getModelName();
  }
}
