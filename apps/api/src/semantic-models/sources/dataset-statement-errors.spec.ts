/**
 * #674: what the wrapped discovery service says when the database refuses a
 * statement of a model with query datasets. Nothing of the database's message
 * passes: a kind, the engine's code, dataset names, and a place only in the
 * statement as written. The DuckDB cases run on an in-memory DuckDB, with the
 * dry run the data lake driver sends (`EXPLAIN` on a line of its own).
 */
import * as duckdb from 'duckdb';
import { statementErrorPlace, withStatementErrorPlace } from '../../connections/drivers/query-helpers';
import { classifyWarehouseError } from '../../connections/drivers/warehouse-error';
import { runValidatedQuery } from '../../data-agent/agent/utils/validated-query';
import { DATASET_REFERENCE_NOT_SUPPORTED, QUERY_DATASET_FAILS, QueryDatasets, isDatasetStatementRefused, locateInStatement } from './dataset-statement';
import { withQueryDatasets } from './dataset-statement-discovery';

const MARKER = 'QDS_MARKER';
const QUERY = `SELECT c.customer_id, c.name\nFROM sales.customers_raw c\nWHERE c.name <> '${MARKER}'`;
/** A statement of a model with a query dataset reads datasets only: the tables the statements below read are table datasets. */
const TABLES = ['t', 'u', 'orders'].map((table) => ({ name: `${table}_rows`, source: `shop.public.${table}`, fields: [] }));
const modelOf = (query: string, name = 'ds') => ({ semantic_model: [{ name: 'shop', datasets: [{ name, source: query, fields: [] }, ...TABLES] }] });
const sourcesOf = (dbType: string) => [{ key: 'main', connectionId: 'c1', databaseName: 'shop', dbType }];
const TARGET = { connectionId: 'c1', databaseName: 'shop' };

describe('locateInStatement', () => {
  const datasets = new QueryDatasets(modelOf(QUERY), sourcesOf('postgresql'));
  const written = '-- note\nSELECT nope\nFROM ds';
  const out = datasets.expand(written, TARGET);
  if (!out.ok) throw new Error(out.code);
  const at = (text: string) => out.sql.indexOf(text);

  it('a position in the statement as written is counted there, from its first line', () => {
    expect(locateInStatement(out.layout, out.sql, written, { position: at('nope') })).toEqual({ in: 'written', offset: written.indexOf('nope'), line: 2, column: 8 });
  });

  it('a position in the query of a dataset names the dataset, and one on the name or brackets code wrote is unknown', () => {
    expect(locateInStatement(out.layout, out.sql, written, { position: at('c.name <>') })).toEqual({ in: 'query', dataset: 'ds' });
    expect(locateInStatement(out.layout, out.sql, written, { position: at(MARKER) })).toEqual({ in: 'query', dataset: 'ds' });
    expect(locateInStatement(out.layout, out.sql, written, { position: at('ds AS (') })).toEqual({ in: 'unknown' });
    expect(locateInStatement(out.layout, out.sql, written, {})).toEqual({ in: 'unknown' });
    expect(locateInStatement(undefined, out.sql, written, { position: 3 })).toEqual({ in: 'unknown' });
  });

  it('a line is of the query or of the statement as written, never of both', () => {
    const lines = out.sql.split('\n');
    const lineOf = (text: string) => lines.findIndex((l) => l.includes(text)) + 1;
    expect(locateInStatement(out.layout, out.sql, written, { line: lineOf('customers_raw') })).toEqual({ in: 'query', dataset: 'ds' });
    expect(locateInStatement(out.layout, out.sql, written, { line: lineOf(MARKER) })).toEqual({ in: 'query', dataset: 'ds' });
    expect(locateInStatement(out.layout, out.sql, written, { line: lineOf('SELECT nope') })).toEqual({ in: 'written', line: 2 });
    expect(locateInStatement(out.layout, out.sql, written, { line: lineOf('FROM ds') })).toEqual({ in: 'written', line: 3 });
    expect(locateInStatement(out.layout, out.sql, written, { line: 99 })).toEqual({ in: 'unknown' });
  });

  it('with a WITH of its own, the lines after the queries are counted from the line of that WITH', () => {
    const own = 'SELECT 1;'.slice(0, 0) + 'WITH x AS (SELECT name FROM ds)\nSELECT nope\nFROM x';
    const merged = datasets.expand(own, TARGET);
    if (!merged.ok) throw new Error(merged.code);
    const lines = merged.sql.split('\n');
    const lineOf = (text: string) => lines.findIndex((l) => l.includes(text)) + 1;
    expect(locateInStatement(merged.layout, merged.sql, own, { line: lineOf('x AS (') })).toEqual({ in: 'written', line: 1 });
    expect(locateInStatement(merged.layout, merged.sql, own, { line: lineOf('SELECT nope') })).toEqual({ in: 'written', line: 2 });
    expect(locateInStatement(merged.layout, merged.sql, own, { position: merged.sql.indexOf('nope') })).toMatchObject({ in: 'written', line: 2, column: 8 });
    expect(locateInStatement(merged.layout, merged.sql, own, { line: lineOf(MARKER) })).toEqual({ in: 'query', dataset: 'ds' });
  });
});

