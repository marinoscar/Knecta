/**
 * CSV cells for the downloads (benchmark scorecard, answers).
 *
 * Cells are quoted when needed, and a text cell that starts with `=`, `+`,
 * `-`, `@`, tab or carriage return is prefixed with `'` so a spreadsheet does
 * not run it as a formula.
 *
 * So is a formula character that follows `;`, a tab or a line break inside the
 * text, with only spaces or quotes between (#1040): a spreadsheet set to
 * another separator can start a new cell there. Numbers stay as they are.
 */
export type CsvCell = string | number | boolean | null | undefined;

export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  let text = value.replace(/([;\t\r\n][ "]*)([=+\-@])/g, "$1'$2");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
