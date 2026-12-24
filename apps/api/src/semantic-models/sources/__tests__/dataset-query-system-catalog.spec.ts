/**
 * S4 (security review of epic #666): a dataset query never reads the catalog
 * of the engine. Logins, grants, settings and the statements of other
 * sessions are no data of the model, whatever the connection's login may read.
 */
import { analyzeDatasetQuery } from '../dataset-query';

const source = (dbType: string, databaseName: string | null = 'db') => [{ key: 'a', connectionId: 'c', databaseName, dbType }];
const problems = (sql: string, dialect: any, dbType: string, databaseName: string | null = 'db') => {
  const out: any = analyzeDatasetQuery(sql, dialect, { maxQueryLength: 20000, sources: source(dbType, databaseName) as any, sourceKeys: ['a'] });
  return out.ok ? 'accepted' : out.problems.map((p: any) => [p.code, p.reason ?? null]);
};

describe('a dataset query does not read a system catalog', () => {
  it.each([
    'SELECT usename FROM pg_catalog.pg_user',
    'SELECT rolname FROM pg_catalog.pg_authid',
    'SELECT * FROM information_schema.tables',
    'SELECT * FROM "information_schema"."columns"',
    'SELECT * FROM INFORMATION_SCHEMA.role_table_grants',
    'SELECT 1 FROM db.pg_catalog.pg_stat_activity',
    'SELECT t.id FROM public.t t, pg_catalog.pg_roles r',
    'SELECT t.id FROM public.t t JOIN public.u u ON u.id = t.id, information_schema.tables x',
    'SELECT id FROM public.t WHERE EXISTS (SELECT 1 FROM pg_catalog.pg_shadow)',
    'WITH x AS (SELECT * FROM pg_catalog.pg_settings) SELECT * FROM x',
    'SELECT 1 FROM pg_toast.pg_toast_1234',
  ])('PostgreSQL: %s', (sql) => {
    expect(problems(sql, 'postgresql', 'postgresql')).toContainEqual(['unknown_table', 'system_catalog']);
  });

  it.each([
    'SELECT 1 FROM INFORMATION_SCHEMA.TABLES',
    'SELECT 1 FROM db.information_schema.login_history',
    'SELECT 1 FROM "DB"."INFORMATION_SCHEMA"."COLUMNS"',
    'SELECT 1 FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY',
    'SELECT 1 FROM snowflake.organization_usage.accounts',
    'SELECT 1 FROM S.T t, SNOWFLAKE.ACCOUNT_USAGE.LOGIN_HISTORY h',
  ])('Snowflake: %s', (sql) => {
    expect(problems(sql, 'snowflake', 'snowflake')).toContainEqual(['unknown_table', 'system_catalog']);
  });

  it.each(['SELECT * FROM information_schema.tables', 'SELECT * FROM system.main.duckdb_views', 'SELECT * FROM temp.main.x'])('a data lake: %s', (sql) => {
    expect(problems(sql, 'duckdb', 's3', null)).toContainEqual(['unknown_table', 'system_catalog']);
  });

  it.each([
    ['SELECT * FROM pg_user', 'postgresql', 'postgresql'],
    ["SELECT * FROM pg_ls_dir('.')", 'postgresql', 'postgresql'],
    ['SELECT * FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY())', 'snowflake', 'snowflake'],
    ['SELECT * FROM sqlite_master', 'duckdb', 's3'],
    ['SELECT * FROM duckdb_tables', 'duckdb', 's3'],
    ['SELECT * FROM duckdb_settings()', 'duckdb', 's3'],
    ['SELECT * FROM pg_catalog.pg_settings', 'duckdb', 's3'],
    ['SELECT * FROM pragma_database_list', 'duckdb', 's3'],
  ])('a catalog relation without a schema, or a catalog function, is refused too: %s', (sql, dialect, dbType) => {
    expect(problems(sql, dialect, dbType, dbType === 's3' ? null : 'db')).not.toBe('accepted');
  });

  it('a query over several sources: `<source>.information_schema.tables` is refused', () => {
    const sources = [
      { key: 'shop', connectionId: 'c1', databaseName: 'shop', dbType: 'postgresql' },
      { key: 'crm', connectionId: 'c2', databaseName: 'crm', dbType: 'postgresql' },
    ];
    for (const sql of [
      'SELECT o.id FROM shop.public.orders o JOIN crm.information_schema.tables t ON true',
      'SELECT o.id FROM shop.public.orders o, crm.pg_catalog.pg_user u',
    ]) {
      const out: any = analyzeDatasetQuery(sql, 'duckdb', { maxQueryLength: 20000, sources: sources as any, sourceKeys: ['shop', 'crm'], crossSource: true });
      expect(out.ok).toBe(false);
      expect(out.problems.map((p: any) => [p.code, p.reason])).toContainEqual(['unknown_table', 'system_catalog']);
    }
  });

  it('a table of the model whose name only looks like one is read', () => {
    expect(problems('SELECT * FROM public.pg_catalog', 'postgresql', 'postgresql')).toBe('accepted');
    expect(problems('SELECT * FROM public.information_schema_copy', 'postgresql', 'postgresql')).toBe('accepted');
    expect(problems('SELECT * FROM system.orders', 'duckdb', 's3', null)).toBe('accepted');
    expect(problems('SELECT * FROM temp.orders', 'duckdb', 's3', null)).toBe('accepted');
  });
});
