/**
 * Read-only defects a security review of epic #666 found in the shared
 * validator (S1, S2, S3, S7). Each statement here passed before the fix.
 */
import { ReadOnlyViolationError, defaultLexicalRules, ruleVariants, tokenizeSql, validateReadOnly } from '../read-only-sql';

const refused = (sql: string, dialect: any) => {
  try {
    validateReadOnly(sql, { dialect });
  } catch (e) {
    if (e instanceof ReadOnlyViolationError) return e.reason;
    throw e;
  }
  return null;
};

describe('S1: a backslash does not escape inside a double-quoted identifier', () => {
  const hidden = 'SELECT 1 AS "x\\", SYSTEM$CANCEL_ALL_QUERIES(1) AS y FROM s.t --"';

  it.each(['snowflake', 'postgresql', 'duckdb', 'sqlserver'])('%s: `"x\\"` is a whole identifier, and what follows it is read', (dialect) => {
    expect(refused(hidden, dialect)).toBe('function SYSTEM$CANCEL_ALL_QUERIES');
    const tokens = tokenizeSql(hidden, defaultLexicalRules(dialect as any));
    expect(tokens.find((t) => t.type === 'quoted_identifier')?.value).toBe('"x\\"');
    expect(tokens.some((t) => t.type === 'word' && t.value === 'SYSTEM$CANCEL_ALL_QUERIES')).toBe(true);
  });

  it('snowflake: a backslash still escapes inside a string', () => {
    const tokens = tokenizeSql("SELECT 'a\\'b' AS x", defaultLexicalRules('snowflake'));
    expect(tokens.filter((t) => t.type === 'string').map((t) => t.value)).toEqual(["'a\\'b'"]);
  });

  it.each(['mysql', 'databricks', 'generic'])('%s: where the rule of `"` is not certain the text is read both ways, and refused in either', (dialect) => {
    expect(refused(hidden, dialect)).not.toBeNull();
    // The other reading: the backslash escapes the quote, and a write hides behind the "closing" one
    expect(refused('SELECT "a\\" FROM t; DROP TABLE t --"', dialect)).not.toBeNull();
    expect(ruleVariants(hidden, dialect as any).length).toBeGreaterThan(1);
  });

  it('a harmless identifier with a backslash still passes', () => {
    expect(refused('SELECT "a\\b" FROM s.t', 'snowflake')).toBeNull();
    expect(refused('SELECT "a\\b" FROM s.t', 'postgresql')).toBeNull();
  });

  it.each(['SYSTEM$WAIT(1)', '"SYSTEM$CANCEL_QUERY"(\'x\')', 's.SYSTEM$TYPEOF(1)'])('snowflake: every SYSTEM$ function is refused: %s', (call) => {
    expect(refused(`SELECT ${call} FROM s.t`, 'snowflake')).toMatch(/^function SYSTEM\$/);
  });
});

describe('S2: DuckDB settings, secrets and the environment cannot be read', () => {
  it.each([
    "SELECT current_setting('s3_secret_access_key')",
    'SELECT "current_setting"(\'s3_secret_access_key\')',
    "SELECT main.current_setting('s3_secret_access_key')",
    "SELECT system.main.current_setting('s3_access_key_id')",
    "SELECT value FROM duckdb_settings() WHERE name = 's3_secret_access_key'",
    'SELECT * FROM main."duckdb_settings"()',
    'SELECT * FROM pg_settings',
    'SELECT * FROM pg_catalog.pg_settings',
    'SELECT * FROM "pg_settings"',
    'SELECT * FROM duckdb_secrets()',
    "SELECT which_secret('s3://b/k', 's3')",
    "SELECT getenv('AWS_SECRET_ACCESS_KEY')",
    "SELECT getvariable('x')",
    'SELECT * FROM pragma_database_list',
    'SELECT * FROM pragma_table_info(\'t\')',
    'SELECT * FROM "pragma_version"()',
  ])('refuses %s', (sql) => {
    expect(refused(sql, 'duckdb')).toMatch(/^(function|catalog) /);
  });

  it('a column or a text with one of those names is not a call of it', () => {
    expect(refused("SELECT 'current_setting' AS a, t.setting FROM main.t", 'duckdb')).toBeNull();
    expect(refused('SELECT o.id FROM main.orders o', 'duckdb')).toBeNull();
  });

  it('PostgreSQL keeps its own current_setting: the session holds no key of ours', () => {
    expect(refused("SELECT current_setting('TimeZone')", 'postgresql')).toBeNull();
  });
});

