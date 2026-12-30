/**
 * #558 — references to earlier steps (`{{step<N>.<column>}}`) are filled by
 * code, and placeholders that nothing fills are found.
 */
import {
  defaultLexicalRules,
  SqlDialect as LexicalDialect,
  tokenizeSqlSpans,
  validateReadOnly,
} from '../../../../connections/drivers/read-only-sql';
import type { StepResultData } from '../../types';
import { fillStepRefs, findPlaceholders, findStepRefs, MAX_STEP_VALUES, neutraliseStepRefs } from '../step-values';
import type { SqlDialect } from '../../../../common/sql/sql-analysis';

const DIALECTS: SqlDialect[] = ['postgresql', 'snowflake', 'mysql', 'databricks', 'duckdb', 'sqlserver'];

const data = (rows: unknown[][], columns = ['v'], truncated = false): StepResultData => ({
  columns,
  rows,
  rowCount: rows.length,
  truncated,
});
const results = (values: unknown[], columns = ['v']) => new Map([[1, data(values.map((v) => [v]), columns)]]);

function fill(sql: string, values: unknown[], dialect: SqlDialect | null = 'postgresql') {
  const out = fillStepRefs(sql, results(values), dialect);
  if (!out.ok) throw new Error(out.error);
  return out;
}

const IN_SQL = 'SELECT a FROM t WHERE c IN ({{step1.v}})';
const EQ_SQL = 'SELECT a FROM t WHERE c = {{step1.v}}';

