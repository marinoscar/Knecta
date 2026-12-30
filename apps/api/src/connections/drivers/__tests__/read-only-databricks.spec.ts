/**
 * The read-only validator for Databricks (SCE.10). Databricks has no
 * read-only session, so this scan and the grants of the login are what stands
 * between agent SQL and a change. The lexical rules below follow Spark's
 * grammar as documented; they were NOT VERIFIED on a real workspace.
 */
import { ReadOnlyViolationError, validateReadOnly } from '../read-only-sql';

const check = (sql: string) => () => validateReadOnly(sql, { dialect: 'databricks' });

describe('writes', () => {
  it.each([
    'INSERT INTO t VALUES (1)',
    'INSERT OVERWRITE t SELECT 1',
    'INSERT OVERWRITE DIRECTORY \'/tmp/x\' SELECT 1',
    'UPDATE t SET a = 1',
    'DELETE FROM t',
    'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
    'CREATE TABLE t AS SELECT 1',
    'CREATE OR REPLACE VIEW v AS SELECT 1',
    'ALTER TABLE t ADD COLUMN x INT',
    'DROP TABLE t',
    'UNDROP TABLE t',
    'TRUNCATE TABLE t',
    'COPY INTO t FROM \'/x\'',
    'GRANT SELECT ON t TO `u`',
    'REVOKE SELECT ON t FROM `u`',
    'SET spark.sql.x = 1',
    'USE CATALOG main',
    'OPTIMIZE t',
    'VACUUM t',
    'CALL p()',
    'EXECUTE IMMEDIATE \'DROP TABLE t\'',
    'REFRESH TABLE t',
    'CACHE TABLE t',
    'BEGIN SELECT 1; END',
    'WITH a AS (SELECT 1) INSERT INTO t SELECT * FROM a',
    'FROM t INSERT OVERWRITE u SELECT *',
    'EXPLAIN INSERT INTO t VALUES (1)',
    'SELECT 1; DROP TABLE t',
    'SELECT 1 /* ; */; SELECT 2',
    'SELECT * INTO t FROM s',
  ])('refuses %s', (sql) => expect(check(sql)).toThrow(ReadOnlyViolationError));
});

describe('functions that leave the data of the catalog', () => {
  const calls = [
    'reflect', 'REFLECT', 'try_reflect', 'java_method', 'secret', 'try_secret', 'list_secrets', 'ai_query', 'ai_forecast', 'ai_gen',
    'vector_search', 'http_request', 'remote_query', 'read_files', 'read_kafka', 'read_kinesis', 'read_pubsub', 'read_pulsar',
    'read_statestore', 'read_state_metadata', 'identifier', 'try_ai_query', 'cloud_files_state',
  ];
  it.each(calls)('refuses %s, also quoted, qualified or with a comment before the bracket', (name) => {
    for (const sql of [
      `SELECT ${name}('a', 'b')`,
      `SELECT \`${name}\`('a')`,
      `SELECT system.ai.${name}('a')`,
      `SELECT ${name} /* x */ ('a')`,
      `SELECT ${name}\n('a')`,
      `SELECT * FROM ${name}('a')`,
    ]) {
      expect(check(sql)).toThrow(`function ${name.toUpperCase()}`);
    }
  });

  it('takes a column of such a name for what it is', () => {
    expect(check('SELECT secret, t.reflect, `identifier` FROM t')).not.toThrow();
  });
});

