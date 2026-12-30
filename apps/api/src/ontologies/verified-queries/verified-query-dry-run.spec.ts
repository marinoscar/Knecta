/** OD.10 (#578): the classified dry run of one verified query; `validate` and revalidation store its `validation`. */
import { DatasetStatementRefusedError } from '../../semantic-models/sources/dataset-statement';
import { dryRunVerifiedQuery } from './verified-query-dry-run';

const connection = { connectionId: 'c1', databaseName: 'warehouse', dbType: 'postgresql' };
const SQL = 'SELECT 1';

const answering = (data: object) => ({ validateQuery: jest.fn(async () => ({ data, timings: {} })) });
const throwing = (error: unknown) => ({ validateQuery: jest.fn(async () => Promise.reject(error)) });
const run = (discovery: { validateQuery: jest.Mock }, sql = SQL) => dryRunVerifiedQuery(discovery as never, connection, sql);

describe('dryRunVerifiedQuery', () => {
  it('passes', async () => {
    const discovery = answering({ ok: true });
    await expect(run(discovery)).resolves.toEqual({ outcome: 'ok', validation: { ok: true, stage: 'dry_run', method: 'explain' } });
    expect(discovery.validateQuery).toHaveBeenCalledWith('c1', SQL, 'warehouse');
  });

  it('reports a skipped dry run, which is not a pass', async () => {
    await expect(run(answering({ ok: true, skipped: true }))).resolves.toEqual({
      outcome: 'skipped',
      validation: { ok: true, stage: 'dry_run', method: 'explain', skipped: true },
    });
  });

  it.each([
    ['42703', 'failed', 'query_failed'],
    ['42501', 'transient', 'permission_denied'],
    ['57014', 'transient', 'timeout'],
    ['57P01', 'transient', 'connection_failed'],
    ['53200', 'transient', 'warehouse_unavailable'],
  ])('classifies a refused statement %s', async (code, outcome, errorCode) => {
    await expect(run(answering({ ok: false, error: 'bad "x"', code }))).resolves.toEqual({
      outcome,
      errorCode,
      engineCode: code,
      // The text of the database is kept only when it judged the statement
      validation: { ok: false, stage: 'dry_run', error: outcome === 'failed' ? 'bad "x"' : expect.stringMatching(/^The database did not judge the statement: [^"]+\.$/) },
    });
  });

  it('keeps the stored error at 1000 characters', async () => {
    const result = await run(answering({ ok: false, error: 'x'.repeat(1500) }));
    expect(result.validation).toEqual({ ok: false, stage: 'dry_run', error: `${'x'.repeat(1000)}…` });
  });

  it('takes an unrecognised throw for a connection failure and does not pass its text on', async () => {
    await expect(run(throwing(new Error('boom')))).resolves.toEqual({
      outcome: 'transient',
      errorCode: 'connection_failed',
      validation: { ok: false, stage: 'dry_run', error: 'The database did not judge the statement: the connection failed.' },
    });
  });

  it('never sends a statement that is not read-only', async () => {
    const discovery = answering({ ok: true });
    const result = await run(discovery, 'DROP TABLE t');
    expect(result).toMatchObject({ outcome: 'failed', errorCode: 'read_only_violation', validation: { ok: false, stage: 'read_only' } });
    expect(discovery.validateQuery).not.toHaveBeenCalled();
  });

  describe('a statement of a model with query datasets (#675)', () => {
    it.each(['TABLE_NOT_A_DATASET', 'STATEMENT_NOT_READ', 'DATASET_REFERENCE_NOT_SUPPORTED', 'DATASET_NAME_REDEFINED'])(
      'a refusal the wrapped dry run answers with (%s) keeps its code, and the routes get the same failed validation',
      async (code) => {
        const out = await run(answering({ ok: false, error: 'The statement was not sent.', code }));
        expect(out).toEqual({
          outcome: 'failed',
          errorCode: 'query_failed',
          refusal: { code, datasets: [] },
          validation: { ok: false, stage: 'dry_run', error: 'The statement was not sent.' },
        });
      },
    );

    it.each(['QUERY_DATASET_FAILS', 'QUERY_NOT_READ_ONLY', 'QUERY_DATASET_NOT_SUPPORTED_YET', 'QUERY_DATASET_OTHER_CONNECTION', 'QUERY_DATASET_ENGINE_NOT_SUPPORTED'] as const)(
      'a refusal that is thrown (%s) keeps its code and its datasets',
      async (code) => {
        const error = new DatasetStatementRefusedError({ code, datasets: ['top_customers'], problemCodes: [], message: 'The dataset "top_customers" cannot be read.' });
        const out = await run(throwing(error));
        expect(out.refusal).toEqual({ code, datasets: ['top_customers'] });
        expect(out.validation).toEqual({ ok: false, stage: 'dry_run', error: 'The dataset "top_customers" cannot be read.' });
      },
    );

    it('an engine code is no refusal', async () => {
      expect((await run(answering({ ok: false, error: 'column does not exist', code: '42703' }))).refusal).toBeUndefined();
    });
  });
});
