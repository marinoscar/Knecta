/**
 * Benchmark arms on a registered model (#1395, docs/specs/BENCHMARKS.md §8.1):
 * the models are read once, at the start, and kept in the settings snapshot
 * (`settingsSnapshot.models`, by model id). The trials run on that copy.
 */
import { BadRequestException } from '@nestjs/common';
import type { LlmService } from '../llm/llm.service';
import { pinnedModelSchema, type PinnedModel } from '../llm/pinned-model';
import type { PriceOverride } from '../llm/pricing';
import { statedPrices, withBenchmarkPrices } from '../llm/registered-model-facts';

/** The models the arms name, by id. 400 for one that is gone, or whose provider is off; a model that is off is fine. */
export async function readArmModels(
  llm: Pick<LlmService, 'readModelToPin'>,
  arms: ReadonlyArray<{ modelId?: string }>,
): Promise<Record<string, PinnedModel>> {
  const ids = [...new Set(arms.flatMap(({ modelId }) => modelId ?? []))];
  const read = await Promise.all(ids.map(async (id) => [id, await llm.readModelToPin(id)] as const));
  return Object.fromEntries(
    read.map(([id, model]) => {
      if (!model) throw new BadRequestException({ code: 'MODEL_NOT_FOUND', message: `Model ${id} not found`, details: { modelId: id } });
      if (model === 'provider_off') {
        throw new BadRequestException({
          code: 'PROVIDER_NOT_CONFIGURED',
          message: `The LLM provider of model ${id} is switched off, or its configuration cannot be read`,
          details: { modelId: id },
        });
      }
      return [id, model];
    }),
  );
}

/** The model an arm started with; null when the snapshot does not hold it, and then the arm must not run. */
export function snapshotModel(snapshot: unknown, modelId: string): PinnedModel | null {
  const parsed = pinnedModelSchema.safeParse((snapshot as { models?: Record<string, unknown> } | null | undefined)?.models?.[modelId]);
  return parsed.success ? parsed.data : null;
}

/** `benchmarks.prices` first, then what is stated about the models of this model's own provider. */
export const pricesOfModel = (overrides: readonly PriceOverride[], { facts }: PinnedModel): PriceOverride[] =>
  withBenchmarkPrices(overrides, statedPrices(facts));
