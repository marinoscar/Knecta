import {
  DATASET_NAME_REDEFINED,
  QUERY_DATASET_ENGINE_NOT_SUPPORTED,
  QUERY_DATASET_OTHER_CONNECTION,
  QueryDatasets,
  STATEMENT_NOT_READ,
  datasetRelationName,
  queryDatasetView,
  withoutDatasetQuery,
} from './dataset-statement';
import { QUERY_NOT_READ_ONLY } from './dataset-relation';
import { QUERY_DATASET_NOT_SUPPORTED_YET, setDatasetQuery } from './dataset-source';

const QUERY = 'SELECT c.id, c.name FROM public.customers c JOIN public.orders_raw o ON o.customer_id = c.id WHERE o.total > 100';
const source = (key: string, connectionId: string, dbType = 'postgresql', databaseName = 'shop') => ({ key, connectionId, databaseName, dbType });
const MAIN = source('main', 'c1');
const modelOf = (...datasets: unknown[]) => ({ semantic_model: [{ name: 'm', datasets }] });
const BIG = { name: 'big_customers', source: QUERY, primary_key: ['id'], fields: [] };
const ORDERS = { name: 'orders', source: 'shop.public.orders', fields: [] };
const at = { connectionId: 'c1', databaseName: 'shop' };

