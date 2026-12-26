/**
 * Period coverage (#855). Pure; no I/O.
 *
 * Reads the date conditions of a query that ran, evaluates them against
 * `today`, and compares the period they ask for with the dates the data has
 * (`ContextPack.timeRanges`, or the `MIN` and `MAX` the empty-result probe
 * read). It changes no SQL and no result, and never rejects a query: a
 * relative period stays counted from today, and when the data has nothing for
 * it, the answer says so and names what the data covers.
 *
 * What cannot be told (an expression code does not evaluate, a field with no
 * known range, a placeholder date such as 9999-12-31 as an end) is
 * `inconclusive`, never a pass.
 *
 * The dates of a range are warehouse values: never logged or audited.
 */
import { zonedDateKey } from '../../../common/time/time-zone';
import type { FieldTimeRange } from '../../../ontologies/value-index/value-index.types';
import type { PeriodCoverage, PeriodFilter, PeriodInconclusiveReason, PeriodOverlap, QuerySpec, StepResult } from '../types';
import { humanize } from '../../../ontologies/suggestions/dimensions';
import {
  addDays,
  argumentsOf,
  DateContext,
  DateUnit,
  dayOf,
  daysInMonth,
  endOf,
  evaluateAsDate,
  evaluateDate,
  isDateLiteral,
  isNowAt,
  startOf,
  unitAt,
} from './date-expression';
import {
  closingParen,
  depthsOf,
  isEmptyResult,
  isName,
  meaningfulTokens,
  ProbeDataset,
  ProbeToken,
  resolveColumn,
  splitConjuncts,
  TableReference,
  tableReferences,
  unquote,
} from './filter-probe';

// ─── Reading the periods of a statement ───

/** The bounds a statement sets on one time field, both ends included. */
export interface RequestedPeriod {
  dataset: string;
  field: string;
  /** `ai_context.data_type` when the model records it. */
  dataType: string | null;
  /** The field or its dataset is marked sensitive. */
  sensitive: boolean;
  /** The table and the column as the query writes them. */
  tableSql: string;
  columnSql: string;
  from: string | null;
  to: string | null;
  /** False when a condition on the field could not be evaluated. */
  readable: boolean;
  /** Which SELECT of the statement sets it. */
  scope: number;
}

export interface PeriodReading {
  periods: RequestedPeriod[];
  /** The statement has a date condition that belongs to no period above. */
  unread: boolean;
}

export interface PeriodReadInput {
  /** The SQL that ran. */
  sql: string;
  /** Connection type (`postgresql`, `snowflake`, ...). */
  databaseType: string;
  /** Datasets the statement may read, with their YAML. */
  datasets: ProbeDataset[];
  timeRanges?: FieldTimeRange[] | null;
  /** The date of the run, in the asker's zone (#1160). */
  today: string;
  /** The zone `today` was taken in: a stored range's read day is taken in it too. UTC when absent. */
  todayZone?: string;
}

