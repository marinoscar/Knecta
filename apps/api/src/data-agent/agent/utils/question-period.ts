/**
 * Whether a question names a period (#962). Pure; no I/O, no model call.
 *
 * Three cases, decided in code from the words of the question:
 *
 * - `stated`: the question has time intent (`hasTimeIntent` of the
 *   ambiguous-date guard): a year, a month, a quarter, a relative period
 *   ("last quarter", "this year"), or a time grouping. Nothing here changes
 *   such a question: its period is counted from today and never moved to match
 *   the data (#855, owner rule).
 * - `recency`: the only time words ask for what is newest without a date
 *   ("recent", "recently", "latest", "current", "currently", "now"). That is
 *   not a stated period: there is no calendar period to count from today, so
 *   reading it from the dates the data covers moves nothing the user stated.
 *   It is read as the last complete month the data covers, and the answer says
 *   so. With no stored range it is treated as `none`.
 * - `none`: no period at all. All the data is used, and the answer says so.
 *   "To date" and "so far" belong here: they ask for everything up to today.
 *
 * Never logs anything: the question stays in memory, and the ranges are
 * warehouse values.
 */
import type { FieldTimeRange } from '../../../ontologies/value-index/value-index.types';
import { hasTimeIntent, namesTimeWindow, TECHNICAL } from './ambiguous-date';
import { addDays, endOf, startOf } from './date-expression';
import { plausibleEnds } from './period-coverage';

export type QuestionPeriodKind = 'stated' | 'recency' | 'none';

export interface QuestionPeriod {
  kind: QuestionPeriodKind;
  /** `recency` only: the word of the question, lower case ("recent", "latest", ...). */
  word?: string;
}

const UNIT = '(?:\\d+\\s+)?(?:days?|weeks?|months?|quarters?|years?|hours?)\\b';
/**
 * Recency words. "current month" and "recent weeks" are relative periods
 * counted from today (`hasTimeIntent`), so a word followed by a unit is left alone.
 */
const RECENCY = new RegExp(`\\b(most\\s+recent(?:ly)?|recent(?:ly)?|latest|current(?:ly)?|right\\s+now|as\\s+of\\s+now|now|lately)\\b(?!\\s+${UNIT})`, 'gi');

/** "Now" that opens a sentence or a clause ("Now show ...", "ok, now by region") is not about time. */
function opensSentence(text: string, index: number): boolean {
  const before = text.slice(0, index).trimEnd();
  return before === '' || /(?:[.;:!?,]|\b(?:and|ok|okay|so|then|but))$/i.test(before);
}

function recencyWords(text: string): Array<{ word: string; index: number; length: number }> {
  const found: Array<{ word: string; index: number; length: number }> = [];
  for (const m of text.matchAll(RECENCY)) {
    const word = m[1].toLowerCase().replace(/\s+/g, ' ');
    if (word === 'now' && opensSentence(text, m.index ?? 0)) continue;
    found.push({ word, index: m.index ?? 0, length: m[0].length });
  }
  return found;
}

/** What period the text names. A stated period wins over a recency word beside it. */
export function questionPeriod(text: string | null | undefined): QuestionPeriod {
  const q = String(text ?? '');
  const words = recencyWords(q);
  let rest = q;
  for (const w of [...words].reverse()) rest = `${rest.slice(0, w.index)} ${rest.slice(w.index + w.length)}`;
  if (hasTimeIntent(rest)) return { kind: 'stated' };
  return words.length > 0 ? { kind: 'recency', word: words[0].word } : { kind: 'none' };
}

const WINDOW_WORDS = /\b(?:period|window|time\s*frame|time\s+(?:scope|range|span)|date\s+range)\b/i;

/** True when a line (an assumption of the brief) states a window of time. */
export function statesWindow(line: string): boolean {
  return namesTimeWindow(line) || WINDOW_WORDS.test(line) || recencyWords(line).length > 0;
}

export interface CoveredMonth {
  /** First and last day, ISO. */
  from: string;
  to: string;
  /** "June 2026". */
  label: string;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The last complete month the stored ranges cover, seen from `today`: the
 * month of the latest date any business time field reaches when that date is
 * the last day of its month, else the month before. A month that has not ended
 * today is never returned. Null when no range has a plausible end, or the data
 * starts after the first day of that month.
 *
 * Technical audit columns (`created_at`, `loaded_at`) count only when no other
 * time field has a range: they say when a row was written, not what it is about.
 */
export function lastCompleteMonth(ranges: ReadonlyArray<FieldTimeRange> | null | undefined, today: string): CoveredMonth | null {
  const all = ranges ?? [];
  const business = all.filter((r) => !TECHNICAL.test(r.field));
  let best: { reaches: string; min: string | null } | null = null;
  for (const range of business.length > 0 ? business : all) {
    const { min, max } = plausibleEnds(range, today);
    if (max === null) continue;
    // A column that holds only the first day of each month: its last value stands for the whole month
    const monthly = [range.min, range.max].every((v) => /^\d{4}-\d{2}-01(T00:00:00Z?)?$/.test(v));
    const reaches = monthly ? endOf('month', max) : max;
    if (!best || reaches > best.reaches) best = { reaches, min };
  }
  if (!best) return null;
  const yesterday = addDays(today, -1);
  const reaches = best.reaches < yesterday ? best.reaches : yesterday;
  const to = reaches === endOf('month', reaches) ? reaches : addDays(startOf('month', reaches), -1);
  const from = startOf('month', to);
  if (best.min !== null && best.min > from) return null;
  return { from, to, label: `${MONTHS[Number(to.slice(5, 7)) - 1]} ${to.slice(0, 4)}` };
}

/** "No period was named, so all available data is used." */
export const NO_PERIOD_ASSUMPTION = 'No period was named, so all available data is used.';

/** "Recent was read as June 2026, the last complete month the data covers." */
export function recencyAssumption(word: string, month: CoveredMonth): string {
  return `${capitalize(word)} was read as ${month.label}, the last complete month the data covers.`;
}

/** The word asks for what is newest and no stored range says what the data covers. */
export function recencyUnresolvedAssumption(word: string): string {
  return `${capitalize(word)} could not be read as a period, because the dates the data covers are not known; all available data is used.`;
}

/** `June 2026 (2026-06-01 to 2026-06-30)`: the brief's time scope of a resolved recency word. */
export function monthScope(month: CoveredMonth): string {
  return `${month.label} (${month.from} to ${month.to})`;
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
