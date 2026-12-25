/**
 * Date expressions of a query, evaluated against `today` in code (#855).
 * Pure; no I/O.
 *
 * Reads what the generated SQL writes for a period in the dialects of the
 * drivers: ISO literals, `CURRENT_DATE` and its spellings, `INTERVAL`,
 * `DATEADD`, `DATE_ADD`, `ADD_MONTHS`, `DATE_TRUNC`, `LAST_DAY`, casts and
 * parentheses. Anything else, or a form whose result depends on the engine,
 * gives null: it is never guessed.
 */
import { normalizeTimeValue } from '../../../ontologies/value-index/time-range';
import { closingParen, ProbeToken } from './filter-probe';

export type DateUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';

/** `timed`: the value can be later than midnight of its day (a timestamp, "now"). */
export interface DateValue {
  kind: 'date';
  day: string;
  timed: boolean;
}
interface IntervalValue {
  kind: 'interval';
  months: number;
  days: number;
}
export type DateExpressionValue = DateValue | IntervalValue | { kind: 'number'; n: number } | { kind: 'text'; text: string };

export interface DateContext {
  /** ISO day. */
  today: string;
  /** Connection type (`postgresql`, `snowflake`, `sqlserver`, ...). */
  databaseType: string;
}

// ─── Calendar ───

const DAY_MS = 86_400_000;
const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** The day, or null when the calendar does not have it. */
export function dayOf(year: number, month: number, day: number): string | null {
  if (![year, month, day].every(Number.isInteger) || year < 1 || year > 9999) return null;
  return normalizeTimeValue(`${pad(year, 4)}-${pad(month)}-${pad(day)}`);
}

const parts = (day: string): [number, number, number] => day.split('-').map(Number) as [number, number, number];

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(2000 + (year % 400), month, 0)).getUTCDate();
}

/** A month step keeps the day, or takes the last one of a shorter month. */
export function addMonths(day: string, n: number): string | null {
  const [y, m, d] = parts(day);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return dayOf(year, month, Math.min(d, daysInMonth(year, month)));
}

/** The first day of the unit that holds `day`; a week starts on Monday. */
export function startOf(unit: DateUnit, day: string): string {
  const [y, m] = parts(day);
  switch (unit) {
    case 'year':
      return `${pad(y, 4)}-01-01`;
    case 'quarter':
      return `${pad(y, 4)}-${pad(m - ((m - 1) % 3))}-01`;
    case 'month':
      return `${pad(y, 4)}-${pad(m)}-01`;
    case 'week':
      return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
    default:
      return day;
  }
}

/** The last day of the unit that holds `day`. */
export function endOf(unit: DateUnit, day: string): string {
  const start = startOf(unit, day);
  if (unit === 'day') return start;
  if (unit === 'week') return addDays(start, 6);
  const [y, m] = parts(start);
  const last = unit === 'year' ? 12 : unit === 'quarter' ? m + 2 : m;
  return `${pad(y, 4)}-${pad(last)}-${pad(daysInMonth(y, last))}`;
}

// ─── Words ───

const UNITS: Record<string, DateUnit> = {
  YEAR: 'year', YEARS: 'year', YYYY: 'year', YY: 'year', Y: 'year',
  QUARTER: 'quarter', QUARTERS: 'quarter', QTR: 'quarter', QQ: 'quarter', Q: 'quarter',
  MONTH: 'month', MONTHS: 'month', MON: 'month', MONS: 'month', MM: 'month',
  WEEK: 'week', WEEKS: 'week', WW: 'week', WK: 'week',
  DAY: 'day', DAYS: 'day', DD: 'day', D: 'day',
};
const TODAY_WORDS = new Set(['CURRENT_DATE', 'CURDATE', 'TODAY']);
const NOW_WORDS = new Set([
  'CURRENT_TIMESTAMP', 'NOW', 'GETDATE', 'GETUTCDATE', 'SYSDATE', 'SYSDATETIME', 'SYSUTCDATETIME', 'SYSTIMESTAMP', 'LOCALTIMESTAMP',
]);
/** These need no parentheses; the others are functions only with them. */
const BARE_WORDS = new Set(['CURRENT_DATE', 'CURRENT_TIMESTAMP', 'SYSDATE', 'SYSTIMESTAMP', 'LOCALTIMESTAMP']);
const DATE_TYPE = 'DATE';
const TIMESTAMP_TYPE = /^(TIMESTAMP(_?(TZ|LTZ|NTZ))?|DATETIME2?|SMALLDATETIME)$/;
const NUMBER_TYPE = /^(INT|INTEGER|BIGINT|SMALLINT|NUMERIC|DECIMAL)$/;

