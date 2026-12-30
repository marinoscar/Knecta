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
    expect(out).toMatchObject({ ok: false, stage: 'execute', error: 'The database did not judge the statement: the connection failed.' });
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
    expect(failed).toMatchObject({ ok: false, stage: 'execute', error: 'The database did not judge the statement: the statement timed out.' });
  });

  it.each(['validateQuery', 'executeQuery'] as const)('gives the text of a lost connection to the error log only (%s)', async (call) => {
    const discovery = makeDiscovery();
    discovery[call].mockRejectedValue(Object.assign(new Error('password authentication failed for user "secret_name"'), { code: '28P01' }));
    const onFailure = jest.fn();
    const onExecuted = jest.fn();
    const out = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT 1', repair: jest.fn(), onFailure, onExecuted });

    expect(JSON.stringify([out, onExecuted.mock.calls])).not.toContain('secret_name');
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('secret_name'), code: '28P01' }));
  });
});

describe('runValidatedQuery — metric conformance repair (DA4.4)', () => {
  const issue = 'apply net_revenue = SUM(x)';

  it('sends the query back once and runs the repaired SQL after its dry run', async () => {
    const discovery = makeDiscovery();
    const repair = jest.fn().mockResolvedValue('SELECT SUM(x) AS net_revenue FROM t');
    const conformance = jest.fn((sql: string) => (sql.includes('SUM(y)') ? issue : null));
    const out = await runValidatedQuery({
      discoveryService: discovery as any,
      connectionId: 'c',
      sql: 'SELECT SUM(y) AS net_revenue FROM t',
      repair,
      conformance,
    });
    expect(out.ok).toBe(true);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledWith('SELECT SUM(y) AS net_revenue FROM t', issue);
    // Checked once, on the SQL that passed its dry run; the repaired SQL is not checked again
    expect(conformance).toHaveBeenCalledTimes(1);
    expect(discovery.validateQuery).toHaveBeenCalledTimes(2);
    expect(discovery.executeQuery).toHaveBeenCalledWith('c', 'SELECT SUM(x) AS net_revenue FROM t', EXECUTOR_ROW_CAP, undefined);
    expect(out.ok && out.conformanceRepair).toBe('repaired');
    expect(out.repaired).toBe(true);
  });

  it('runs the original SQL when the repair returns nothing or fails its dry run', async () => {
    for (const fixed of [null, 'SELECT broken']) {
      const discovery = makeDiscovery();
      discovery.validateQuery
        .mockResolvedValueOnce({ data: { ok: true }, timings: timings() })
        .mockResolvedValueOnce({ data: { ok: false, error: 'syntax error' }, timings: timings() });
      const repair = jest.fn().mockResolvedValue(fixed);
      const out = await runValidatedQuery({
        discoveryService: discovery as any,
        connectionId: 'c',
        sql: 'SELECT SUM(y) AS net_revenue FROM t',
        repair,
        conformance: () => issue,
      });
      expect(out.ok).toBe(true);
      expect(repair).toHaveBeenCalledTimes(1);
      expect(discovery.executeQuery).toHaveBeenCalledWith('c', 'SELECT SUM(y) AS net_revenue FROM t', EXECUTOR_ROW_CAP, undefined);
      expect(out.ok && out.conformanceRepair).toBe('kept_original');
      expect(out.repaired).toBe(false);
    }
  });

  it('never repairs twice: after a dry-run repair the conformance check does not run', async () => {
    const discovery = makeDiscovery();
    discovery.validateQuery
      .mockResolvedValueOnce({ data: { ok: false, error: 'column "y" does not exist' }, timings: timings() })
      .mockResolvedValueOnce({ data: { ok: true }, timings: timings() });
    const repair = jest.fn().mockResolvedValue('SELECT SUM(z) AS net_revenue FROM t');
    const conformance = jest.fn(() => issue);
    const out = await runValidatedQuery({
      discoveryService: discovery as any,
      connectionId: 'c',
      sql: 'SELECT SUM(y) AS net_revenue FROM t',
      repair,
      conformance,
    });
    expect(out.ok).toBe(true);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(conformance).not.toHaveBeenCalled();
    expect(out.ok && out.conformanceRepair).toBeUndefined();
  });

  it('with a skipped dry run (simple tier) the conformance repair is still the only repair', async () => {
    const discovery = makeDiscovery();
    const repair = jest.fn().mockResolvedValue('SELECT SUM(x) AS net_revenue FROM t');
    const out = await runValidatedQuery({
      discoveryService: discovery as any,
      connectionId: 'c',
      sql: 'SELECT SUM(y) AS net_revenue FROM t',
      repair,
      skipDryRun: true,
      conformance: () => issue,
    });
    expect(repair).toHaveBeenCalledTimes(1);
    expect(discovery.validateQuery).toHaveBeenCalledTimes(1); // the repaired SQL only
    expect(out.ok && out.conformanceRepair).toBe('repaired');
  });

  it('without a conformance problem nothing changes', async () => {
    const discovery = makeDiscovery();
    const repair = jest.fn();
    const out = await runValidatedQuery({ discoveryService: discovery as any, connectionId: 'c', sql: 'SELECT 1', repair, conformance: () => null });
    expect(repair).not.toHaveBeenCalled();
    expect(out.ok && out.conformanceRepair).toBeUndefined();
  });
});

