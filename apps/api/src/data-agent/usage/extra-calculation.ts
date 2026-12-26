import { STANDARD_RULES, tokenizeSql, type SqlToken } from '../../connections/drivers/read-only-sql';
import { canonicalMetricSql } from '../agent/evidence/metric-equivalence';
import { COMPUTED, UNSURE, type Place, type PlaceOf } from './column-places';
import { onlyShapes } from './select-list';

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

interface Word {
  text: string;
  /** Where a column comes from; null for any other word. */
  place: Place;
}

/** A formula, or a statement, and how the places of its columns are told. Without `placeOf` names alone are compared. */
export interface Source {
  sql: string;
  placeOf?: PlaceOf;
}

const textOf = (tokens: Word[]): string => tokens.map((t) => t.text).join(' ');

/** The formulas in words, the longest first: `SUM(a) / SUM(b)` before the `SUM(a)` it holds. Then by text, so that the order given does not matter. */
const longestFirst = (formulas: Source[]): Word[][] =>
  formulas.map(words).sort((a, b) => b.length - a.length || (textOf(a) < textOf(b) ? -1 : 1));

/**
 * How the statements use a formula: on its own (`used`), only inside a longer
 * one (`part`), or not as it is written (`differs`): with another literal, over
 * the columns of another dataset or over a computed one.
 */
export type FormulaUse = 'used' | 'part' | 'differs';

export interface FormulaUses {
  /** In the order of the formulas. */
  uses: FormulaUse[];
  /** False when a formula was found and the dataset of one of its columns cannot be told, or a text cannot be read. */
  certain: boolean;
}

export function formulaUses(statements: Source[], formulas: Source[]): FormulaUses {
  const uses = formulas.map((): FormulaUse => 'differs');
  try {
    const read = formulas.map(words);
    let certain = true;
    for (const statement of statements.map(words)) {
      let rest = statement;
      // Formulas of the same words are told apart by dataset only: all are looked for before one is taken out
      for (const text of new Set(longestFirst(formulas).map(textOf))) {
        const same = read.flatMap((formula, i) => (textOf(formula) === text ? [i] : []));
        for (const i of same) {
          const at = find(rest, read[i]);
          if (at.length > 0) uses[i] = 'used';
          else if (uses[i] === 'differs' && find(statement, read[i]).length > 0) uses[i] = 'part';
          if (at.some((start) => read[i].some((word, j) => word.place === UNSURE || rest[start + j].place === UNSURE))) certain = false;
        }
        for (const i of same) rest = replaceAll(rest, read[i]);
      }
    }
    return { uses, certain };
  } catch {
    return { uses, certain: false };
  }
}

/** True also when the statement cannot be read: a calculation is never hidden. */
export function hasExtraCalculation(statement: Source, formulas: Source[]): boolean {
  try {
    let tokens = words(statement);
    for (const formula of longestFirst(formulas)) tokens = replaceAll(tokens, formula);
    return !selectLists(tokens.map((t) => t.text)).every((selected) => onlyShapes(selected, METRIC));
  } catch {
    return true;
  }
}

/** The tokens in one spelling, table qualifiers dropped as `metricUsage` drops them; the place of a column keeps what they say. */
function words({ sql, placeOf }: Source): Word[] {
  const tokens = tokenizeSql(canonicalMetricSql(sql), RULES).filter((t) => t.type !== 'comment' && t.value !== '[' && t.value !== ']');
  const isName = (t: SqlToken | undefined) => t?.type === 'word' || t?.type === 'quoted_identifier';
  const spelled = (t: SqlToken) => (t.type === 'quoted_identifier' ? t.value.slice(1, -1).toLowerCase() : t.type === 'word' ? t.value.toLowerCase() : t.value);
  const read = tokens.flatMap((t, i): Word[] => {
    if (t.type === 'dot' || (isName(t) && tokens[i + 1]?.type === 'dot')) return [];
    const text = spelled(t);
    const qualifier = tokens[i - 1]?.type === 'dot' && isName(tokens[i - 2]) ? spelled(tokens[i - 2]) : null;
    return [{ text, place: placeOf && isName(t) ? placeOf(text, qualifier) : null }];
  });
  return withoutZeroGuards(read);
}

/** `a / NULLIF(b, 0)` as `a / b`: the same number wherever there is one. */
function withoutZeroGuards(tokens: Word[]): Word[] {
  const at = tokens.findIndex((t, i) => t.text === '/' && tokens[i + 1]?.text === 'nullif' && tokens[i + 2]?.text === '(');
  if (at < 0) return tokens;
  const open = at + 2;
  const end = closing(tokens, open);
  if (end < 0 || tokens[end - 2].text !== ',' || tokens[end - 1].text !== '0') return [...tokens.slice(0, open), ...withoutZeroGuards(tokens.slice(open))];
  const inner = tokens.slice(open + 1, end - 2);
  // Brackets stay around anything but one call
  const denominator = inner[1]?.text === '(' && closing(inner, 1) === inner.length - 1 ? inner : [tokens[open], ...inner, tokens[end]];
  return [...tokens.slice(0, at + 1), ...denominator, ...withoutZeroGuards(tokens.slice(end + 1))];
}

/** Where the bracket that opens at `open` closes; -1 when it does not. */
function closing(tokens: Word[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].text === '(') depth++;
    else if (tokens[i].text === ')' && --depth === 0) return i;
  }
  return -1;
}

/** The same word, and not a column that is known to be another one, or none. */
const matches = (token: Word | undefined, word: Word): boolean =>
  token?.text === word.text && token.place !== COMPUTED && (typeof token.place !== 'string' || typeof word.place !== 'string' || token.place === word.place);

/** Where a formula starts in the tokens. */
const find = (tokens: Word[], formula: Word[]): number[] =>
  formula.length === 0 ? [] : tokens.flatMap((_, i) => (formula.every((word, j) => matches(tokens[i + j], word)) ? [i] : []));

function replaceAll(tokens: Word[], formula: Word[]): Word[] {
  const starts = new Set(find(tokens, formula));
  const out: Word[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const found = starts.has(i);
    out.push(found ? { text: METRIC, place: null } : tokens[i]);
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
