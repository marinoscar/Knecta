/**
 * Whether a question names a period (#962). Pure; no I/O, no model call.
 *
 * Three cases, decided in code from the words of the question:
 *
 * - `stated`: the question names a window of time: a year, a month, a date, a
 *   quarter or half, a season, a day of the week, a relative period ("last
 *   quarter", "the last few days", "this year", "latest month"), in English or
 *   Spanish (`namesPeriod`). Nothing here changes such a question: its period
 *   is counted from today and never moved to match the data (#855, owner rule).
 * - `recency`: the only time words ask for what is newest without a date
 *   ("recent", "recently", "latest", "current", "currently", "now"). That is
 *   not a stated period: there is no calendar period to count from today, so
 *   reading it from the dates the data covers moves nothing the user stated.
 *   It is read as the last complete month the data covers, and the answer says
 *   so. With no stored range it is treated as `none`. A recency word beside a
 *   time grouping ("recent sales per month") is `stated`: one month cannot be
 *   grouped by month, so the reading is left as written.
 * - `none`: no period at all. All the data is used, and the answer says so.
 *   "To date" and "so far" belong here: they ask for everything up to today.
 *   So does a time grouping alone ("per month", "by year", "trend"): it is a
 *   grain, not a window.
 *
 * This is a word list and it misses periods ("during the turnaround"). It is
 * therefore one of two signals: the scope stage drops a period only when this
 * detector and the model's quote of the question (`quoteStatesPeriod`) both
 * say none was stated. Dropping a stated period is far worse than keeping one
 * the model added, so every doubtful case here is `stated`.
 *
 * Never logs anything: the question stays in memory, and the ranges are
 * warehouse values.
 */
import type { FieldTimeRange } from '../../../ontologies/value-index/value-index.types';
import { hasTimeIntent, namesTimeWindow, TECHNICAL, TIME_GROUPING } from './ambiguous-date';
import { addDays, endOf, startOf } from './date-expression';
import { plausibleEnds } from './period-coverage';

export type QuestionPeriodKind = 'stated' | 'recency' | 'none';

export interface QuestionPeriod {
  kind: QuestionPeriodKind;
  /** `recency` only: the word of the question, lower case ("recent", "latest", ...). */
  word?: string;
}

/** The text without accents ("último" → "ultimo", "año" → "ano"), case kept. */
function unaccent(text: string | null | undefined): string {
  return String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '');
}

const UNIT = '(?:\\d+\\s+)?(?:days?|weeks?|months?|quarters?|years?|hours?)\\b';
/**
 * Recency words. "current month" and "recent weeks" are relative periods
 * counted from today (`namesPeriod`), so a word followed by a unit is left alone.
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

function withoutRecency(text: string): string {
  let rest = text;
  for (const w of recencyWords(text).reverse()) rest = `${rest.slice(0, w.index)} ${rest.slice(w.index + w.length)}`;
  return rest;
}

// ─── Stated windows the shared list (`namesTimeWindow`) does not know ───

const COUNT = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|few|several|couple(?:\\s+of)?)';
const SPAN = '(?:minutes?|hours?|days?|nights?|weeks?|weekends?|fortnights?|months?|quarters?|semesters?|years?|decades?)';
const RELATIVE = '(?:last|past|previous|prior|this|next|current|recent|coming|upcoming|latest|most\\s+recent)';
const WHOLE = '(?:(?:complete|completed|full|whole|entire|calendar|fiscal|financial)\\s+)*';
/** After "may": the modal verb ("this may be", "that may not"), not the month. */
const MODAL = '(?!\\s+(?:be|have|not|also|still|well|need|want|cause|indicate|affect|explain|help|require|result|lead|show|seem|apply|become|vary|differ)\\b)';
const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)days?';
const SEASON = '(?:spring|summer|autumn|fall|winter)';

const ES_COUNT = '(?:\\d+|un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|unos|unas|pocos|pocas|varios|varias)';
const ES_SPAN = '(?:horas?|dias?|noches?|semanas?|quincenas?|mes(?:es)?|bimestres?|trimestres?|cuatrimestres?|semestres?|anos?|decadas?|fin(?:es)?\\s+de\\s+semana)';

