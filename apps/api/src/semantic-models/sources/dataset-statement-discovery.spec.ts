import { DATASET_NAME_REDEFINED, QueryDatasets, TABLE_NOT_A_DATASET, isDatasetStatementRefused } from './dataset-statement';
import { compileDenyPatterns } from '../../ontologies/value-index/deny-patterns';
import { sentDatasetsOf, statementGuardOf, withQueryDatasets } from './dataset-statement-discovery';

const QUERY = 'SELECT c.id FROM public.customers c WHERE c.active';
const SOURCES = [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' }];
const model = (source = QUERY) => ({ semantic_model: [{ datasets: [{ name: 'active_customers', source, fields: [] }, { name: 'orders', source: 'public.orders', fields: [] }] }] });

function discovery() {
  return {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: { elapsedMs: 1 } }),
    executeQuery: jest.fn().mockResolvedValue({ data: { columns: ['id'], rows: [[1]], rowCount: 1 }, timings: { elapsedMs: 1 } }),
    other: jest.fn().mockReturnValue('kept'),
  };
}

describe('withQueryDatasets (#674)', () => {
  it('returns the service itself without a model', () => {
    const d = discovery();
    expect(withQueryDatasets(d, null)).toBe(d);
  });

  it('sends the statement with the query in front, and hands back the dataset names only', async () => {
    const d = discovery();
    const wrapped = withQueryDatasets(d, new QueryDatasets(model(), SOURCES));
    const dry = await wrapped.validateQuery('c1', 'SELECT count(*) FROM active_customers', 'shop');
    const run = await wrapped.executeQuery('c1', 'SELECT count(*) FROM active_customers', 10, 'shop');
    const sent = `WITH active_customers AS (\n${QUERY}\n)\nSELECT count(*) FROM active_customers`;
    expect(d.validateQuery).toHaveBeenCalledWith('c1', sent, 'shop');
    expect(d.executeQuery).toHaveBeenCalledWith('c1', sent, 10, 'shop');
    expect(sentDatasetsOf(run)).toEqual(['active_customers']);
    expect(JSON.stringify([dry, run])).not.toContain('public.customers');
    expect(wrapped.other()).toBe('kept');
  });

  it('passes the limits of one execution on, and nothing when there are none (#847)', async () => {
    const d = discovery();
    const limits = { timeoutMs: 1_000 };
    const wrapped = withQueryDatasets(d, new QueryDatasets(model(), SOURCES));
    await wrapped.executeQuery('c1', 'SELECT * FROM public.orders', 5, 'shop', limits);
    expect(d.executeQuery).toHaveBeenCalledWith('c1', 'SELECT * FROM public.orders', 5, 'shop', limits);
  });

  it('a statement over tables only is sent as written', async () => {
    const d = discovery();
    const wrapped = withQueryDatasets(d, new QueryDatasets(model(), SOURCES));
    const run = await wrapped.executeQuery('c1', 'SELECT * FROM public.orders', 5, 'shop');
    expect(d.executeQuery).toHaveBeenCalledWith('c1', 'SELECT * FROM public.orders', 5, 'shop');
    expect(sentDatasetsOf(run)).toEqual([]);
  });

  it('a stored query that writes sends nothing: the call throws a refusal with codes', async () => {
    const d = discovery();
    const wrapped = withQueryDatasets(d, new QueryDatasets(model('SELECT id FROM public.customers; DROP TABLE public.customers'), SOURCES));
    for (const call of [() => wrapped.validateQuery('c1', 'SELECT * FROM active_customers', 'shop'), () => wrapped.executeQuery('c1', 'SELECT * FROM active_customers', 1, 'shop')]) {
      const error = await call().catch((e: unknown) => e);
      expect(isDatasetStatementRefused(error)).toBe(true);
      expect((error as Error).message).not.toContain('DROP');
    }
    expect(d.validateQuery).not.toHaveBeenCalled();
    expect(d.executeQuery).not.toHaveBeenCalled();
  });

  it('a statement that redefines the dataset is a failed dry run, and is never executed', async () => {
    const d = discovery();
    const wrapped = withQueryDatasets(d, new QueryDatasets(model(), SOURCES));
    const sql = 'WITH active_customers AS (SELECT id FROM public.customers) SELECT * FROM active_customers';
    const dry = await wrapped.validateQuery('c1', sql, 'shop');
    expect(dry.data).toMatchObject({ ok: false, code: DATASET_NAME_REDEFINED });
    await expect(wrapped.executeQuery('c1', sql, 1, 'shop')).rejects.toMatchObject({ code: DATASET_NAME_REDEFINED });
    expect(d.validateQuery).not.toHaveBeenCalled();
    expect(d.executeQuery).not.toHaveBeenCalled();
  });

  it('names the datasets on a warehouse error too', async () => {
    const d = discovery();
    d.executeQuery.mockRejectedValue(new Error('column "x" does not exist'));
    const wrapped = withQueryDatasets(d, new QueryDatasets(model(), SOURCES));
    const error = await wrapped.executeQuery('c1', 'SELECT x FROM active_customers', 1, 'shop').catch((e: unknown) => e);
    expect(sentDatasetsOf(error)).toEqual(['active_customers']);
  });
});

