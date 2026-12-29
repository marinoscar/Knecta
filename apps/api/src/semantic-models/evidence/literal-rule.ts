/**
 * The literal rule (#1346, spec section 5.3). Every literal becomes `?`, with
 * one exception: the text a filter compares with a column that may show its
 * values (`VocabularyColumn.keepsValues`). In what other people queried there
 * is no exception (`EvidenceVocabulary.keepsValues`, #1349). Pure.
 */
import { literalsIn } from '../../common/sql/sql-text';
import type { EvidenceVocabulary, VocabularyColumn } from './vocabulary';

export const REPLACED = '?';

const STRING_TYPES = new Set(['single_quote_string', 'double_quote_string', 'string']);
/** Numbers and dates are always replaced, also when they are written as text: "$1,200", "45%", "(555) 123-4567". */
const NO_LETTERS = /^[^\p{L}]*\p{N}[^\p{L}]*$/u;
/** "January 5, 2026", "Sept 2025". */
const MONTH_DATE = /(?<!\p{L})(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)(?:uary|ruary|ch|il|ust|ember|tember|ober)?(?!\p{L})[\s.,'-]*\d/iu;
const NUMBER_LIKE = /^\s*[-+]?[\d.,]*\d[\d\s.,:/+-]*(?:T[\d:.]+)?(?:Z|[+-][\d:]+)?\s*$/i;
const DATE_LIKE = /(?:^|\D)(?:19|20)\d{2}[-/. ]?(?:0?[1-9]|1[0-2])(?:\D|$)|\d{1,2}[-/. ]\p{L}{3,9}[-/. ,]+\d{2,4}|(?:^|\D)(?:19|20)\d{6}(?:\D|$)/iu;

/**
 * The SQL of a filter value that may be shown, or null: it is replaced. Beside
 * the rule of its column, a value with an `@`, a quote, a backslash or a
 * control character is replaced: an address in a status column is somebody's,
 * and the others are written in more than one way.
 */
export function shownValue(node: any, column: VocabularyColumn, vocabulary: EvidenceVocabulary): string | null {
  if (!column.keepsValues || !STRING_TYPES.has(node?.type) || typeof node.value !== 'string') return null;
  const value: string = node.value;
  if (value.length === 0 || value.length > vocabulary.maxLiteralLength || NO_LETTERS.test(value) || NUMBER_LIKE.test(value) || DATE_LIKE.test(value) || MONTH_DATE.test(value) || /[@'\\\p{Cc}]/u.test(value)) return null;
  return `'${value}'`;
}

/** Whether a finished expression holds no literal but the allowed ones, read from its text. */
export function holdsOnly(expression: string, allowed: readonly string[]): boolean {
  const literals = literalsIn(expression);
  return literals !== null && literals.every((l) => allowed.includes(l));
}
