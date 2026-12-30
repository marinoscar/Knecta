/**
 * The text of a spreadsheet cell: what it can hold, how a long one is cut and
 * how one is read back. Pure functions, shared by the workbook writer and
 * reader and by the answers download.
 */

/** Excel holds at most this many UTF-16 units per cell. */
export const CELL_MAX = 32_767;

/** The ending of a text the workbook writer cut. */
export const CUT_MARK = '[cut by Knecta: too long for a cell]';

/** `text`, or its start and `ending` when it is longer than a cell. Never half of a surrogate pair. */
export function cutText(text: string, ending: string = CUT_MARK): string {
  if (text.length <= CELL_MAX) return text;
  return text.slice(0, CELL_MAX - ending.length).replace(/[\uD800-\uDBFF]$/, '') + ending;
}

/** Control characters (not tab and line breaks), U+FFFE, U+FFFF and halves of a surrogate pair. */
const NOT_IN_XML = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** What the workbook writer puts into a cell for a stored text. */
export function textForCell(text: string): string {
  return cutText(text.replace(/\r\n?/g, '\n').replace(NOT_IN_XML, ''));
}

/** `_x0041_` in a text means a character to Excel; this keeps the text as it is. */
export const literal = (text: string) => text.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_');

/**
 * The text of a cell as the workbook reader gives it: `\n` line breaks, nothing
 * blank at the end, `null` when there is nothing. An importer compares a cell
 * with `readCellText(textForCell(stored))`.
 */
export function readCellText(text: string): string | null {
  const clean = text.replace(/\r\n?/g, '\n').replace(/_x000D_/g, '\n').trimEnd();
  return clean === '' ? null : clean;
}