/** True for a word that stands for the current date or time at `i`. */
export function isNowAt(tokens: ProbeToken[], i: number): boolean {
  const t = tokens[i];
  if (!t || t.type !== 'word' || !(TODAY_WORDS.has(t.upper) || NOW_WORDS.has(t.upper))) return false;
  if (tokens[i - 1]?.text === '.') return false;
  return BARE_WORDS.has(t.upper) || tokens[i + 1]?.text === '(';
}

const stringOf = (t: ProbeToken): string => t.text.slice(1, -1).replace(/''/g, "'");

/** True for a string literal that holds an ISO date or timestamp. */
export function isDateLiteral(t: ProbeToken): boolean {
  return t.type === 'string' && normalizeTimeValue(stringOf(t)) !== null;
}

/** The unit written alone as `from`..`to`: `MONTH`, `'month'`. */
export function unitAt(tokens: ProbeToken[], from: number, to: number): DateUnit | null {
  const t = tokens[from];
  if (to - from !== 1 || !t) return null;
  const word = t.type === 'word' ? t.upper : t.type === 'string' ? stringOf(t).trim().toUpperCase() : '';
  return Object.hasOwn(UNITS, word) ? UNITS[word] : null;
}

/** The arguments of the call whose parenthesis opens at `open`, as token ranges. */
export function argumentsOf(tokens: ProbeToken[], open: number, close: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    if (tokens[i].text === '(') depth++;
    else if (tokens[i].text === ')') depth--;
    else if (tokens[i].text === ',' && depth === 0) {
      out.push([start, i]);
      start = i + 1;
    }
  }
  if (start < close) out.push([start, close]);
  return out;
}

// ─── Values ───

function dateFromText(text: string, timed: boolean): DateValue | null {
  const iso = normalizeTimeValue(text);
  if (!iso) return null;
  const midnight = iso.length === 10 || /^.{10}T00:00:00Z?$/.test(iso);
  return { kind: 'date', day: iso.slice(0, 10), timed: timed && !midnight };
}

function intervalOf(n: number, unit: DateUnit | null): IntervalValue | null {
  if (!unit || !Number.isInteger(n)) return null;
  const months = { year: 12, quarter: 3, month: 1, week: 0, day: 0 }[unit] * n;
  const days = { year: 0, quarter: 0, month: 0, week: 7, day: 1 }[unit] * n;
  return { kind: 'interval', months, days };
}

/** `12 months`, `1 year 2 months`, `-3 days`. */
function intervalFromText(text: string): IntervalValue | null {
  const total: IntervalValue = { kind: 'interval', months: 0, days: 0 };
  let rest = text.trim();
  if (!rest) return null;
  while (rest) {
    const m = /^([+-]?\d+)\s*([A-Za-z]+)[\s,]*/.exec(rest);
    const one = m ? intervalOf(Number(m[1]), Object.hasOwn(UNITS, m[2].toUpperCase()) ? UNITS[m[2].toUpperCase()] : null) : null;
    if (!m || !one) return null;
    total.months += one.months;
    total.days += one.days;
    rest = rest.slice(m[0].length);
  }
  return total;
}

function shift(date: DateValue, by: IntervalValue, sign: 1 | -1): DateValue | null {
  const moved = addMonths(date.day, sign * by.months);
  if (!moved) return null;
  const day = addDays(moved, sign * by.days);
  return /^\d{4}-/.test(day) ? { ...date, day } : null;
}

const asDate = (v: DateExpressionValue | null): DateValue | null =>
  v?.kind === 'date' ? v : v?.kind === 'text' ? dateFromText(v.text, true) : null;
const asNumber = (v: DateExpressionValue | null): number | null =>
  v?.kind === 'number' ? v.n : v?.kind === 'text' && /^[+-]?\d+$/.test(v.text.trim()) ? Number(v.text) : null;

function castTo(value: DateExpressionValue | null, type: string): DateExpressionValue | null {
  if (!value) return null;
  if (type === DATE_TYPE) {
    const d = asDate(value);
    return d ? { ...d, timed: false } : null;
  }
  if (TIMESTAMP_TYPE.test(type)) return asDate(value);
  if (type === 'INTERVAL') return value.kind === 'text' ? intervalFromText(value.text) : value.kind === 'interval' ? value : null;
  if (NUMBER_TYPE.test(type)) {
    const n = asNumber(value);
    return n === null ? null : { kind: 'number', n };
  }
  return null;
}