describe('withQueryDatasets for a model of tables only (#736)', () => {
  const tables = () => new QueryDatasets({ semantic_model: [{ datasets: [{ name: 'orders', source: 'shop.public.orders', fields: [] }] }] }, SOURCES);
  const DECOY = 'SELECT s.pay FROM hr.salaries s';

  it('sends a statement over datasets as written, dry run and execution, and tells it once', async () => {
    const d = discovery();
    const onDatasetsOnly = jest.fn();
    const wrapped = withQueryDatasets(d, tables(), { onDatasetsOnly });
    const sql = 'SELECT  o.id FROM public.orders o -- note';
    await wrapped.validateQuery('c1', sql, 'shop');
    await wrapped.executeQuery('c1', sql, 5, 'shop');
    expect(d.validateQuery).toHaveBeenCalledWith('c1', sql, 'shop');
    expect(d.executeQuery).toHaveBeenCalledWith('c1', sql, 5, 'shop');
    expect(onDatasetsOnly.mock.calls).toEqual([[{ status: 'passed', relations: [] }]]);
    expect(wrapped.other()).toBe('kept');
  });

  it('refuses any other table: a failed dry run that names it, and an execution that throws', async () => {
    const d = discovery();
    const onDatasetsOnly = jest.fn();
    const wrapped = withQueryDatasets(d, tables(), { onDatasetsOnly });
    const dry = await wrapped.validateQuery('c1', DECOY, 'shop');
    expect(dry.data).toMatchObject({ ok: false, code: TABLE_NOT_A_DATASET, error: expect.stringContaining('hr.salaries') });
    const thrown = await wrapped.executeQuery('c1', DECOY, 5, 'shop').catch((e: unknown) => e);
    expect(isDatasetStatementRefused(thrown)).toBe(true);
    expect((thrown as Error).message).not.toContain('s.pay');
    expect(d.validateQuery).not.toHaveBeenCalled();
    expect(d.executeQuery).not.toHaveBeenCalled();
    expect(onDatasetsOnly.mock.calls).toEqual([[{ status: 'refused', relations: ['hr.salaries'] }]]);
  });

  it('a statement that writes is refused as one that writes, before its tables', async () => {
    const d = discovery();
    const wrapped = withQueryDatasets(d, tables());
    await expect(wrapped.executeQuery('c1', 'DELETE FROM hr.salaries', 5, 'shop')).rejects.toThrow(/read-only|read only/i);
    expect(d.executeQuery).not.toHaveBeenCalled();
  });

  it('off behaves as before: anything is sent and nothing is told; the switch is read at each statement', async () => {
    const d = discovery();
    const onDatasetsOnly = jest.fn();
    const options = { datasetsOnly: true, onDatasetsOnly };
    const wrapped = withQueryDatasets(d, tables(), options);
    options.datasetsOnly = false;
    await wrapped.validateQuery('c1', DECOY, 'shop');
    expect(d.validateQuery).toHaveBeenCalledWith('c1', DECOY, 'shop');
    expect(onDatasetsOnly).not.toHaveBeenCalled();
  });

  it('off does not switch off the rule of a model with a query dataset (#674)', async () => {
    const d = discovery();
    const wrapped = withQueryDatasets(d, new QueryDatasets(model(), SOURCES), { datasetsOnly: false });
    expect((await wrapped.validateQuery('c1', DECOY, 'shop')).data).toMatchObject({ ok: false, code: TABLE_NOT_A_DATASET });
    expect(d.validateQuery).not.toHaveBeenCalled();
  });
});

describe('statementGuardOf (#858)', () => {
  const AT = { connectionId: 'c1', databaseName: 'shop' };
  const tables = { semantic_model: [{ datasets: [{ name: 'orders', source: 'shop.public.orders', fields: [{ name: 'tax', label: 'Tax ID', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'c17' }] } }] }] }] };

  it('is there for a wrapped service only, and sends nothing', () => {
    const d = discovery();
    expect(statementGuardOf(d)).toBeNull();
    expect(statementGuardOf(null)).toBeNull();
    for (const m of [model(), tables]) {
      const guard = statementGuardOf(withQueryDatasets(d, new QueryDatasets(m, SOURCES)))!;
      expect(guard.check('SELECT 1 FROM public.orders', AT).status).toBe('passed');
      expect(guard.check('SELECT 1 FROM public.payroll', AT)).toMatchObject({ status: 'refused', code: TABLE_NOT_A_DATASET, relations: ['public.payroll'] });
    }
    expect(d.validateQuery).not.toHaveBeenCalled();
    expect(d.executeQuery).not.toHaveBeenCalled();
  });

  it('a refusal is told as when the statement is sent, and a check that is off says so', () => {
    const tell = jest.fn();
    const guard = statementGuardOf(withQueryDatasets(discovery(), new QueryDatasets(tables, SOURCES), { onDatasetsOnly: tell }))!;
    guard.check('SELECT 1 FROM public.payroll', AT);
    expect(tell).toHaveBeenCalledTimes(1);
    expect(tell.mock.calls[0][0]).toMatchObject({ status: 'refused', relations: ['public.payroll'] });
    const off = statementGuardOf(withQueryDatasets(discovery(), new QueryDatasets(tables, SOURCES), { datasetsOnly: false }))!;
    expect(off.check('SELECT 1 FROM public.payroll', AT)).toEqual({ status: 'off' });
  });

  it('knows whether the errors are reduced, and the columns behind the sensitive fields', () => {
    const deny = compileDenyPatterns(['tax_?id']);
    const guard = statementGuardOf(withQueryDatasets(discovery(), new QueryDatasets(tables, SOURCES)))!;
    expect(guard.reducesErrors).toBe(false);
    expect(statementGuardOf(withQueryDatasets(discovery(), new QueryDatasets(model(), SOURCES)))!.reducesErrors).toBe(true);
    const read = guard.sensitiveColumns('SELECT c17 FROM public.orders', AT, deny);
    expect([read.any, read.name('C17'), read.name('id')]).toEqual([true, true, false]);
    // Relations that cannot be read: every dataset of the model counts
    expect(guard.sensitiveColumns('SELECT c17 FROM (', AT, deny).any).toBe(true);
  });
});
