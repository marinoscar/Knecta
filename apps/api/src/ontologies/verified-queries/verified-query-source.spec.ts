/** #648: which connection a statement over a model with several sources runs on. */
import { setSourceKey } from '../../semantic-models/sources/dataset-source';
import type { RunSource } from '../../semantic-models/sources/run-sources';
import { connectionOfDecision, decideQuerySource, sourceKeyToStore, sourceRefusal, sourceRefusedError } from './verified-query-source';

const source = (key: string, n: number, dbType: string, databaseName: string | null = key): RunSource => ({
  key,
  connectionId: `conn-${n}`,
  databaseName,
  dbType,
});

const at = (key: string | null, name: string, address: string) => {
  const d = { name, source: address, fields: [] };
  if (key) setSourceKey(d, key);
  return d;
};
const modelOf = (...datasets: object[]) => ({ semantic_model: [{ name: 'm', datasets }] });

const SHOP = source('shop', 1, 'postgresql');
const OPS = source('ops', 2, 'postgresql');
const MODEL = modelOf(
  at('shop', 'orders', 'shop.public.orders'),
  at('shop', 'shop_customers', 'shop.crm.customers'),
  at('ops', 'staff', 'ops.hr.staff'),
  at('ops', 'ops_orders', 'ops.public.orders'),
  at('ops', 'ops_customers', 'ops.sales.customers'),
);

const decide = (sql: string, key?: string | null, model: unknown = MODEL, sources: RunSource[] = [SHOP, OPS]) =>
  decideQuerySource(model, sources, sql, key);
const on = (key: string) => ({ status: 'source', source: expect.objectContaining({ key }), database: key });

