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
  /**
   * Counted, never refused (#991): reads and edits that embed a text on the
   * side. A person at their cap still opens and saves their business concepts.
   */
  countOnly?: boolean;
}

const usageContext = new AsyncLocalStorage<AiUsageContext>();

/** Throws `TokenBudgetExceededException` when the person has reached their daily cap. */
export type AiBudgetGate = (userId: string) => Promise<void>;
let budgetGate: AiBudgetGate | null = null;

/** Set by `TokenBudgetService` when the application starts: the functions here have no dependency injection. */
export function setAiBudgetGate(gate: AiBudgetGate | null): void {
  budgetGate = gate;
}

/** Removes `gate` unless another application of this process has set its own since. */
export function clearAiBudgetGate(gate: AiBudgetGate): void {
  if (budgetGate === gate) budgetGate = null;
}

/**
 * Throws `TokenBudgetExceededException` (429 `TOKEN_BUDGET_EXCEEDED`) when the
 * person of `ctx` has reached their daily cap (#991). Call it before anything is
 * created, in what starts a background job, an answer or a chat. Calls that do
 * not count, such as those of a benchmark, are never refused.
 */
export async function assertAiBudget(ctx: AiUsageContext | undefined): Promise<void> {
  if (budgetGate && ctx?.userId && canBeRefused(ctx)) await budgetGate(ctx.userId);
}

const canBeRefused = (ctx: AiUsageContext) => !ctx.countOnly && countsTowardCap(ctx);

/** Before each model call: refuses it only in the work of a background job (`checkEachCall`). */
export async function assertAiBudgetForCall(): Promise<void> {
  const ctx = currentAiUsage();
  if (ctx?.checkEachCall) await assertAiBudget(ctx);
}

/**
 * Runs `fn` with `ctx`, whatever the current context is. For the top of a
 * piece of work: the work function of a background job, or a service method
 * reached straight from a controller. Work inside a request is refused here at
 * the daily cap of its person, and always finishes once it has started; the
 * work of a background job is checked before each of its calls instead.
 */
export async function startAiUsage<T>(ctx: AiUsageContext, fn: () => Promise<T>): Promise<T> {
  if (budgetGate && !ctx.checkEachCall && canBeRefused(ctx)) await assertAiBudget(ctx);
  return usageContext.run(ctx, fn);
}

/** Runs `fn` with `ctx` only when no context is set. For code several features share: the outer feature wins. Never refuses. */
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
