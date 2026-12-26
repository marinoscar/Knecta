import * as XLSX from 'xlsx';
import type {
  RangeConfig,
  ColumnDefinition,
  CsvParseResult,
  ExcelParseResult,
  ExcelSheetInfo,
  ImportConfig,
  PlannedTable,
} from './data-imports.types';
import type { WriterColumn } from '../common/utils/duckdb-writer';

// ─── Helpers ───────────────────────────────────────────────────────────────

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
const COMMON_DATE_RE = /^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}$/;
const INTEGER_RE = /^-?\d+$/;
const FLOAT_RE = /^-?\d+\.\d+$/;
const BOOL_VALUES = new Set(['true', 'false', '1', '0', 'yes', 'no']);

/** The rows of a sheet or of a range of it, at most `limit`. */
export interface SheetRange {
  columns: Array<{ name: string; detectedType: string }>;
  rows: unknown[][];
  totalRows: number;
  detectedTypes: Array<{ name: string; type: string }>;
}

/**
 * Convert a numeric range config to an XLSX A1-style range string.
 * e.g. { startRow: 0, endRow: 9, startCol: 0, endCol: 4 } → 'A1:E10'
 */
function toA1Range(range: RangeConfig, maxRow?: number, maxCol?: number): string {
  const r1 = range.startRow;
  const c1 = range.startCol;
  const r2 = range.endRow ?? maxRow ?? 1048575;
  const c2 = range.endCol ?? maxCol ?? 16383;

  // XLSX uses 0-based row/col in the range object for utils.decode_range
  const xlsxRange: XLSX.Range = {
    s: { r: r1, c: c1 },
    e: { r: r2, c: c2 },
  };
  return XLSX.utils.encode_range(xlsxRange);
}

/** Formatting alone gives a sheet a size, but no table (#907). */
function hasValue(sheet: XLSX.WorkSheet): boolean {
  for (const address in sheet) {
    // `z` is a cell without a value; an error is read as none
    if (address[0] !== '!' && sheet[address].t !== 'z' && sheet[address].t !== 'e') return true;
  }
  return false;
}

/**
 * Try to detect the encoding heuristically.
 * Only UTF-8 (with or without BOM) and Latin-1 are checked; others default to UTF-8.
 */
function detectEncoding(buffer: Buffer): string {
  // Check for UTF-8 BOM
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return 'UTF-8-BOM';
  }
  // Check for UTF-16 BOM
  if ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff)) {
    return 'UTF-16';
  }
  return 'UTF-8';
}

/**
 * Reads CSV and Excel files. Synchronous, and slow for a large file: the API
 * uses it only inside the reader process of `ImportFileReader` (#823), so this
 * file loads nothing of Nest.
 */
export class DataImportsParser {
  // ─── CSV ────────────────────────────────────────────────────────────────

  /**
   * Auto-detect delimiter (comma, semicolon, tab, pipe) by trying each
   * and picking the one that gives the most consistent column count across rows.
   * Returns a full parse result with column names and sample rows.
   */
  parseCsv(
    buffer: Buffer,
    config?: { delimiter?: string; hasHeader?: boolean; encoding?: string; skipRows?: number },
  ): CsvParseResult {
    return this.readCsv(buffer, config).result;
  }

  /** `parseCsv`, with every data row. */
  readCsv(
    buffer: Buffer,
    config?: { delimiter?: string; hasHeader?: boolean; encoding?: string; skipRows?: number },
  ): { result: CsvParseResult; rows: unknown[][] } {
    const detectedEncoding = detectEncoding(buffer);
    const text = buffer.toString('utf8').replace(/^\ufeff/, ''); // strip BOM

    // Auto-detect or use provided delimiter
    const detectedDelimiter = config?.delimiter ?? this.detectDelimiter(text);
    const hasHeader = config?.hasHeader ?? true;
    const skipRows = config?.skipRows ?? 0;

    // Parse using XLSX (handles quoting, escaping correctly)
    const wb = XLSX.read(text, { type: 'string', FS: detectedDelimiter });
    const sheetName = wb.SheetNames[0];
    const sheet = wb.Sheets[sheetName];

    // sheet_to_json with header:1 gives raw 2D array
    const allRows: unknown[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });

