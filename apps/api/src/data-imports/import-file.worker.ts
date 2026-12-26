/**
 * The process that reads an import file (#823), started by
 * `import-file-reader.service.ts`. SheetJS is synchronous: in the API process it
 * stops every request for as long as it reads, and a file that needs too much
 * memory ends the process. Here it ends this one only.
 *
 * One question at a time, each answered with `result` or `error`; `load` also
 * sends `sheet` as it goes. The rows stay here and are fetched in batches, so
 * the API never holds, or copies, a whole table.
 */
import { readFileSync, writeFileSync } from 'fs';
import type { WriterColumn } from '../common/utils/duckdb-writer';
import { DataImportsParser, tablesOfSheets, type SheetRange } from './data-imports.parser';
import type { ColumnDefinition, CsvParseResult, ExcelParseResult, ImportConfig, RangeConfig } from './data-imports.types';

export interface ImportSource {
  fileType: 'csv' | 'excel';
  config: ImportConfig;
  /** The table of a CSV file; a sheet gives its own name. */
  csvTableName: string;
}

export interface ReadTable {
  tableName: string;
  sheetName?: string;
  columns: WriterColumn[];
  rowCount: number;
}

export interface ReadTables {
  /** Of the sheets that have data. */
  tables: ReadTable[];
  /** Sheets, or ranges of them, with nothing to import: no header and no row. */
  sheetsWithoutData: number;
}

export type ImportFileRequest =
  | { type: 'preview'; path: string; fileType: 'csv' | 'excel' }
  | { type: 'range'; path: string; sheetName: string; range?: RangeConfig; hasHeader?: boolean; limit?: number }
  | { type: 'load'; path: string; source: ImportSource }
  | { type: 'rows'; table: number; from: number; count: number };

/** What each request is answered with. */
export interface ImportFileResults {
  preview: CsvParseResult | ExcelParseResult;
  range: SheetRange;
  load: ReadTables;
  rows: Record<string, unknown>[];
}

export type ImportFileReply =
  | { type: 'sheet'; done: number; total: number }
  | { type: 'result'; result: ImportFileResults[keyof ImportFileResults] }
  | { type: 'error'; message: string };

interface LoadedTable extends ReadTable {
  headerRow: string[];
  rows: unknown[][];
  definitions: ColumnDefinition[];
}

const parser = new DataImportsParser();
let loaded: LoadedTable[] = [];

const definitionsOf = (types: { name: string; type: string }[]): ColumnDefinition[] =>
  types.map(({ name, type }) => ({ sourceName: name, outputName: name, outputType: type as ColumnDefinition['outputType'], include: true }));

/** Without a choice of columns, the types guessed from every row. */
function toTable(tableName: string, headerRow: string[], rows: unknown[][], detected: { name: string; type: string }[], chosen: ColumnDefinition[] = []): LoadedTable {
  const definitions = chosen.length > 0 ? chosen : definitionsOf(detected);
  const { columns } = parser.prepareForParquet(headerRow, [], definitions);
  return { tableName, columns, rowCount: rows.length, headerRow, rows, definitions };
}

function load(buffer: Buffer, { fileType, config, csvTableName }: ImportSource): LoadedTable[] {
  const progress = (done: number, total: number) => reply({ type: 'sheet', done, total });
  if (fileType === 'csv') {
    const { result, rows } = parser.readCsv(buffer, config);
    progress(1, 1);
    const detected = result.columns.map(({ name, detectedType }) => ({ name, type: detectedType }));
    return [toTable(csvTableName, result.columns.map((c) => c.name), rows, detected, config.columns)];
  }

  // Without a choice of the person, every sheet
  const sheets = config.sheets?.length
    ? config.sheets
    : parser.sheetNames(buffer).map((sheetName) => ({ sheetName, tableName: undefined, range: undefined, hasHeader: true, columns: undefined }));
  const tables = tablesOfSheets(sheets);
  const read = parser.excelRangeReader(buffer);
  progress(0, sheets.length);
  return sheets.map(({ sheetName, range, hasHeader, columns }, index) => {
    const result = read(sheetName, range, hasHeader, Infinity);
    const table = toTable(tables[index].tableName, result.columns.map((c) => c.name), result.rows, result.detectedTypes, columns);
    progress(index + 1, sheets.length);
    return { ...table, sheetName };
  });
}

function answer(request: ImportFileRequest): ImportFileResults[keyof ImportFileResults] {
  switch (request.type) {
    case 'preview': {
      const buffer = readFileSync(request.path);
      return request.fileType === 'csv' ? parser.parseCsv(buffer) : parser.parseExcelSheets(buffer);
    }
    case 'range':
      return parser.parseExcelRange(readFileSync(request.path), request.sheetName, request.range, request.hasHeader, request.limit);
    case 'load': {
      const read = load(readFileSync(request.path), request.source);
      loaded = read.filter(({ headerRow }) => headerRow.length > 0);
      return {
        tables: loaded.map(({ tableName, sheetName, columns, rowCount }) => ({ tableName, sheetName, columns, rowCount })),
        sheetsWithoutData: read.length - loaded.length,
      };
    }
    case 'rows': {
      const { headerRow, rows, definitions } = loaded[request.table];
      return parser.prepareForParquet(headerRow, rows.slice(request.from, request.from + request.count), definitions).rows;
    }
  }
}

const parent = process.ppid;

function reply(message: ImportFileReply): void {
  // Between two sheets this is the only sign that the API is gone
  if (process.ppid !== parent) process.exit();
  process.send?.(message);
}

process.on('disconnect', () => process.exit());

try {
  // When the container runs out of memory, the kernel is to end this process and not the API
  writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
  // Not Linux
}

process.on('message', (request: ImportFileRequest) => {
  try {
    reply({ type: 'result', result: answer(request) });
  } catch (error) {
    reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
});