const TIME_TYPE = /date|time/i;
const SET_OPERATORS = new Set(['UNION', 'INTERSECT', 'EXCEPT', 'MINUS']);
const FILTER_ENDS = new Set(['GROUP', 'HAVING', 'ORDER', 'LIMIT', 'QUALIFY', 'WINDOW', 'OFFSET', 'FETCH', 'WHERE']);
const JOIN_WORDS = new Set(['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL']);
const COMPARISONS = new Set(['=', '<', '>', '<=', '>=', '<>', '!=']);
const FLIPPED: Record<string, string> = { '=': '=', '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
/** Stands for a nested SELECT in the scope around it. */
const NESTED = '\u0000';

/** The SELECTs of a statement: each subquery, CTE and set operand on its own. */
function scopesOf(tokens: ProbeToken[]): ProbeToken[][] {
  const nested: ProbeToken[][] = [];
  const own: ProbeToken[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const inner = tokens[i + 1];
    const close = tokens[i].text === '(' && inner?.type === 'word' && (inner.upper === 'SELECT' || inner.upper === 'WITH') ? closingParen(tokens, i) : -1;
    if (close < 0) {
      own.push(tokens[i]);
      continue;
    }
    nested.push(...scopesOf(tokens.slice(i + 1, close)));
    own.push(tokens[i], { type: 'punct', text: NESTED, upper: NESTED, start: inner.start, end: tokens[close].start }, tokens[close]);
    i = close;
  }
  const depths = depthsOf(own);
  const operands: ProbeToken[][] = [[]];
  own.forEach((t, i) => {
    if (depths[i] === 0 && t.type === 'word' && SET_OPERATORS.has(t.upper)) operands.push([]);
    else operands[operands.length - 1].push(t);
  });
  return [...nested, ...operands];
}

/** Names the statement gives to CTEs: a table of that name is not a dataset. */
function cteNames(tokens: ProbeToken[]): Set<string> {
  const names = new Set<string>();
  for (let i = 0; i + 2 < tokens.length; i++) {
    if (!isName(tokens[i])) continue;
    let j = i + 1;
    if (tokens[j].text === '(') j = closingParen(tokens, j) + 1; // column list
    if (j <= i + 1 && tokens[i + 1].text === '(') continue;
    if (tokens[j]?.upper !== 'AS') continue;
    j++;
    if (tokens[j]?.upper === 'NOT') j++;
    if (tokens[j]?.upper === 'MATERIALIZED') j++;
    if (tokens[j]?.text === '(' && ['SELECT', 'WITH'].includes(tokens[j + 1]?.upper ?? '')) names.add(unquote(tokens[i]).toLowerCase());
  }
  return names;
}

/** A column a condition compares, and what is compared of it. */
interface ColumnSide {
  qualifier: string | null;
  column: string;
  columnSql: string;
  /** `value`: the column; `start`: the first day of its unit; `part`: a number of it. */
  form: { kind: 'value' } | { kind: 'start'; unit: DateUnit } | { kind: 'part'; unit: DateUnit };
}

function columnSide(tokens: ProbeToken[], from: number, to: number): ColumnSide | null {
  // A cast at the end does not change which day is compared
  while (to - from > 2 && tokens[to - 2].text === '::' && tokens[to - 1].type === 'word') to -= 2;
  if (to - from > 2 && tokens[from].text === '(' && closingParen(tokens, from) === to - 1) return columnSide(tokens, from + 1, to - 1);
  const t = tokens[from];
  if (from >= to || !isName(t)) return null;
  if (tokens[from + 1]?.text === '(' && t.type === 'word') {
    const open = from + 1;
    const close = closingParen(tokens, open);
    if (close !== to - 1) return null;
    if (t.upper === 'CAST' || t.upper === 'TRY_CAST') {
      return tokens[close - 2]?.upper === 'AS' && TIME_TYPE.test(tokens[close - 1].text) ? columnSide(tokens, open + 1, close - 2) : null;
    }
    const wrap = (side: ColumnSide | null, form: ColumnSide['form']): ColumnSide | null => (side?.form.kind === 'value' ? { ...side, form } : null);
    if (t.upper === 'EXTRACT') {
      const unit = tokens[open + 2]?.upper === 'FROM' ? unitAt(tokens, open + 1, open + 2) : null;
      return unit ? wrap(columnSide(tokens, open + 3, close), { kind: 'part', unit }) : null;
    }
    const args = argumentsOf(tokens, open, close);
    if (args.length === 1) {
      const side = columnSide(tokens, ...args[0]);
      if (t.upper === 'DATE' || t.upper === 'TO_DATE') return side;
      const unit = { YEAR: 'year', QUARTER: 'quarter', MONTH: 'month' }[t.upper as 'YEAR'] as DateUnit | undefined;
      return unit ? wrap(side, { kind: 'part', unit }) : null;
    }
    if (args.length === 2) {
      const unit = unitAt(tokens, ...args[0]);
      const other = unit ? args[1] : args[0];
      const by = unit ?? unitAt(tokens, ...args[1]);
      if (!by) return null;
      if (['DATE_TRUNC', 'DATETRUNC', 'TRUNC'].includes(t.upper)) return wrap(columnSide(tokens, ...other), { kind: 'start', unit: by });
      if (['DATE_PART', 'DATEPART'].includes(t.upper)) return wrap(columnSide(tokens, ...other), { kind: 'part', unit: by });
    }
    return null;
  }
  if (isNowAt(tokens, from)) return null;
  const names = [t];
  let i = from + 1;
  while (i + 1 < to && tokens[i].text === '.' && isName(tokens[i + 1])) {
    names.push(tokens[i + 1]);
    i += 2;
  }
  if (i !== to) return null;
  const last = names[names.length - 1];
  return {
    qualifier: names.length > 1 ? unquote(names[names.length - 2]) : null,
    column: unquote(last),
    columnSql: last.text,
    form: { kind: 'value' },
  };
}

interface Bounds {
  from: string | null;
  to: string | null;
}

/** The days a comparison keeps, both ends included; null when they cannot be told. */
function boundsOf(tokens: ProbeToken[], form: ColumnSide['form'], op: string, value: [number, number], ctx: DateContext, dayColumn: boolean): Bounds | null {
  if (form.kind === 'part') {
    if (form.unit !== 'year') return null;
    const v = evaluateDate(tokens, ...value, ctx);
    const year = v?.kind === 'number' ? v.n : v?.kind === 'text' && /^\d{4}$/.test(v.text) ? Number(v.text) : null;
    const first = year === null ? null : dayOf(op === '>' ? year + 1 : op === '<' ? year - 1 : year, 1, 1);
    if (!first) return null;
    return { from: op.includes('<') ? null : first, to: op.includes('>') ? null : endOf('year', first) };
  }
  const v = evaluateAsDate(tokens, ...value, ctx);
  if (!v) return null;
  if (form.kind === 'start') {
    const first = startOf(form.unit, v.day);
    const isStart = first === v.day && !v.timed;
    const last = endOf(form.unit, v.day);
    switch (op) {
      case '=':
        return isStart ? { from: first, to: last } : null;
      case '>=':
        return { from: isStart ? first : addDays(last, 1), to: null };
      case '>':
        return { from: addDays(last, 1), to: null };
      case '<=':
        return { from: null, to: last };
      default:
        return { from: null, to: isStart ? addDays(first, -1) : last };
    }
  }
  switch (op) {
    case '=':
      return { from: v.day, to: v.day };
    case '>=':
      return { from: v.day, to: null };
    case '>':
      // After midnight of that day, or after the day when the column holds days
      return { from: dayColumn && !v.timed ? addDays(v.day, 1) : v.day, to: null };
    case '<=':
      return { from: null, to: v.day };
    default:
      return { from: null, to: v.timed ? v.day : addDays(v.day, -1) };
  }
}

const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);
const earlier = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a < b ? a : b);

