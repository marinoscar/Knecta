import { Injectable, Logger } from '@nestjs/common';
import { decrypt, getEncryptionKey } from '../common/utils/encryption.util';
import { errorKind } from '../common/utils/error-kind';
import { PrismaService } from '../prisma/prisma.service';
import { namesOfCalls } from './registered-model-facts';

export interface ModelNames {
  /** The display name of the model. */
  displayName: string;
  /** The name of its provider. */
  providerName: string;
}

/** Looks up a provider type and a recorded model name; null when no registered model has them, or several do. */
export type NamesOf = (provider: string, model: string) => ModelNames | null;

/**
 * The registered models behind recorded calls (#1395). A usage row holds the
 * provider type and the model name of its call only, so the name people gave
 * is looked up when the figures are read: rows stay as they are, and a figure
 * two models could have made keeps its recorded name. Models and providers
 * that are off count too.
 */
@Injectable()
export class ModelNamesService {
  private readonly logger = new Logger(ModelNamesService.name);

  constructor(private readonly prisma: PrismaService) {}

  async read(): Promise<NamesOf> {
    const providers = await this.prisma.llmProvider.findMany({
      select: { type: true, name: true, encryptedConfig: true, models: { select: { id: true, model: true, name: true, steps: true } } },
    });
    const byCall = new Map<string, Map<string, ModelNames>>();
    for (const { type, name: providerName, encryptedConfig, models } of providers) {
      // Only an Azure OpenAI deployment is recorded by another name, which its config holds
      const config = type === 'azure_openai' ? this.configOf(encryptedConfig) : {};
      for (const { name, row } of namesOfCalls(type, config, models)) {
        const key = keyOf(type, name);
        if (!byCall.has(key)) byCall.set(key, new Map());
        byCall.get(key)!.set(row.id, { displayName: row.name, providerName });
      }
    }
    return (provider, model) => {
      const found = [...(byCall.get(keyOf(provider, model))?.values() ?? [])];
      return found.length === 1 ? found[0] : null;
    };
  }

  private configOf(encrypted: string): Record<string, unknown> {
    try {
      return JSON.parse(decrypt(encrypted, getEncryptionKey()));
    } catch (error) {
      this.logger.warn(`The configuration of an LLM provider could not be read (${errorKind(error)})`);
      return {};
    }
  }
}

const keyOf = (provider: string, model: string) => JSON.stringify([provider, model]);
