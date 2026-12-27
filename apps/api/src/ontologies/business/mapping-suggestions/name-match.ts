/**
 * Comparing names of the business layer with names of a semantic model (BF.9,
 * #1236). Pure text rules, the same for every language: no list of business
 * words, only the short forms that data teams write in column names.
 */
import { singularize, words } from '../business-seed';

/** Short forms in names of tables and fields. */
const SHORT_FORMS: Record<string, string> = {
  acct: 'account', addr: 'address', amt: 'amount', cd: 'code', cntry: 'country', ctry: 'country', cust: 'customer',
  dept: 'department', desc: 'description', descr: 'description', dt: 'date', emp: 'employee', inv: 'invoice', nbr: 'number',
  nm: 'name', no: 'number', nr: 'number', num: 'number', ord: 'order', pct: 'percent', prod: 'product', qty: 'quantity',
  ref: 'reference', supp: 'supplier', tel: 'phone', ts: 'time', usr: 'user', vend: 'vendor',
};

/** Words that say what kind of table it is, not what it holds. */
const TABLE_WORDS = new Set([
  'all', 'base', 'data', 'dim', 'dimension', 'fact', 'fct', 'header', 'hdr', 'info', 'list', 'main', 'master', 'mst', 'raw', 'record',
  'src', 'stg', 'table', 'tbl', 'view', 'vw',
]);

/** Words of an identifier: two attributes that differ only in them can still be the same key. */
const IDENTIFIER_WORDS = new Set(['id', 'identifier', 'number', 'code', 'key', 'identificador', 'numero', 'codigo', 'clave']);

/** Words that many fields have: alone they are no evidence. */
const COMMON_WORDS = new Set([...IDENTIFIER_WORDS, 'name', 'date', 'type', 'status', 'description', 'value', 'time', 'nombre', 'fecha', 'tipo', 'estado', 'valor']);

/** `ContractEndDt`, `contract_end_dt` and `Contract end date` → contract, end, date. */
export function tokensOf(name: string): string[] {
  const plain = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const split = plain.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return words(split).map((w) => {
    const lower = w.toLowerCase();
    return Object.prototype.hasOwnProperty.call(SHORT_FORMS, lower) ? SHORT_FORMS[lower] : singularize(lower);
  });
}

export const keyOf = (tokens: readonly string[]): string => tokens.join(' ');

/** The words of a table name without those that only say it is a table; all of them when nothing else is left. */
export function tableTokensOf(name: string): string[] {
  const tokens = tokensOf(name);
  const own = tokens.filter((t) => !TABLE_WORDS.has(t));
  return own.length > 0 ? own : tokens;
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
