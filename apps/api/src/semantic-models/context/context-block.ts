/**
 * SMC.7 (#642): the generation context in a prompt. Every AI step puts the
 * same block, with the whole context, first: a provider that caches prompt
 * prefixes then reads it from its cache on the next call of the step.
 */
export const CONTEXT_HEADING = '## Instructions and Business Context from the user';

/** The part of a prompt that is the same for every call with this context; empty without one. */
function contextPrefix(context: string | null | undefined): string {
  return context ? `${CONTEXT_HEADING}\n${context}\n\n` : '';
}

/**
 * The leading block of a prompt: the context, then a heading that ends it.
 * Empty without a context, so such a prompt is what it was before.
 */
export function contextBlock(context: string | null | undefined): string {
  return context ? `${contextPrefix(context)}## Task\n` : '';
}

/** A prompt split after its context, or null when it does not start with that context. */
export function splitAfterContext(prompt: string, context: string | null | undefined): { prefix: string; rest: string } | null {
  const prefix = contextPrefix(context);
  return prefix && prompt.startsWith(prefix) ? { prefix, rest: prompt.slice(prefix.length) } : null;
}

/** Characters of a prompt without its leading context block. */
export function lengthWithoutContext(prompt: string, context: string | null | undefined): number {
  const block = contextBlock(context);
  return block && prompt.startsWith(block) ? prompt.length - block.length : prompt.length;
}
