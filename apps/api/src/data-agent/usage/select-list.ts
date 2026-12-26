/**
 * The items a select list may hold without calculating anything (#1079): a
 * metric, a column or a literal, in functions that only shape a value, with a
 * cast and an alias. Everything else is a calculation: an operator, a
 * comparison, a window, a CASE, a subquery, a function not on the list. Pure;
 * it reads the words of `extra-calculation.ts`.
 *
 * Spec: docs/specs/QUESTION-USAGE.md, "Gap codes", `extra_calculation`.
 */

/** Functions that shape a value, and the types that are written as one (`CONVERT(varchar(7), d)`). */
const SHAPING = new Set(
  (
    'round cast try_cast safe_cast convert coalesce ifnull nvl nullif ' +
    'date_trunc datetrunc date to_date to_char date_format format strftime extract date_part datepart year quarter month week day hour ' +
    'lower upper trim concat ' +
    'decimal numeric number varchar nvarchar char timestamp float'
  ).split(' '),
);
const CASTS = new Set(['cast', 'try_cast', 'safe_cast']);
/** A cast to one of these compares with zero. */
const BOOLEAN = new Set(['bool', 'boolean', 'bit']);

/** Words that are no column and no alias. */
const RESERVED = new Set(
  (
    'not case when then else end interval exists select distinct all any some in is between like ilike rlike regexp similar escape ' +
    'and or xor div mod over filter within respect ignore isnull notnull from where union except intersect row array binary prior as collate at using'
  ).split(' '),
);
const PUNCTUATION = /^['"\d(),*:;.+\-/%|<>=!&^~@#?[\]{}\\$]/;
const isName = (word: string | undefined): word is string => word !== undefined && word !== '' && !PUNCTUATION.test(word) && !RESERVED.has(word);

/** Whether a select list only names metrics (the word `metric`) and columns. */
export function onlyShapes(selected: string[], metric: string): boolean {
  let at = 0;
  const next = (...words: string[]): boolean => {
    if (!words.every((word, i) => selected[at + i] === word)) return false;
    at += words.length;
    return true;
  };
  const taken = (accepts: boolean): boolean => accepts && ++at > 0;
  const isNumber = () => /^\d/.test(selected[at] ?? '');

  const item = (): boolean => {
    if (!expression()) return false;
    if (next('as')) return taken(at < selected.length && !/^[(),]$/.test(selected[at]));
    if (isName(selected[at])) at++;
    return true;
  };

  const expression = (): boolean => {
    if (!primary()) return false;
    for (;;) {
      if (next('collate')) {
        if (!taken(at < selected.length)) return false;
      } else if (next(':', ':')) {
        if (!type()) return false;
      } else return true;
    }
  };

  const primary = (): boolean => {
    if (next(metric) || next('*')) return true;
    if (next('(')) return expression() && next(')');
    if (/^'/.test(selected[at] ?? '') || isNumber()) return taken(true);
    if (next('-')) return taken(isNumber());
    const name = selected[at];
    if (!isName(name)) return false;
    at++;
    return next('(') ? SHAPING.has(name) && argumentsOf(name) : true;
  };

  const argumentsOf = (name: string): boolean => {
    if (next(')')) return true;
    if (name === 'convert' && BOOLEAN.has(selected[at])) return false;
    if (name === 'extract' && isName(selected[at]) && selected[at + 1] === 'from') at += 2;
    do {
      if (!expression()) return false;
    } while (next(','));
    if (CASTS.has(name) && !(next('as') && type())) return false;
    return next(')');
  };

  const type = (): boolean => {
    const name = selected[at];
    if (!isName(name) || BOOLEAN.has(name)) return false;
    at++;
    if (!next('precision')) next('varying');
    if (next('(')) {
      do {
        if (!taken(isNumber() || selected[at] === 'max')) return false;
      } while (next(','));
      if (!next(')')) return false;
    }
    if (!next('with', 'time', 'zone')) next('without', 'time', 'zone');
    return true;
  };

  if (next('top')) {
    if (next('(') ? !(taken(isNumber()) && next(')')) : !taken(isNumber())) return false;
    next('percent');
    next('with', 'ties');
  }
  if (next('distinct')) {
    // Rows made distinct before they are aggregated give another total
    if (!selected.includes(metric)) return false;
  } else next('all');
  do {
    if (!item()) return false;
  } while (next(','));
  return at === selected.length;
}