describe('the place of an error in the statement the caller gave', () => {
  it('PostgreSQL counts characters from 1 in the text that was sent, prefix included', () => {
    expect(statementErrorPlace({ position: '16' }, 'SELECT nope', 'EXPLAIN\n')).toEqual({ position: 7 });
    // A character outside the basic plane is one character for PostgreSQL and two units here
    expect(statementErrorPlace({ position: '13' }, "SELECT '😀', nope")).toEqual({ position: 13 });
    expect(statementErrorPlace({ position: '3' }, 'SELECT 1', 'EXPLAIN\n')).toEqual({});
    expect(statementErrorPlace({ message: 'no place' }, 'SELECT 1')).toEqual({});
  });

  it('DuckDB names a line, counted without the lines of the prefix', () => {
    expect(statementErrorPlace({ message: 'Binder Error: x\n\nLINE 4: SELECT nope' }, 'a\nb\nSELECT nope', 'EXPLAIN\n')).toEqual({ line: 3 });
    expect(statementErrorPlace({ message: 'Binder Error: x\n\nLINE 1: EXPLAIN' }, 'SELECT nope', 'EXPLAIN\n')).toEqual({});
  });
});

describe('a refused statement of a model with query datasets', () => {
  const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
  const failingWith = (data: Record<string, unknown>) => ({
    validateQuery: jest.fn(async () => ({ data: { ok: false, ...data }, timings })),
    executeQuery: jest.fn(),
  });
  const wrapped = (inner: any, query = QUERY) => withQueryDatasets(inner, new QueryDatasets(modelOf(query), sourcesOf('postgresql')));

  it('an error in the statement as written: kind, code, place and the word there; nothing of the message', async () => {
    const written = 'SELECT nope FROM ds';
    const sent = new QueryDatasets(modelOf(QUERY), sourcesOf('postgresql')).expand(written, TARGET);
    if (!sent.ok) throw new Error(sent.code);
    const inner = failingWith({ error: `column "nope" does not exist, near '${MARKER}'`, code: '42703', position: sent.sql.indexOf('nope') });
    const { data, queryDatasets } = await wrapped(inner).validateQuery('c1', written, 'shop');
    expect(data).toEqual({
      ok: false,
      code: '42703',
      error:
        'The database refused the statement: undefined column (SQLSTATE 42703), in line 1, column 8, at `nope` of the SQL as written. ' +
        'The statement reads the dataset "ds" through its own query, so the message of the database is not shown.',
    });
    expect(queryDatasets).toEqual(['ds']);
  });

  it('an error in the query of the dataset is the dataset\'s failure: thrown, never a failed dry run to repair', async () => {
    const written = 'SELECT name FROM ds';
    const sent = new QueryDatasets(modelOf(QUERY), sourcesOf('postgresql')).expand(written, TARGET);
    if (!sent.ok) throw new Error(sent.code);
    const inner = failingWith({ error: `invalid input syntax for type integer: "${MARKER}"`, code: '22P02', position: sent.sql.indexOf(`'${MARKER}'`) });
    const error = await wrapped(inner)
      .validateQuery('c1', written, 'shop')
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isDatasetStatementRefused(error)).toBe(true);
    expect(error).toMatchObject({ code: QUERY_DATASET_FAILS, datasets: ['ds'], message: 'The query of the dataset "ds" fails on the database: invalid text for the data type (SQLSTATE 22P02).' });

    const repair = jest.fn();
    const outcome = await runValidatedQuery({ discoveryService: wrapped(inner), connectionId: 'c1', databaseName: 'shop', sql: written, repair });
    expect(repair).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: false, notRouted: { reason: 'dataset_query_refused', missingDatasets: ['ds'] } });
    expect(JSON.stringify(outcome)).not.toContain(MARKER);
    expect(outcome.ok ? '' : outcome.error).toContain('the mistake is in the query of the dataset');
    expect(outcome.ok ? '' : outcome.error).not.toContain('no query was sent');
  });

  it('no place: the kind alone, and it says that the place is not known', async () => {
    const { data } = await wrapped(failingWith({ error: `invalid input syntax for type integer: "${MARKER}"` })).validateQuery('c1', 'SELECT name FROM ds', 'shop');
    expect(data.error).toBe(
      'The database refused the statement: data type mismatch. The statement reads the dataset "ds" through its own query, ' +
        'so the message of the database is not shown, and the place of the error is not known.',
    );
  });

  it('a statement that was sent as written gets the same reduction, with its place', async () => {
    const written = 'SELECT nope\nFROM public.orders';
    const inner = failingWith({ error: `column "nope" does not exist (${MARKER})`, code: '42703', position: 7 });
    const { data, queryDatasets } = await wrapped(inner).validateQuery('c1', written, 'shop');
    expect(inner.validateQuery).toHaveBeenCalledWith('c1', written, 'shop');
    expect(queryDatasets).toBeUndefined();
    expect(data.error).toBe(
      'The database refused the statement: undefined column (SQLSTATE 42703), in line 1, column 8, at `nope` of the SQL as written. ' +
        'The model has datasets that are read through their own queries, so the message of the database is not shown.',
    );
  });

  // PostgreSQL points at the qualifier of `o.amout` and at the quote of `"amout"`: the word that is wrong is the name
  it.each([
    ['qualified by an alias', 'SELECT o.order_id, o.amout FROM public.orders o', 'o.amout', 'amout'],
    ['qualified by a quoted alias', 'SELECT "o"."amout" FROM public.orders "o"', '"o".', 'amout'],
    ['quoted', 'SELECT "amout" FROM public.orders', '"amout"', 'amout'],
    ['quoted, with a doubled quote', 'SELECT "am""out" FROM public.orders', '"am""out"', 'am"out'],
    ['a number', 'SELECT 12.5x FROM public.orders', '12.5x', '12.5'],
  ])('the word of the place, %s, is the name itself', async (_case, written, at, word) => {
    const inner = failingWith({ error: `column does not exist (${MARKER})`, code: '42703', position: written.indexOf(at) });
    const { data } = await wrapped(inner).validateQuery('c1', written, 'shop');
    expect(data.error).toContain(`, at \`${word}\` of the SQL as written`);
    expect(data.error).not.toContain(MARKER);
  });

  it('a thrown error keeps its code and its class, and loses its message', async () => {
    const boom = Object.assign(new Error(`connection terminated unexpectedly while reading '${MARKER}'`), { code: '08006' });
    const inner = { validateQuery: jest.fn(), executeQuery: jest.fn().mockRejectedValue(boom) };
    const error: any = await wrapped(inner)
      .executeQuery('c1', 'SELECT name FROM ds', 10, 'shop')
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(error.message).not.toContain(MARKER);
    expect(error).toMatchObject({ name: 'WrappedStatementError', code: '08006', queryDatasets: ['ds'] });
    expect(classifyWarehouseError(error).class).toBe('connection');
    // Without a code the words of the reduced sentence give the same class
    for (const [message, cls] of [
      ['connection terminated unexpectedly', 'connection'],
      ['permission denied for table customers_raw', 'permission'],
      ['canceling statement due to statement timeout', 'timeout'],
    ] as const) {
      inner.executeQuery.mockRejectedValueOnce(new Error(message));
      const reduced: any = await wrapped(inner)
        .executeQuery('c1', 'SELECT name FROM ds', 10, 'shop')
        .catch((e: unknown) => e);
      expect(classifyWarehouseError(reduced).class).toBe(cls);
      expect(reduced.message).not.toContain('customers_raw');
    }
  });

  it('an execution error inside the query of a dataset: recorded without the message, and no repair', async () => {
    const written = 'SELECT name FROM ds';
    const sent = new QueryDatasets(modelOf(QUERY), sourcesOf('postgresql')).expand(written, TARGET);
    if (!sent.ok) throw new Error(sent.code);
    const boom = withStatementErrorPlace(Object.assign(new Error(`column c.name does not exist ${MARKER}`), { code: '42703', position: String(sent.sql.indexOf('c.name <>') + 1) }), sent.sql);
    const inner = { validateQuery: jest.fn(async () => ({ data: { ok: true }, timings })), executeQuery: jest.fn().mockRejectedValue(boom) };
    const records: any[] = [];
    const outcome = await runValidatedQuery({
      discoveryService: wrapped(inner),
      connectionId: 'c1',
      databaseName: 'shop',
      sql: written,
      repair: async () => null,
      onExecuted: (r) => void records.push(r),
    });
    expect(outcome).toMatchObject({ ok: false, notRouted: { reason: 'dataset_query_refused' } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ ok: false, queryDatasets: ['ds'] });
    expect(JSON.stringify([outcome, records])).not.toContain(MARKER);
  });
});