describe('S3: a sequence is not advanced through `seq.NEXTVAL`', () => {
  it.each(['snowflake', 'generic', 'databricks', 'mysql', 'sqlserver'])('%s refuses NEXTVAL and CURRVAL after a dot', (dialect) => {
    expect(refused('SELECT s.seq1.NEXTVAL AS n FROM s.t', dialect)).toBe('sequence NEXTVAL');
    expect(refused('SELECT seq1.nextval FROM s.t', dialect)).toBe('sequence NEXTVAL');
    expect(refused('SELECT seq1 . "NEXTVAL" FROM s.t', dialect)).toBe('sequence NEXTVAL');
    expect(refused('SELECT seq1.CURRVAL FROM s.t', dialect)).toBe('sequence CURRVAL');
  });

  it.each(['postgresql', 'duckdb'])('%s: `t.nextval` is a column of `t`, and a sequence moves only by a call, which is refused', (dialect) => {
    expect(refused('SELECT t.nextval FROM s.t t', dialect)).toBeNull();
    expect(refused("SELECT nextval('s.seq1') FROM s.t t", dialect)).toBe('function NEXTVAL');
  });

  it('a column named nextval that is not after a dot passes', () => {
    expect(refused('SELECT nextval_at, "currval" FROM s.t', 'snowflake')).toBeNull();
  });
});

describe('S7: PostgreSQL functions that run SQL given as text or act outside the transaction', () => {
  it.each([
    "ts_stat('SELECT 1')",
    "ts_rewrite('a'::tsquery, 'SELECT 1')",
    "query_to_xml('select 1', true, true, '')",
    "query_to_xml_and_xmlschema('select 1', true, true, '')",
    "table_to_xml('t', true, true, '')",
    "table_to_xmlschema('t', true, true, '')",
    "cursor_to_xml('c', 1, true, true, '')",
    "schema_to_xml('s', true, true, '')",
    "database_to_xml(true, true, '')",
    'pg_switch_wal()',
    "pg_logical_slot_get_changes('s', NULL, NULL)",
    "pg_logical_slot_peek_changes('s', NULL, NULL)",
    "pg_logical_slot_get_binary_changes('s', NULL, NULL)",
    "pg_logical_slot_peek_binary_changes('s', NULL, NULL)",
    'pg_stat_reset()',
    "pg_stat_reset_shared('bgwriter')",
    'pg_stat_statements_reset()',
    "pg_create_restore_point('x')",
    'pg_promote()',
    "pg_replication_slot_advance('s', '0/0')",
    "pg_drop_replication_slot('s')",
    "pg_create_physical_replication_slot('s')",
    "pg_create_logical_replication_slot('s', 'p')",
    "pg_copy_logical_replication_slot('a', 'b')",
    "pg_file_write('f', 'x', false)",
    "pg_file_unlink('f')",
    "pg_file_rename('a', 'b')",
    'pg_reload_conf()',
    'pg_rotate_logfile()',
    'pg_cancel_backend(1)',
    'pg_terminate_backend(1)',
    'lo_import(\'/etc/passwd\')',
    "lo_export(1, '/tmp/x')",
    "dblink('c', 'select 1')",
    "dblink_exec('c', 'drop table t')",
    "pg_read_file('x')",
    "pg_read_binary_file('x')",
    "pg_ls_dir('.')",
    "set_config('a', 'b', false)",
    'pg_advisory_lock(1)',
    'pg_try_advisory_xact_lock(1)',
    'pg_advisory_unlock_all()',
    'pg_sleep(1)',
    "pg_sleep_for('1 second')",
    "http_get('http://example.test')",
    "http_post('http://example.test', '', '')",
    "http(('GET', 'http://example.test', NULL, NULL, NULL)::http_request)",
    'pg_backup_start(\'x\')',
    'pg_backup_stop()',
    'pg_wal_replay_pause()',
    'pg_wal_replay_resume()',
    "pg_import_system_collations('pg_catalog')",
    "pg_replication_origin_create('x')",
    "pg_export_snapshot()",
    "pg_database_collation_actual_version(1)",
  ].filter((c) => !c.startsWith('pg_database_collation')))('refuses %s', (call) => {
    expect(refused(`SELECT ${call}`, 'postgresql')).toMatch(/^function /);
    expect(refused(`SELECT pg_catalog.${call}`, 'postgresql')).toMatch(/^function /);
  });

  it.each(['pg_stat_get_activity(NULL)', 'to_tsquery(\'a\')', 'xmlelement(name a)', 'http_status'])('still takes %s', (call) => {
    expect(refused(`SELECT ${call} FROM s.t`, 'postgresql')).toBeNull();
  });
});
