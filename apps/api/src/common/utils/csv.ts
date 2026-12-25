/**
 * CSV cells for the downloads (benchmark scorecard, answers).
 *
 * Cells are quoted when needed, and a text cell that starts with `=`, `+`,
 * `-`, `@`, tab or carriage return is prefixed with `'` so a spreadsheet does
 * not run it as a formula.
 */
export type CsvCell = string | number | boolean | null | undefined;

export function csvCell(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
