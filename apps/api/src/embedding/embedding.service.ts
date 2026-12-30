import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiUsageRecorder } from '../ai-usage/ai-usage-recorder';
import { RecordingEmbeddingProvider } from '../ai-usage/recording-embedding-provider';
import { EmbeddingProvider, EmbeddingProviderInfo } from './providers/embedding-provider.interface';
import { OpenAIEmbeddingProvider } from './providers/openai-embedding.provider';
import { rememberCredentials } from '../llm/credential-redaction';

@Injectable()
export class EmbeddingService {
  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly usage?: AiUsageRecorder,
  ) {}

  getEnabledProviders(): EmbeddingProviderInfo[] {
    const providers: EmbeddingProviderInfo[] = [];
    const defaultProvider = this.configService.get<string>('embedding.defaultProvider');

    // Check OpenAI (reuses LLM OpenAI API key)
    const openaiKey = this.configService.get<string>('llm.openai.apiKey');
    if (openaiKey) {
      providers.push({
        name: 'openai',
        enabled: true,
        dimensions: 1536,
        isDefault: defaultProvider === 'openai',
      });
    }

    return providers;
  }

  /** The provider, which records the usage of each of its requests (#990). Getting one records nothing. */
  getProvider(provider?: string): EmbeddingProvider {
    const built = this.buildProvider(provider);
    return this.usage ? new RecordingEmbeddingProvider(built, this.usage) : built;
  }

  private buildProvider(provider?: string): EmbeddingProvider {
    const targetProvider = provider || this.configService.get<string>('embedding.defaultProvider') || 'openai';

    switch (targetProvider) {
      case 'openai': {
        const apiKey = this.configService.get<string>('llm.openai.apiKey');
        if (!apiKey) throw new BadRequestException('OpenAI API key not configured');
        rememberCredentials(apiKey);
        return new OpenAIEmbeddingProvider(apiKey);
      }

      default:
        throw new BadRequestException(`Unsupported embedding provider: ${targetProvider}`);
    }
  }

  getDefaultProvider(): string {
    return this.configService.get<string>('embedding.defaultProvider') || 'openai';
  }
}
