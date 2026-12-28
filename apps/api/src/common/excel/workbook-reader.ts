/**
 * Reads a workbook back as rows of text (XL.2, #1259). Pure and synchronous:
 * run it through `WorkbookProcess`, never on the API's thread.
 *
 * Columns are found by their header, never by position. The Check column,
 * formulas and formatting of the file are not used.
 */
import * as XLSX from 'xlsx';
import { CELL_MAX, readCellText } from './cell-text';
import {
  ID_HEADER,
  MAX_FILE_BYTES,
  MAX_META_ROWS,
  MAX_ROWS,
  MAX_TOTAL_CHARACTERS,
  MAX_TOTAL_ROWS,
  META_SHEET,
  WorkbookError,
  type ReadWorkbook,
  type SheetSpec,
} from './workbook.types';
import { assertUnpackedSize } from './zip-sizes';

/** The header row is one of the first ten. */
const HEADER_SEARCH_ROWS = 10;
/** Enough for a header on row 10 and one row over the limit. */
const SHEET_ROWS = MAX_ROWS + HEADER_SEARCH_ROWS + 1;

/** An .xlsx file is a zip archive. SheetJS would read any text as a CSV file. */
const ZIP_START = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function parse(bytes: Buffer, sheets: string[], sheetRows?: number): XLSX.WorkBook {
  try {
    return XLSX.read(bytes, { type: 'buffer', sheets, cellFormula: false, cellHTML: false, cellStyles: false, sheetRows });
  } catch {
    // The library's message can quote the file
    throw new WorkbookError('workbook_unreadable');
  }
}

/** The text a person sees in a cell. */
function textOf(cell: XLSX.CellObject | undefined): string | null {
  if (!cell || cell.v === undefined) return null;
  let text: string;
  if (cell.t === 's') text = String(cell.v);
  // A long number is shown as "1.2E+11" in the general format; keep its digits
  else if (cell.t === 'n' && /^-?[\d.]+E[+-]?\d+$/.test(cell.w ?? '')) text = String(cell.v);
  else text = cell.w ?? String(cell.v).toUpperCase();
  if (text.length > CELL_MAX) throw new WorkbookError('workbook_too_large');
  return readCellText(text);
}

/** Counts the text that goes back to the caller; throws once it is more than a workbook may hold. */
type Keep = <T extends string | null>(text: T) => T;

function textBudget(): Keep {
  let left = MAX_TOTAL_CHARACTERS;
  return (text) => {
    left -= text?.length ?? 0;
    if (left < 0) throw new WorkbookError('workbook_too_large');
    return text;
  };
}

const cellAt = (sheet: XLSX.WorkSheet, r: number, c: number): XLSX.CellObject | undefined =>
  sheet[XLSX.utils.encode_cell({ r, c })];

const named = (header: string) => header.trim().toLowerCase();

interface Header {
  row: number;
  /** Column number by header, lower case; the first of two that are the same. */
  columns: Map<string, number>;
}

/** The first row with every required header; without one, the row that has most of them, to name what is missing. */
function findHeader(sheet: XLSX.WorkSheet, range: XLSX.Range, spec: SheetSpec): { header?: Header; missing: string[] } {
  const required = spec.columns.filter((column) => column.kind === 'required').map((column) => column.header);
  const known = new Set(spec.columns.map((column) => named(column.header)));
  let missing = required;
  for (let row = 0; row < HEADER_SEARCH_ROWS && row <= range.e.r; row++) {
    const columns = new Map<string, number>();
    for (let column = range.s.c; column <= range.e.c; column++) {
      const text = textOf(cellAt(sheet, row, column));
      if (text !== null && !columns.has(named(text))) columns.set(named(text), column);
    }
    const absent = required.filter((header) => !columns.has(named(header)));
    if (absent.length === 0 && [...known].some((header) => columns.has(header))) return { header: { row, columns }, missing: [] };
    if (absent.length < missing.length) missing = absent;
  }
  return { missing };
}