describe('fillStepRefs', () => {
  it('writes every value inside IN and NOT IN', () => {
    expect(fill(IN_SQL, ['A', 'B', 'C']).sql).toBe("SELECT a FROM t WHERE c IN ('A', 'B', 'C')");
    expect(fill('SELECT a FROM t WHERE c NOT IN ({{step1.v}})', ['A', 'B']).sql).toBe(
      "SELECT a FROM t WHERE c NOT IN ('A', 'B')",
    );
    expect(fill("SELECT a FROM t WHERE c IN ('z', {{step1.v}})", ['A', 'B']).sql).toBe("SELECT a FROM t WHERE c IN ('z', 'A', 'B')");
  });

  it('writes a single value anywhere and reports step, column and count only', () => {
    const out = fill(EQ_SQL, ['A']);
    expect(out.sql).toBe("SELECT a FROM t WHERE c = 'A'");
    expect(out.used).toEqual([{ stepId: 1, column: 'v', count: 1 }]);
  });

  it('dedupes and drops nulls', () => {
    const out = fill(IN_SQL, ['A', null, 'A', undefined, 'B']);
    expect(out.sql).toBe("SELECT a FROM t WHERE c IN ('A', 'B')");
    expect(out.used).toEqual([{ stepId: 1, column: 'v', count: 2 }]);
    // One distinct value is enough for a scalar position
    expect(fill(EQ_SQL, ['A', 'A', null]).sql).toBe("SELECT a FROM t WHERE c = 'A'");
  });

  it('matches the column without case, preferring the exact name', () => {
    const r = new Map([[1, data([['x']], ['Class_Name'])]]);
    const out = fillStepRefs('SELECT {{step1.class_name}}', r, 'postgresql');
    expect(out).toMatchObject({ ok: true, sql: "SELECT 'x'", used: [{ stepId: 1, column: 'Class_Name', count: 1 }] });
    const both = new Map([[1, data([['lower', 'upper']], ['v', 'V'])]]);
    expect(fillStepRefs('SELECT {{step1.V}}', both, 'postgresql')).toMatchObject({ sql: "SELECT 'upper'" });
  });

  it('replaces the quotes of a quoted token, and accepts spaces and a quoted column', () => {
    expect(fill("SELECT a FROM t WHERE c = '{{step1.v}}'", ['A']).sql).toBe("SELECT a FROM t WHERE c = 'A'");
    expect(fill("SELECT a FROM t WHERE c IN ('{{step1.v}}')", ['A', 'B']).sql).toBe("SELECT a FROM t WHERE c IN ('A', 'B')");
    expect(fill('SELECT {{ step1 . v }}', ['A']).sql).toBe("SELECT 'A'");
    const r = new Map([[1, data([['A']], ['Class Name'])]]);
    expect(fillStepRefs('SELECT {{step1."Class Name"}}', r, 'postgresql')).toMatchObject({ sql: "SELECT 'A'" });
  });

  it('writes dates, numbers, booleans and bigints by type', () => {
    expect(fill(EQ_SQL, [new Date('2024-03-05T00:00:00.000Z')]).sql).toContain("c = '2024-03-05'");
    expect(fill(EQ_SQL, [new Date('2024-03-05T07:08:09.010Z')]).sql).toContain("c = '2024-03-05 07:08:09.010'");
    expect(fill(IN_SQL, [1, 2.5, -3, -0]).sql).toContain('IN (1, 2.5, -3, 0)');
    expect(fill(IN_SQL, [true, false]).sql).toContain('IN (TRUE, FALSE)');
    expect(fill(IN_SQL, [true, false], 'sqlserver').sql).toContain('IN (1, 0)');
    expect(fill(EQ_SQL, [BigInt('9007199254740993')]).sql).toContain('c = 9007199254740993');
  });

  it('does not turn a negative value after a minus into a comment', () => {
    const out = fill('SELECT 10 -{{step1.v}} AS x FROM t', [-5]);
    expect(out.sql).toBe('SELECT 10 - -5 AS x FROM t');
    expect(tokenizeSqlSpans(out.sql).some((t) => t.type === 'comment')).toBe(false);
  });

  it('leaves a statement without references unchanged and ignores a token in a comment', () => {
    const sql = 'SELECT 1 -- {{step9.v}}\n/* {{step9.v}} */';
    expect(findStepRefs(sql)).toEqual([]);
    expect(fillStepRefs(sql, new Map(), 'postgresql')).toEqual({ ok: true, sql, used: [], literals: [] });
  });

  describe('errors', () => {
    const SECRET = 'SecretValueTepic';
    const errorOf = (sql: string, r: Map<number, StepResultData>, dialect: SqlDialect | null = 'postgresql') => {
      const out = fillStepRefs(sql, r, dialect);
      if (out.ok) throw new Error(`expected an error, got ${out.sql}`);
      expect(out.error).not.toContain(SECRET);
      return out.error;
    };

    it.each<[string, string, Map<number, StepResultData>, RegExp]>([
      ['no result', 'SELECT {{step2.v}}', results([SECRET]), /step 2 has no query result/],
      ['missing column', 'SELECT {{step1.other}}', results([SECRET]), /has no column "other"/],
      ['no rows', IN_SQL, results([]), /returned no value/],
      ['only nulls', IN_SQL, results([null, null]), /returned no value/],
      ['several where one is needed', EQ_SQL, results([SECRET, `${SECRET}2`]), /returned 2 values .* exactly one/],
      ['several in a function inside IN', 'SELECT 1 WHERE c IN (LOWER({{step1.v}}))', results([SECRET, 'b']), /exactly one/],
      ['truncated', IN_SQL, new Map([[1, data([[SECRET]], ['v'], true)]]), /cut at the row limit/],
      ['object value', IN_SQL, results([{ secret: SECRET }]), /cannot be written as a SQL literal/],
      ['array value', IN_SQL, results([[SECRET]]), /cannot be written/],
      ['NUL character', IN_SQL, results([`${SECRET}\0`]), /cannot be written/],
      ['not finite', IN_SQL, results([Number.NaN]), /cannot be written/],
      ['unsafe integer', IN_SQL, results([2 ** 60]), /cannot be written/],
      ['invalid date', IN_SQL, results([new Date('nope')]), /cannot be written/],
      ['inside a longer string', "SELECT 1 WHERE c LIKE '%{{step1.v}}%'", results([SECRET]), /longer string or a quoted name/],
      ['inside a quoted name', 'SELECT "col_{{step1.v}}" FROM t', results([SECRET]), /longer string or a quoted name/],
      ['unreadable text', "SELECT '{{step1.v}}", results([SECRET]), /could not be read/],
    ])('%s', (_name, sql, r, expected) => {
      expect(errorOf(sql, r)).toMatch(expected);
    });

    it(`accepts ${MAX_STEP_VALUES} values and refuses one more`, () => {
      const many = (n: number) => results(Array.from({ length: n }, (_, i) => `${SECRET}${i}`));
      expect(fillStepRefs(IN_SQL, many(MAX_STEP_VALUES), 'postgresql').ok).toBe(true);
      expect(errorOf(IN_SQL, many(MAX_STEP_VALUES + 1))).toMatch(/at most 1000/);
    });
  });

  describe('values cannot break out of their literal', () => {
    const VALUES = [
      "x' OR 1=1 --",
      'trailing\\',
      "back\\' OR 1=1 --",
      "\\\\' ; DROP TABLE t; --",
      "it's",
      "''",
      '"; DELETE FROM t',
      '/* open',
      'line\nbreak -- x',
      '$$ tag',
      'ñandú',
      // Look like a reference or a placeholder: data, not filled again, not reported
      '{{step1.v}}',
      '{{x}}',
      '${x}',
      ':class_1',
      '<CLASS_1_FROM_STEP_1>',
      "' OR c = :x --",
    ];

    /** The value a literal stands for in the dialect. */
    const decode = (literal: string, dialect: SqlDialect) => {
      const escaped = literal.startsWith('E') || ['snowflake', 'mysql', 'databricks'].includes(dialect);
      const body = literal.slice(literal.indexOf("'") + 1, -1);
      return escaped ? body.replace(/\\(.)|''/gs, (_m, c) => c ?? "'") : body.replace(/''/g, "'");
    };

    describe.each(DIALECTS)('%s', (dialect) => {
      it.each(VALUES)('value %j', (value) => {
        const out = fill(IN_SQL, [value, 'second'], dialect);
        expect(() => validateReadOnly(out.sql, { dialect: dialect as LexicalDialect })).not.toThrow();

        const tokens = tokenizeSqlSpans(out.sql, defaultLexicalRules(dialect as LexicalDialect));
        expect(tokens.filter((t) => t.type === 'comment')).toEqual([]);
        const strings = tokens.filter((t) => t.type === 'string' || (t.type === 'quoted_identifier' && t.value.startsWith('"')));
        expect(strings).toHaveLength(2);
        // The literal with its prefix, when it has one (E'..' or N'..')
        const literals = strings.map((t) => {
          const prefixed = /[EN]/.test(out.sql[t.start - 1] ?? '') ? t.start - 1 : t.start;
          return out.sql.slice(prefixed, t.end);
        });
        expect(literals.map((l) => decode(l, dialect))).toEqual([value, 'second']);
        // Nothing but the two literals follows IN
        expect(out.sql.startsWith('SELECT a FROM t WHERE c IN (')).toBe(true);
        expect(out.sql.endsWith("'second')")).toBe(true);

        // What runValidatedQuery checks: no dialect, the filled literals are data
        expect(findPlaceholders(out.sql, { filled: out.literals })).toEqual([]);
        expect(findPlaceholders(out.sql, { dialect, filled: out.literals })).toEqual([]);
      });
    });

    it('fills once: a value holding a token stays text even when that step exists', () => {
      const r = new Map([
        [1, data([['{{step2.v}}']])],
        [2, data([['LEAK']])],
      ]);
      const out = fillStepRefs('SELECT {{step1.v}}, {{step2.v}}', r, 'postgresql');
      expect(out).toMatchObject({ ok: true, sql: "SELECT '{{step2.v}}', 'LEAK'" });
    });
  });
});

