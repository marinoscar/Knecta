/**
 * Answer numbers check (DA3.4, #171): are the numbers the Explainer cites
 * supported by the result rows?
 *
 * Pure code, no LLM. The check is deliberately narrow: it fails only when the
 * rows hold numbers, the answer cites at least one number, and NONE of the
 * cited numbers is supported by the rows. An answer that cites its rows and
 * adds a figure of its own passes.
 *
 * The idea and the narrow fail rule are ported from NVIDIA Auto Ontology,
 * `auto_ontology/retrieval/text_to_sql/react/answer_numbers.py`
 * (https://github.com/NVIDIA/auto-ontology, commit 6fd52f0, Apache-2.0).
 * NVIDIA withdrew a stricter version for false positives; this port keeps the
 * narrow rule. The code is a re-implementation, not a copy.
 */

import { StepResultData } from '../types';

/** Results with more characters of rows than this are not checked. */
export const ANSWER_CHECK_MAX_ROW_CHARS = 24_000;
/** Pairwise differences and ratios are derived only for results of at most this many rows. */
export const ANSWER_CHECK_PAIRWISE_MAX_ROWS = 20;
/** Relative tolerance: a cited number within 1% of a supported value is supported. */
export const ANSWER_CHECK_RELATIVE_TOLERANCE = 0.01;

/** A number cited in an answer, with the precision it was written with. */
export interface CitedNumber {
  /** The text as written, for tests and debugging (never logged) */
  raw: string;
  /** The value, suffix applied (`$3.2M` → 3200000; `12%` → 12) */
  value: number;
  /** The unit of the last written digit (`588.8` → 0.1; `0.59k` → 10; `4k` → 1000) */
  step: number;
  /** Written with a percent sign or the word "percent" */
  percent: boolean;
}

export type AnswerCheckOutcome = 'ok' | 'fail' | 'not_applicable';

export interface AnswerCheckResult {
  outcome: AnswerCheckOutcome;
  /** Numbers the answer cites (after the ignore rules) */
  cited: number;
  /** Of those, how many the rows support */
  supported: number;
  /** Why the check did not apply (not_applicable only); safe to log */
  reason?: 'no_data_steps' | 'no_numeric_rows' | 'truncated' | 'oversized';
}

