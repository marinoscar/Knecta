/**
 * #1134: an import never changes or drops a value without saying so. The reader
 * process, the Parquet writer and DuckDB are real.
 */
import 'reflect-metadata';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import * as XLSX from 'xlsx';
import { DuckDBSession, sqlString } from '../../src/connections/drivers/duckdb.util';
import { writeParquetBatches } from '../../src/common/utils/duckdb-writer';
import { ImportFileReader } from '../../src/data-imports/import-file-reader.service';
import type { ColumnDefinition, CsvParseResult, ImportConfig } from '../../src/data-imports/data-imports.types';

jest.setTimeout(120000);

const reader = new ImportFileReader();
let directory: string;
let files = 0;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'import-keeps-values-'));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function fileWith(content: string | Buffer, extension = 'csv'): Promise<string> {
  const path = join(directory, `${++files}.${extension}`);
  await writeFile(path, content);
  return path;
}

interface Imported {
  types: string[];
  rows: (string | null)[][];
  /** Per column, the values that did not fit its type. */
  unfit: number[];
}

/** A run as the service does it: read in the reader, written to Parquet, read back with DuckDB. */
async function imported(path: string, fileType: 'csv' | 'excel' = 'csv', config: ImportConfig = {}): Promise<Imported> {
  return reader.read(
    async () => path,
    { fileType, config, csvTableName: 'ventas' },
    { signal: new AbortController().signal, onSheet: () => undefined },
    async ({ tables, rows }) => {
      const parquet = join(directory, `${++files}.parquet`);
      const written = await writeParquetBatches(rows(0), tables[0].columns, parquet);
      const session = await DuckDBSession.createInMemory();
      try {
        const from = `read_parquet(${sqlString(parquet)})`;
        const described = await session.query(`DESCRIBE SELECT * FROM ${from}`);
        const read = await session.query(`SELECT COLUMNS(*)::VARCHAR FROM ${from}`);
        return {
          types: described.rows.map((row) => String(row[1])),
          rows: read.rows as (string | null)[][],
          unfit: written.unfit,
        };
      } finally {
        await session.close();
      }
    },
  );
}

/** A CSV of one column `a` (and a row number), with `first` 120 times and then `later`. */
const lateValues = (first: string, ...later: string[]) =>
  ['n,a', ...[...Array<string>(120).fill(first), ...later].map((value, i) => `${i},${value}`)].join('\n') + '\n';

const column = ({ rows }: Imported, index = 0) => rows.map((row) => row[index]);

const chosen = (...types: ColumnDefinition['outputType'][]): ImportConfig => ({
  columns: types.map((outputType, i) => ({ sourceName: `c${i}`, outputName: `c${i}`, outputType, include: true })),
});

describe('a value after the first 100 rows', () => {
  it('keeps 2.75 in a column of whole numbers', async () => {
    const result = await imported(await fileWith(lateValues('3', '2.75')));
    expect(result.types[1]).toBe('DOUBLE');
    expect(column(result, 1).at(-1)).toBe('2.75');
  });

  it('keeps N/A in a column of numbers', async () => {
    const result = await imported(await fileWith(lateValues('3', 'N/A')));
    expect(result.types[1]).toBe('VARCHAR');
    expect(column(result, 1).at(-1)).toBe('N/A');
    expect(column(result, 1)[0]).toBe('3');
  });

  it('keeps 5 after a column of 0 and 1', async () => {
    const result = await imported(await fileWith(lateValues('1', '5')));
    expect(result.types[1]).toBe('BIGINT');
    expect(column(result, 1).at(-1)).toBe('5');
  });
});

