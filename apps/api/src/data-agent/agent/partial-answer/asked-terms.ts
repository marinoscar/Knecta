/**
 * Numbers and periods of a question as values, for the check of a statement
 * (BF.6, mode `on`). Pure. What is not listed here is not read: the check then
 * goes by the words alone, and refuses what they do not give.
 */
import { addDays, addMonths, type DateUnit, endOf, startOf } from '../utils/date-expression';

/** Lower case, without accents. */
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

/** "One" is left out: it is an article more often than a number. */
const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90,
  dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15, veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, noventa: 90,
};
const WORD = Object.keys(NUMBER_WORDS).join('|');
const NUMBER = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?|\\b(?:${WORD})\\b)(?:\\s*(%|k\\b)|\\s+(thousand|mil|million|millon|millions|millones)\\b)?`, 'g');

/** Every number of a text: "1,000", "10k", "1.5 million", "ten", "20%" (as 20 and 0.2). */
export function numbersIn(text: string): number[] {
  return [...plain(text).matchAll(NUMBER)].flatMap(([, written, sign, scale]) => {
    const n = NUMBER_WORDS[written] ?? Number(written.replace(/,/g, ''));
    if (sign === '%') return [n, n / 100];
    // Rounded: 1.1 million is 1100000, not 1100000.0000000001
    return [sign === 'k' ? Math.round(n * 1e3) : scale ? Math.round(n * (/^mil$|^thousand$/.test(scale) ? 1e3 : 1e6)) : n];
  });
}

/** A period the question asks for: first and last day, and the days a query may write for its ends. */
export interface AskedWindow {
  from: string;
  to: string;
  ends: Set<string>;
}

const UNITS: Array<[RegExp, DateUnit]> = [
  [/^(?:days?|dias?)$/, 'day'],
  [/^(?:weeks?|semanas?)$/, 'week'],
  [/^(?:months?|mes(?:es)?)$/, 'month'],
  [/^(?:quarters?|trimestres?)$/, 'quarter'],
  [/^(?:years?|anos?)$/, 'year'],
];
const UNIT = '(days?|dias?|weeks?|semanas?|months?|mes(?:es)?|quarters?|trimestres?|years?|anos?)\\b';
const unitOf = (word: string): DateUnit => UNITS.find(([re]) => re.test(word))![1];
const ORDINAL: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, primer: 1, segundo: 2, tercer: 3, cuarto: 4, '1st': 1, '2nd': 2, '3rd': 3, '4th': 4 };
const ORDINALS = `(${Object.keys(ORDINAL).join('|')})`;
const YEAR = '((?:19|20)\\d\\d)';

function step(day: string, unit: DateUnit, n: number): string {
  if (unit === 'day' || unit === 'week') return addDays(day, n * (unit === 'week' ? 7 : 1));
  return addMonths(day, n * { month: 1, quarter: 3, year: 12 }[unit])!;
}

type AddWindow = (from: string, to: string, more?: string[]) => void;

function relativeWindows(t: string, today: string, add: AddWindow): void {
  const whole = (unit: DateUnit, n: number) => {
    const start = startOf(unit, today);
    add(step(start, unit, -n), addDays(start, -1));
  };
  const back = (unit: DateUnit, n: number) => {
    const from = step(today, unit, -n);
    add(from, today, [addDays(from, 1)]);
  };
  for (const [, unit] of [...t.matchAll(new RegExp(`\\b(?:last|previous|past|prior|ultim[oa])\\s+${UNIT}`, 'g')), ...t.matchAll(new RegExp(`\\b${UNIT}\\s+(?:pasad[oa]|anterior)\\b`, 'g'))]) {
    whole(unitOf(unit), 1);
    back(unitOf(unit), 1);
  }
  for (const [, count, unit] of t.matchAll(new RegExp(`\\b(?:last|previous|past|ultim[oa]s)\\s+(\\d+|${WORD})\\s+${UNIT}`, 'g'))) {
    const n = NUMBER_WORDS[count] ?? Number(count);
    if (n > 0 && n <= 1000) {
      whole(unitOf(unit), n);
      back(unitOf(unit), n);
    }
  }
  for (const [, unit] of t.matchAll(new RegExp(`\\b(?:this|current|est[ea])\\s+${UNIT}`, 'g'))) add(startOf(unitOf(unit), today), endOf(unitOf(unit), today), [today, addDays(today, 1)]);
}

/**
 * The periods a text names, counted from `today`: last or this unit, the last
 * N units (whole ones and back from today), a half or a quarter of a year.
 * Empty when it names another one, or one counted from a day that is not given.
 */
export function askedWindows(text: string, day: string | null | undefined): AskedWindow[] {
  const t = plain(text);
  const out: AskedWindow[] = [];
  // The end may be written as the day after it
  const add: AddWindow = (from, to, more = []) => {
    out.push({ from, to, ends: new Set([from, to, addDays(to, 1), ...more]) });
  };
  if (day) relativeWindows(t, day, add);
  const months = (year: string, first: number, count: number) => {
    const from = addMonths(`${year}-01-01`, first)!;
    add(from, addDays(addMonths(from, count)!, -1));
  };
  for (const [, n, year] of t.matchAll(new RegExp(`\\b${ORDINALS}\\s+(?:half|semestre)\\s+(?:of\\s+|de\\s+|del\\s+)?${YEAR}`, 'g'))) if (ORDINAL[n] <= 2) months(year, (ORDINAL[n] - 1) * 6, 6);
  for (const [, n, year] of t.matchAll(new RegExp(`\\bh([12])\\s*(?:of\\s+)?${YEAR}`, 'g'))) months(year, (Number(n) - 1) * 6, 6);
  for (const [, n, year] of t.matchAll(new RegExp(`\\b${ORDINALS}\\s+(?:quarter|trimestre)\\s+(?:of\\s+|de\\s+|del\\s+)?${YEAR}`, 'g'))) months(year, (ORDINAL[n] - 1) * 3, 3);
  for (const [, n, year] of t.matchAll(new RegExp(`\\bq([1-4])\\s*(?:of\\s+)?${YEAR}`, 'g'))) months(year, (Number(n) - 1) * 3, 3);
  return out;
}