/**
 * The rows after `header` that hold a cell. Deleting rows can leave a range that
 * ends at row 1,048,576: walking it takes seconds for each sheet (#1268).
 */
function rowsAfter(sheet: XLSX.WorkSheet, header: number): number[] {
  const rows = new Set<number>();
  for (const address in sheet) {
    if (address.startsWith('!')) continue;
    const { r } = XLSX.utils.decode_cell(address);
    if (r > header) rows.add(r);
  }
  return [...rows].sort((a, b) => a - b);
}

function readSheet(sheet: XLSX.WorkSheet, spec: SheetSpec, keep: Keep): ReadWorkbook['sheets'][string] {
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
  const { header, missing } = findHeader(sheet, range, spec);
  if (!header) return { missingColumns: missing, rows: [] };

  const found = spec.columns.flatMap((column) => {
    const at = header.columns.get(named(column.header));
    return at === undefined ? [] : [{ ...column, at }];
  });
  const idAt = header.columns.get(named(ID_HEADER));
  const rows: ReadWorkbook['sheets'][string]['rows'] = [];
  for (const r of rowsAfter(sheet, header.row)) {
    const texts = found.map((column) => textOf(cellAt(sheet, r, column.at)));
    if (texts.every((text) => text === null)) continue;
    if (rows.length === MAX_ROWS) throw new WorkbookError('workbook_too_large');
    rows.push({
      row: r + 1,
      id: idAt === undefined ? null : keep(textOf(cellAt(sheet, r, idAt))),
      cells: Object.fromEntries(found.flatMap((column, index) => (column.kind === 'information' ? [] : [[column.key, keep(texts[index])]]))),
    });
  }
  return { missingColumns: [], rows };
}

function readMeta(sheet: XLSX.WorkSheet | undefined, keep: Keep): Record<string, string> {
  if (!sheet?.['!ref']) return {};
  const { e } = XLSX.utils.decode_range(sheet['!ref']);
  const entries: [string, string][] = [];
  for (let r = 0; r <= e.r; r++) {
    const key = textOf(cellAt(sheet, r, 0));
    if (key === null) continue;
    if (entries.length === MAX_META_ROWS) throw new WorkbookError('workbook_too_large');
    entries.push([keep(key), keep(textOf(cellAt(sheet, r, 1)) ?? '')]);
  }
  return Object.fromEntries(entries);
}

/** The rows stopped at `sheetRows`, and the sheet goes on. */
const isCut = (sheet: XLSX.WorkSheet | undefined) =>
  !!sheet?.['!fullref'] && XLSX.utils.decode_range(sheet['!fullref']).e.r >= SHEET_ROWS;

export function readWorkbook(bytes: Buffer, specs: SheetSpec[]): ReadWorkbook {
  if (bytes.length > MAX_FILE_BYTES) throw new WorkbookError('workbook_too_large');
  if (!bytes.subarray(0, ZIP_START.length).equals(ZIP_START)) throw new WorkbookError('workbook_unreadable');

  assertUnpackedSize(bytes);

  const names = [...specs.map((spec) => spec.name), META_SHEET];
  let book = parse(bytes, names, SHEET_ROWS);
  // Formatting alone can make a sheet long. Never drop rows: read it all and count those with text
  if (names.some((name) => isCut(book.Sheets[name]))) book = parse(bytes, names);
  if (!Array.isArray(book.SheetNames) || book.SheetNames.length === 0) throw new WorkbookError('workbook_unreadable');

  const keep = textBudget();
  let total = 0;
  const sheets: ReadWorkbook['sheets'] = {};
  for (const spec of specs) {
    const sheet = book.Sheets[spec.name];
    if (!sheet) continue;
    sheets[spec.key] = readSheet(sheet, spec, keep);
    total += sheets[spec.key].rows.length;
    if (total > MAX_TOTAL_ROWS) throw new WorkbookError('workbook_too_large');
  }
  return { meta: readMeta(book.Sheets[META_SHEET], keep), sheets };
}