    // Apply skipRows
    const dataRows = allRows.slice(skipRows);

    // Extract header
    let headerRow: string[] = [];
    let sampleStart = 0;

    if (hasHeader && dataRows.length > 0) {
      headerRow = (dataRows[0] as unknown[]).map((cell, idx) =>
        cell != null ? String(cell).trim() : `col_${idx}`,
      );
      sampleStart = 1;
    } else {
      // Auto-generate column names
      const colCount = dataRows.length > 0 ? (dataRows[0] as unknown[]).length : 0;
      headerRow = Array.from({ length: colCount }, (_, i) => `col_${i}`);
    }

    const rows = dataRows.slice(sampleStart);
    const sampleRows = rows.slice(0, 100);

    // Detect types for each column
    const detectedTypes = this.detectColumnTypes(headerRow, sampleRows);

    const columns = headerRow.map((name, idx) => ({
      name,
      detectedType: detectedTypes[idx]?.type ?? 'VARCHAR',
    }));

    return {
      rows,
      result: {
        type: 'csv',
        detectedDelimiter,
        detectedEncoding: config?.encoding ?? detectedEncoding,
        hasHeader,
        columns,
        sampleRows,
        rowCountEstimate: rows.length,
      },
    };
  }

  /**
   * Try each candidate delimiter and choose the one yielding the most
   * consistent (lowest std-dev) column count across lines.
   */
  private detectDelimiter(text: string): string {
    const candidates = [',', ';', '\t', '|'];
    const lines = text.split('\n').slice(0, 20).filter((l) => l.trim().length > 0);

    if (lines.length === 0) return ',';

    let bestDelimiter = ',';
    let bestScore = Infinity;

    for (const delim of candidates) {
      const counts = lines.map((line) => line.split(delim).length);
      const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
      const variance = counts.reduce((sum, c) => sum + Math.pow(c - mean, 2), 0) / counts.length;
      // Prefer higher column counts with lower variance
      const score = variance / Math.max(1, mean);

      if (score < bestScore && mean > 1) {
        bestScore = score;
        bestDelimiter = delim;
      }
    }

    return bestDelimiter;
  }

  // ─── Excel ──────────────────────────────────────────────────────────────

  /**
   * Parse an Excel workbook and return sheet metadata without loading all data.
   */
  parseExcelSheets(buffer: Buffer): ExcelParseResult {
    const open = this.sheetOpener(buffer, { sheetStubs: true });
    const sheets: ExcelSheetInfo[] = this.sheetNames(buffer).map((name) => {
      const sheet = open(name)!;
      const ref = hasValue(sheet) ? sheet['!ref'] : undefined;
      let rowCount = 0;
      let colCount = 0;

      if (ref) {
        const range = XLSX.utils.decode_range(ref);
        rowCount = range.e.r - range.s.r + 1;
        colCount = range.e.c - range.s.c + 1;
      }

      const hasMergedCells = Array.isArray(sheet['!merges']) && sheet['!merges'].length > 0;

      return { name, rowCount, colCount, hasMergedCells };
    });

    return { type: 'excel', sheets };
  }

  sheetNames(buffer: Buffer): string[] {
    return XLSX.read(buffer, { type: 'buffer', bookSheets: true }).SheetNames;
  }

  /**
   * Opens one sheet at a time: all sheets of a large workbook together take
   * several times the memory. Only the zip formats (.xlsx) can do that; an
   * .xls file is read whole, once.
   */
  private sheetOpener(buffer: Buffer, options: XLSX.ParsingOptions = {}): (name: string) => XLSX.WorkSheet | undefined {
    const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b;
    let whole: XLSX.WorkBook | undefined;
    return (name) => {
      if (isZip) return XLSX.read(buffer, { ...options, type: 'buffer', sheets: name }).Sheets[name];
      whole ??= XLSX.read(buffer, { ...options, type: 'buffer' });
      return whole.Sheets[name];
    };
  }

  /**
   * Parse a specific sheet and optional range from an Excel buffer.
   * Returns column names, sample rows and detected types.
   */
  parseExcelRange(
    buffer: Buffer,
    sheetName: string,
    range?: RangeConfig,
    hasHeader = true,
    limit = 50,
  ): SheetRange {
    return this.excelRangeReader(buffer)(sheetName, range, hasHeader, limit);
  }

  /** `parseExcelRange` for several sheets of one file. */
  excelRangeReader(buffer: Buffer): (sheetName: string, range?: RangeConfig, hasHeader?: boolean, limit?: number) => SheetRange {
    const open = this.sheetOpener(buffer);
    return (sheetName, range, hasHeader = true, limit = 50) => this.readRange(open(sheetName), sheetName, range, hasHeader, limit);
  }

  private readRange(
    sheet: XLSX.WorkSheet | undefined,
    sheetName: string,
    range: RangeConfig | undefined,
    hasHeader: boolean,
    limit: number,
  ): SheetRange {
    if (!sheet) {
      throw new Error(`Sheet '${sheetName}' not found in workbook`);
    }

    // Determine sheet dimensions
    const sheetRef = sheet['!ref'];
    let maxRow: number | undefined;
    let maxCol: number | undefined;
    if (sheetRef) {
      const sheetRange = XLSX.utils.decode_range(sheetRef);
      maxRow = sheetRange.e.r;
      maxCol = sheetRange.e.c;
    }

    const rangeStr = range ? toA1Range(range, maxRow, maxCol) : undefined;

    const allRows: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: null,
      range: rangeStr,
    });
    // A sheet formatted down to its last row says it is that long: up to a million blank rows
    while (allRows.length > 0 && allRows[allRows.length - 1].every((cell) => cell === null)) allRows.pop();

    let headerRow: string[] = [];
    let dataRows: unknown[][];

    if (hasHeader && allRows.length > 0) {
      headerRow = (allRows[0] as unknown[]).map((cell, idx) =>
        cell != null ? String(cell).trim() : `col_${idx}`,
      );
      dataRows = allRows.slice(1);
    } else {
      const colCount = allRows.length > 0 ? (allRows[0] as unknown[]).length : 0;
      headerRow = Array.from({ length: colCount }, (_, i) => `col_${i}`);
      dataRows = allRows;
    }

    const totalRows = dataRows.length;
    const sampleRows = dataRows.slice(0, limit);
    const detectedTypes = this.detectColumnTypes(headerRow, sampleRows);

    const columns = headerRow.map((name, idx) => ({
      name,
      detectedType: detectedTypes[idx]?.type ?? 'VARCHAR',
    }));

    return { columns, rows: sampleRows, totalRows, detectedTypes };
  }

  // ─── Type detection ──────────────────────────────────────────────────────

  /**
   * Heuristic column type detection based on sampling row values.
   */
  detectColumnTypes(
    columnNames: string[],
    rows: unknown[][],
  ): Array<{ name: string; type: string }> {
    return columnNames.map((name, colIdx) => {
      const values = rows
        .map((row) => (Array.isArray(row) ? row[colIdx] : undefined))
        .filter((v) => v != null && String(v).trim() !== '');

      if (values.length === 0) {
        return { name, type: 'VARCHAR' };
      }

      const type = this.inferType(values);
      return { name, type };
    });
  }

  private inferType(values: unknown[]): string {
    const strs = values.map((v) => String(v).trim().toLowerCase());

    // Check boolean first (small set)
    if (strs.every((s) => BOOL_VALUES.has(s))) {
      return 'BOOLEAN';
    }

    // Check integer
    if (strs.every((s) => INTEGER_RE.test(s))) {
      return 'BIGINT';
    }

    // Check float
    if (strs.every((s) => INTEGER_RE.test(s) || FLOAT_RE.test(s))) {
      return 'DOUBLE';
    }

    // Check ISO date / datetime
    const strsFull = values.map((v) => String(v).trim());
    if (strsFull.every((s) => ISO_DATETIME_RE.test(s))) {
      return 'TIMESTAMP';
    }
    if (strsFull.every((s) => ISO_DATE_RE.test(s) || COMMON_DATE_RE.test(s))) {
      return 'DATE';
    }

    return 'VARCHAR';
  }

  // ─── Parquet preparation ─────────────────────────────────────────────────

  /**
   * Convert parsed data to the format expected by writeParquet().
   * Applies column renames and type overrides from config.
   */
  prepareForParquet(
    headerRow: string[],
    rows: unknown[][],
    columnOverrides?: ColumnDefinition[],
  ): { columns: WriterColumn[]; rows: Record<string, unknown>[] } {
    // Build a lookup from sourceName → override config
    const overrideMap = new Map<string, ColumnDefinition>();
    if (columnOverrides) {
      for (const col of columnOverrides) {
        overrideMap.set(col.sourceName, col);
      }
    }

    // Determine active columns
    const activeColumns: Array<{ sourceIdx: number; outputName: string; outputType: string }> = [];

    for (let idx = 0; idx < headerRow.length; idx++) {
      const sourceName = headerRow[idx];
      const override = overrideMap.get(sourceName);

      if (override && !override.include) {
        continue; // Column excluded by user
      }

      activeColumns.push({
        sourceIdx: idx,
        outputName: override?.outputName ?? sourceName,
        outputType: override?.outputType ?? 'VARCHAR',
      });
    }

    const writerColumns: WriterColumn[] = activeColumns.map((c) => ({
      outputName: c.outputName,
      outputType: c.outputType,
    }));

    const outputRows: Record<string, unknown>[] = rows.map((row) => {
      const obj: Record<string, unknown> = {};
      for (const col of activeColumns) {
        obj[col.outputName] = Array.isArray(row) ? (row[col.sourceIdx] ?? null) : null;
      }
      return obj;
    });

    return { columns: writerColumns, rows: outputRows };
  }
}