describe('a CSV file is read as text', () => {
  it('keeps a leading zero', async () => {
    const result = await imported(await fileWith('a,b\n007,00.5\n008,1.5\n'));
    expect(result.types).toEqual(['VARCHAR', 'VARCHAR']);
    expect(result.rows).toEqual([['007', '00.5'], ['008', '1.5']]);
  });

  it('keeps an ISO date and date-time', async () => {
    const result = await imported(await fileWith('d,t\n2024-03-05,2024-03-05 10:20:30.123456\n2024-12-31,2024-12-31T23:59\n'));
    expect(result.types).toEqual(['DATE', 'TIMESTAMP']);
    expect(result.rows).toEqual([['2024-03-05', '2024-03-05 10:20:30.123456'], ['2024-12-31', '2024-12-31 23:59:00']]);
  });

  it('keeps an integer too large to keep exactly, and a decimal with more digits than a number holds', async () => {
    const result = await imported(await fileWith('a,b\n12345678901234567890,0.1234567890123456789\n1,0.5\n'));
    expect(result.types).toEqual(['VARCHAR', 'VARCHAR']);
    expect(result.rows[0]).toEqual(['12345678901234567890', '0.1234567890123456789']);
  });

  it('converts no thousands separator, currency, percent, formula or date of another form', async () => {
    const values = ['"1,234"', '$5', '50%', '=1+1', '31/12/2024', '3/4/2024', 'Jan 5, 2024', '2024-02-30', '1e5'];
    const header = values.map((_, i) => `c${i}`).join(',');
    const result = await imported(await fileWith(`${header}\n${values.map((v) => (v.includes(' ') ? `"${v}"` : v)).join(',')}\n`));
    expect(result.rows[0]).toEqual(['1,234', '$5', '50%', '=1+1', '31/12/2024', '3/4/2024', 'Jan 5, 2024', '2024-02-30', '1e5']);
  });

  it('reads month-first dates as dates when a day above 12 shows the order', async () => {
    const result = await imported(await fileWith('d\n3/4/2024\n12/31/2024\n'));
    expect(result.types).toEqual(['DATE']);
    expect(column(result)).toEqual(['2024-03-04', '2024-12-31']);
  });
});

describe('a type chosen by a person', () => {
  it('counts the values that do not fit, and rounds none', async () => {
    const path = await fileWith(
      'c0,c1,c2,c3,c4\n' +
        '1,2.5,yes,2024-01-01,2024-01-01 10:00:00\n' +
        '2.75,N/A,5,31/31/2024,soon\n' +
        '9007199254740993,12345678901234567890,0,2024-01-02 10:00:00,2024-01-02\n' +
        '7.00,1e3,,, \n',
    );
    const result = await imported(path, 'csv', chosen('BIGINT', 'DOUBLE', 'BOOLEAN', 'DATE', 'TIMESTAMP'));
    expect(result.rows).toEqual([
      ['1', '2.5', 'true', '2024-01-01', '2024-01-01 10:00:00'],
      [null, null, null, null, null],
      ['9007199254740993', null, 'false', null, '2024-01-02 00:00:00'],
      ['7', '1000.0', null, null, null],
    ]);
    // An empty value is not one that does not fit
    expect(result.unfit).toEqual([1, 2, 1, 2, 1]);
  });

  it('counts nothing when every value fits', async () => {
    const result = await imported(await fileWith('c0\n007\n9223372036854775807\n'), 'csv', chosen('BIGINT'));
    expect(column(result)).toEqual(['7', '9223372036854775807']);
    expect(result.unfit).toEqual([0]);
  });
});

describe('an Excel file', () => {
  const workbook = (rows: unknown[][]) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Ventas');
    return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  };
  const rows = [['codigo', 'monto', 'chico'], ...Array.from({ length: 120 }, () => ['007', 3, 2]), ['008', 2.75, 1e-7]];

  it('keeps text with a leading zero, and types numbers from every row', async () => {
    const result = await imported(await fileWith(workbook(rows), 'xlsx'), 'excel');
    expect(result.types).toEqual(['VARCHAR', 'DOUBLE', 'DOUBLE']);
    expect(result.rows[0]).toEqual(['007', '3.0', '2.0']);
    expect(result.rows.at(-1)).toEqual(['008', '2.75', '1e-07']);
  });

  it('types the columns of a sheet preview from every row, not from the rows shown', async () => {
    const path = await fileWith(workbook(rows), 'xlsx');
    const preview = await reader.previewRange(async () => path, { sheetName: 'Ventas', limit: 50 });
    expect(preview.rows).toHaveLength(50);
    expect(preview.detectedTypes.map(({ type }) => type)).toEqual(['VARCHAR', 'DOUBLE', 'DOUBLE']);
  });
});

it('types the columns of the upload preview from every row', async () => {
  const preview = (await reader.preview(await fileWith(lateValues('3', '2.75')), 'csv')) as CsvParseResult;
  expect(preview.sampleRows).toHaveLength(100);
  expect(preview.columns.map((c) => c.detectedType)).toEqual(['BIGINT', 'DOUBLE']);
});
