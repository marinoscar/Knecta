/** What a failed import run stores and sends: Knecta's own sentences, never the text of the storage, DuckDB or a cell. */
import { Logger } from '@nestjs/common';
import { writeParquetBatches } from '../common/utils/duckdb-writer';
import { DataImportsService } from './data-imports.service';
import { ImportFileContentError, ImportFileReadError } from './import-file-reader.service';

jest.mock('../common/utils/duckdb-writer', () => ({
  ...jest.requireActual('../common/utils/duckdb-writer'),
  writeParquetBatches: jest.fn(),
}));

const SECRET = 'secret_value';
const FAILED = 'The import stopped because of a problem on the server. Try again.';

describe('DataImportsService: a run that fails', () => {
  beforeEach(() => void jest.spyOn(Logger.prototype, 'error').mockImplementation());
  afterEach(() => jest.restoreAllMocks());

  /** Runs an import whose reader does `read`; gives the end of the run, what its import stores and the events. */
  async function run(read: (...args: any[]) => Promise<unknown>) {
    const updateMany = jest.fn();
    const events: any[] = [];
    const service = new DataImportsService(
      { dataImport: { findUnique: jest.fn(async () => ({ outputTables: null })) } } as any,
      { get: jest.fn() } as any,
      {} as any,
      { read } as any,
      { publish: (_id: string, event: unknown) => events.push(event) } as any,
    );
    const job = {
      id: 'run-1',
      signal: new AbortController().signal,
      stopReason: undefined,
      prove: jest.fn(),
      advance: jest.fn(),
      stepStarted: jest.fn(),
      stepEnded: jest.fn(),
      end: jest.fn(async (_status: string, options: any) => options.alongside({ dataImport: { updateMany } })),
    };
    const before = { id: 'failure-spec', name: 'Ventas', sourceFileType: 'excel', config: { sheets: [{ sheetName: 'Enero' }] }, connectionId: null };
    await (service as any).runImport(job, { rowsDone: 0, unfitValues: 0 }, { runId: 'run-1', userId: 'user-1', before, replacedRunIds: [] });

    const [status, { errorCode, set }] = job.end.mock.calls[0] as [string, any];
    expect(status).toBe('failed');
    expect(updateMany.mock.calls[0][0].data).toEqual({ status: 'failed', errorMessage: set.errorMessage });
    return { errorCode, errorMessage: set.errorMessage as string, events };
  }

  const sheetGone = "Sheet 'Enero' not found in workbook";
  const readTooSlow = new ImportFileReadError('file_read_too_slow');
  it.each<[string, unknown, string, unknown]>([
    ['the storage or the file system', new Error(`no access to ${SECRET}`), 'import_failed', FAILED],
    ['something that is no error', SECRET, 'import_failed', FAILED],
    ['the library that reads the file', new ImportFileContentError(`bad cell ${SECRET}`), 'import_failed', expect.stringMatching(/^This file could not be read\./)],
    ['a chosen sheet that is not in the file', new ImportFileContentError(sheetGone), 'import_failed', sheetGone],
    ['the reader process', readTooSlow, 'file_read_too_slow', readTooSlow.message],
  ])('stores a sentence of Knecta for a failure of %s', async (_what, error, errorCode, errorMessage) => {
    const failed = await run(() => Promise.reject(error));
    expect(failed).toMatchObject({ errorCode, errorMessage });
    expect(JSON.stringify(failed)).not.toContain(SECRET);
  });

  it('sends a fixed sentence for a table that cannot be converted', async () => {
    (writeParquetBatches as jest.Mock).mockRejectedValue(new Error(`could not convert '${SECRET}'`));
    const failed = await run((_file, _source, _options, use) =>
      use({ tables: [{ tableName: 'enero', sheetName: 'Enero', columns: [], rowCount: 1 }], sheetsWithoutData: 0, rows: jest.fn() }),
    );
    expect(failed).toMatchObject({ errorCode: 'no_table_converted', errorMessage: 'None of the tables of this file could be converted.' });
    expect(failed.events.find((e) => e.type === 'table_error').data).toEqual({ tableName: 'enero', error: 'This table could not be converted.' });
    expect(JSON.stringify(failed)).not.toContain(SECRET);
  });
});