describe('on DuckDB, through the wrapped service', () => {
  let db: duckdb.Database;
  const run = (sql: string) =>
    new Promise<any[]>((resolve, reject) => db.all(sql, (error: Error | null, rows: any[]) => (error ? reject(error) : resolve(rows))));

  beforeAll(async () => {
    db = new duckdb.Database(':memory:');
    await run('CREATE SCHEMA sales');
    await run('CREATE TABLE sales.customers_raw (customer_id INTEGER, name VARCHAR)');
  });
  afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

  /** The dry run of the data lake driver: EXPLAIN on a line of its own, and the line DuckDB names counted in the statement given. */
  const lake = {
    validateQuery: async (_connection: string, sql: string, _database?: string): Promise<{ data: any; timings: undefined }> => {
      try {
        await run(`EXPLAIN\n${sql}\n`);
        return { data: { ok: true }, timings: undefined };
      } catch (error) {
        return { data: { ok: false, error: (error as Error).message, ...statementErrorPlace(error, sql, 'EXPLAIN\n') }, timings: undefined };
      }
    },
    executeQuery: async () => {
      throw new Error('not used');
    },
  };
  const over = (query: string) => withQueryDatasets(lake, new QueryDatasets(modelOf(query), sourcesOf('s3')));

  it('the error of a drifted query names the dataset and quotes no line of its query', async () => {
    const drifted = `SELECT c.customer_id, c.name FROM sales.customers_raw c WHERE c.gone_column <> '${MARKER}'`;
    // What DuckDB itself says holds the line
    const raw = await lake.validateQuery('c1', `WITH ds AS (\n${drifted}\n)\nSELECT name FROM ds`);
    expect((raw.data as any).error).toContain(MARKER);
    const error: any = await over(drifted)
      .validateQuery('c1', 'SELECT name FROM ds', 'shop')
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: QUERY_DATASET_FAILS, datasets: ['ds'] });
    expect(error.message).toBe('The query of the dataset "ds" fails on the database: undefined column.');
  });

  it('the line of an error in the statement as written is counted in that statement', async () => {
    const { data } = await over(QUERY).validateQuery('c1', 'SELECT name\nFROM ds\nWHERE nope = 1', 'shop');
    expect(data.ok).toBe(false);
    expect(data.error).toContain('in line 3 of the SQL as written');
    expect(data.error).not.toContain(MARKER);
    expect(data.error).not.toContain('LINE');
  });
});

