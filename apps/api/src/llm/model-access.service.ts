import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { PersonActor } from '../access/access-actor';
import { AccessService } from '../access/access.service';
import { PrismaService } from '../prisma/prisma.service';
import { MODEL_ORDER } from './provider-models';
import { isProviderId } from './provider-ref';
import { supportsWebSearch } from './web-search-support';

/** A model as a person sees it who may choose it: never its name at the provider, a step, a price or a test. */
export interface UsableModel {
  id: string;
  name: string;
  description: string | null;
  provider: { id: string; name: string };
  isDefault: boolean;
  /** Its provider can search the web. */
  webSearch: boolean;
}

/**
 * Which registered models a person may use (#1392): the default one, those a
 * grant reaches them with, and all of them for the role `admin`; always only
 * models that are on, of providers that are on. `AccessService` decides the
 * first part.
 *
 * Both answers come from the database at every call and are never kept, so
 * that a change made on another server counts at once. Work that holds only a
 * user id reads the roles of now and passes `{ id, roles }`. A model of the
 * environment or of a benchmark arm has no row and is not asked for here.
 */
@Injectable()
export class ModelAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
  ) {}

  /** The models the person may use, in the order of the providers and their models. Empty when none is registered. */
  async usableModels(person: PersonActor): Promise<UsableModel[]> {
    const models = await this.prisma.llmModel.findMany({
      where: this.usableBy(person),
      orderBy: [{ provider: { createdAt: 'asc' } }, { providerId: 'asc' }, ...MODEL_ORDER],
      select: { id: true, name: true, description: true, isDefault: true, provider: { select: { id: true, name: true, type: true } } },
    });
    return models.map(({ id, name, description, provider, isDefault }) => ({
      id,
      name,
      description,
      provider: { id: provider.id, name: provider.name },
      isDefault,
      webSearch: supportsWebSearch(provider.type),
    }));
  }

  /** Whether the person may use this model now. False also for an unknown or malformed id: the caller cannot tell why. */
  async mayUseModel(person: PersonActor, modelId: string): Promise<boolean> {
    if (!isProviderId(modelId)) return false;
    return (await this.prisma.llmModel.count({ where: { AND: [{ id: modelId }, this.usableBy(person)] } })) > 0;
  }

  private usableBy(person: PersonActor): Prisma.LlmModelWhereInput {
    return { AND: [{ enabled: true, provider: { enabled: true } }, this.access.where(person, 'ai_model')] };
  }
}