/** The periods a statement asks for, per SELECT and time field. */
export function readPeriods(input: PeriodReadInput): PeriodReading {
  const { sql, databaseType, datasets, timeRanges, today } = input;
  const ctx: DateContext = { today, databaseType };
  let all: ProbeToken[];
  try {
    all = meaningfulTokens(sql);
  } catch {
    return { periods: [], unread: true };
  }
  const ctes = cteNames(all);
  const hasRange = (dataset: string, field: string) => (timeRanges ?? []).some((r) => r.dataset === dataset && r.field === field);

  const periods: RequestedPeriod[] = [];
  let unread = false;

  scopesOf(all).forEach((tokens, scope) => {
    const depths = depthsOf(tokens);
    const tables: TableReference[] = tableReferences(tokens, depths, sql).map((t) =>
      t.parts.length === 1 && ctes.has(t.parts[0].toLowerCase()) ? { ...t, parts: [], alias: t.alias ?? t.parts[0] } : t,
    );
    const found = new Map<string, RequestedPeriod & { month?: { unit: 'month' | 'quarter'; n: number } }>();
    /** Tokens of the conditions a period stands for. */
    const read = new Set<number>();
    const markRead = (from: number, to: number) => {
      for (let i = from; i < to; i++) read.add(i);
    };
    const resolve = (side: Pick<ColumnSide, 'qualifier' | 'column'>) => {
      const field = resolveColumn(tables, datasets, side.qualifier, side.column);
      return field ? { ...field, isTime: TIME_TYPE.test(field.dataType ?? '') || hasRange(field.dataset, field.field) } : null;
    };
    const periodOf = (field: NonNullable<ReturnType<typeof resolve>>, columnSql: string) => {
      const key = `${field.dataset}\u0000${field.field}\u0000${field.tableSql}`;
      let p = found.get(key);
      if (!p) {
        const { dataset, field: name, dataType, sensitive, tableSql } = field;
        p = { dataset, field: name, dataType, sensitive, tableSql, columnSql, from: null, to: null, readable: true, scope };
        found.set(key, p);
      }
      return p;
    };

    /** A condition no rule reads: every time field it names is not checked. */
    const notEvaluated = (from: number, to: number) => {
      for (let i = from; i < to; i++) {
        if (!isName(tokens[i]) || tokens[i - 1]?.text === '.') continue;
        let end = i + 1;
        while (end + 1 < to && tokens[end].text === '.' && isName(tokens[end + 1])) end += 2;
        const side = tokens[end]?.text === '(' ? null : columnSide(tokens, i, end);
        const field = side ? resolve(side) : null;
        if (field?.isTime) {
          periodOf(field, side!.columnSql).readable = false;
          markRead(from, to);
        }
        i = end - 1;
      }
    };

    const condition = (from: number, to: number, depth: number): void => {
      if (from >= to) return;
      if (tokens[from].text === '(' && closingParen(tokens, from) === to - 1) return conditions(from + 1, to - 1, depth + 1);
      let at = -1;
      for (let i = from; i < to && at < 0; i++) {
        if (depths[i] !== depth) continue;
        const t = tokens[i];
        if ((t.type === 'op' && COMPARISONS.has(t.text)) || (t.type === 'word' && ['BETWEEN', 'IN', 'IS', 'NOT', 'LIKE', 'ILIKE'].includes(t.upper))) at = i;
      }
      if (at < 0) return notEvaluated(from, to);
      const op = tokens[at].upper;
      const left = columnSide(tokens, from, at);
      if (op === 'IS') return left ? undefined : notEvaluated(from, to); // IS [NOT] NULL asks for no period
      const right: [number, number] = [at + 1, to];
      const flipped = !left && COMPARISONS.has(op) ? columnSide(tokens, ...right) : null;
      const side = left ?? flipped;
      if (!side) return notEvaluated(from, to);
      const other = left && COMPARISONS.has(op) ? columnSide(tokens, ...right) : null;
      if (left && other) {
        // Two columns, as in a join; a bound that another SELECT computed is a period code cannot tell
        const [a, b] = [resolve(left), resolve(other)];
        if (op !== '=' && (a === null) !== (b === null)) notEvaluated(from, to);
        return;
      }
      const field = resolve(side);
      if (!field) return;
      const value: [number, number] = flipped ? [from, at] : right;

      let bounds: Bounds | null = null;
      const dayColumn = /^date$/i.test(field.dataType?.trim() ?? '');
      const bound = (o: string, range: [number, number]) => boundsOf(tokens, side.form, o, range, ctx, dayColumn);
      if (COMPARISONS.has(op)) {
        const o = flipped ? FLIPPED[op] : op;
        if (o === '=' && side.form.kind === 'part' && (side.form.unit === 'month' || side.form.unit === 'quarter')) {
          // A month or quarter number is a period only with the year beside it
          const n = evaluateDate(tokens, ...value, ctx);
          const p = periodOf(field, side.columnSql);
          markRead(from, to);
          if (n?.kind === 'number' && !p.month) p.month = { unit: side.form.unit, n: n.n };
          else p.readable = false;
          return;
        }
        bounds = o in FLIPPED ? bound(o, value) : null;
      } else if (op === 'BETWEEN') {
        const and = tokens.findIndex((t, i) => i > at && i < to && depths[i] === depth && t.upper === 'AND');
        const low = and > 0 ? bound('>=', [at + 1, and]) : null;
        const high = and > 0 ? bound('<=', [and + 1, to]) : null;
        bounds = low && high ? { from: low.from, to: high.to } : null;
      } else if (op === 'IN' && tokens[at + 1]?.text === '(' && closingParen(tokens, at + 1) === to - 1) {
        // The span of the listed days, months or years
        const each = argumentsOf(tokens, at + 1, to - 1).map((range) => bound('=', range));
        if (each.length > 0 && each.every((b): b is Bounds => b !== null)) {
          bounds = each.reduce((a, b) => ({ from: earlier(a.from, b.from), to: later(a.to, b.to) }));
        }
      }
      if (!bounds && !field.isTime) return; // no date on either side
      const p = periodOf(field, side.columnSql);
      markRead(from, to);
      if (!bounds) {
        p.readable = false;
        return;
      }
      p.from = later(p.from, bounds.from);
      p.to = earlier(p.to, bounds.to);
    };

    const conditions = (from: number, to: number, depth: number): void => {
      if (from >= to) return;
      const conjuncts = splitConjuncts(tokens, depths, from, to, depth);
      if (!conjuncts) return notEvaluated(from, to); // an OR group
      for (const [a, b] of conjuncts) condition(a, b, depth);
    };

    // WHERE, HAVING and the ON of each join
    const words = tokens.map((t, i) => (depths[i] === 0 && t.type === 'word' ? t.upper : ''));
    const fromAt = words.indexOf('FROM');
    const isJoin = (i: number) => JOIN_WORDS.has(words[i]) && tokens[i + 1]?.text !== '(';
    words.forEach((word, i) => {
      if (word !== 'WHERE' && word !== 'HAVING' && !(word === 'ON' && i > fromAt)) return; // not DISTINCT ON
      let end = i + 1;
      while (end < tokens.length && !FILTER_ENDS.has(words[end]) && !(word === 'ON' && (isJoin(end) || (tokens[end].text === ',' && depths[end] === 0)))) end++;
      conditions(i + 1, end, 0);
    });

    // A date no period stands for: in a filter, a join, a conditional aggregate or a SELECT that only computes dates
    let cases = 0;
    const filterEnds: number[] = [];
    tokens.forEach((t, i) => {
      if (t.type === 'word' && t.upper === 'CASE') cases++;
      else if (t.type === 'word' && t.upper === 'END') cases = Math.max(0, cases - 1);
      else if (t.text === '(' && tokens[i + 1]?.upper === 'WHERE') filterEnds.push(closingParen(tokens, i));
      if (read.has(i) || !(isNowAt(tokens, i) || isDateLiteral(t))) return;
      const inSelectList = i < fromAt;
      if (!inSelectList || cases > 0 || filterEnds.some((e) => i < e)) unread = true;
    });

    for (const { month, ...p } of found.values()) {
      if (month) {
        const year = p.from && p.to && p.from.endsWith('-01-01') && p.to === endOf('year', p.from) ? Number(p.from.slice(0, 4)) : null;
        const first = year === null ? null : dayOf(year, month.unit === 'month' ? month.n : month.n * 3 - 2, 1);
        if (first) {
          p.from = first;
          p.to = endOf(month.unit, first);
        } else {
          p.readable = false;
        }
      }
      if (!periods.some((q) => q.scope === p.scope && q.dataset === p.dataset && q.field === p.field && q.from === p.from && q.to === p.to && q.readable === p.readable)) {
        periods.push(p);
      }
    }
  });
  return { periods, unread };
}

