/**
 * SMS.1 (#460): the generation context of a semantic model. A user-written
 * text that every AI run on the model reads, in the same prompt block as the
 * run instructions. Never logged or audited: only its length is.
 */

/** Most characters a generation context may hold (checked in the API; the column is TEXT). */
export const GENERATION_CONTEXT_MAX_LENGTH = 8000;

/** How a regeneration run gets its context. */
export const CONTEXT_MODES = ['model', 'override'] as const;
export type ContextMode = (typeof CONTEXT_MODES)[number];

/** The stored form of a context: trimmed, and null when nothing is left. */
export function normalizeGenerationContext(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * The instructions a run reads: the context first, then the one-off
 * instructions, separated by a blank line. Without a context the one-off
 * instructions are returned unchanged, so the prompts are byte-identical to
 * a run without the feature; without either, undefined.
 */
export function effectiveRunInstructions(context: string | null | undefined, instructions: string | null | undefined): string | undefined {
  const ctx = normalizeGenerationContext(context);
  if (!ctx) return instructions ?? undefined;
  const extra = typeof instructions === 'string' ? instructions.trim() : '';
  return extra.length > 0 ? `${ctx}\n\n${extra}` : ctx;
}