describe('a name of a query dataset in a form that is not the plain relation', () => {
  const datasets = new QueryDatasets(modelOf(QUERY), sourcesOf('postgresql'));
  it.each([
    ['LATERAL', 'SELECT * FROM public.t, LATERAL ds'],
    ['a sample', 'SELECT * FROM ds TABLESAMPLE SYSTEM (10)'],
    ['a table function', 'SELECT * FROM ds(1)'],
    ['TABLE', 'TABLE ds'],
    ['a bracketed join after JOIN', 'SELECT * FROM public.t x JOIN (ds JOIN public.u ON true) ON true'],
    ['a name in a string given to IDENTIFIER', "SELECT * FROM IDENTIFIER('ds')"],
  ])('%s is refused, with a sentence that says how to write it', (_case, sql) => {
    const out = datasets.expand(sql, TARGET);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.repairable).toBe(true);
    expect(out.datasets).toEqual(['ds']);
    expect(out.message).toContain('"ds"');
    expect(out.message).not.toContain(MARKER);
    if (out.code === DATASET_REFERENCE_NOT_SUPPORTED) expect(out.message).toContain('`ds`');
  });

  // Refused until the second fix round, which looks at the places of relations only
  it.each([
    ['an alias without AS', 'SELECT * FROM public.t ds'],
    ['a column of that name', 'SELECT ds FROM public.t'],
    ['a function of that name', 'SELECT ds(a) FROM public.t'],
  ])('%s reads no dataset and is sent as written', (_case, sql) => {
    expect(datasets.expand(sql, TARGET)).toEqual({ ok: true, sql, datasets: [] });
  });

  it('the keyword of a dataset named after a reserved word is not the dataset', () => {
    const named = new QueryDatasets(modelOf(QUERY, 'order'), sourcesOf('postgresql'));
    const sql = 'SELECT a FROM public.t ORDER BY a';
    expect(named.expand(sql, TARGET)).toEqual({ ok: true, sql, datasets: [] });
    expect(named.expand('SELECT name FROM "order" ORDER BY name', TARGET)).toMatchObject({ ok: true, datasets: ['order'] });
  });

  it('Snowflake folds a bare name to upper case: the lower-case name in quotes is another relation', () => {
    const snow = new QueryDatasets(modelOf(QUERY), sourcesOf('snowflake'));
    expect(snow.expand('SELECT * FROM DS', TARGET)).toMatchObject({ ok: true, datasets: ['ds'] });
    expect(snow.expand('SELECT * FROM "DS"', TARGET)).toMatchObject({ ok: true, datasets: ['ds'] });
    expect(snow.expand('SELECT * FROM "ds"', TARGET)).toMatchObject({ ok: false, code: DATASET_REFERENCE_NOT_SUPPORTED });
  });

  it('DuckDB compares names without case, quoted or not', () => {
    const lake = new QueryDatasets(modelOf(QUERY), sourcesOf('s3'));
    expect(lake.expand('SELECT * FROM "DS"', TARGET)).toMatchObject({ ok: true, datasets: ['ds'] });
  });
});