// ─── Comparing with the data ───

/** Years beyond today after which an end is a placeholder, not a date the data reached. */
const PLAUSIBLE_YEARS_AHEAD = 10;

type RangeEnds = Pick<FieldTimeRange, 'min' | 'max'>;

/** The ends of a range as days; a placeholder (1900-01-01, 9999-12-31) is null. */
export function plausibleEnds(range: RangeEnds, today: string): { min: string | null; max: string | null } {
  const lastYear = Number(today.slice(0, 4)) + PLAUSIBLE_YEARS_AHEAD;
  const day = (value: string): string | null => {
    const d = value.slice(0, 10);
    const year = Number(d.slice(0, 4));
    return year <= 1900 || d === '1970-01-01' || year > lastYear ? null : d;
  };
  return { min: day(range.min), max: day(range.max) };
}

/** The day of a stored instant in the zone of `today`; the text's own day in UTC. */
function dayOfInstant(instant: string, zone: string): string {
  const at = new Date(instant);
  return zone === 'UTC' || Number.isNaN(at.getTime()) ? instant.slice(0, 10) : zonedDateKey(at, zone);
}

function judge(period: RequestedPeriod, range: FieldTimeRange | null, today: string, zone: string): PeriodFilter {
  const { dataset, field, from } = period;
  // "Since March" ends today
  const to = period.to ?? (from !== null && from <= today ? today : null);
  const covered = range ? plausibleEnds(range, today) : { min: null, max: null };
  const readDay = range ? dayOfInstant(range.refreshedAt, zone) : today;
  const outcome = (overlap: PeriodOverlap, reason?: PeriodInconclusiveReason): PeriodFilter => ({
    dataset,
    field,
    requested: { from, to },
    covered,
    overlap,
    ...(reason ? { reason } : {}),
    ...(range && readDay < today ? { readOn: readDay } : {}),
  });
  if (!period.readable || (from === null && to === null)) return outcome('inconclusive', 'not_evaluated');
  if (from !== null && to !== null && from > to) return outcome('inconclusive', 'empty_period');
  if (!range) return outcome('inconclusive', 'range_unknown');

  const { min, max } = covered;
  // A column that holds only the first day of each month: its last value stands for the whole month
  const monthly = [range.min, range.max].every((v) => /^\d{4}-\d{2}-01(T00:00:00Z?)?$/.test(v));
  const reaches = max === null ? null : monthly ? `${max.slice(0, 8)}${daysInMonth(Number(max.slice(0, 4)), Number(max.slice(5, 7)))}` : max;
  // The range was read before today and the data was current then: newer days may have arrived since
  const outdated = reaches !== null && readDay < today && reaches >= addDays(readDay, -1);

  if (min !== null && to !== null && to < min) return outcome('none');
  if (reaches !== null && from !== null && from > reaches) return outdated ? outcome('inconclusive', 'range_outdated') : outcome('none');

  // The future and the day that is not over yet are no gap
  const needed = to === null ? null : to < today ? to : addDays(today, -1);
  const startsLate = from !== null && min !== null && from < min;
  const endsEarly = from !== null && needed !== null && reaches !== null && reaches < needed;
  if (startsLate || (endsEarly && !outdated)) return outcome('partial');
  if (endsEarly) return outcome('inconclusive', 'range_outdated');
  if (min === null || (from !== null && max === null)) return outcome('inconclusive', 'implausible_range');
  return outcome('full');
}