/** Tested on text without accents. Case-insensitive unless a pattern says otherwise. */
const STATED_WINDOW: RegExp[] = [
  // "last few days", "past 3 weeks", "this fiscal year", "latest month", "last complete month", "last night"
  new RegExp(`\\b${RELATIVE}\\s+(?:${COUNT}\\s+)?${WHOLE}${SPAN}\\b`, 'i'),
  new RegExp(`\\b(?:last|past)\\s+\\d+\\s*(?:h|hrs?|d|w|wks?|mos?|y|yrs?)\\b`, 'i'),
  // "3 days ago", "a year ago", "a couple of weeks back"
  new RegExp(`\\b(?:${COUNT}|a|an)\\s+${SPAN}\\s+(?:ago|back|earlier)\\b`, 'i'),
  // "May" as a month, only in a time phrase: never the modal verb
  new RegExp(`\\b(?:in|last|this|next|since|during|of|until|till|through|thru|from|to|by|before|after|early|late|mid|for)\\s+may\\b${MODAL}`, 'i'),
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?may\b/i,
  /\bmay\s+(?:\d{1,2}(?:st|nd|rd|th)?|(?:19|20)\d{2}|'\d{2})\b/i,
  // "Sales May vs April": a capital inside a sentence (case-sensitive)
  new RegExp(`(?<=[a-z0-9,]\\s)May\\b${MODAL}`),
  // Days: "last Friday", "on Monday", "tomorrow", "this morning"
  new RegExp(`\\b(?:last|this|next|on|since|until|past|previous)\\s+${WEEKDAY}\\b`, 'i'),
  /\b(?:tomorrow|last\s+night|this\s+(?:morning|afternoon|evening))\b/i,
  // Seasons: "this summer", "in the fall"
  new RegExp(`\\b(?:last|this|next|in|during|past|previous|since)\\s+(?:the\\s+)?${SEASON}\\b`, 'i'),
  // Halves and quarters: "first half", "H1", "1H 2026", "second quarter", "2Q26"
  /\b(?:first|second|1st|2nd)\s+half\b/i,
  /\bh[12]\b/i,
  /\b[12]h\s*'?(?:\d{2}|\d{4})\b/i,
  /\b(?:first|second|third|fourth|1st|2nd|3rd|4th|final)\s+quarter\b/i,
  /\b[1-4]q\s*'?(?:\d{2}|\d{4})\b/i,
  // To date: "year to date", "YTD". Bare "to date" is all the data.
  /\b(?:week|month|quarter|year)[- ]to[- ]date\b/i,
  /\b(?:ytd|mtd|qtd|wtd)\b/i,
  // A comparison of periods counted from today
  /\b(?:year|quarter|month|week)[- ](?:over|on)[- ](?:year|quarter|month|week)\b/i,
  /\b(?:yoy|qoq)\b/i,
  // Dates: ISO, dd/mm/yyyy, mm/yyyy, "FY26", "the 2010s", "week 12"
  /\b\d{4}-\d{1,2}(?:-\d{1,2})?\b/,
  /\b\d{1,2}[/.-]\d{1,2}[/.-](?:\d{2}|\d{4})\b/,
  /\b\d{1,2}\/(?:19|20)\d{2}\b/,
  /\bfy\s*'?\d{2,4}\b/i,
  /\b(?:19|20)\d0s\b/i,
  /\bweek\s+\d{1,2}\b/i,
  // "since last ...", "start of the year", "end of last month"
  /\bsince\s+(?:last|the\s+(?:start|beginning|end|first))\b/i,
  /\b(?:start|beginning|end|middle)\s+of\s+(?:(?:the|this|last|next)\s+)?(?:day|week|month|quarter|year)\b/i,

  // Spanish
  /\b(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre)\b/i,
  new RegExp(`\\b(?:ultim[oa]s?|pasad[oa]s?|est[ea]|estos|estas|proxim[oa]s?|anterior(?:es)?|presente|siguientes?|actual(?:es)?)\\s+(?:${ES_COUNT}\\s+)?${ES_SPAN}\\b`, 'i'),
  new RegExp(`\\b${ES_SPAN}\\s+(?:pasad[oa]s?|anterior(?:es)?|actual(?:es)?|previ[oa]s?|proxim[oa]s?|en\\s+curso|que\\s+viene|entrantes?)\\b`, 'i'),
  new RegExp(`\\bhace\\s+${ES_COUNT}\\s+${ES_SPAN}\\b`, 'i'),
  /\b(?:ayer|anteayer|antier|anoche|hoy)\b/i,
  /\b(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?)\b/i,
  /\b(?:primer|primera|segund[oa]|tercer|cuarto)\s+(?:trimestre|cuatrimestre|semestre|mitad)\b/i,
  /\ben\s+lo\s+que\s+va\b/i,
  /\b(?:est[ea]|el|la|del|en|pasad[oa]|ultim[oa]|proxim[oa])\s+(?:verano|invierno|otono|primavera)\b/i,
];

/**
 * True when the text names a window of time: what the ambiguous-date guard
 * knows (`namesTimeWindow`: a year, a month name, Q1-Q4, "last 3 months",
 * "yesterday") and the windows above. A time grouping alone ("per month",
 * "monthly", "over time") is not one. Accents are ignored.
 */
export function namesPeriod(text: string | null | undefined): boolean {
  const t = unaccent(text);
  return namesTimeWindow(t) || STATED_WINDOW.some((re) => re.test(t));
}

/** What period the text names. A stated period wins over a recency word beside it. */
export function questionPeriod(text: string | null | undefined): QuestionPeriod {
  const q = unaccent(text);
  const words = recencyWords(q);
  const rest = withoutRecency(q);
  if (namesPeriod(rest)) return { kind: 'stated' };
  if (words.length === 0) return { kind: 'none' };
  // "Recent sales per month": a single month cannot be grouped by month, so the reading is left as written
  return hasTimeIntent(rest) ? { kind: 'stated' } : { kind: 'recency', word: words[0].word };
}

// ─── The model's quote of the question ───

/** Lower case, no accents, every run of anything but letters and digits as one space. */
function plain(text: string | null | undefined): string {
  return unaccent(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** True when the quote is in one of the texts, whole words, whatever the case, accents, punctuation or spacing. */
export function quotedFrom(quote: string | null | undefined, texts: ReadonlyArray<string | null | undefined>): boolean {
  const q = plain(quote);
  return q !== '' && texts.some((t) => ` ${plain(t)} `.includes(` ${q} `));
}

const GRAIN = [
  ...TIME_GROUPING.map((re) => new RegExp(re.source, 'gi')),
  /\b(?:por|cada)\s+(?:hora|dia|semana|mes|trimestre|semestre|ano)\b/gi,
  /\b(?:diari[oa]s?|semanal(?:es|mente)?|mensual(?:es|mente)?|trimestral(?:es|mente)?|anual(?:es|mente)?|tendencias?|evolucion|historic[oa]s?)\b/gi,
];
/** Everything up to today: not a period. */
const ALL_DATA = /\b(?:to\s+date|so\s+far|all[- ]time|ever|always|overall|historical(?:ly)?|hasta\s+(?:la\s+fecha|hoy|ahora)|siempre)\b/gi;
const FILLER = new Set(
  'the a an of in for per by on at over across and or each every all as is are was to up until from with data time times total most very more el la los las de del en por y a al'.split(' '),
);

/**
 * True when words quoted from the question state a period. The quote is the
 * model's (`periodWords` of the brief); the caller has checked it is in the
 * user's text (`quotedFrom`). It states a period when the detector knows it as
 * one, or when it holds a word that is neither a recency word, a time
 * grouping, "to date" nor filler: a phrase code cannot read ("during the
 * turnaround") counts, so that a stated period is never dropped. "Recently",
 * "per month" and "to date" alone do not count: the detector's own reading of
 * the question stands.
 */
export function quoteStatesPeriod(quote: string | null | undefined): boolean {
  const q = withoutRecency(unaccent(quote));
  if (namesPeriod(q)) return true;
  let rest = q.replace(ALL_DATA, ' ');
  for (const re of GRAIN) rest = rest.replace(re, ' ');
  return (rest.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => !FILLER.has(w));
}

// ─── Assumption lines ───

/** A window by name: "time frame", "date range", "reporting period", "no period was specified". A bare "window" or "period" is not one ("the return window"). */
const WINDOW_PHRASE =
  /\b(?:time\s*(?:frame|window|period|scope|range|span)|date\s+(?:range|window)|(?:reporting|analysis|review|comparison|look-?back)\s+(?:period|window)|(?:trailing|rolling)\s+\d+|no\s+(?:\w+\s+){0,2}period)\b/i;
/** A recency window: "the latest data", "the most recent available period". "Current wells" is not one. */
const RECENCY_WINDOW =
  /\b(?:latest|most\s+recent|recent|current)\s+(?:(?:available|complete|completed|full)\s+)*(?:data|period|records?|snapshot|values?|figures?|results?|readings?)\b/i;

/**
 * True when a line (an assumption of the brief) states a window of time: a
 * calendar period ("November 2026", "the last 90 days", "the latest month",
 * "the last complete month") or a recency window ("the latest data"). A line
 * that only defines something ("Current wells are those with status active.",
 * "returns made within the return window.") is not one. In doubt the line is kept.
 */
export function statesWindow(line: string): boolean {
  return namesPeriod(line) || WINDOW_PHRASE.test(line) || RECENCY_WINDOW.test(unaccent(line));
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
