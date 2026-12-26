import { STANDARD_RULES, tokenizeSqlSpans } from '../../connections/drivers/read-only-sql';

/**
 * A unit of time or a date format in quotes is no value: `date_part('month', d)`
 * and `date_part('dow', d)` are different calculations (#1079). `normalizeSql`
 * leaves out every quoted text, so these are written as a word first. Pure,
 * for the fingerprint only.
 */
const RULES = { ...STANDARD_RULES, dollarQuotes: true, backtickIdentifiers: true };
/** Letter case says nothing in a unit, and does in a format (`MM` and `mm`). */
const WITH_UNIT = /^(date_?trunc|date_?part|extract|date_?diff|date_?add|date_?sub|timestamp_?(diff|add|trunc)|last_day)$/i;
const WITH_FORMAT = /^(to_char|date_format|format|format_date|strftime|trunc)$/i;

export function withNamedUnits(sql: string): string {
  let tokens;
  try {
    tokens = tokenizeSqlSpans(sql, RULES);
  } catch {
    return sql;
  }
  /** The function of each open parenthesis; empty for one of no function. */
  const calls: string[] = [];
  let out = '';
  let at = 0;
  tokens.forEach((token, i) => {
    if (token.type === 'open_paren') calls.push(tokens[i - 1]?.type === 'word' ? tokens[i - 1].value : '');
    if (token.type === 'close_paren') calls.pop();
    const call = calls[calls.length - 1] ?? '';
    // What starts with a digit is a date
    if (token.type !== 'string' || !/^'[^\d]/.test(sql.slice(token.start, token.end)) || !(WITH_UNIT.test(call) || WITH_FORMAT.test(call))) return;
    const text = sql.slice(token.start, token.end);
    out += `${sql.slice(at, token.start)} unit_${Buffer.from(WITH_UNIT.test(call) ? text.toLowerCase() : text).toString('hex')} `;
    at = token.end;
  });
  return out + sql.slice(at);
}