describe('QueryDatasets (#674)', () => {
  const datasets = new QueryDatasets(modelOf(BIG, ORDERS), [MAIN]);

  it('knows the query datasets of the model and nothing else', () => {
    expect(datasets.names).toEqual(['big_customers']);
    expect(datasets.has('BIG_CUSTOMERS')).toBe(true);
    expect(datasets.has('orders')).toBe(false);
    expect(new QueryDatasets(modelOf(ORDERS), [MAIN]).isEmpty).toBe(true);
    expect(new QueryDatasets(undefined, []).isEmpty).toBe(true);
  });

  it('shows the kind and the tables read, never the query', () => {
    const view = datasets.view('big_customers');
    expect(view).toEqual({ sourceKind: 'query', sourceTables: ['shop.public.customers', 'shop.public.orders_raw'] });
    expect(JSON.stringify(view)).not.toContain('SELECT');
    expect(queryDatasetView(ORDERS, [MAIN])).toBeNull();
    expect(withoutDatasetQuery(BIG)).toEqual({ name: 'big_customers', primary_key: ['id'], fields: [] });
  });

  it('a statement that names no query dataset is returned as it is', () => {
    for (const sql of ['SELECT * FROM public.orders', 'SELECT * FROM public.big_customers', 'not sql at all', "SELECT 'big_customers' AS label FROM public.orders"]) {
      expect(datasets.expand(sql, at)).toEqual({ ok: true, sql, datasets: [] });
    }
  });

  it('puts the checked query in front as a CTE named after the dataset', () => {
    const out = datasets.expand('SELECT b.name FROM big_customers b JOIN public.orders o ON o.customer_id = b.id', at);
    expect(out).toEqual({
      ok: true,
      datasets: ['big_customers'],
      sql: `WITH big_customers AS (\n${QUERY}\n)\nSELECT b.name FROM big_customers b JOIN public.orders o ON o.customer_id = b.id`,
    });
  });

  it('merges with the CTEs of the statement, the dataset first', () => {
    const plain = datasets.expand('WITH x AS (SELECT id FROM big_customers) SELECT * FROM x', at);
    expect(plain.ok && plain.sql).toBe(`WITH big_customers AS (\n${QUERY}\n), x AS (SELECT id FROM big_customers) SELECT * FROM x`);
    const recursive = datasets.expand('with recursive x AS (SELECT 1) SELECT * FROM big_customers, x', at);
    expect(recursive.ok && recursive.sql).toBe(`with recursive big_customers AS (\n${QUERY}\n), x AS (SELECT 1) SELECT * FROM big_customers, x`);
  });

  it('finds the dataset in a subquery, whatever the case of the name, once', () => {
    const out = datasets.expand('SELECT * FROM (SELECT id FROM BIG_CUSTOMERS) s JOIN big_customers b ON b.id = s.id', at);
    expect(out.ok && out.datasets).toEqual(['big_customers']);
    expect(out.ok && out.sql.match(/big_customers AS \(/g)).toHaveLength(1);
  });

  it('refuses a statement that declares a CTE with the name of a dataset', () => {
    for (const sql of [
      'WITH big_customers AS (SELECT 1 AS id) SELECT * FROM big_customers',
      'WITH "BIG_CUSTOMERS" AS (SELECT * FROM public.customers) SELECT * FROM public.orders',
      'SELECT * FROM (WITH big_customers AS (SELECT 1 AS id) SELECT * FROM big_customers) s',
    ]) {
      const out = datasets.expand(sql, at);
      expect(out).toMatchObject({ ok: false, code: DATASET_NAME_REDEFINED, repairable: true, datasets: ['big_customers'] });
      expect(JSON.stringify(out)).not.toContain('orders_raw');
    }
  });

  it('refuses a statement it cannot read when it names a dataset', () => {
    expect(datasets.expand('SELECT ((( FROM big_customers', at)).toMatchObject({ ok: false, code: STATEMENT_NOT_READ, repairable: true });
  });

  it('refuses a dataset whose stored query no longer passes the rules, with codes and never the text', () => {
    const writes = { name: 'sneaky', source: 'SELECT 1 AS id FROM public.t; DELETE FROM public.t', fields: [] };
    const locks = { name: 'locker', source: 'SELECT id FROM public.t FOR UPDATE', fields: [] };
    const all = new QueryDatasets(modelOf(BIG, writes, locks), [MAIN]);
    const first = all.expand('SELECT * FROM sneaky', at);
    expect(first).toMatchObject({ ok: false, code: QUERY_NOT_READ_ONLY, repairable: false, datasets: ['sneaky'] });
    expect(first.ok ? [] : first.problemCodes).toEqual(expect.arrayContaining(['writes_data']));
    expect(JSON.stringify(first)).not.toContain('DELETE');
    expect(all.expand('SELECT * FROM locker', at)).toMatchObject({ ok: false, code: QUERY_NOT_READ_ONLY });
    // One refused dataset refuses the whole statement: nothing is sent in part
    expect(all.expand('SELECT * FROM big_customers b JOIN sneaky s ON s.id = b.id', at).ok).toBe(false);
  });

  it('refuses a query over several sources (#676) and a dataset of another connection', () => {
    const other = source('crm', 'c2', 'postgresql', 'crm');
    const across = { name: 'both', fields: [] };
    setDatasetQuery(across, 'SELECT a.id FROM shop.public.customers a JOIN crm.public.accounts b ON b.id = a.id', ['main', 'crm']);
    const all = new QueryDatasets(modelOf(BIG, across), [MAIN, other]);
    expect(all.expand('SELECT * FROM both', at)).toMatchObject({ ok: false, code: QUERY_DATASET_NOT_SUPPORTED_YET, repairable: false });
    expect(all.expand('SELECT * FROM big_customers', { connectionId: 'c2', databaseName: 'crm' })).toMatchObject({
      ok: false,
      code: QUERY_DATASET_OTHER_CONNECTION,
      repairable: false,
    });
  });

  it('refuses on an engine that runs no dataset query, instead of reading a table of that name', () => {
    const mysql = source('main', 'c1', 'mysql');
    const out = new QueryDatasets(modelOf(BIG), [mysql]).expand('SELECT * FROM big_customers', at);
    expect(out).toMatchObject({ ok: false, code: QUERY_DATASET_ENGINE_NOT_SUPPORTED, repairable: false });
  });

  it('writes the CTE in the quoting of the engine', () => {
    const spaced = { name: 'Big Customers', source: QUERY, fields: [] };
    const pg = new QueryDatasets(modelOf(spaced), [MAIN]).expand('SELECT * FROM "Big Customers"', at);
    expect(pg.ok && pg.sql.startsWith('WITH "Big Customers" AS (')).toBe(true);
    const snow = source('main', 'c1', 'snowflake', 'SHOP');
    const sf = new QueryDatasets(modelOf({ ...BIG, source: 'SELECT ID FROM PUBLIC.CUSTOMERS' }), [snow]).expand('SELECT * FROM big_customers', { connectionId: 'c1', databaseName: 'SHOP' });
    expect(sf.ok && sf.sql).toBe('WITH big_customers AS (\nSELECT ID FROM PUBLIC.CUSTOMERS\n)\nSELECT * FROM big_customers');
    expect(datasetRelationName('big_customers', 'snowflake')).toBe('big_customers');
    expect(datasetRelationName('Big Customers', 'postgresql')).toBe('"Big Customers"');
  });
});