/** The value of tokens `from`..`to`, or null when code cannot tell it. */
export function evaluateDate(tokens: ProbeToken[], from: number, to: number, ctx: DateContext): DateExpressionValue | null {
  let at = from;
  const evaluate = (range: [number, number]) => evaluateDate(tokens, range[0], range[1], ctx);

  /** A function call on constants; `at` is moved past it by the caller. */
  const call = (name: string, open: number, close: number): DateExpressionValue | null => {
    if (name === 'CAST' || name === 'TRY_CAST') {
      // CAST(<expression> AS <one word>)
      if (tokens[close - 2]?.upper !== 'AS' || tokens[close - 1].type !== 'word') return null;
      return castTo(evaluate([open + 1, close - 2]), tokens[close - 1].upper);
    }
    if (name === 'EXTRACT') {
      if (tokens[open + 2]?.upper !== 'FROM') return null;
      const d = asDate(evaluate([open + 3, close]));
      return d && tokens[open + 1].upper === 'YEAR' ? { kind: 'number', n: parts(d.day)[0] } : null;
    }
    const args = argumentsOf(tokens, open, close);
    const date = (i: number) => (args[i] ? asDate(evaluate(args[i])) : null);
    const number = (i: number) => (args[i] ? asNumber(evaluate(args[i])) : null);
    const unit = (i: number) => (args[i] ? unitAt(tokens, args[i][0], args[i][1]) : null);
    const added = (d: DateValue | null, n: number | null, u: DateUnit | null): DateValue | null => {
      const by = n === null ? null : intervalOf(n, u);
      return d && by ? shift(d, by, 1) : null;
    };
    switch (name) {
      case 'DATE':
        return args.length === 1 ? castTo(date(0), DATE_TYPE) : null;
      case 'TO_DATE': {
        const isoFormat = args.length === 2 && tokens[args[1][0]].type === 'string' && /^yyyy-mm-dd$/i.test(stringOf(tokens[args[1][0]]));
        return args.length === 1 || isoFormat ? castTo(date(0), DATE_TYPE) : null;
      }
      case 'CONVERT':
        // SQL Server: CONVERT(date, <expression>)
        return args.length === 2 && args[0][1] - args[0][0] === 1 ? castTo(evaluate(args[1]), tokens[args[0][0]].upper) : null;
      case 'DATE_TRUNC':
      case 'DATETRUNC':
      case 'TRUNC': {
        if (args.length !== 2) return null;
        const u = unit(0) ?? unit(1);
        const d = unit(0) ? date(1) : date(0);
        // The first day of a week is a setting on SQL Server
        if (!u || !d || (u === 'week' && ctx.databaseType === 'sqlserver')) return null;
        return { kind: 'date', day: startOf(u, d.day), timed: false };
      }
      case 'DATEADD':
      case 'TIMESTAMPADD':
        return args.length === 3 ? added(date(2), number(1), unit(0)) : null;
      case 'DATE_ADD':
      case 'DATE_SUB':
      case 'ADDDATE':
      case 'SUBDATE': {
        if (args.length === 3) return name === 'DATE_ADD' ? added(date(2), number(1), unit(0)) : null;
        const d = date(0);
        const by = args[1] ? evaluate(args[1]) : null;
        const interval = by?.kind === 'number' ? intervalOf(by.n, 'day') : by?.kind === 'interval' ? by : null;
        return d && interval ? shift(d, interval, name.includes('SUB') ? -1 : 1) : null;
      }
      case 'ADD_MONTHS': {
        const d = date(0);
        const n = number(1);
        if (!d || n === null || !Number.isInteger(n)) return null;
        const moved = addMonths(d.day, n);
        // From the last day of a month some engines go to the last day, others keep the day
        if (d.day === endOf('month', d.day) && moved !== null && moved !== endOf('month', moved)) return null;
        return moved ? { ...d, day: moved } : null;
      }
      case 'LAST_DAY':
      case 'EOMONTH': {
        const d = date(0);
        const second = args[1] ? (name === 'EOMONTH' ? number(1) : null) : 0;
        const u = name === 'LAST_DAY' && args[1] ? unit(1) : 'month';
        if (!d || !u || (name === 'EOMONTH' && second === null)) return null;
        const base = addMonths(startOf('month', d.day), second ?? 0);
        return base ? { kind: 'date', day: endOf(u, u === 'month' ? base : d.day), timed: false } : null;
      }
      case 'MAKE_DATE':
      case 'MAKEDATE':
      case 'DATE_FROM_PARTS':
      case 'DATEFROMPARTS': {
        const day = args.length === 3 ? dayOf(number(0) ?? NaN, number(1) ?? NaN, number(2) ?? NaN) : null;
        return day ? { kind: 'date', day, timed: false } : null;
      }
      case 'YEAR': {
        const d = args.length === 1 ? date(0) : null;
        return d ? { kind: 'number', n: parts(d.day)[0] } : null;
      }
      case 'DATE_PART':
      case 'DATEPART': {
        const d = args.length === 2 && unit(0) === 'year' ? date(1) : null;
        return d ? { kind: 'number', n: parts(d.day)[0] } : null;
      }
      default:
        return null;
    }
  };

  const primary = (): DateExpressionValue | null => {
    const t = tokens[at];
    if (!t || at >= to) return null;
    const next = tokens[at + 1];
    if (t.text === '(') {
      const close = closingParen(tokens, at);
      if (close < 0 || close >= to) return null;
      const inner = evaluate([at + 1, close]);
      at = close + 1;
      return inner;
    }
    if (t.type === 'string') {
      at++;
      return { kind: 'text', text: stringOf(t) };
    }
    if (t.type === 'number') {
      at++;
      return { kind: 'number', n: Number(t.text) };
    }
    if (t.text === '-') {
      at++;
      const v = primary();
      return v?.kind === 'number' ? { kind: 'number', n: -v.n } : v?.kind === 'interval' ? { kind: 'interval', months: -v.months, days: -v.days } : null;
    }
    if (t.type !== 'word') return null;
    if (isNowAt(tokens, at)) {
      const close = next?.text === '(' ? closingParen(tokens, at + 1) : at;
      // Only a precision may stand between the parentheses: `CURRENT_DATE('Europe/Berlin')` is another day
      if (close < 0 || (close > at + 1 && !(close === at + 2 || (close === at + 3 && tokens[at + 2].type === 'number')))) return null;
      at = close + 1;
      return { kind: 'date', day: ctx.today, timed: NOW_WORDS.has(t.upper) };
    }
    if ((t.upper === DATE_TYPE || TIMESTAMP_TYPE.test(t.upper)) && next?.type === 'string') {
      at += 2;
      return dateFromText(stringOf(next), t.upper !== DATE_TYPE);
    }
    if (t.upper === 'INTERVAL') {
      // INTERVAL '12 months' | INTERVAL '12' MONTH | INTERVAL 12 MONTH | INTERVAL -12 MONTH | INTERVAL (12) MONTH
      at++;
      if (tokens[at]?.type === 'string') {
        const whole = intervalFromText(stringOf(tokens[at]));
        if (whole) {
          at++;
          return whole;
        }
      }
      const n = asNumber(primary());
      const unit = at < to ? unitAt(tokens, at, at + 1) : null;
      at++;
      return n === null ? null : intervalOf(n, unit);
    }
    if (next?.text === '(') {
      const close = closingParen(tokens, at + 1);
      if (close < 0 || close >= to) return null;
      const value = call(t.upper, at + 1, close);
      at = close + 1;
      return value;
    }
    return null;
  };

  /** A value and its casts: `'2024-01-01'::date`. */
  const operand = (): DateExpressionValue | null => {
    let v = primary();
    while (v && at < to && tokens[at].text === '::' && tokens[at + 1]?.type === 'word') {
      v = castTo(v, tokens[at + 1].upper);
      at += 2;
    }
    return v;
  };

  let value = operand();
  while (value && at < to) {
    const op = tokens[at].text;
    if (op !== '+' && op !== '-') return null;
    at++;
    const right = operand();
    const sign = op === '+' ? 1 : -1;
    if (!right) return null;
    if (value.kind === 'number' && right.kind === 'number') value = { kind: 'number', n: value.n + sign * right.n };
    else if (value.kind === 'interval' && right.kind === 'interval') {
      value = { kind: 'interval', months: value.months + sign * right.months, days: value.days + sign * right.days };
    } else {
      const d = asDate(value);
      // A date and a number: days, but in MySQL the date becomes a number first
      const by = right.kind === 'interval' ? right : right.kind === 'number' && ctx.databaseType !== 'mysql' ? intervalOf(right.n, 'day') : null;
      value = d && by ? shift(d, by, sign) : null;
    }
  }
  return at === to ? value : null;
}

/** A literal or an expression as a date; a text only when it is an ISO date. */
export function evaluateAsDate(tokens: ProbeToken[], from: number, to: number, ctx: DateContext): DateValue | null {
  return asDate(evaluateDate(tokens, from, to, ctx));
}

