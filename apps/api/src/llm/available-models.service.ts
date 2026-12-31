import { Injectable } from '@nestjs/common';
import type { PersonActor } from '../access/access-actor';
import { LlmService } from './llm.service';
import { ModelAccessService, type UsableModel } from './model-access.service';
import { ModelChoiceService } from './model-choice.service';
import { supportsWebSearch } from './web-search-support';

export interface AvailableModels {
  models: UsableModel[];
  /** A question of this person finds something to answer with, also when `models` is empty. */
  available: boolean;
}

/**
 * What a person may choose from, and whether anything answers them. No rule of
 * its own: without a model it asks what a question would run on
 * (`ModelChoiceService`), and whether that can run (`LlmService`). Read by
 * `GET /api/llm/models` and by home, which so say the same.
 */
@Injectable()
export class AvailableModelsService {
  constructor(
    private readonly access: ModelAccessService,
    private readonly choice: ModelChoiceService,
    private readonly llm: LlmService,
  ) {}

  async of(person: PersonActor): Promise<AvailableModels> {
    const models = await this.access.usableModels(person);
    return { models, available: models.length > 0 || (await this.fallsBack(person)) };
  }

  /** `of`, and whether what a question runs on without a choice from the list can search the web. */
  async withWebSearch(person: PersonActor): Promise<AvailableModels & { defaultWebSearch: boolean }> {
    const found = await this.of(person);
    const { model, ref } = await this.choice.decide(person);
    const defaultWebSearch = model
      ? found.models.some(({ id, webSearch }) => id === model.id && webSearch)
      : (await this.llm.canAnswer(ref ?? undefined)) && supportsWebSearch(await this.llm.resolveProviderType(ref ?? undefined));
    return { ...found, defaultWebSearch };
  }

  private async fallsBack(person: PersonActor): Promise<boolean> {
    const { model, ref } = await this.choice.decide(person);
    return model !== null || this.llm.canAnswer(ref ?? undefined);
  }
}