/**
 * A human-readable name as a safe SQL identifier: letters, digits and
 * underscores, with underscores for spaces.
 */
export function toSafeIdentifier(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/^_+|_+$/g, '')
    .slice(0, 63);
}

const MAX_TABLE_NAME = 63;

/** `name`, or with the first suffix `_2`, `_3`, … that gives a name not in `taken`. */
function freeName(name: string, taken: Set<string>): string {
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name.slice(0, MAX_TABLE_NAME - `_${n}`.length)}_${n}`;
  return free;
}

/**
 * The table of each sheet, in the order given and never two of one name (#907):
 * a table is a file named after it. The names people chose come first, then the
 * ones of the sheets; of equal names the first keeps it and the others get a
 * suffix, which never takes the name of another sheet.
 */
export function tablesOfSheets(sheets: Array<{ sheetName: string; tableName?: string }>): Array<{ sheetName: string; tableName: string }> {
  const wanted = sheets.map(({ sheetName, tableName }) => tableName || toSafeIdentifier(sheetName) || 'sheet');
  const taken = new Set<string>();
  const names: string[] = [];
  const keepWanted = (index: number) => {
    if (taken.has(wanted[index])) return;
    taken.add((names[index] = wanted[index]));
  };
  sheets.forEach(({ tableName }, index) => tableName && keepWanted(index));
  sheets.forEach(({ tableName }, index) => !tableName && keepWanted(index));
  return sheets.map(({ sheetName }, index) => {
    if (names[index] === undefined) taken.add((names[index] = freeName(wanted[index], taken)));
    return { sheetName, tableName: names[index] };
  });
}

/** The table of a CSV file, by the name of its import. */
export const csvTableName = (importName: string): string => toSafeIdentifier(importName) || 'data';

/**
 * The tables a run of an import would make now, or null while the sheets of its
 * file are not known. A sheet without a value makes none, but keeps its turn in
 * the naming, as in the run: it changes no other name.
 */
export function plannedTables(dataImport: { name: string; sourceFileType: string; config: unknown; parseResult: unknown }): PlannedTable[] | null {
  if (dataImport.sourceFileType === 'csv') return [{ tableName: csvTableName(dataImport.name) }];
  const found = (dataImport.parseResult as Partial<ExcelParseResult> | null)?.sheets;
  const chosen = (dataImport.config as ImportConfig | null)?.sheets;
  const sheets = chosen?.length ? chosen : found?.map(({ name }) => ({ sheetName: name }));
  if (!sheets) return null;
  const empty = new Set(found?.filter(({ rowCount }) => rowCount === 0).map(({ name }) => name));
  return tablesOfSheets(sheets).filter(({ sheetName }) => !empty.has(sheetName));
}
