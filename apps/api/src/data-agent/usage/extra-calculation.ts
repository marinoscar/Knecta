import { STANDARD_RULES, tokenizeSql, type SqlToken } from '../../connections/drivers/read-only-sql';
import { canonicalMetricSql } from '../agent/evidence/metric-equivalence';

/**
 * Whether a statement calculates more than its metrics (QU.2, #1053): the
 * formulas of the metrics applied as defined are taken out of the select
 * lists, and what is left may only name columns and shape a result. Pure; the
 * formulas and the SQL are compared here and never returned. Literals count:
 * a formula with another status in its CASE is another calculation.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "Gap codes", `extra_calculation`.
 */

const RULES = { ...STANDARD_RULES, dollarQuotes: true, backtickIdentifiers: true };

/** Stands for a metric formula; no SQL text reads as it. */
const METRIC = '\u0000metric';

/** What may be before a parenthesis without a calculation. Any other function is one: an aggregate of an engine is not always known by name. */
const NO_CALCULATION = new Set(
  (
    'select distinct all as from where on and or not in is by over union ' +
    'round cast try_cast safe_cast convert coalesce ifnull nvl nullif ' +
    'date_trunc datetrunc date to_date to_char extract date_part datepart year quarter month week day hour ' +
    'lower upper trim concat ' +
    'decimal numeric number varchar nvarchar char timestamp float'
  ).split(' '),
);

/** True also when the statement cannot be read: a calculation is never hidden. */
export function hasExtraCalculation(sql: string, formulas: string[]): boolean {
  try {
    let tokens = words(sql);
    // The longest first: `SUM(a) / SUM(b)` before the `SUM(a)` it holds
    for (const formula of formulas.map(words).sort((a, b) => b.length - a.length)) tokens = replaceAll(tokens, formula);
    return selectLists(tokens).some(calculates);
  } catch {
    return true;
  }
}

/** The tokens in one spelling, table qualifiers dropped as `metricUsage` drops them. */
function words(sql: string): string[] {
  const tokens = tokenizeSql(canonicalMetricSql(sql), RULES).filter((t) => t.type !== 'comment' && t.value !== '[' && t.value !== ']');
  const isName = (t: SqlToken | undefined) => t?.type === 'word' || t?.type === 'quoted_identifier';
  return tokens
    .filter((t, i) => t.type !== 'dot' && !(isName(t) && tokens[i + 1]?.type === 'dot'))
    .map((t) => (t.type === 'quoted_identifier' ? t.value.slice(1, -1).toLowerCase() : t.type === 'word' ? t.value.toLowerCase() : t.value));
}

function replaceAll(tokens: string[], formula: string[]): string[] {
  if (formula.length === 0) return tokens;
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const found = formula.every((word, j) => tokens[i + j] === word);
    out.push(found ? METRIC : tokens[i]);
    if (found) i += formula.length - 1;
  }
  return out;
}

/** The words between each SELECT and its FROM. */
function selectLists(tokens: string[]): string[][] {
  return tokens.flatMap((word, start) => {
    if (word !== 'select') return [];
    let depth = 0;
    let end = start + 1;
    for (; end < tokens.length; end++) {
      if (depth === 0 && (tokens[end] === 'from' || tokens[end] === ')')) break;
      if (tokens[end] === '(') depth++;
      else if (tokens[end] === ')') depth--;
    }
    return [tokens.slice(start + 1, end)];
  });
}

function calculates(selected: string[]): boolean {
  // Rows made distinct before they are aggregated give another total
  if (selected[0] === 'distinct' && !selected.includes(METRIC)) return true;
  return selected.some((word, i) => {
    const before = selected[i - 1];
    if (word === '(') return /^[^\W\d]/.test(before ?? '') && !NO_CALCULATION.has(before);
    // `*` after nothing, a comma or a parenthesis is every column
    if (word === '*') return i > 0 && !['(', ',', 'distinct', 'all'].includes(before);
    return word === 'over' || word === 'case' || word === '/' || word === '%' || word === '+' || word === '-';
  });
}
