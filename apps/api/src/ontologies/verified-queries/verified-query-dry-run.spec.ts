/** OD.10 (#578): the classified dry run of one verified query; `validate` and revalidation store its `validation`. */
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
      validation: { ok: false, stage: 'dry_run', error: 'bad "x"' },
    });
  });

  it('keeps the stored error at 1000 characters', async () => {
    const result = await run(answering({ ok: false, error: 'x'.repeat(1500) }));
    expect(result.validation).toEqual({ ok: false, stage: 'dry_run', error: `${'x'.repeat(1000)}…` });
  });

  it('takes an unrecognised throw for a connection failure and keeps its text for the routes', async () => {
    await expect(run(throwing(new Error('boom')))).resolves.toEqual({
      outcome: 'transient',
      errorCode: 'connection_failed',
      validation: { ok: false, stage: 'dry_run', error: 'boom' },
    });
  });

  it('never sends a statement that is not read-only', async () => {
    const discovery = answering({ ok: true });
    const result = await run(discovery, 'DROP TABLE t');
    expect(result).toMatchObject({ outcome: 'failed', errorCode: 'read_only_violation', validation: { ok: false, stage: 'read_only' } });
    expect(discovery.validateQuery).not.toHaveBeenCalled();
  });
});
