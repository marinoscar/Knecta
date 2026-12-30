/**
 * SMS.1 (#460), SMC.7 (#642): the generation context of a semantic model. A
 * user-written text that every AI run on the model reads, first in the
 * prompt, together with the run instructions. It has no length limit. Of a
 * large one each call reads what it needs (`context-selection.ts`); a section
 * that no call reads is counted, never dropped silently. Never logged or audited: only its length is.
 */

/** How a regeneration run gets its context. */
export const CONTEXT_MODES = ['model', 'override'] as const;
export type ContextMode = (typeof CONTEXT_MODES)[number];

/** The context as it was written, or null when it holds nothing but white space. */
export function normalizeGenerationContext(text: string | null | undefined): string | null {
  return typeof text === 'string' && text.trim().length > 0 ? text : null;
}

/**
 * The instructions a run reads: the context first, then the one-off
 * instructions, separated by a blank line. Without a context the one-off
 * instructions are returned unchanged; without either, undefined.
 */
export function effectiveRunInstructions(context: string | null | undefined, instructions: string | null | undefined): string | undefined {
  const ctx = normalizeGenerationContext(context);
  if (!ctx) return instructions ?? undefined;
  const extra = typeof instructions === 'string' ? instructions.trim() : '';
  return extra.length > 0 ? `${ctx}\n\n${extra}` : ctx;
}

/** Where the context of a suggestion or draft request came from. */
export type RequestContextSource = 'model' | 'override' | 'none';

/** The context one AI request reads: the override when one is given (empty means none), else the saved context. */
export function resolveRequestContext(
  saved: string | null | undefined,
  override: string | null | undefined,
): { context: string | null; contextUsed: RequestContextSource } {
  if (typeof override === 'string') {
    const ctx = normalizeGenerationContext(override);
    return { context: ctx, contextUsed: ctx ? 'override' : 'none' };
  }
  const ctx = normalizeGenerationContext(saved);
  return { context: ctx, contextUsed: ctx ? 'model' : 'none' };
}
