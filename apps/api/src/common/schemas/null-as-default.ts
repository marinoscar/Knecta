import type { z, ZodTypeAny } from 'zod';

/**
 * A field of a structured model answer that may be missing or null, and then
 * reads as `fallback()` (#946).
 *
 * Use it instead of `.optional()` or `.default()` in a schema given to
 * `withStructuredOutput`. OpenAI wants every field present, so "nothing" is
 * null there: its client refuses a nested `.optional()` without `.nullable()`
 * before it sends the request, and `.default()` alone does not accept null.
 * A schema with such a field is built anew for each use (see `pairSchema` in
 * `cross-source/selection.ts`). The parsed type is the same as with `.default()`.
 */
export function nullAsDefault<T extends ZodTypeAny, D>(schema: T, fallback: () => D) {
  return schema.nullish().transform((value): NonNullable<z.output<T>> | D => value ?? fallback());
}
