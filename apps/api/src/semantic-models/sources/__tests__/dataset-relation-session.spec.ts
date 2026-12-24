/**
 * #673: the read-only session of a stored query dataset. The rules come first
 * and in code; every statement passes the read-only validator before it is
 * sent; the session is always closed.
 */
import { setDatasetQuery } from '../dataset-source';
import { isQueryFault, prepareDatasetRelation, quoteColumn, relationFailureCode, withDatasetRelation } from '../dataset-relation-session';

const SOURCES = [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shop', dbType: 'postgresql' }];
const SQL = 'SELECT o.id, o.amount FROM public.orders o';
const dataset = (sql = SQL, keys = ['shop']) => {
  const d: any = { name: 'q', source: 'placeholder', fields: [] };
  setDatasetQuery(d, sql, keys);
  return d;
};

function discovery() {
  const sent: string[] = [];
  const close = jest.fn(async () => undefined);
  const openReadOnlySession = jest.fn(async () => ({
    readOnlySession: true,
    query: async (sql: string) => {
      sent.push(sql);
      return { columns: ['id', 'amount'], rows: [], rowCount: 0, truncated: false };
    },
    close,
  }));
  return { openReadOnlySession, close, sent };
}

describe('prepareDatasetRelation', () => {
  it('takes a read-only query over one source and lists what it reads', () => {
    const out = prepareDatasetRelation(dataset(), SOURCES);
    expect(out).toMatchObject({ ok: true, dialect: 'postgresql', database: 'shop', reads: [expect.objectContaining({ schema: 'public', table: 'orders' })] });
  });

  it.each([
    ['a table dataset', { name: 't', source: 'shop.public.orders' }, SOURCES, 'not_a_query'],
    ['a query that writes', dataset('DELETE FROM public.orders'), SOURCES, 'query_not_read_only'],
    ['two statements', dataset('SELECT 1; SELECT 2'), SOURCES, 'query_not_read_only'],
    ['a table of no source', dataset('SELECT * FROM elsewhere.public.orders'), SOURCES, 'query_table_not_in_model'],
    ['several sources', dataset(SQL, ['shop', 'ops']), [...SOURCES, { key: 'ops', connectionId: 'c2', databaseName: 'ops', dbType: 'postgresql' }], 'multi_source_not_supported'],
    ['a source the model lacks', dataset(SQL, ['gone']), SOURCES, 'source_unresolved'],
    ['an engine with no dataset queries', dataset(), [{ ...SOURCES[0], dbType: 'mysql' }], 'engine_not_supported'],
  ])('refuses %s', (_name, d, sources, reasonCode) => {
    expect(prepareDatasetRelation(d, sources as any)).toMatchObject({ ok: false, reasonCode });
  });
});

describe('withDatasetRelation', () => {
  const prepared = prepareDatasetRelation(dataset(), SOURCES) as any;

  it('opens a read-only session with the time limit, wraps the query as a relation and closes', async () => {
    const d = discovery();
    const columns = await withDatasetRelation(d as any, prepared, { statementTimeoutMs: 5000 }, (s) => s.columns());
    expect(d.openReadOnlySession).toHaveBeenCalledWith('conn-1', 'shop', { statementTimeoutMs: 5000 });
    // No describe on this session: the names of a zero-row run, with no type
    expect(columns).toEqual([{ name: 'id', dataType: 'unknown' }, { name: 'amount', dataType: 'unknown' }]);
    expect(d.sent).toEqual([expect.stringMatching(/^SELECT \* FROM \(\nSELECT o\.id, o\.amount FROM public\.orders o\n\) AS knecta_relation LIMIT 0$/)]);
    expect(d.close).toHaveBeenCalledTimes(1);
  });

  it('refuses a final statement that is not a read before it is sent, and still closes', async () => {
    const d = discovery();
    await expect(withDatasetRelation(d as any, prepared, { statementTimeoutMs: 1 }, (s) => s.query(`DELETE FROM ${s.relation()}`, 1))).rejects.toThrow();
    await expect(withDatasetRelation(d as any, prepared, { statementTimeoutMs: 1 }, (s) => s.query(`SELECT 1; DROP TABLE public.orders`, 1))).rejects.toThrow();
    expect(d.sent).toEqual([]);
    expect(d.close).toHaveBeenCalledTimes(2);
  });
});

describe('relationFailureCode', () => {
  it.each([
    [{ code: '42703', message: 'column "x" does not exist' }, false, 'query_column_missing'],
    [{ code: '42P01', message: 'relation "t" does not exist' }, false, 'query_table_missing'],
    [{ code: '42601', message: 'syntax error' }, false, 'query_fails'],
    [{ code: '25006', message: 'cannot execute INSERT in a read-only transaction' }, false, 'query_not_read_only'],
    [{ code: '57014', message: 'canceling statement due to statement timeout' }, false, 'timeout'],
    [{ code: '42501', message: 'permission denied for table t' }, false, 'permission_denied'],
    [{ message: 'connect ECONNREFUSED' }, true, 'connection_unavailable'],
  ])('%j is %s', (error, opening, code) => {
    expect(relationFailureCode(Object.assign(new Error(error.message), error), opening)).toBe(code);
  });

  it('tells a fault of the query from one of the connection, and quotes a column', () => {
    expect(isQueryFault('query_fails')).toBe(true);
    expect(isQueryFault('timeout')).toBe(false);
    expect(quoteColumn('a"b')).toBe('"a""b"');
  });
});