describe('neutraliseStepRefs', () => {
  it('writes a neutral literal, a number for a row count', () => {
    expect(neutraliseStepRefs(IN_SQL)).toBe("SELECT a FROM t WHERE c IN ('x')");
    expect(neutraliseStepRefs('SELECT a FROM t LIMIT {{step1.v}}')).toBe('SELECT a FROM t LIMIT 1');
  });
});

describe('findPlaceholders', () => {
  it.each<[string, string]>([
    ['SELECT a FROM t WHERE c IN (:class_1, :class_2)', ':class_1'],
    ['SELECT :class_1 AS c', ':class_1'],
    ['SELECT a FROM t WHERE c = :class_1', ':class_1'],
    ['SELECT a FROM t WHERE c=:class_1', ':class_1'],
    ['SELECT a FROM t WHERE d BETWEEN :start AND :end', ':start'],
    ["SELECT a FROM t WHERE c = '<CLASS_1_FROM_STEP_1>'", "'<CLASS_1_FROM_STEP_1>'"],
    ['SELECT a FROM t WHERE c = {{x}}', '{{x}}'],
    ["SELECT a FROM t WHERE c = '{{x}}'", '{{x}}'],
    ['SELECT a FROM t WHERE c = ${x}', '${x}'],
    ["SELECT a FROM t WHERE c = '${x}'", '${x}'],
    ['SELECT a FROM sales_${year}', '${year}'],
    ['SELECT a FROM t WHERE c IN ({{step1.v}})', '{{step1.v}}'],
  ])('finds the placeholder in %s', (sql, placeholder) => {
    expect(findPlaceholders(sql)).toContain(placeholder);
  });

  it.each([
    "SELECT a::text, b :: date, '1'::int FROM t",
    'SELECT col:path, col:a.b::string FROM t',
    'SELECT "c":path, v[0]:name, (v):name FROM t',
    'SELECT date:year, value:date FROM t',
    'SELECT x[1:2], x[lo:hi], x[:2], x[2:] FROM t',
    "SELECT {'a': 1, 'b': {'c': 'd'}} AS s",
    '-- :x {{y}}\nSELECT 1 /* :z ${w} <CLASS_1> */',
    "SELECT '10:30', 'a:b', ':x', '<unknown>', '<5 days>', '<br>', '{\"a\": {\"b\": 1}}', '\\d{2}:\\d{2}'",
  ])('reports nothing for %s', (sql) => {
    expect(findPlaceholders(sql)).toEqual([]);
  });

  it('treats a literal that code filled in as data only when it is listed', () => {
    const sql = "SELECT a FROM t WHERE c = '<CLASS_1_FROM_STEP_1>'";
    expect(findPlaceholders(sql, { filled: ["'<CLASS_1_FROM_STEP_1>'"] })).toEqual([]);
    expect(findPlaceholders(sql)).toEqual(["'<CLASS_1_FROM_STEP_1>'"]);
  });
});
