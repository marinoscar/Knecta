import type { LlmService } from '../llm/llm.service';
import type { PriceOverride } from '../llm/pricing';
import { statedPrices } from '../llm/registered-model-facts';

/**
 * The prices an administrator stated for the registered models of the
 * providers of the arms (#1389). An arm runs on the provider its type stands
 * for, so that one's models count, and nothing else of them is read.
 */
export async function statedPricesOf(llm: Pick<LlmService, 'modelFacts'>, arms: ReadonlyArray<{ provider: string }>): Promise<PriceOverride[]> {
  const providers = [...new Set(arms.map((arm) => arm.provider))];
  return statedPrices((await Promise.all(providers.map((provider) => llm.modelFacts(provider)))).flat());
}
