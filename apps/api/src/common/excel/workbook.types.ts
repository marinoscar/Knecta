/**
 * The plain description of a Knecta workbook: what the writer takes and what
 * the reader gives back. It knows nothing about semantic models or ontologies.
 */

/** Limits of a workbook, written or read. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ROWS = 20_000;
export const MAX_TOTAL_ROWS = 60_000;
/**
 * All the text that is read from a file: cells, ids and `_knecta`. A file can
 * show one long text in every cell, and the reply to the API holds a copy for
 * each (#1279). Over 650 characters on every one of `MAX_TOTAL_ROWS` rows.
 */
export const MAX_TOTAL_CHARACTERS = 40_000_000;
/** Keys of the `_knecta` sheet; Knecta writes fewer than ten. */
export const MAX_META_ROWS = 100;
/** What the parts of the file unpack to, together (#1279). */
export const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;

/** The columns the writer adds to every sheet, first and last. */
export const CHECK_HEADER = 'Check';
export const ID_HEADER = 'Knecta ID';

/** The hidden sheets. */
export const META_SHEET = '_knecta';
export const LISTS_SHEET = '_lists';

export type HeaderKind = 'required' | 'optional' | 'information';

export interface ColumnSpec {
  /** Stable, for code: 'description'. */
  key: string;
  /** What people see: 'Description'. */
  header: string;
  width: number;
  kind: HeaderKind;
  /** The note on the header. */
  help: string;
  /** Consolas 9. */
  code?: boolean;
  /** A defined name of `WorkbookInput.lists`; strict: a value outside the list is refused. */
  list?: { name: string; strict: boolean };
}

export interface SheetSpec {
  key: string;
  name: string;
  title: string;
  subtitle: string;
  /** Name of the Excel table: 'tblFields'. */
  table: string;
  /** Without Check and Knecta ID: the writer adds them. */
  columns: ColumnSpec[];
  /** Columns after Check that stay in view. */
  frozenColumns: number;
  /** Excel conditions, first true wins. */
  check: Array<{ when: string; message: string }>;
}

export type CellText = string | null;

export interface SheetRow {
  id: string | null;
  /** By column key. */
  cells: Record<string, CellText>;
}

export interface WorkbookInput {
  format: string;
  /** The `_knecta` sheet. */
  meta: Record<string, string>;
  start: { title: string; subtitle: string; steps: [string, string][]; facts: [string, string][] };
  /** `countColumn` is a column key. */
  sheets: Array<{ spec: SheetSpec; description: string; countColumn: string; rows: SheetRow[] }>;
  /** By defined name: fixed values, or the column (by key) of a sheet (by key). */
  lists: Record<string, string[] | { sheet: string; column: string }>;
}

export interface ReadWorkbook {
  meta: Record<string, string>;
  /**
   * By sheet key; an absent sheet is an absent key. `cells` has a key for each
   * column that is in the file only (not for information columns), so a column
   * a person deleted is not the same as a cell they emptied.
   */
  sheets: Record<string, { missingColumns: string[]; rows: Array<SheetRow & { row: number }> }>;
}

export type WorkbookErrorCode =
  | 'workbook_unreadable'
  | 'workbook_too_large'
  | 'workbook_too_complex'
  | 'workbook_process_stopped'
  | 'workbook_too_slow';

const ERROR_MESSAGE: Record<WorkbookErrorCode, string> = {
  workbook_unreadable: 'This file could not be read. Check that it is an Excel workbook (.xlsx) that opens in Excel, and try again.',
  workbook_too_large: `This workbook is too large: at most 10 MB, ${MAX_ROWS.toLocaleString('en-US')} rows on a sheet and ${MAX_TOTAL_ROWS.toLocaleString('en-US')} rows in all, and ${MAX_TOTAL_CHARACTERS / 1_000_000} million characters of text.`,
  workbook_too_complex: 'This workbook needs too much memory to work with. Make it smaller and try again.',
  workbook_process_stopped: 'Working with the workbook stopped unexpectedly. Try again.',
  workbook_too_slow: 'Working with the workbook took too long. Make it smaller and try again.',
};

/** A workbook that could not be written or read, with a code to keep. The message never quotes the file. */
export class WorkbookError extends Error {
  constructor(readonly code: WorkbookErrorCode) {
    super(ERROR_MESSAGE[code]);
    this.name = 'WorkbookError';
  }
}
