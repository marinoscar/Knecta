import {
  validateReadOnly,
  tokenizeSql,
  ReadOnlyViolationError,
  READ_ONLY_ERROR_PREFIX,
  SqlDialect,
} from '../read-only-sql';

const allowed = (sql: string, dialect?: SqlDialect) =>
  expect(() => validateReadOnly(sql, { dialect })).not.toThrow();

const rejected = (sql: string, reason?: string | RegExp, dialect?: SqlDialect) => {
  let caught: unknown;
  try {
    validateReadOnly(sql, { dialect });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ReadOnlyViolationError);
  const error = caught as ReadOnlyViolationError;
  expect(error.message.startsWith(READ_ONLY_ERROR_PREFIX)).toBe(true);
  expect(error.code).toBe('READ_ONLY_VIOLATION');
  if (typeof reason === 'string') expect(error.reason).toBe(reason);
  else if (reason) expect(error.reason).toMatch(reason);
};

describe('validateReadOnly', () => {
  describe('allowed read-only statements', () => {
    it.each([
      'SELECT * FROM users',
      'select id from users;',
      'SELECT 1;;  ',
      '  -- leading comment\nSELECT 1',
      '/* leading block */ SELECT 1',
      '(SELECT a FROM t) UNION ALL (SELECT a FROM u)',
      'WITH ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY id ORDER BY ts) rn FROM events) SELECT * FROM ranked WHERE rn = 1',
      'WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 5) SELECT n FROM r',
      'WITH a AS (SELECT 1 AS x), b AS (SELECT 2 AS y) SELECT * FROM a, b',
      'SELECT * FROM (WITH x AS (SELECT 1 AS v) SELECT v FROM x) sub',
      "SELECT CAST(ts AS TIMESTAMP WITH TIME ZONE) FROM t",
      'SELECT * FROM unnest(ARRAY[1,2]) WITH ORDINALITY',
      'SELECT region, SUM(x) FROM t GROUP BY region WITH ROLLUP',
      "SELECT REPLACE(name, 'a', 'b') FROM t",
      'SELECT INSERT(name, 1, 2, x) FROM t',
      'SELECT t.update, t.delete FROM t',
      'SELECT $1::int',
      'SELECT price$ FROM t',
      "SELECT * FROM t WHERE note LIKE '%\\_%'",
    ])('allows %s', (sql) => allowed(sql));

    it('allows a write keyword inside a string literal', () => {
      allowed("SELECT * FROM audit WHERE action = 'DELETE' OR action = 'DROP TABLE x; INSERT'");
      allowed("SELECT 'it''s; DELETE FROM t' AS s");
    });

    it('allows a write keyword as part of an identifier', () => {
      allowed('SELECT updated_at, deleted_flag, created_by, insert_ts, merge_key FROM orders');
      allowed('SELECT "DELETE", "drop table" FROM t');
    });

    it('ignores keywords and semicolons inside comments', () => {
      allowed('SELECT 1 -- ; DELETE FROM t');
      allowed('SELECT 1 /* ; DROP TABLE t; */ FROM dual');
    });

    it('allows dollar-quoted strings that contain keywords', () => {
      allowed("SELECT $$; DELETE FROM t$$ AS s", 'postgresql');
      allowed('SELECT $tag$ DROP TABLE x; $tag$', 'snowflake');
    });

    it('checks a rule both ways when the dialect does not fix it', () => {
      // Dollar quoting is not certain without a dialect, so the ';' may be code.
      rejected('SELECT $$; DELETE FROM t$$ AS s', undefined, 'generic');
    });

    it('uses rules the dialect fixes', () => {
      allowed('SELECT 5 # 3 AS xor_value', 'postgresql');
      allowed('SELECT [order;id] FROM t', 'sqlserver');
      allowed('SELECT `weird;name` FROM t', 'mysql');
      allowed('SELECT 7 // 2 AS q', 'duckdb');
      rejected('SELECT 1 # comment ; DROP TABLE t', undefined, 'postgresql');
    });

    it('allows discovery statements only where the dialect supports them', () => {
      allowed('SHOW TABLES', 'snowflake');
      allowed('DESCRIBE TABLE t', 'snowflake');
      allowed('EXPLAIN SELECT 1', 'postgresql');
      allowed('FROM my_view SELECT a', 'duckdb');
      rejected('SHOW TABLES', 'SHOW', 'generic');
      rejected('DESCRIBE t', 'DESCRIBE', 'postgresql');
    });
  });

  describe('multiple statements', () => {
    it.each([
      'SELECT 1; SELECT 2',
      'SELECT 1; DROP TABLE users',
      'SELECT 1;\n-- comment\nDELETE FROM t',
      "SELECT 'a'; UPDATE t SET x = 1",
      'SELECT 1 /* c */ ; /* c */ SELECT 2;',
    ])('rejects %s', (sql) => rejected(sql));

    it('reports the reason without echoing the SQL', () => {
      try {
        validateReadOnly('SELECT secret_column FROM t; SELECT 2');
        fail('expected a violation');
      } catch (err) {
        expect((err as Error).message).toBe(`${READ_ONLY_ERROR_PREFIX} (multiple statements)`);
        expect((err as Error).message).not.toContain('secret_column');
      }
    });
  });

  describe('statement types', () => {
    it.each([
      ["INSERT INTO users (name) VALUES ('a')", 'INSERT'],
      ["UPDATE users SET name = 'b'", 'UPDATE'],
      ['DELETE FROM users', 'DELETE'],
      ['MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET x = s.x', 'MERGE'],
      ['CALL my_procedure()', 'CALL'],
      ["COPY users TO '/tmp/u.csv'", 'COPY'],
      ['COPY INTO @stage FROM users', 'COPY'],
      ["PUT file:///tmp/x @stage", 'PUT'],
      ['EXECUTE my_plan', 'EXECUTE'],
      ['EXECUTE IMMEDIATE $$DROP TABLE t$$', 'EXECUTE'],
      ['USE ROLE ACCOUNTADMIN', 'USE'],
      ['SET x = 1', 'SET'],
      ['DROP TABLE users', 'DROP'],
      ['CREATE TABLE x (id INT)', 'CREATE'],
      ['ALTER TABLE users ADD COLUMN e TEXT', 'ALTER'],
      ['TRUNCATE TABLE users', 'TRUNCATE'],
      ['GRANT SELECT ON users TO alice', 'GRANT'],
      ['BEGIN', 'BEGIN'],
      ['VALUES (1)', 'VALUES'],
    ])('rejects %s', (sql, reason) => rejected(sql, reason));

    it('is case-insensitive', () => {
      rejected("insert into users values (1)", 'INSERT');
      rejected('Delete From users', 'DELETE');
    });

    it('rejects SELECT INTO (creates a table or writes a file)', () => {
      rejected('SELECT * INTO new_table FROM users', 'INTO');
      rejected("SELECT * FROM users INTO OUTFILE '/tmp/x'", 'INTO');
    });

    it('rejects locking reads', () => {
      rejected('SELECT * FROM t FOR UPDATE', 'locking read');
      rejected('SELECT * FROM t FOR SHARE', 'locking read');
      rejected('SELECT * FROM t FOR KEY SHARE', 'locking read');
    });

    it('rejects functions with side effects outside the data', () => {
      rejected('SELECT pg_terminate_backend(123)', 'function PG_TERMINATE_BACKEND');
      rejected("SELECT pg_read_file('/etc/passwd')", 'function PG_READ_FILE');
      rejected("SELECT SYSTEM$CANCEL_ALL_QUERIES(1)", /SYSTEM\$CANCEL/);
      rejected("SELECT set_config('x', 'y', false)", 'function SET_CONFIG');
    });

    it('rejects empty input', () => {
      rejected('', 'empty statement');
      rejected('   ;  ', 'empty statement');
      rejected('-- only a comment', 'empty statement');
    });
  });

  describe('data-modifying CTEs', () => {
    it('rejects a CTE whose main statement is not a SELECT', () => {
      rejected('WITH x AS (SELECT 1) DELETE FROM t', 'DELETE');
      rejected('WITH x AS (SELECT id FROM s) INSERT INTO t SELECT id FROM x', 'INSERT');
    });

    it('rejects a write inside a CTE body', () => {
      rejected('WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d', 'DELETE');
      rejected('WITH u AS (UPDATE t SET x = 1 RETURNING id) SELECT * FROM u', 'UPDATE');
    });

    it('rejects a WITH that has no main statement', () => {
      rejected('WITH x AS (SELECT 1)', /^WITH/);
    });
  });

  describe('comments and lexical tricks', () => {
    it('rejects a statement hidden after a line comment ends', () => {
      rejected('SELECT 1 --x\n; DROP TABLE t');
    });

    it('rejects nested block comments instead of guessing how they nest', () => {
      rejected('SELECT 1 /* /* */ ; DROP TABLE t; -- */', 'nested comment');
    });

    it('rejects MySQL executable comments', () => {
      rejected('SELECT 1 /*! ; DROP TABLE t */', 'executable comment');
    });

    it('does not join words split by a comment into a keyword', () => {
      allowed('SELECT DEL/**/ETE FROM t');
    });

    it('rejects unterminated literals and comments', () => {
      rejected("SELECT 'abc", 'unterminated string or identifier');
      rejected('SELECT 1 /* open', 'unterminated comment');
      rejected('SELECT $$abc', 'unterminated dollar-quoted string');
    });

    it('catches a statement hidden by backslash-escape ambiguity', () => {
      // With backslash escapes (MySQL, Snowflake): '\'' is one literal, then DROP runs.
      rejected("SELECT '\\'' ; DROP TABLE t; '' AS x");
      // Without backslash escapes (PostgreSQL, SQL Server): 'a\' ends, then DROP runs.
      rejected("SELECT 'a\\' ; DROP TABLE t; --' AS x");
    });

    it('catches a statement hidden behind a # or // comment', () => {
      // MySQL treats # as a comment: the quote is commented out and DROP runs.
      rejected("SELECT 1 # '\n; DROP TABLE t; -- '");
      // Snowflake treats // as a comment.
      rejected("SELECT 1 // '\n; DROP TABLE t; -- '");
    });

    it('catches a statement hidden by dollar-quote ambiguity', () => {
      rejected("SELECT $a$ ' $a$ ; DROP TABLE t; -- '");
    });

    it('catches a statement hidden by bracket or backtick identifiers', () => {
      rejected("SELECT [a'] ; DROP TABLE t; --']");
      rejected("SELECT `a'` ; DROP TABLE t; --'`");
    });
  });
});

describe('tokenizeSql', () => {
  it('splits words, literals, comments and punctuation', () => {
    const tokens = tokenizeSql("select a.b, 'x;y' -- c\nfrom t;");
    expect(tokens.map((t) => t.type)).toEqual([
      'word',
      'word',
      'dot',
      'word',
      'comma',
      'string',
      'comment',
      'word',
      'word',
      'semicolon',
    ]);
    expect(tokens[0].value).toBe('SELECT');
  });

  it('reads doubled quotes as one literal', () => {
    const tokens = tokenizeSql("SELECT 'it''s'");
    expect(tokens[1]).toEqual({ type: 'string', value: "'it''s'" });
  });
});
