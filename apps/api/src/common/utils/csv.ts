export type CsvValue = string | number | boolean | null | undefined;

/**
 * One cell of a CSV file, quoted when needed. A text that starts with `=`,
 * `+`, `-`, `@`, tab or carriage return is prefixed with `'`, so a spreadsheet
 * does not run it as a formula.
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