/** Facts first: a known gap counts more than what could not be checked. */
function worst(overlaps: PeriodOverlap[]): PeriodOverlap {
  return (['none', 'partial', 'inconclusive'] as const).find((o) => overlaps.includes(o)) ?? 'full';
}

/** `none` only when every part has nothing; a part with data makes it `partial`. */
function overall(overlaps: PeriodOverlap[]): PeriodOverlap {
  if (overlaps.length > 0 && overlaps.every((o) => o === 'none')) return 'none';
  return overlaps.includes('none') ? 'partial' : worst(overlaps);
}

/**
 * The coverage of the periods of a statement. `noData`: the result has no
 * data (`hasNoData`). A result that does is never said to have none: then the
 * known range is not the whole truth. Null when the statement asks for no period.
 */
export function judgePeriods(
  reading: PeriodReading,
  timeRanges: FieldTimeRange[] | null | undefined,
  today: string,
  noData: boolean,
  todayZone: string = 'UTC',
): PeriodCoverage | null {
  if (reading.periods.length === 0) return reading.unread ? { overlap: 'inconclusive', filters: [], reason: 'not_evaluated' } : null;
  const judged = reading.periods.map((p) =>
    judge(p, (timeRanges ?? []).find((r) => r.dataset === p.dataset && r.field === p.field) ?? null, today, todayZone),
  );
  const scopes = [...new Set(reading.periods.map((p) => p.scope))];
  const filters = judged.map((f): PeriodFilter =>
    f.overlap === 'none' && !noData && scopes.length === 1 ? { ...f, overlap: 'inconclusive', reason: 'range_outdated' } : f,
  );
  const perScope = scopes.map((scope) => worst(filters.filter((_, i) => reading.periods[i].scope === scope).map((f) => f.overlap)));
  let overlap = overall(perScope);
  if (overlap === 'none' && !noData) overlap = 'partial';
  if (overlap === 'full' && reading.unread) overlap = 'inconclusive';
  return { overlap, filters, ...(reading.unread ? { reason: 'not_evaluated' as const } : {}) };
}

