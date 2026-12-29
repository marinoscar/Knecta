import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { environmentFacts } from './environment-providers';
import { LlmProviderService } from './llm-provider.service';
import { createProviderModel, lockProviders, settleDefault } from './provider-models';

type UpgradeOutcome = 'created' | 'unreadable' | 'done_elsewhere';

/**
 * Gives each provider from before `llm_models` its model (#1387), once: the
 * migration marked those providers (`models_upgrade_pending`), and SQL cannot
 * read their encrypted configuration. Runs at application bootstrap, before
 * requests are served. The marker goes in the transaction that makes the
 * model, so a second run or a second process makes none.
 *
 * Never fails the start. A provider whose configuration cannot be read stays
 * marked and is tried again at the next start or when it is saved.
 */
@Injectable()
export class ModelUpgradeService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ModelUpgradeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly providers: LlmProviderService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.run();
  }

  /** Returns how many models were made. */
  async run(): Promise<number> {
    let created = 0;
    try {
      const pending = await this.prisma.llmProvider.findMany({
        where: { modelsUpgradePending: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      for (const { id } of pending) if ((await this.tryUpgrade(id)) === 'created') created++;
      if (created > 0) {
        this.providers.invalidateCache();
        this.logger.log(`Made the model of ${created} LLM provider(s)`);
      }
    } catch (error) {
      this.logger.warn(`The models of the LLM providers could not be made (${nameOf(error)}); tried again at the next start`);
    }
    return created;
  }

  private async tryUpgrade(id: string): Promise<UpgradeOutcome | 'failed'> {
    try {
      const outcome = await this.upgrade(id);
      if (outcome === 'unreadable') {
        this.logger.warn(`LLM provider ${id} has no model yet: its configuration cannot be read, or names no model. Save it again to fix it`);
      }
      return outcome;
    } catch (error) {
      this.logger.warn(`LLM provider ${id} has no model yet (${nameOf(error)}); tried again at the next start`);
      return 'failed';
    }
  }

  private upgrade(id: string): Promise<UpgradeOutcome> {
    return this.prisma.$transaction(async (tx) => {
      await lockProviders(tx);
      // Read again under the lock: another process may have been here
      const provider = await tx.llmProvider.findFirst({ where: { id, modelsUpgradePending: true } });
      if (!provider) return 'done_elsewhere';
      const config = this.providers.readConfig(provider.encryptedConfig);
      const plan = config && (await createProviderModel(tx, provider, config, null));
      if (!plan) return 'unreadable';
      await tx.llmProvider.update({ where: { id }, data: { modelsUpgradePending: false } });
      await settleDefault(tx, environmentFacts(this.config));
      return 'created';
    });
  }
}

const nameOf = (error: unknown): string => (error instanceof Error ? error.name : 'Error');