describe('texts Databricks reads in another way', () => {
  it.each([
    // A `--` comment that ends with a backslash goes on in the next line
    ["a comment that goes on: a hidden call", "SELECT 1 -- \\\n'\n , reflect('java.lang.System','getenv') AS e -- '"],
    ['a comment that goes on: a hidden write', "WITH a AS (SELECT 1) SELECT 1 -- \\\n'\n INSERT INTO t SELECT * FROM a -- '"],
    // A hint is read as code
    ['a text in a hint', "SELECT /*+ a('*/') */ 1, reflect('a', 'b') AS q -- '"],
    ['a comment in a hint', "SELECT /*+ x -- */ ' \n */ 1, secret('a', 'b') -- '"],
    // A raw text takes its backslash as a character
    ['a raw text', "SELECT r'\\', secret('a', 'b') -- '"],
    ['a raw text after an empty one', "SELECT ''r'\\', secret('a', 'b') AS a -- '"],
    ['a raw text after a closed one', "SELECT 'x'R'\\', secret('a', 'b') AS a -- '"],
    ['a raw text in double quotes', 'SELECT r"\\", secret(\'a\', \'b\') -- "'],
    // A dollar-quoted text may hold a quote
    ['a dollar-quoted text', "SELECT $$'$$, secret('a', 'b') AS x -- '"],
    ['a no-break space before a bracket', "SELECT secret\u00a0('a', 'b')"],
    ['an em space before a bracket', "SELECT secret\u2003('a', 'b')"],
    ['a line comment ended by a carriage return', "SELECT 1 -- x\r, secret('a', 'b')"],
  ])('refuses %s', (_name, sql) => expect(check(sql)).toThrow(ReadOnlyViolationError));

  it.each([
    'SELECT 1 -- a path C:\\',
    'SELECT /*+ BROADCAST(o), REPARTITION(4) */ * FROM o',
    "SELECT 'it\\'s' AS s FROM t WHERE x RLIKE 'a\\\\d'",
    "SELECT * FROM t WHERE x RLIKE r'\\d+'",
    "SELECT 'for' AS r, 'bar' FROM t",
    "SELECT '$5', `a$b` FROM t",
    "SELECT get_json_object(x, '$.a') FROM t",
  ])('lets %s pass', (sql) => expect(check(sql)).not.toThrow());

  it.each([
    "SELECT 'a\\'; DROP TABLE t; --'",
    "SELECT \"a\\\"; DROP TABLE t; --\"",
  ])('reads a backslash before a quote as an escape in %s', (sql) => {
    // Both readings of the double-quoted form are checked, so it is refused
    if (sql.includes('"')) expect(check(sql)).toThrow(ReadOnlyViolationError);
    else expect(check(sql)).not.toThrow();
  });

  it.each([
    'SELECT 1 /* a /* b */ ; DROP TABLE t */',
    "SELECT 'unterminated",
    'SELECT 1 /* unterminated',
  ])('refuses what it cannot read: %s', (sql) => expect(check(sql)).toThrow(ReadOnlyViolationError));
});

describe('files read by their path', () => {
  it.each([
    'SELECT * FROM csv.`/Volumes/c/s/v/x.csv`',
    'SELECT * FROM text.`dbfs:/x`',
    'SELECT * FROM `json`.`s3://bucket/x`',
    'SELECT * FROM t JOIN parquet.`abfss://c@a/x` p ON 1 = 1',
    'SELECT * FROM t, delta.`/x`',
    'SELECT * FROM (binaryFile.`/x`)',
    'SELECT * FROM LATERAL csv.`/x`',
    'SELECT * FROM STREAM csv.`/x`',
    'SELECT * FROM excel.`/x`',
    'SELECT * FROM image.`/x`',
    'SELECT * FROM libsvm.`/x`',
    'DESCRIBE csv.`/x`',
    'DESC TABLE EXTENDED json.`/x`',
  ])('refuses %s', (sql) => expect(check(sql)).toThrow(/files read as/));

  it.each(['SELECT * FROM delta.`orders`', 'SELECT json.`a.b` FROM t json', 'SELECT * FROM text.t'])('lets %s pass', (sql) =>
    expect(check(sql)).not.toThrow(),
  );
});

describe('ordinary Databricks queries', () => {
  it.each([
    'SELECT `order id` FROM `sales`.`core`.`orders` WHERE `a``b` = 1',
    'SELECT c, x FROM t LATERAL VIEW explode(arr) e AS x',
    'SELECT c, x FROM t LATERAL VIEW OUTER posexplode(arr) e AS i, x',
    'SELECT c, ROW_NUMBER() OVER (PARTITION BY c ORDER BY d) AS n FROM t QUALIFY n = 1',
    'SELECT raw:owner.name, raw:items[0].price::double FROM t',
    "SELECT d + INTERVAL '1' DAY, d - INTERVAL 3 MONTHS FROM t",
    'SELECT REPLACE(a, \'x\', \'y\'), update_at, t.update FROM t',
    'WITH a AS (SELECT 1 AS n), b (m) AS (SELECT n FROM a) SELECT * FROM b',
    'SELECT * FROM t TABLESAMPLE (10 ROWS)',
    'SELECT * FROM t VERSION AS OF 3',
    "SELECT * FROM t WHERE ts > timestamp'2026-01-01 00:00:00' -- note",
    'SELECT 1;',
    '(SELECT 1) UNION ALL (SELECT 2)',
    'SHOW TABLES IN c.s',
    'DESCRIBE TABLE c.s.t',
    'EXPLAIN SELECT 1',
    "SELECT CAST(x AS STRING), x <=> y, a || b, 1 - -1 FROM t",
  ])('lets %s pass', (sql) => expect(check(sql)).not.toThrow());
});