export interface PeriodCoverageInput extends PeriodReadInput {
  /** `hasNoData` of the result. */
  noData: boolean;
}

/** Reads and judges the periods of one statement; for a sub-question as for a step. */
export function checkPeriodCoverage(input: PeriodCoverageInput): PeriodCoverage | null {
  return judgePeriods(readPeriods(input), input.timeRanges, input.today, input.noData, input.todayZone);
}

/**
 * The coverage of a statement whose period the question did not state (#962):
 * every filter is marked `assumed`. The comparison with the data stays as it
 * is; what changes is what is said: a caveat, never "there is no data for the
 * period you asked for", and never the refusal `no_data_for_period`.
 */
export function asAssumedPeriod<T extends PeriodCoverage | null | undefined>(coverage: T): T {
  if (!coverage) return coverage;
  return { ...coverage, filters: coverage.filters.map((f) => ({ ...f, assumed: true as const })) };
}

/** The coverage of an answer from those of its queries; null stands for a query with data and no period. */
export function combineCoverage(parts: Array<PeriodCoverage | null>): PeriodCoverage | null {
  const known = parts.filter((p): p is PeriodCoverage => p !== null);
  if (known.length === 0) return null;
  const every = overall(known.map((p) => p.overlap));
  const reason = known.find((p) => p.reason)?.reason;
  return {
    overlap: every === 'none' && known.length < parts.length ? 'partial' : every,
    filters: known.flatMap((p) => p.filters),
    ...(reason ? { reason } : {}),
  };
}

