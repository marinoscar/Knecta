/** What "New ontology" and the imports accept, and what they say otherwise (#1295). */
import { codeText, ONTOLOGY_CODES } from '../excel/excelText';

/** Biggest workbook and biggest ontology document: 10 MB each. */
export const MAX_WORKBOOK_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
/** Biggest package: 20 MB. */
export const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;

export type FileKind = 'excel' | 'yaml' | 'package';

export const tooLargeText = (name: string) => `${name} is larger than 10 MB.`;

/** Why this file cannot be used for this kind, or null. */
export function fileProblem(file: File, kind: FileKind): string | null {
  const isWorkbook = /\.xlsx$/i.test(file.name);
  const isDocument = /\.(ya?ml|json)$/i.test(file.name);
  const isPackage = /\.zip$/i.test(file.name);
  if (kind === 'package') {
    if (!isPackage) return 'Choose a .knecta.zip file.';
    return file.size > MAX_PACKAGE_BYTES ? `${file.name} is larger than 20 MB.` : null;
  }
  if (isPackage) return 'This is a package. Use “Knecta package” above.';
  if (kind === 'excel') {
    if (isDocument) return 'This is a YAML or JSON file. Use “YAML or JSON” above.';
    if (!isWorkbook) return 'Choose an .xlsx file.';
    return file.size > MAX_WORKBOOK_BYTES ? codeText('workbook_too_large', ONTOLOGY_CODES) : null;
  }
  if (isWorkbook) return 'This is an Excel workbook. Use “Excel workbook” above.';
  if (!isDocument) return 'Choose a .yaml, .yml or .json file.';
  return file.size > MAX_IMPORT_BYTES ? tooLargeText(file.name) : null;
}

/** "workplace-safety.xlsx" → "Workplace safety". */
export function nameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]*$/, '').replace(/[-_\s]+/g, ' ').trim();
  return (base.charAt(0).toUpperCase() + base.slice(1)).slice(0, 255);
}
