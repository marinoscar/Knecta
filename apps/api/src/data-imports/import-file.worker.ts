/**
 * The worker thread that reads an import file (#823). SheetJS is synchronous:
 * on the thread of the API it stops every request for as long as it reads.
 *
 * One question at a time, each answered with `result` or `error`; `load` also
 * sends `sheet` as it goes. The rows stay here and are fetched in batches, so
 * the API never holds, or copies, a whole table.
 */
import { parentPort } from 'worker_threads';
import type { WriterColumn } from '../common/utils/duckdb-writer';
import { DataImportsParser, toSafeIdentifier, type SheetRange } from './data-imports.parser';
import type { ColumnDefinition, CsvParseResult, ExcelParseResult, ImportConfig, RangeConfig } from './data-imports.types';

/** Most rows read of one sheet. */
const MAX_SHEET_ROWS = 99999;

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

export type ImportFileRequest =
  | { type: 'preview'; bytes: Uint8Array; fileType: 'csv' | 'excel' }
  | { type: 'range'; bytes: Uint8Array; sheetName: string; range?: RangeConfig; hasHeader?: boolean; limit?: number }
  | { type: 'load'; bytes: Uint8Array; source: ImportSource }
  | { type: 'rows'; table: number; from: number; count: number };

/** What each request is answered with. */
export interface ImportFileResults {
  preview: CsvParseResult | ExcelParseResult;
  range: SheetRange;
  load: ReadTable[];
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

/** A view on the bytes, which were moved here, not a copy. */
const bufferOf = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const definitionsOf = (types: { name: string; type: string }[]): ColumnDefinition[] =>
  types.map(({ name, type }) => ({ sourceName: name, outputName: name, outputType: type as ColumnDefinition['outputType'], include: true }));

function toTable(tableName: string, headerRow: string[], rows: unknown[][], configured: ColumnDefinition[] = []): LoadedTable {
  const definitions = configured.length > 0 ? configured : definitionsOf(parser.detectColumnTypes(headerRow, rows.slice(0, 100)));
  const { columns } = parser.prepareForParquet(headerRow, [], definitions);
  return { tableName, columns, rowCount: rows.length, headerRow, rows, definitions };
}

function load(buffer: Buffer, { fileType, config, csvTableName }: ImportSource): LoadedTable[] {
  const progress = (done: number, total: number) => reply({ type: 'sheet', done, total });
  if (fileType === 'csv') {
    const { result, rows } = parser.readCsv(buffer, config);
    progress(1, 1);
    return [toTable(csvTableName, result.columns.map((c) => c.name), rows, config.columns)];
  }

  // Without a choice of the person, every sheet
  const sheets = config.sheets?.length
    ? config.sheets
    : parser.sheetNames(buffer).map((sheetName) => ({ sheetName, tableName: undefined, range: undefined, hasHeader: true, columns: undefined }));
  const read = parser.excelRangeReader(buffer);
  progress(0, sheets.length);
  return sheets.map(({ sheetName, tableName, range, hasHeader, columns }, index) => {
    const result = read(sheetName, range, hasHeader, MAX_SHEET_ROWS);
    const definitions = config.sheets?.length ? columns : definitionsOf(result.detectedTypes);
    const table = toTable(tableName || toSafeIdentifier(sheetName), result.columns.map((c) => c.name), result.rows, definitions);
    progress(index + 1, sheets.length);
    return { ...table, sheetName };
  });
}

function answer(request: ImportFileRequest): ImportFileResults[keyof ImportFileResults] {
  switch (request.type) {
    case 'preview': {
      const buffer = bufferOf(request.bytes);
      return request.fileType === 'csv' ? parser.parseCsv(buffer) : parser.parseExcelSheets(buffer);
    }
    case 'range':
      return parser.parseExcelRange(bufferOf(request.bytes), request.sheetName, request.range, request.hasHeader, request.limit);
    case 'load':
      loaded = load(bufferOf(request.bytes), request.source);
      return loaded.map(({ tableName, sheetName, columns, rowCount }) => ({ tableName, sheetName, columns, rowCount }));
    case 'rows': {
      const { headerRow, rows, definitions } = loaded[request.table];
      return parser.prepareForParquet(headerRow, rows.slice(request.from, request.from + request.count), definitions).rows;
    }
  }
}

function reply(message: ImportFileReply): void {
  parentPort?.postMessage(message);
}

parentPort?.on('message', (request: ImportFileRequest) => {
  try {
    reply({ type: 'result', result: answer(request) });
  } catch (error) {
    reply({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
});