/** The coverage of the queries behind an answer; a combined result has that of its parts. */
export function coverageOfSteps(stepResults: Array<Pick<StepResult, 'stepId' | 'sqlResult' | 'combine' | 'partOf' | 'periodCoverage'>> | null | undefined): PeriodCoverage | null {
  const ran = (stepResults ?? []).filter((r) => r.sqlResult);
  const parts = ran.flatMap((r) => {
    if (r.partOf !== undefined) return [];
    if (!r.combine) return [r.periodCoverage ?? null];
    const inputs = ran.filter((p) => p.partOf === r.stepId && p.periodCoverage).map((p) => p.periodCoverage!);
    return [combineCoverage(inputs)];
  });
  return combineCoverage(parts);
}

/** No rows, or only zeros and NULLs beside the group-by columns: a join from a list of names gives such rows. */
export function hasNoData(sql: string, columns: string[], rows: unknown[][], groupByColumns: string[]): boolean {
  if (isEmptyResult(sql, rows, groupByColumns)) return true;
  const groups = new Set(groupByColumns.map((c) => c.toLowerCase()));
  const measures = columns.map((_, i) => i).filter((i) => !groups.has(columns[i].toLowerCase()));
  const nothing = (v: unknown) => v === null || v === undefined || (typeof v !== 'boolean' && String(v).trim() !== '' && Number(v) === 0);
  return rows.length > 0 && groups.size > 0 && measures.length > 0 && rows.every((row) => measures.every((i) => nothing(row[i])));
}

/** `hasNoData` for every result an answer is written from; false without a result. */
export function answerHasNoData(
  stepResults: Array<Pick<StepResult, 'stepId' | 'sqlResult' | 'partOf' | 'repairedSql' | 'emptyResultProbe'>>,
  querySpecs: Array<Pick<QuerySpec, 'stepId' | 'fullSql' | 'groupByColumns'>> | null | undefined,
): boolean {
  const ran = stepResults.filter((r) => r.sqlResult && r.partOf === undefined);
  return (
    ran.length > 0 &&
    ran.every((r) => {
      const spec = (querySpecs ?? []).find((q) => q.stepId === r.stepId);
      const sql = r.emptyResultProbe?.repairedSql ?? r.repairedSql ?? spec?.fullSql ?? '';
      return r.sqlResult!.rowCount === 0 || hasNoData(sql, r.sqlResult!.columns, r.sqlResult!.rows ?? [], spec?.groupByColumns ?? []);
    })
  );
}

