/**
 * Placeholder text in a model's structured output (#952).
 *
 * A model sometimes fills a nullable text field with a stand-in for "no
 * value" ("null", "None", ",", "/") in place of a JSON null. Pure and not
 * tied to one field: use it where the model's output is read, so every later
 * reader gets a clean value.
 */

/**
 * The words that stand for "no value". "na" counts, in any case like the
 * others: it is no period and no column anyone would group by, while a model
 * does write it for "not applicable". A longer text that holds one of these
 * words ("none of 2024") is a value.
 */
const PLACEHOLDER_WORDS = new Set(['null', 'none', 'n/a', 'na', 'undefined', 'nil']);

/**
 * Null for text that says nothing: blank, without a letter or a digit, or only
 * a placeholder word, also inside quotes, brackets or other punctuation
 * ("'null'", "<none>", "N/A."). Any other text is returned as written. A value
 * that is not text, which stored metadata can hold, is null too.
 */
export function placeholderToNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const core = value.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[^\p{L}\p{N}]+$/u, '');
  return core === '' || PLACEHOLDER_WORDS.has(core.toLowerCase()) ? null : value;
}
