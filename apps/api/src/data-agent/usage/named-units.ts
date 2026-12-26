import { AGGREGATE_FUNCTIONS } from '../../semantic-models/agent/metrics/metric-expression';
import { STANDARD_RULES, tokenizeSqlSpans } from '../../connections/drivers/read-only-sql';

/**
 * Not every literal is a value (#1079). `date_part('month', d)` and
 * `date_part('dow', d)` are different calculations, and so are
 * `SUM(CASE WHEN status = 'shipped' …)` and the same of `'returned'`.
 * `normalizeSql` leaves every literal out, so those of an aggregate, an
 * interval, a unit, a format, a JSON key and a step between rows
 * (`LAG(x, 12)`) are written as a word first. Pure, for the fingerprint only.
 */
const RULES = { ...STANDARD_RULES, dollarQuotes: true, backtickIdentifiers: true };
/** Letter case says nothing in a unit, and does in a format (`MM` and `mm`). */
const WITH_UNIT = /^(date_?trunc|date_?part|extract|date_?diff|date_?add|date_?sub|timestamp_?(diff|add|trunc)|last_day)$/i;
const WITH_FORMAT = /^(to_char|date_format|format|format_date|strftime|trunc)$/i;
/** How many rows back, or how many parts. */
const WITH_STEP = /^(lag|lead|ntile|nth_value)$/;

export function withNamedUnits(sql: string): string {
  let tokens;
  try {
    tokens = tokenizeSqlSpans(sql, RULES);
  } catch {
    return sql;
  }
  /** The function of each open parenthesis ('' for none), and whether it is in an aggregate. */
  const calls: Call[] = [];
  let out = '';
  let at = 0;
  tokens.forEach((token, i) => {
    const call = calls[calls.length - 1];
    if (token.type === 'open_paren') {
      const name = tokens[i - 1]?.type === 'word' ? tokens[i - 1].value.toLowerCase() : '';
      calls.push({ name, aggregates: call?.aggregates || AGGREGATE_FUNCTIONS.has(name) || name === 'filter' });
    }
    if (token.type === 'close_paren') calls.pop();
    if (token.type !== 'string' && token.type !== 'number') return;
    const kept = keptText(token.type, sql.slice(token.start, token.end), call ?? NO_CALL, sql.slice(0, token.start).trimEnd());
    if (kept === null) return;
    out += `${sql.slice(at, token.start)} unit_${Buffer.from(kept).toString('hex')} `;
    at = token.end;
  });
  return out + sql.slice(at);
}

interface Call {
  name: string;
  aggregates: boolean;
}
const NO_CALL: Call = { name: '', aggregates: false };

/** The text of a literal that is a part of the calculation; null for a value. */
function keptText(type: string, text: string, call: Call, before: string): string | null {
  if (call.aggregates || WITH_STEP.test(call.name) || /\binterval$/i.test(before)) return text;
  // What starts with a digit is a date
  if (type !== 'string' || !/^'[^\d]/.test(text)) return null;
  if (WITH_UNIT.test(call.name)) return text.toLowerCase();
  return WITH_FORMAT.test(call.name) || /->>?$/.test(before) ? text : null;
}
