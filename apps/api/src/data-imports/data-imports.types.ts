import type { LeftBehindCode } from '../common/jobs/live-rows';

/** Events of the live view of a run. `progress`: the run as `GET runs/:runId` returns it; it comes first, and again after each change. */
export type DataImportEventType =
  | 'progress'
  | 'phase_start'
  | 'phase_complete'
  | 'table_start'
  | 'table_complete'
  | 'table_error'
  | 'run_complete'
  | 'run_error';

/** Why a run ended without a result: `run_error.data.code`, and `errorCode` of a failed run's progress. */
export type ImportRunErrorCode =
  | 'import_failed'
  | 'no_table_converted'
  | ImportFileErrorCode
  | 'cancelled'
  | LeftBehindCode;

/** `data` of a `run_error` event. */
export interface ImportRunError {
  code: ImportRunErrorCode;
  message: string;
}

export interface DataImportStreamEvent {
  type: DataImportEventType;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: any;
  timestamp: string;
}

/**
 * Range configuration for selecting a sub-region of a spreadsheet sheet.
 */
export interface RangeConfig {
  startRow: number;
  endRow?: number;
  startCol: number;
  endCol?: number;
}

/**
 * Column definition as detected or configured by the user.
 */
export interface ColumnDefinition {
  sourceName: string;
  outputName: string;
  outputType: 'VARCHAR' | 'INTEGER' | 'BIGINT' | 'DOUBLE' | 'BOOLEAN' | 'DATE' | 'TIMESTAMP';
  include: boolean;
}

/**
 * Sheet-level configuration for Excel imports.
 */
export interface SheetConfig {
  sheetName: string;
  tableName?: string;  // Optional user override for output table name
  range?: RangeConfig;
  hasHeader: boolean;
  columns?: ColumnDefinition[];
}

/**
 * Import configuration stored in the DataImport.config JSONB field.
 */
export interface ImportConfig {
  // CSV options
  delimiter?: string;
  hasHeader?: boolean;
  encoding?: string;
  skipRows?: number;
  columns?: ColumnDefinition[];
  // Excel options (multiple sheets)
  sheets?: SheetConfig[];
}

/**
 * Per-sheet info returned during Excel structure discovery.
 */
export interface ExcelSheetInfo {
  name: string;
  rowCount: number;
  colCount: number;
  hasMergedCells: boolean;
}

/**
 * Result of parsing a CSV file.
 */
export interface CsvParseResult {
  type: 'csv';
  detectedDelimiter: string;
  detectedEncoding: string;
  hasHeader: boolean;
  columns: Array<{ name: string; detectedType: string }>;
  sampleRows: unknown[][];
  rowCountEstimate: number;
}

/**
 * Result of parsing an Excel file (structure only — no data rows).
 */
export interface ExcelParseResult {
  type: 'excel';
  sheets: ExcelSheetInfo[];
}

/** Why a file could not be read. */
export type ImportFileErrorCode =
  /** It needs more memory than its reader may use. */
  | 'file_too_complex'
  | 'file_reader_stopped'
  /** Over 40 seconds for an upload or a preview, while a person waits; over 30 minutes for a run. */
  | 'file_read_too_slow'
  | 'file_unreadable';

/** Of a file that could not be read at upload. `errorCode` is absent on older imports. */
export interface FailedParseResult {
  type: 'csv' | 'excel';
  error: string;
  errorCode?: ImportFileErrorCode;
}

/** A table that a run of the import would make, with its final name. */
export interface PlannedTable {
  tableName: string;
  /** Absent for a CSV file. */
  sheetName?: string;
}

/**
 * Structured output table metadata persisted after a successful import.
 */
export interface OutputTable {
  tableName: string;
  sheetName?: string;
  s3Key: string;
  rowCount: number;
  sizeBytes: number;
  connectionId?: string;
  /** `unfitValues`: values the column's type could not hold, left empty. Absent when none (#1134). */
  columns: Array<{ name: string; type: string; unfitValues?: number }>;
}