export interface AnswerCheckInput {
  /** The answer text */
  answer: string;
  /** Full structured results of the data steps (up to the 500-row cap), not the 100-row state text */
  steps: StepResultData[];
  /** Numbers here are ignored in the answer */
  question?: string;
  /** SQL that ran; numbers in it are ignored in the answer */
  sql?: string[];
  /** The caveats block; numbers in it are ignored in the answer */
  caveats?: string[];
  /** Extra text whose numbers count as supported (for example Python step output) */
  supportedText?: string[];
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** Spans removed before extraction: dates, times, ordinals, list numbering, references. */
const IGNORED_SPANS: RegExp[] = [
  // ISO dates and year-months: 2024-01-15, 2024-01, 2024/01/15
  /\b\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
  // Day-first or month-first dates: 15/01/2024, 1/15/24, 15.01.2024
  /\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/g,
  // Month and day: "March 5", "Mar 5th, 2024"
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, 'gi'),
  // Day and month: "5 March", "5th of March"
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`, 'gi'),
  // Times: 10:30, 10:30:15
  /\b\d{1,2}:\d{2}(?::\d{2})?\b/g,
  // Ordinals: 1st, 22nd, 3rd, 4th
  /\b\d+(?:st|nd|rd|th)\b/gi,
  // List numbering at the start of a line: "1. ", "2) "
  /^[ \t>*-]*\d+[.)][ \t]/gm,
  // References: #1, Step 2, Q3, FY2024 (letters glued to digits are skipped by the number pattern)
  /#\d+/g,
  /\bsteps?\s+\d+\b/gi,
];

/**
 * A number with an optional sign, currency symbol, thousands separators,
 * decimals and a suffix (%, percent, k/M/B, thousand/million/billion).
 * Numbers glued to letters or other digits (`v2`, `Q3`, `10x`, `1,23`) are not numbers.
 */
const NUMBER_RE =
  /(?<![\p{L}\p{N}_.,/:-])([-\u2212])?([$\u20ac\u00a3\u00a5])?\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s?(%)|\s(percent)\b|(bn|[kKmMbB])(?![\p{L}\p{N}_])|\s(thousand|million|billion)\b)?(?![\p{L}\p{N}_]|[.,]\d|[/:-]\d)/gu;

const SUFFIX_MULTIPLIER: Record<string, number> = {
  k: 1e3,
  thousand: 1e3,
  m: 1e6,
  million: 1e6,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
};

const blank = (text: string, re: RegExp): string => text.replace(re, (m) => ' '.repeat(m.length));

/**
 * The numbers an answer cites, with their written precision. Ignores four-digit
 * years 1900 to 2100, dates, times, ordinals, list numbering, step references,
 * plain integers 0 to 10, and any number whose value appears in `ignoreText`
 * (the question, the SQL, the caveats block).
 */
export function extractNumbers(text: string, ignoreText: string[] = []): CitedNumber[] {
  let cleaned = text ?? '';
  for (const re of IGNORED_SPANS) cleaned = blank(cleaned, re);

  const ignored = new Set<number>();
  for (const t of ignoreText) for (const v of rawNumberValues(t)) ignored.add(v);

  const out: CitedNumber[] = [];
  for (const m of cleaned.matchAll(NUMBER_RE)) {
    const [raw, sign, currency, intPart, frac, pct, pctWord, shortSuffix, longSuffix] = m;
    const suffix = (shortSuffix ?? longSuffix ?? '').toLowerCase();
    const multiplier = suffix ? SUFFIX_MULTIPLIER[suffix] ?? 1 : 1;
    const percent = Boolean(pct || pctWord);
    const digits = intPart.replace(/,/g, '');
    const base = Number(frac ? `${digits}.${frac}` : digits);
    if (!Number.isFinite(base)) continue;
    const decimals = frac ? frac.length : 0;
    const value = (sign ? -1 : 1) * base * multiplier;
    const plain = !currency && !percent && !suffix && !intPart.includes(',') && !frac;

    // Years
    if (plain && digits.length === 4 && base >= 1900 && base <= 2100) continue;
    // Small integers (counts in prose, "top 5")
    if (plain && base <= 10) continue;
    // Numbers taken from the question, the SQL or the caveats
    if (ignored.has(Math.abs(base)) || ignored.has(Math.abs(value))) continue;

    out.push({ raw: raw.trim(), value, step: Math.pow(10, -decimals) * multiplier, percent });
  }
  return out;
}

/** Every number written in a text (question, SQL, caveats, stdout), no ignore rules. */
function rawNumberValues(text: string): number[] {
  const values: number[] = [];
  for (const m of (text ?? '').matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)) {
    const v = Number(m[0].replace(/,/g, ''));
    if (Number.isFinite(v)) values.push(v);
    // "1,234" may also be two numbers in SQL ("IN (1,234)")
    if (m[0].includes(',')) for (const part of m[0].split(/[,.]/)) values.push(Number(part));
  }
  return values;
}

/** A cell as a number, or null. Strings count when they hold a plain decimal (drivers return NUMERIC as text). */
export function numericCell(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(s)) {
      const n = Number(s);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

/**
 * The values an answer may cite: every numeric cell; each step's row count;
 * per numeric column the sum, min, max and average; and, for results of at
 * most 20 rows, pairwise differences and ratios (as a fraction and as a
 * percent, plus percent change) within a column and between numeric columns
 * of the same row, and each cell's share of its column total.
 */
export function supportedValues(steps: StepResultData[]): number[] {
  const values: number[] = [];
  const addRatio = (a: number, b: number) => {
    if (b === 0) return;
    const r = a / b;
    values.push(r, r * 100, (r - 1) * 100);
  };

  for (const step of steps) {
    values.push(step.rowCount, step.rows.length);
    const columnCount = Math.max(step.columns.length, ...step.rows.map((r) => r?.length ?? 0), 0);
    const numeric: Array<Array<number | null>> = step.rows.map((row) =>
      Array.from({ length: columnCount }, (_, c) => numericCell(row?.[c])),
    );
    const small = step.rows.length <= ANSWER_CHECK_PAIRWISE_MAX_ROWS;

    for (let c = 0; c < columnCount; c++) {
      const col = numeric.map((r) => r[c]).filter((v): v is number => v !== null);
      if (col.length === 0) continue;
      values.push(...col);
      const sum = col.reduce((s, v) => s + v, 0);
      values.push(sum, Math.min(...col), Math.max(...col), sum / col.length);
      if (!small) continue;
      for (let i = 0; i < col.length; i++) {
        addRatio(col[i], sum);
        for (let j = i + 1; j < col.length; j++) {
          values.push(col[i] - col[j]);
          addRatio(col[i], col[j]);
          addRatio(col[j], col[i]);
        }
      }
    }

    if (small) {
      for (const row of numeric) {
        const cells = row.filter((v): v is number => v !== null);
        for (let i = 0; i < cells.length; i++) {
          for (let j = i + 1; j < cells.length; j++) {
            values.push(cells[i] - cells[j]);
            addRatio(cells[i], cells[j]);
            addRatio(cells[j], cells[i]);
          }
        }
      }
    }
  }
  return values.filter((v) => Number.isFinite(v));
}

/**
 * A cited number is supported when a supported value, rounded to the cited
 * number's written precision, equals it, or is within 1% of it. Signs are
 * ignored ("fell by 5" cites a difference of -5). A percent may also match a
 * fraction cell (`12%` for 0.12).
 */
export function isSupported(cited: CitedNumber, supported: number[]): boolean {
  const targets: Array<{ t: number; step: number }> = [{ t: Math.abs(cited.value), step: cited.step }];
  if (cited.percent) targets.push({ t: Math.abs(cited.value) / 100, step: cited.step / 100 });
  for (const s of supported) {
    const a = Math.abs(s);
    for (const { t, step } of targets) {
      // Rounding the supported value to the written precision gives the cited value
      if (Math.abs(a - t) <= step / 2 + Number.EPSILON * Math.max(1, a)) return true;
      // Within 1%
      if (a !== 0 && Math.abs(a - t) <= ANSWER_CHECK_RELATIVE_TOLERANCE * a) return true;
    }
  }
  return false;
}

/**
 * Check the answer's numbers against the rows. `fail` only when the rows hold
 * numbers, the answer cites at least one number, and none of them is supported.
 */
export function checkAnswerNumbers(input: AnswerCheckInput): AnswerCheckResult {
  const steps = (input.steps ?? []).filter((s) => s && Array.isArray(s.rows));
  if (steps.length === 0) return { outcome: 'not_applicable', cited: 0, supported: 0, reason: 'no_data_steps' };
  if (steps.some((s) => s.truncated)) return { outcome: 'not_applicable', cited: 0, supported: 0, reason: 'truncated' };

  let chars = 0;
  for (const s of steps) {
    try {
      chars += JSON.stringify(s.rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)).length;
    } catch {
      chars = Number.POSITIVE_INFINITY;
    }
  }
  if (chars > ANSWER_CHECK_MAX_ROW_CHARS) return { outcome: 'not_applicable', cited: 0, supported: 0, reason: 'oversized' };

  const hasNumbers = steps.some((s) => s.rows.some((r) => (r ?? []).some((v) => numericCell(v) !== null)));
  if (!hasNumbers) return { outcome: 'not_applicable', cited: 0, supported: 0, reason: 'no_numeric_rows' };

  const cited = extractNumbers(input.answer, [input.question ?? '', ...(input.sql ?? []), ...(input.caveats ?? [])]);
  const values = supportedValues(steps);
  for (const t of input.supportedText ?? []) values.push(...rawNumberValues(t));
  const supported = cited.filter((c) => isSupported(c, values)).length;

  if (cited.length > 0 && supported === 0) return { outcome: 'fail', cited: cited.length, supported };
  return { outcome: 'ok', cited: cited.length, supported };
}

/**
 * The deterministic answer used when the narrative fails the check twice: a
 * one-line lead, one `column = value` line per row (at most `maxRows` rows in
 * all), then the caveats block.
 */
export function buildRowFallbackAnswer(
  steps: Array<{ stepId: number; data: StepResultData }>,
  caveats: string[],
  maxRows = 10,
): string {
  const lines: string[] = ['Result of the query:', ''];
  let shown = 0;
  let total = 0;
  const multi = steps.length > 1;
  for (const { stepId, data } of steps) {
    total += data.rowCount;
    if (multi && shown < maxRows) lines.push(`Step ${stepId}:`);
    for (const row of data.rows) {
      if (shown >= maxRows) break;
      const cells = data.columns.map((col, i) => `${col} = ${formatCell(row?.[i])}`);
      lines.push(`- ${cells.join(', ')}`);
      shown++;
    }
  }
  if (total > shown) lines.push('', `Showing ${shown} of ${total} rows.`);
  if (caveats.length > 0) {
    lines.push('', '**Caveats**', ...caveats.map((c) => `- ${c}`));
  }
  return lines.join('\n');
}

function formatCell(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}