// ─── What the answer says ───

/** `2026-07-01 to 2026-09-30`, `2026-07-01`, `2027-01-01 onwards`, `any day up to 2020-12-31`. */
export function periodText({ from, to }: PeriodFilter['requested']): string {
  if (from !== null && to !== null) return from === to ? from : `${from} to ${to}`;
  if (from !== null) return `${from} onwards`;
  return to !== null ? `any day up to ${to}` : 'the requested period';
}

const labelOf = (f: PeriodFilter): string => humanize(f.dataset);

function coveredSentence(f: PeriodFilter): string {
  const { min, max } = f.covered;
  if (min !== null && max !== null) return `The data for ${labelOf(f)} covers ${min} to ${max}.`;
  return max !== null ? `The data for ${labelOf(f)} ends on ${max}.` : min !== null ? `The data for ${labelOf(f)} starts on ${min}.` : '';
}

/**
 * "There is no data for 2026-07-01 to 2026-09-30. The data for orders covers
 * 2023-01-02 to 2026-05-31.": one per field with no data. Empty when none.
 */
export function noDataSentences(coverage: PeriodCoverage | null | undefined): string[] {
  const byField = new Map<string, PeriodFilter[]>();
  for (const f of coverage?.filters ?? []) {
    // A period the question did not state is a caveat of its own (`assumedPeriodCaveats`)
    if (f.overlap !== 'none' || f.assumed) continue;
    const key = `${f.dataset}\u0000${f.field}\u0000${coveredSentence(f)}`;
    byField.set(key, [...(byField.get(key) ?? []), f]);
  }
  return [...byField.values()].map((filters) => {
    const periods = [...new Set(filters.map((f) => periodText(f.requested)))].join(' or ');
    return `There is no data for ${periods}. ${coveredSentence(filters[0])}`.trim();
  });
}

/**
 * "A query filtered on 2026-11-01 to 2026-11-30, a period the question did
 * not name, and the data has nothing for it. The data for wells covers ...":
 * one per field (#962). Empty when no assumed filter is without data.
 */
export function assumedPeriodCaveats(coverage: PeriodCoverage | null | undefined): string[] {
  const out = (coverage?.filters ?? [])
    .filter((f) => f.overlap === 'none' && f.assumed)
    .map((f) => `A query filtered on ${periodText(f.requested)}, a period the question did not name, and the data has nothing for it. ${coveredSentence(f)}`.trim());
  return [...new Set(out)];
}

/** The first sentence of an answer whose asked period has no data at all; null otherwise. */
export function noDataStatement(coverage: PeriodCoverage | null | undefined): string | null {
  return coverage?.overlap === 'none' ? noDataSentences(coverage).join(' ') || null : null;
}

/**
 * Caveats of the check: no data, a part of the period, and, for a result with
 * no data (`noData`), that the period could not be checked. An inconclusive
 * check of a result with data stands in `metadata.periodCoverage` only.
 */
export function periodCoverageCaveats(coverage: PeriodCoverage | null | undefined, noData = false): string[] {
  if (!coverage) return [];
  const out = [...noDataSentences(coverage), ...assumedPeriodCaveats(coverage)];
  for (const f of coverage.filters) {
    if (f.overlap !== 'partial') continue;
    const { from, to } = f.requested;
    const { min, max } = f.covered;
    const first = min !== null && from !== null && min > from ? min : from;
    const last = max !== null && (to === null || max < to) ? max : to;
    out.push(`The data covers only ${periodText({ from: first, to: last })} of the requested period (${periodText(f.requested)}).`);
  }
  const readOn = coverage.filters.find((f) => (f.overlap === 'none' || f.overlap === 'partial') && f.readOn)?.readOn;
  if (readOn) out.push(`The dates the data covers were read on ${readOn}.`);
  if (noData && coverage.overlap === 'inconclusive') out.push('Whether the data has the requested period could not be checked.');
  return [...new Set(out)];
}
