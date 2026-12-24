import { DATASET_NAME_REDEFINED, QueryDatasets, isDatasetStatementRefused } from './dataset-statement';
import { sentDatasetsOf, withQueryDatasets } from './dataset-statement-discovery';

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
  it('returns the service itself when the model has no query dataset', () => {
    const d = discovery();
    expect(withQueryDatasets(d, null)).toBe(d);
    expect(withQueryDatasets(d, new QueryDatasets({ semantic_model: [{ datasets: [{ name: 'orders', source: 'public.orders' }] }] }, SOURCES))).toBe(d);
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
