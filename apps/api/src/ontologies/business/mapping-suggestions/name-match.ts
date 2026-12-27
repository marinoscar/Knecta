/**
 * Comparing names of the business layer with names of a semantic model (BF.9,
 * #1236). Pure text rules, the same for every language and script: no list of
 * business words, only the short forms that data teams write in column names.
 */
import { singularize } from '../business-seed';

/** Short forms in names of tables and fields. */
const SHORT_FORMS: Record<string, string> = {
  acct: 'account', addr: 'address', amt: 'amount', cd: 'code', cntry: 'country', ctry: 'country', cust: 'customer',
  dept: 'department', desc: 'description', descr: 'description', dt: 'date', nbr: 'number',
  nm: 'name', no: 'number', nr: 'number', num: 'number', ord: 'order', pct: 'percent', qty: 'quantity',
  ref: 'reference', tel: 'phone', ts: 'time', usr: 'user', vend: 'vendor',
};

/** Short forms with several common meanings (inventory, production, employer, support): a guess, never enough for `strong`. */
const GUESSED_FORMS: Record<string, string> = { emp: 'employee', inv: 'invoice', prod: 'product', supp: 'supplier' };

/** Words that say what kind of table it is, not what it holds. */
const TABLE_WORDS = new Set([
  'all', 'base', 'data', 'dim', 'dimension', 'fact', 'fct', 'header', 'hdr', 'info', 'list', 'main', 'master', 'mst', 'raw', 'record',
  'src', 'stg', 'table', 'tbl', 'view', 'vw',
]);

/** Words of an identifier: two attributes that differ only in them can still be the same key. */
const IDENTIFIER_WORDS = new Set(['id', 'identifier', 'number', 'code', 'key', 'identificador', 'numero', 'codigo', 'clave']);

/** Words that many fields have: alone they are no evidence. */
const COMMON_WORDS = new Set([...IDENTIFIER_WORDS, 'name', 'date', 'type', 'status', 'description', 'value', 'time', 'nombre', 'fecha', 'tipo', 'estado', 'valor']);

const own = (map: Record<string, string>, word: string): string | undefined => (Object.prototype.hasOwnProperty.call(map, word) ? map[word] : undefined);

/** The words of a name in any script, in lower case and without Latin accents. */
function rawWords(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/([\p{Ll}\p{Nd}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((w) => w.length > 0)
    .map((w) => w.toLowerCase());
}

const wordOf = (raw: string): string => own(SHORT_FORMS, raw) ?? singularize(raw);

/** `ContractEndDt`, `contract_end_dt` and `Contract end date` → contract, end, date. */
export const tokensOf = (name: string): string[] => rawWords(name).map(wordOf);

/** One way to read a name. */
export interface Reading {
  tokens: string[];
  /** Words of `tokens` that are a guess. */
  guessed: string[];
}

/**
 * The ways to read a name. `ordenes` is the plural of `ordene` by the English
 * rule and of `orden` by the Spanish one, and nothing in the name says which,
 * so both are kept. A guessed short form is read as it stands, and as the guess.
 */
export function readingsOf(name: string): Reading[] {
  const raw = rawWords(name);
  const tokens = raw.map(wordOf);
  const out: Reading[] = [{ tokens, guessed: [] }];
  const spanish = raw.map((w, i) => (/^[a-z]{4,}(?<=[dlnrs])es$/.test(w) ? w.slice(0, -2) : tokens[i]));
  if (spanish.some((w, i) => w !== tokens[i])) out.push({ tokens: spanish, guessed: [] });
  const guessed = raw.map((w) => own(GUESSED_FORMS, w));
  if (guessed.some((g) => g !== undefined)) {
    out.push({ tokens: tokens.map((t, i) => guessed[i] ?? t), guessed: guessed.filter((g): g is string => g !== undefined) });
  }
  return out;
}

export const keyOf = (tokens: readonly string[]): string => tokens.join(' ');

/** The words of a table name without those that only say it is a table; all of them when nothing else is left. */
export function withoutTableWords(tokens: string[]): string[] {
  const telling = tokens.filter((t) => !TABLE_WORDS.has(t));
  return telling.length > 0 ? telling : tokens;
}

/** `tokens` without the first of `prefixes` it starts with; never empty. */
export function withoutPrefix(tokens: string[], prefixes: readonly string[][]): string[] {
  for (const p of prefixes) {
    if (p.length > 0 && p.length < tokens.length && p.every((t, i) => tokens[i] === t)) return tokens.slice(p.length);
  }
  return tokens;
}

export const isIdentifierName = (tokens: readonly string[]): boolean => tokens.length > 0 && tokens.every((t) => IDENTIFIER_WORDS.has(t));

export const isCommonName = (tokens: readonly string[]): boolean => tokens.every((t) => COMMON_WORDS.has(t));

/** Every word of `part` is in `whole`. */
export const isWithin = (part: readonly string[], whole: ReadonlySet<string>): boolean => part.length > 0 && part.every((t) => whole.has(t));
