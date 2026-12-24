import {
  columnNameProblems,
  HIDDEN_VALUE,
  inconclusiveCode,
  lineAndColumn,
  maskRows,
  nearestName,
  problemOfSqlError,
  statusOf,
  type DatasetQueryTestCheck,
  type SentStatement,
} from '../dataset-query-test';
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';

const checks = (outcomes: [string, string, string, string]): DatasetQueryTestCheck[] =>
  (['read_only', 'tables_exist', 'runs', 'column_names'] as const).map((name, i) => ({ name, outcome: outcomes[i] as DatasetQueryTestCheck['outcome'] }));

describe('the test of a dataset query: pure parts (#669)', () => {
  describe('statusOf', () => {
    it('passes only when every check passed', () => {
      expect(statusOf(checks(['passed', 'passed', 'passed', 'passed']))).toBe('passed');
    });

    it('is blocked when the read-only check failed, whatever the others say', () => {
      expect(statusOf(checks(['failed', 'not_run', 'not_run', 'not_run']))).toBe('blocked');
      expect(statusOf(checks(['failed', 'passed', 'failed', 'not_run']))).toBe('blocked');
    });

    it('is failed when another check failed', () => {
      expect(statusOf(checks(['passed', 'failed', 'not_run', 'not_run']))).toBe('failed');
      expect(statusOf(checks(['passed', 'passed', 'passed', 'failed']))).toBe('failed');
    });

    it('is never passed while a check could not run or did not run', () => {
      expect(statusOf(checks(['passed', 'inconclusive', 'not_run', 'not_run']))).toBe('inconclusive');
      expect(statusOf(checks(['passed', 'passed', 'inconclusive', 'passed']))).toBe('inconclusive');
      expect(statusOf(checks(['passed', 'passed', 'passed', 'not_run']))).toBe('inconclusive');
    });
  });

  describe('nearestName', () => {
    it('gives the nearest name without letter case, in the catalog spelling', () => {
      expect(nearestName('emial', ['customer_id', 'email', 'created_at'])).toBe('email');
      expect(nearestName('CUSTOMR', ['orders', 'Customers'])).toBe('Customers');
    });

    it('gives nothing when no name is near, or the name is there', () => {
      expect(nearestName('zzz', ['customer_id', 'email'])).toBeUndefined();
      expect(nearestName('email', ['EMAIL', 'emails'])).toBeUndefined();
      expect(nearestName('x', [])).toBeUndefined();
    });
  });

  describe('columnNameProblems', () => {
    it('accepts distinct names', () => {
      expect(columnNameProblems(['id', 'name'])).toEqual([]);
    });

    it('reports a name used twice once, without letter case', () => {
      expect(columnNameProblems(['id', 'ID', 'id', 'name'])).toEqual([{ code: 'duplicate_column', columnName: 'ID' }]);
    });

    it('reports an empty name and the name PostgreSQL gives an expression without an alias', () => {
      expect(columnNameProblems(['', 'id'])).toEqual([{ code: 'unnamed_column' }]);
      expect(columnNameProblems(['?column?'])).toEqual([{ code: 'unnamed_column' }]);
    });
  });

  describe('maskRows', () => {
    it('hides every value of a column whose name matches a deny pattern', () => {
      const out = maskRows([{ name: 'customer_id' }, { name: 'Email' }], [[1, 'a@x.example'], [2, null]], compileDenyPatterns(['email']));
      expect(out.hidden).toEqual([false, true]);
      expect(out.rows).toEqual([[1, HIDDEN_VALUE], [2, HIDDEN_VALUE]]);
    });

    it('does not hide a column the query renamed', () => {
      const out = maskRows([{ name: 'contact' }], [['a@x.example']], compileDenyPatterns(['email']));
      expect(out.rows).toEqual([['a@x.example']]);
    });

    it('returns values JSON can carry', () => {
      const out = maskRows(
        [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }, { name: 'e' }],
        [[BigInt('9007199254740993'), new Date('2026-01-02T03:04:05.000Z'), Buffer.from('x'), undefined, NaN]],
        compileDenyPatterns([]),
      );
      expect(out.rows).toEqual([['9007199254740993', '2026-01-02T03:04:05.000Z', '[binary]', null, 'NaN']]);
      expect(() => JSON.stringify(out.rows)).not.toThrow();
    });
  });

  describe('lineAndColumn', () => {
    it('counts lines and columns from 1', () => {
      expect(lineAndColumn('ab\ncd', 0)).toEqual({ line: 1, column: 1 });
      expect(lineAndColumn('ab\ncd', 4)).toEqual({ line: 2, column: 2 });
      expect(lineAndColumn('ab', 2)).toBeNull();
      expect(lineAndColumn('ab', -1)).toBeNull();
    });
  });

  describe('problemOfSqlError', () => {
    const PREFIX = 'SELECT * FROM (\n';
    const sql = '  SELECT c.customer_id,\n         c.emial\n  FROM public.customers c;';
    const body = sql.trim().replace(/;$/, '');
    const sent: SentStatement = { text: `${PREFIX}${body}\n) AS q LIMIT 0`, prefixLength: PREFIX.length, bodyStart: 2, bodyLength: body.length };
    const pgError = (message: string, code: string, at?: string) =>
      Object.assign(new Error(message), { code, ...(at ? { position: String(sent.text.indexOf(at) + 1) } : {}) });

    it('places an unknown column in the query as the person wrote it and names it', () => {
      const error = pgError('column c.emial does not exist', '42703', 'c.emial');
      expect(problemOfSqlError(error, { class: 'sql', engineCode: '42703' }, sql, sent)).toEqual({
        code: 'unknown_column',
        line: 2,
        column: 10,
        columnName: 'emial',
      });
    });

    it('reads a quoted name, and gives no name the query does not hold', () => {
      const quoted = pgError('column "emial" does not exist', '42703');
      expect(problemOfSqlError(quoted, { class: 'sql', engineCode: '42703' }, sql, sent)).toEqual({ code: 'unknown_column', columnName: 'emial' });
      const foreign = pgError('column "secret_value_42" does not exist', '42703');
      expect(problemOfSqlError(foreign, { class: 'sql', engineCode: '42703' }, sql, sent)).toEqual({ code: 'unknown_column' });
    });

    it('reads the place and the name Snowflake gives, in the spelling of the query', () => {
      const error = Object.assign(new Error("SQL compilation error: error line 3 at position 9\ninvalid identifier 'C.EMIAL'"), { code: '000904' });
      expect(problemOfSqlError(error, { class: 'sql' }, sql, sent)).toEqual({ code: 'unknown_column', line: 2, column: 10, columnName: 'emial' });
    });

    it('reads the name DuckDB gives', () => {
      const error = new Error('Binder Error: Referenced column "emial" not found in FROM clause!');
      expect(problemOfSqlError(error, { class: 'sql' }, sql, sent)).toEqual({ code: 'unknown_column', columnName: 'emial' });
    });

    it('tells a write the read-only session refused', () => {
      const error = pgError('cannot execute nextval() in a read-only transaction', '25006');
      expect(problemOfSqlError(error, { class: 'sql', engineCode: '25006' }, sql, sent)).toEqual({ code: 'write_refused' });
    });

    it('reduces any other refusal to a code, never the message', () => {
      const error = pgError('invalid input syntax for type integer: "Ana Pérez"', '22P02');
      const problem = problemOfSqlError(error, { class: 'sql', engineCode: '22P02' }, sql, sent);
      expect(problem).toEqual({ code: 'query_failed', engineCode: '22P02' });
      expect(JSON.stringify(problem)).not.toContain('Ana');
    });

    it('gives no place outside the query', () => {
      const error = Object.assign(new Error('syntax error'), { code: '42601', position: '3' });
      expect(problemOfSqlError(error, { class: 'sql', engineCode: '42601' }, sql, sent)).toEqual({ code: 'query_failed', engineCode: '42601' });
    });
  });

  it('inconclusiveCode names why a check could not run', () => {
    expect(inconclusiveCode({ class: 'timeout' })).toBe('timeout');
    expect(inconclusiveCode({ class: 'permission' })).toBe('permission_denied');
    expect(inconclusiveCode({ class: 'connection' })).toBe('connection_unavailable');
    expect(inconclusiveCode({ class: 'unavailable' })).toBe('connection_unavailable');
    expect(inconclusiveCode({ class: 'unsupported' })).toBe('not_supported');
  });
});
