import { ReadOnlyViolationError } from '../../../../connections/drivers/read-only-sql';
import { runValidatedQuery, EXECUTOR_ROW_CAP, formatWarehouseMetrics } from '../validated-query';

const timings = (over: Partial<{ connectMs: number | null; elapsedMs: number; reused: boolean }> = {}) => ({
  connectMs: 0,
  elapsedMs: 5,
  reused: true,
  pooled: true,
  ...over,
});

function makeDiscovery() {
  return {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: timings({ elapsedMs: 3 }) }),
    executeQuery: jest.fn().mockResolvedValue({
      data: { columns: ['n'], rows: [[1]], rowCount: 1, truncated: false },
      timings: timings({ elapsedMs: 7 }),
    }),
  };
}

describe('runValidatedQuery (validate then full)', () => {
  it('dry-runs, then executes exactly once with the row cap', async () => {
    const discovery = makeDiscovery();
    const repair = jest.fn();
    const out = await runValidatedQuery({
      discoveryService: discovery as any,
      connectionId: 'c',
      databaseName: 'db',
      sql: 'SELECT 1 AS n',
      repair,
    });

    expect(out.ok).toBe(true);
    expect(discovery.validateQuery).toHaveBeenCalledWith('c', 'SELECT 1 AS n', 'db');
    expect(discovery.executeQuery).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery).toHaveBeenCalledWith('c', 'SELECT 1 AS n', EXECUTOR_ROW_CAP, 'db');
    expect(repair).not.toHaveBeenCalled();
    expect(out.metrics).toEqual({
      validateMs: 3,
      connectMs: 0,
      executeMs: 7,
      rows: 1,
      truncated: false,
      reused: true,
      validateSkipped: false,
      repaired: false,
    });
  });

  it('repairs once after a failed dry run, validates the repair, then executes it', async () => {
    const discovery = makeDiscovery();
    discovery.validateQuery
      .mockResolvedValueOnce({ data: { ok: false, error: 'column "nme" does not exist' }, timings: timings({ connectMs: 40, reused: false }) })
      .mockResolvedValueOnce({ data: { ok: true }, timings: timings() });
    const repair = jest.fn().mockResolvedValue('SELECT name FROM t');
    const onValidationError = jest.fn();

    const out = await runValidatedQuery({
      discoveryService: discovery as any,
      connectionId: 'c',
      sql: 'SELECT nme FROM t',
      repair,
      onValidationError,
    });

    expect(repair).toHaveBeenCalledWith('SELECT nme FROM t', 'column "nme" does not exist');
    expect(onValidationError).toHaveBeenCalledWith('column "nme" does not exist', 'SELECT nme FROM t');
    expect(discovery.validateQuery).toHaveBeenNthCalledWith(2, 'c', 'SELECT name FROM t', undefined);
    expect(discovery.executeQuery).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery.mock.calls[0][1]).toBe('SELECT name FROM t');
    expect(out).toMatchObject({ ok: true, sql: 'SELECT name FROM t', repaired: true });
    expect(out.metrics).toMatchObject({ connectMs: 40, reused: false, repaired: true, validateMs: 10 });
  });

  it('stops with the error when the repaired SQL still fails its dry run (never runs it)', async () => {
    const discovery = makeDiscovery();
    discovery.validateQuery
      .mockResolvedValueOnce({ data: { ok: false, error: 'syntax error at end of input' }, timings: timings() })
      .mockResolvedValueOnce({ data: { ok: false, error: 'relation "x" does not exist' }, timings: timings() });
    const repair = jest.fn().mockResolvedValue('SELECT * FROM x');

    const out = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT', repair });

    expect(repair).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery).not.toHaveBeenCalled();
    expect(out).toMatchObject({ ok: false, stage: 'validate', error: 'relation "x" does not exist', repaired: true });
  });

  it('stops with the original error when the repair returns nothing or throws', async () => {
    for (const repair of [jest.fn().mockResolvedValue(''), jest.fn().mockRejectedValue(new Error('LLM down'))]) {
      const discovery = makeDiscovery();
      discovery.validateQuery.mockResolvedValueOnce({ data: { ok: false, error: 'bad column' }, timings: timings() });
      const out = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT x', repair });
      expect(out).toMatchObject({ ok: false, stage: 'validate', error: 'bad column', repaired: false });
      expect(discovery.executeQuery).not.toHaveBeenCalled();
    }
  });

  it('treats a read-only violation as a failed dry run; the repair is validated again', async () => {
    const discovery = makeDiscovery();
    discovery.validateQuery
      .mockRejectedValueOnce(new ReadOnlyViolationError('INTO'))
      .mockRejectedValueOnce(new ReadOnlyViolationError('DELETE'));
    const repair = jest.fn().mockResolvedValue('DELETE FROM t');

    const out = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT * INTO x FROM t', repair });

    expect(out).toMatchObject({ ok: false, stage: 'validate' });
    expect(!out.ok && out.error).toContain('read-only');
    expect(discovery.executeQuery).not.toHaveBeenCalled();
  });

  it('does not repair on a connection failure during the dry run', async () => {
    const discovery = makeDiscovery();
    discovery.validateQuery.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    const repair = jest.fn();
    const out = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT 1', repair });
    expect(out).toMatchObject({ ok: false, stage: 'execute', error: 'connect ECONNREFUSED' });
    expect(repair).not.toHaveBeenCalled();
  });

  it('passes truncation through and reports an execution error', async () => {
    const discovery = makeDiscovery();
    discovery.executeQuery.mockResolvedValueOnce({
      data: { columns: ['n'], rows: Array(500).fill([1]), rowCount: 500, truncated: true },
      timings: timings({ connectMs: null, reused: false }),
    });
    const ok = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT n FROM big', repair: jest.fn() });
    expect(ok.metrics).toMatchObject({ rows: 500, truncated: true, connectMs: null });
    expect(formatWarehouseMetrics(ok.metrics)).toContain('500 rows (truncated)');

    discovery.executeQuery.mockRejectedValueOnce(new Error('canceling statement due to statement timeout'));
    const failed = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT 1', repair: jest.fn() });
    expect(failed).toMatchObject({ ok: false, stage: 'execute', error: 'canceling statement due to statement timeout' });
  });
});