describe('decideQuerySource', () => {
  describe('names', () => {
    it.each([
      ['a table of one source only', 'SELECT staff_id FROM hr.staff', 'ops'],
      ['a bare table of one source', 'SELECT staff_id FROM staff', 'ops'],
      ['a schema that tells two tables apart', 'SELECT * FROM crm.customers', 'shop'],
      ['the other schema', 'SELECT * FROM sales.customers', 'ops'],
      ['a database that tells two tables apart', 'SELECT * FROM shop.public.orders', 'shop'],
      ['the other database', 'SELECT * FROM ops.public.orders', 'ops'],
      ['names in another letter case', 'SELECT * FROM OPS.Public.ORDERS', 'ops'],
      ['quoted names', 'SELECT "staff_id" FROM "ops"."hr"."staff"', 'ops'],
      ['a dataset name used as the table', 'SELECT * FROM ops_orders', 'ops'],
      ['a table in a subquery of the WHERE', 'SELECT 1 WHERE EXISTS (SELECT 1 FROM sales.customers c WHERE c.id = 1)', 'ops'],
      ['a join inside one source', 'SELECT * FROM shop.public.orders o JOIN crm.customers c ON c.id = o.customer_id', 'shop'],
      ['a table the model does not have next to one it has', 'SELECT * FROM hr.staff s JOIN hr.badges b ON b.staff_id = s.id', 'ops'],
    ])('%s', (_name, sql, key) => {
      expect(decide(sql)).toEqual(on(key));
    });

    it('reads a quoted name with blanks', () => {
      const model = modelOf(at('shop', 'lines', 'shop.Sales Ops.Order Lines'), at('ops', 'staff', 'ops.hr.staff'));
      expect(decide('SELECT * FROM "Sales Ops"."Order Lines"', undefined, model)).toEqual(on('shop'));
    });
  });

  describe('CTEs', () => {
    it('follows a CTE to its base tables', () => {
      expect(decide('WITH recent AS (SELECT * FROM hr.staff) SELECT * FROM recent')).toEqual(on('ops'));
    });

    it('does not take a CTE named as a dataset of another source for that dataset', () => {
      expect(decide('WITH staff AS (SELECT * FROM crm.customers) SELECT * FROM staff')).toEqual(on('shop'));
    });

    it('two CTEs on two sources are across connections', () => {
      const sql = 'WITH a AS (SELECT * FROM crm.customers), b AS (SELECT * FROM hr.staff) SELECT * FROM a JOIN b ON a.id = b.id';
      expect(decide(sql)).toEqual({ status: 'cross_source', sourceKeys: ['shop', 'ops'] });
    });
  });

  describe('refusals', () => {
    it.each([
      ['a join', 'SELECT * FROM crm.customers c JOIN hr.staff s ON s.id = c.owner_id'],
      ['a union', 'SELECT id FROM crm.customers UNION SELECT id FROM hr.staff'],
      ['a subquery', 'SELECT * FROM crm.customers WHERE owner_id IN (SELECT id FROM hr.staff)'],
    ])('%s of tables of two sources is across connections', (_name, sql) => {
      expect(decide(sql)).toEqual({ status: 'cross_source', sourceKeys: ['shop', 'ops'] });
      expect(decide(sql, 'ops')).toEqual({ status: 'cross_source', sourceKeys: ['shop', 'ops'] });
    });

    it('a table that both sources hold is ambiguous, and a key that fits decides', () => {
      expect(decide('SELECT * FROM public.orders')).toEqual({ status: 'ambiguous', sourceKeys: ['shop', 'ops'] });
      expect(decide('SELECT * FROM public.orders', 'shop')).toEqual(on('shop'));
      expect(decide('SELECT * FROM public.orders', 'ops')).toEqual(on('ops'));
    });

    it('a shared table name is not guessed from the table it is joined with', () => {
      const sql = 'SELECT * FROM public.orders o JOIN crm.customers c ON c.id = o.customer_id';
      expect(decide(sql)).toEqual({ status: 'ambiguous', sourceKeys: ['shop', 'ops'] });
      expect(decide(sql, 'shop')).toEqual(on('shop'));
      expect(decide(sql, 'ops')).toEqual({ status: 'invalid_source', sourceKeys: ['shop'] });
    });

    it('a key that does not hold the tables is invalid, and names the sources that do', () => {
      expect(decide('SELECT * FROM hr.staff', 'shop')).toEqual({ status: 'invalid_source', sourceKeys: ['ops'] });
    });

    it('a key the model does not have (any more) is invalid, also with one source', () => {
      expect(decide('SELECT * FROM hr.staff', 'lake')).toEqual({ status: 'invalid_source', sourceKeys: ['shop', 'ops'] });
      expect(decide('SELECT * FROM public.orders', 'ops', MODEL, [SHOP])).toEqual({ status: 'invalid_source', sourceKeys: ['shop'] });
    });

    it.each([
      ['a table that no dataset has', 'SELECT * FROM finance.ledger'],
      ['a database that no dataset has', 'SELECT * FROM lake.public.orders'],
      ['no table at all', 'SELECT 1'],
      ['SQL that cannot be read', 'SELECT ((( FROM'],
    ])('%s cannot be told, and only the request can say', (_name, sql) => {
      expect(decide(sql)).toEqual({ status: 'ambiguous', sourceKeys: ['shop', 'ops'] });
      expect(decide(sql, 'ops')).toEqual(on('ops'));
    });

    it('a dataset whose source the model does not tell can be in any of them', () => {
      const model = modelOf(at(null, 'loose', 'elsewhere.public.loose'), at('ops', 'staff', 'ops.hr.staff'));
      expect(decide('SELECT * FROM public.loose', undefined, model)).toEqual({ status: 'ambiguous', sourceKeys: ['shop', 'ops'] });
      expect(decide('SELECT * FROM public.loose', 'shop', model)).toEqual(expect.objectContaining({ status: 'source' }));
      // Not guessed from the table it is joined with; the key of that source fits, the other does not
      const joined = 'SELECT * FROM public.loose l JOIN hr.staff s ON s.id = l.id';
      expect(decide(joined, undefined, model)).toEqual({ status: 'ambiguous', sourceKeys: ['shop', 'ops'] });
      expect(decide(joined, 'ops', model)).toEqual(on('ops'));
      expect(decide(joined, 'shop', model)).toEqual({ status: 'invalid_source', sourceKeys: ['ops'] });
    });
  });

  describe('dialects', () => {
    const WAREHOUSE = source('wh', 1, 'sqlserver');
    const LAKE = source('lake', 2, 'databricks');
    const PG = source('pg', 3, 'postgresql');
    const mixed = modelOf(
      at('wh', 'invoices', 'wh.dbo.invoices'),
      at('lake', 'events', 'lake.raw.events'),
      at('pg', 'accounts', 'pg.public.accounts'),
    );
    const read = (sql: string, sources = [WAREHOUSE, LAKE, PG]) => decide(sql, undefined, mixed, sources);

    it.each([
      ['SQL Server', 'SELECT TOP 5 * FROM [dbo].[invoices]', 'wh'],
      ['Databricks', 'SELECT * FROM `lake`.`raw`.`events` LIMIT 5', 'lake'],
      ['PostgreSQL', 'SELECT id::text FROM public.accounts LIMIT 5', 'pg'],
    ])('reads a statement in the dialect of %s', (_name, sql, key) => {
      expect(read(sql)).toEqual(on(key));
      // Whatever the order of the sources
      expect(read(sql, [PG, LAKE, WAREHOUSE])).toEqual(on(key));
    });

    it('is across connections between engines too', () => {
      expect(read('SELECT * FROM raw.events e JOIN public.accounts a ON a.id = e.account_id')).toEqual({
        status: 'cross_source',
        sourceKeys: ['lake', 'pg'],
      });
    });
  });

  describe('databases', () => {
    it('one source without a database takes that of its tables', () => {
      const whole = source('wh', 1, 'snowflake', null);
      const model = modelOf(at('wh', 'orders', 'SALES.PUBLIC.ORDERS'), at('ops', 'staff', 'ops.hr.staff'));
      const decision = decide('SELECT * FROM PUBLIC.ORDERS', undefined, model, [whole, OPS]);
      expect(decision).toMatchObject({ status: 'source', database: 'SALES' });
      if (decision.status !== 'source') throw new Error('not decided');
      expect(connectionOfDecision(decision)).toEqual({ connectionId: 'conn-1', databaseName: 'SALES', dbType: 'snowflake' });
    });

    it('with one source nothing is read: every statement runs on it', () => {
      for (const sql of ['SELECT * FROM finance.ledger', 'SELECT (((', 'DROP TABLE x']) {
        expect(decide(sql, undefined, MODEL, [SHOP])).toEqual(on('shop'));
      }
    });
  });

  describe('sourceKeyToStore', () => {
    const store = (sql: string, key: string | null | undefined, sources = [SHOP, OPS]) => sourceKeyToStore(MODEL, sources, sql, key);

    it('keeps the key only when the tables do not tell the source alone', () => {
      expect(store('SELECT * FROM public.orders', 'ops')).toBe('ops');
      expect(store('SELECT * FROM finance.ledger', 'ops')).toBe('ops');
      expect(store('SELECT * FROM hr.staff', 'ops')).toBeNull();
      expect(store('SELECT * FROM public.orders', 'ops', [OPS])).toBeNull();
      expect(store('SELECT * FROM public.orders', undefined)).toBeNull();
    });

    it('never keeps a refused one', () => {
      expect(store('SELECT * FROM hr.staff', 'shop')).toBeNull();
      expect(store('SELECT * FROM public.orders', 'lake')).toBeNull();
    });
  });

  it('a refusal holds source keys only, never the statement or a name in it', () => {
    const decision = decide("SELECT * FROM crm.customers c JOIN hr.staff s ON s.name = 'Lucía Hernández'");
    if (decision.status === 'source') throw new Error('not refused');
    const shown = JSON.stringify([sourceRefusal(decision), sourceRefusedError(decision).getResponse()]);
    expect(shown).toContain('VERIFIED_QUERY_CROSS_SOURCE');
    expect(sourceRefusedError(decision).getResponse()).toMatchObject({ details: { sourceKeys: ['shop', 'ops'] } });
    expect(shown).not.toMatch(/SELECT|customers|Hernández/);
  });
});