describe('runValidatedQuery: onFailure (DIAG2.2, #544)', () => {
  const failedDryRun = (error: string, code?: string) => ({ data: { ok: false, error, ...(code ? { code } : {}) }, timings: timings() });
  const run = async (discovery: any, repair: () => Promise<string | null>, onFailure: (f: any) => void) =>
    runValidatedQuery({ discoveryService: discovery, connectionId: 'c', sql: 'SELECT a FROM t', repair, onFailure });

  it('reports nothing for a query that runs', async () => {
    const onFailure = jest.fn();
    await run(makeDiscovery(), async () => null, onFailure);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('reports the error a repair replaced, and the final one with its own code', async () => {
    const discovery = makeDiscovery();
    discovery.validateQuery.mockResolvedValueOnce(failedDryRun('one', '42703')).mockResolvedValueOnce(failedDryRun('two'));
    const onFailure = jest.fn();
    const out = await run(discovery, async () => 'SELECT b FROM t', onFailure);
    expect(out).toMatchObject({ ok: false, error: 'two' });
    expect(onFailure.mock.calls.map((c) => c[0])).toEqual([
      { attempt: 'first', stage: 'validate', message: 'one', code: '42703' },
      { attempt: 'final', stage: 'validate', message: 'two' },
    ]);
  });

  it('reports one final error when no repair came back', async () => {
    const discovery = makeDiscovery();
    discovery.validateQuery.mockResolvedValueOnce(failedDryRun('one', '42703'));
    const onFailure = jest.fn();
    await run(discovery, async () => null, onFailure);
    expect(onFailure.mock.calls.map((c) => c[0])).toEqual([{ attempt: 'final', stage: 'validate', message: 'one', code: '42703' }]);
  });

  it('gives the same outcome when the callback throws', async () => {
    const make = () => {
      const d = makeDiscovery();
      d.executeQuery.mockRejectedValue(new Error('boom'));
      return d;
    };
    const plain = await run(make(), async () => null, () => undefined);
    const thrown = await run(make(), async () => null, () => {
      throw new Error('recorder');
    });
    // The execution time is measured, so it is the one field that can differ
    const metrics = { ...plain.metrics, executeMs: expect.any(Number) };
    expect(thrown).toEqual({ ...plain, metrics });
    expect(thrown).toMatchObject({ ok: false, stage: 'execute', error: 'boom' });
  });
});

describe('runValidatedQuery: placeholders (#558)', () => {
  const BAD = 'SELECT n FROM t WHERE c = :class_1';
  const run = (discovery: ReturnType<typeof makeDiscovery>, over: Record<string, unknown>) =>
    runValidatedQuery({
      discoveryService: discovery as any,
      connectionId: 'c',
      sql: BAD,
      repair: jest.fn().mockResolvedValue(null),
      ...over,
    } as any);

  it.each([
    ['with a dry run', {}],
    ['with the dry run skipped', { skipDryRun: true }],
  ])('never sends a placeholder to the warehouse %s', async (_name, over) => {
    const discovery = makeDiscovery();
    const repair = jest.fn().mockResolvedValue("SELECT n FROM t WHERE c = '<CLASS_1_FROM_STEP_1>'");

    const out = await run(discovery, { ...over, repair });

    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledWith(BAD, expect.stringContaining('nothing fills in: :class_1'));
    expect(discovery.validateQuery).not.toHaveBeenCalled();
    expect(discovery.executeQuery).not.toHaveBeenCalled();
    expect(out).toMatchObject({ ok: false, stage: 'validate', error: expect.stringContaining("'<CLASS_1_FROM_STEP_1>'") });
  });

  it('runs a repaired statement after the placeholder, dry run first', async () => {
    const discovery = makeDiscovery();
    const out = await run(discovery, { repair: jest.fn().mockResolvedValue('SELECT n FROM t') });
    expect(discovery.validateQuery).toHaveBeenCalledTimes(1);
    expect(discovery.executeQuery.mock.calls[0][1]).toBe('SELECT n FROM t');
    expect(out).toMatchObject({ ok: true, repaired: true });
  });

  it('runs a literal that code filled in', async () => {
    const discovery = makeDiscovery();
    const sql = "SELECT n FROM t WHERE c = '{{x}}'";
    const out = await run(discovery, { sql, filledLiterals: new Set(["'{{x}}'"]) });
    expect(discovery.executeQuery.mock.calls[0][1]).toBe(sql);
    expect(out.ok).toBe(true);
  });
});
