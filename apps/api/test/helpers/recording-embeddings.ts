import type { PrismaService } from '../../src/prisma/prisma.service';
import { AiUsageRecorder } from '../../src/ai-usage/ai-usage-recorder';
import { RecordingEmbeddingProvider } from '../../src/ai-usage/recording-embedding-provider';
import type { EmbeddingProvider } from '../../src/embedding/providers/embedding-provider.interface';

/** An embedding provider that counts one token per text and answers with `vectorOf`. */
export function fakeEmbeddingProvider(vectorOf: (text: string) => number[] = () => [0.1, 0.2]): EmbeddingProvider {
  return {
    generateEmbedding: async (text) => vectorOf(text),
    generateEmbeddings: async (texts) => texts.map(vectorOf),
    generateEmbeddingsWithUsage: async (texts) => ({ vectors: texts.map(vectorOf), tokens: texts.length }),
    getDimensions: () => vectorOf('').length,
    getProviderName: () => 'openai',
    getModelName: () => 'text-embedding-3-small',
  };
}

/** What `EmbeddingService` hands out (#990), over a fake provider, and the usage rows it writes. */
export function recordingEmbeddings(provider: EmbeddingProvider = fakeEmbeddingProvider()) {
  const rows: any[] = [];
  const create = async ({ data }: any) => (rows.push(data), { id: 'row' });
  const recorder = new AiUsageRecorder({ aiUsageEvent: { create } } as unknown as PrismaService);
  const recording = new RecordingEmbeddingProvider(provider, recorder);
  const embeddings: any = {
    getEnabledProviders: () => [{ name: 'openai', enabled: true, dimensions: provider.getDimensions(), isDefault: true }],
    getProvider: () => recording,
  };
  return { embeddings, rows };
}
