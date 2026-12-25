import { AsyncLocalStorage } from 'async_hooks';
import { featureCountsTowardCap, type AiFeature } from './ai-usage-features';

/** Who makes the model calls of the current async context, and for what (#989). */
export interface AiUsageContext {
  userId: string | null;
  feature: AiFeature;
  /** The kind of thing the call works on (`data_chat_message`, `semantic_model_run`, ...). */
  sourceType?: string;
  sourceId?: string;
  /** Left out: true when `userId` is set and the feature is not `benchmarks`. */
  countsTowardCap?: boolean;
  /** Set in the work of a background job, whose cap is checked before each call (#991). */
  checkEachCall?: boolean;
}

const usageContext = new AsyncLocalStorage<AiUsageContext>();

/**
 * Runs `fn` with `ctx`, whatever the current context is. For the top of a
 * piece of work: the work function of a background job, or a service method
 * reached straight from a controller.
 */
export async function startAiUsage<T>(ctx: AiUsageContext, fn: () => Promise<T>): Promise<T> {
  return usageContext.run(ctx, fn);
}

/** Runs `fn` with `ctx` only when no context is set. For code several features share: the outer feature wins. */
export async function withAiUsageDefault<T>(ctx: AiUsageContext, fn: () => Promise<T>): Promise<T> {
  return usageContext.getStore() ? fn() : usageContext.run(ctx, fn);
}

export function currentAiUsage(): AiUsageContext | undefined {
  return usageContext.getStore();
}

/** Whether the calls of `ctx` count toward the daily cap of its person. A benchmark never does. */
export function countsTowardCap(ctx: AiUsageContext | undefined): boolean {
  return ctx !== undefined && ctx.userId !== null && featureCountsTowardCap(ctx.feature) && ctx.countsTowardCap !== false;
}
