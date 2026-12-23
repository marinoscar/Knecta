/**
 * The portable form of a metric expression (#563).
 *
 * `AGG(x) FILTER (WHERE c)` is standard SQL that Snowflake, SQL Server and
 * MySQL do not run. `AGG(CASE WHEN c THEN x END)` gives the same result on
 * every warehouse, because an aggregate skips NULL. The rewrite is done in
 * code, on spans of the text: everything outside the aggregate and its filter
 * stays as it was written. Pure: imports only the expression parser, so the
 * ontology and Data Agent code can use it too.
 */
import { AGGREGATE_FUNCTIONS, FilteredCall, parseMetricWithFilters } from './metric-expression';

/** The new text from the first argument to the end of the call, or null when no exact form exists. */
function rewriteCall(text: string, c: FilteredCall): string | null {
  if (c.args !== 1 || !AGGREGATE_FUNCTIONS.has(c.name)) return null;
  const arg = text.slice(c.argStart, c.argEnd);
  const condition = text.slice(c.conditionStart, c.conditionEnd);
  // count_if counts true rows: a row counts when both conditions are true
  if (c.name === 'count_if') return `(${arg}) AND (${condition}))`;
  return `CASE WHEN ${condition} THEN ${c.star ? '1' : arg} END)`;
}

/**
 * Rewrite every `AGG(x) FILTER (WHERE c)` to `AGG(CASE WHEN c THEN x END)`
 * (`COUNT(*)` counts 1; DISTINCT stays). The text comes back unchanged when it
 * has no filter, does not parse, or holds a filter with no exact form (several
 * arguments, a function that is not a known aggregate).
 */
export function portableMetricExpression(text: string): string {
  if (typeof text !== 'string' || !/\bfilter\b/i.test(text)) return text;
  try {
    const { filtered } = parseMetricWithFilters(text);
    let out = '';
    let at = 0;
    // Aggregates never nest, so the calls stand one after another in the text
    for (const call of filtered) {
      const rewritten = rewriteCall(text, call);
      if (rewritten === null) return text;
      out += text.slice(at, call.argStart) + rewritten;
      at = call.end;
    }
    out += text.slice(at);
    return parseMetricWithFilters(out).filtered.length === 0 ? out : text;
  } catch {
    return text;
  }
}
