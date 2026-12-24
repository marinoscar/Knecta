/**
 * S4 (security review of epic #666): a column of a dataset query is sensitive
 * by what it is derived from, not only by the name the query gives it.
 */
import { compileDenyPatterns } from '../../../ontologies/value-index/deny-patterns';
import { isSensitiveResultColumn, sensitiveColumnsOfQuery } from '../dataset-query';

const DENY = compileDenyPatterns(['ssn', '(^|_)password', 'e_?mail', '(first|last|full)_?name']);
const of = (sql: string, dialect: any = 'postgresql') => sensitiveColumnsOfQuery(sql, dialect, DENY);
const hidden = (sql: string, columns: string[], dialect: any = 'postgresql') => {
  const s = of(sql, dialect);
  return columns.filter((name, i) => isSensitiveResultColumn(s, name, i, DENY));
};

describe('sensitiveColumnsOfQuery', () => {
  it('a renamed sensitive column is sensitive under its new name', () => {
    expect(hidden('SELECT id, ssn AS a FROM hr.people', ['id', 'a'])).toEqual(['a']);
    expect(hidden('SELECT p.id, p."SSN" AS a, p.name FROM hr.people p', ['id', 'a', 'name'])).toEqual(['a']);
  });

  it('an expression over a sensitive column is sensitive, named or not', () => {
    expect(hidden("SELECT id, ssn || '' AS a FROM hr.people", ['id', 'a'])).toEqual(['a']);
    expect(hidden("SELECT id, upper(left(p.ssn, 3)) AS a, CASE WHEN p.email IS NULL THEN 'n' ELSE p.email END AS b, name FROM hr.people p", ['id', 'a', 'b', 'name'])).toEqual(['a', 'b']);
    // No name of its own: found by its place in the select list
    expect(hidden("SELECT id, ssn || '' FROM hr.people", ['id', '?column?'])).toEqual(['?column?']);
    expect(hidden('SELECT id, CAST(ssn AS text) AS a, ssn::text AS b FROM hr.people', ['id', 'a', 'b'])).toEqual(['a', 'b']);
  });

  it('a column that only filters, groups or orders by a sensitive column is not sensitive', () => {
    expect(hidden("SELECT id, name FROM hr.people WHERE ssn IS NOT NULL ORDER BY email", ['id', 'name'])).toEqual([]);
  });

  it('the name of the result column still counts', () => {
    expect(hidden('SELECT id, ssn FROM hr.people', ['id', 'ssn'])).toEqual(['ssn']);
    expect(hidden('SELECT * FROM hr.people', ['id', 'ssn', 'work_email'])).toEqual(['ssn', 'work_email']);
    expect(hidden('SELECT id, note AS user_password FROM hr.people', ['id', 'user_password'])).toEqual(['user_password']);
  });

  it.each([
    ['a CTE', 'WITH x AS (SELECT id, ssn AS a FROM hr.people) SELECT id, a FROM x'],
    ['a subquery in FROM', 'SELECT q.id, q.a FROM (SELECT id, ssn AS a FROM hr.people) q'],
    ['a scalar subquery', 'SELECT id, (SELECT max(ssn) FROM hr.people) AS a FROM hr.people'],
    ['a set operation', 'SELECT id, name FROM hr.people UNION ALL SELECT id, ssn FROM hr.people'],
    ['a star beside a column without a name', "SELECT p.*, ssn || '' FROM hr.people p"],
    ['a statement that is not read', 'SELECT id, ssn AS a FROM hr.people WHERE ((('],
    ['a LATERAL', 'SELECT p.id, l.a FROM hr.people p, LATERAL (SELECT p.ssn AS a) l'],
  ])('where the derivation is not certain (%s) and the query names a sensitive column, every column is sensitive', (_title, sql) => {
    expect(of(sql).all).toBe(true);
    expect(hidden(sql, ['id', 'a', 'name'])).toEqual(['id', 'a', 'name']);
  });

  it('`WITH x AS (<select>) SELECT * FROM x` is the select of `x`, column for column', () => {
    expect(hidden('WITH x AS (SELECT id, ssn AS a, name FROM hr.people) SELECT * FROM x', ['id', 'a', 'name'])).toEqual(['a']);
    // Anything more in the outer statement, and the derivation is not certain again
    expect(of('WITH x AS (SELECT id, ssn AS a FROM hr.people) SELECT * FROM x WHERE a IS NOT NULL').all).toBe(false);
    expect(of('WITH x AS (SELECT id, ssn AS a FROM hr.people) SELECT * FROM x ORDER BY ssn').all).toBe(true);
    expect(of('WITH x AS (SELECT id, ssn AS a FROM hr.people), y AS (SELECT * FROM x) SELECT * FROM y').all).toBe(true);
  });

  it('a named column beside a star is found by its name', () => {
    expect(hidden('SELECT p.*, ssn AS a FROM hr.people p', ['id', 'name', 'a'])).toEqual(['a']);
  });

  it('a whole row is sensitive: it holds every column of its table', () => {
    expect(hidden('SELECT p.id, to_jsonb(p) AS a FROM hr.people p', ['id', 'a'])).toEqual(['a']);
    expect(hidden('SELECT people.id, row_to_json(people) AS a FROM hr.people', ['id', 'a'])).toEqual(['a']);
  });

  it('a query that names no sensitive column and no whole row hides by name only', () => {
    const s = of('WITH x AS (SELECT id, name FROM hr.people) SELECT id, name FROM x');
    expect(s.all).toBe(false);
    expect(hidden('WITH x AS (SELECT id, name FROM hr.people) SELECT id, name FROM x', ['id', 'name'])).toEqual([]);
  });

  it('a column written with a hyphen, a space or a dot is found by name and by derivation (#738)', () => {
    for (const dialect of ['postgresql', 'snowflake', 'duckdb']) {
      expect(hidden('SELECT id, p."E-Mail", p."Full Name" AS a, upper(p."full.name") AS b, p."Order Status" AS c FROM hr.people p', ['id', 'E-Mail', 'a', 'b', 'c'], dialect)).toEqual(['E-Mail', 'a', 'b']);
    }
    // The derivation is not certain: naming one is enough
    expect(of('WITH x AS (SELECT id, "E-Mail" AS a FROM hr.people) SELECT a FROM x').all).toBe(true);
  });

  describe.each(['snowflake', 'postgresql', 'duckdb'])('a quoted name without a table is a column in %s (#738)', (dialect) => {
    const show = (sql: string, columns: string[]) => hidden(sql, columns, dialect);

    it('alone, renamed, inside a function and beside a qualified one', () => {
      expect(show('SELECT ID, "E-Mail", "City" FROM HR.PEOPLE', ['ID', 'E-Mail', 'City'])).toEqual(['E-Mail']);
      expect(show('SELECT "id", "E-Mail" AS "a", p."E-Mail" AS b, "city" FROM hr.people p', ['id', 'a', 'b', 'city'])).toEqual(['a', 'b']);
      expect(show(`SELECT "id", upper("E-Mail"), CASE WHEN "Full Name" LIKE 'A%' THEN 1 END AS b, count(DISTINCT "E-Mail") AS c, "city" FROM hr.people`, ['id', 'UPPER', 'b', 'c', 'city'])).toEqual(['UPPER', 'b', 'c']);
      expect(show('SELECT "id", ROW_NUMBER() OVER (PARTITION BY "E-Mail" ORDER BY "id") AS rn FROM hr.people', ['id', 'rn'])).toEqual(['rn']);
    });

    it('a name with doubled quotes inside', () => {
      expect(show('SELECT "id", "my ""e-mail""", "my ""e-mail""" AS a, "a""b" FROM hr.people', ['id', 'my "e-mail"', 'a', 'a"b'])).toEqual(['my "e-mail"', 'a']);
    });

    it('one that only filters, groups, orders or joins hides nothing', () => {
      expect(show('SELECT "city", count(*) AS n FROM hr.people WHERE "E-Mail" IS NOT NULL GROUP BY "city", "E-Mail" ORDER BY "E-Mail"', ['city', 'n'])).toEqual([]);
      expect(show('SELECT "id" FROM hr.people JOIN hr.staff USING ("E-Mail")', ['id'])).toEqual([]);
    });

    it('a text in single quotes is not one, also with double quotes in it', () => {
      expect(show(`SELECT "id", 'E-Mail' AS label, '"E-Mail"' AS b, 'it''s "ssn"' AS c FROM hr.people`, ['id', 'label', 'b', 'c'])).toEqual([]);
      expect(show(`SELECT 'it''s "E-Mail"' AS a, "E-Mail" AS b FROM hr.people`, ['a', 'b'])).toEqual(['b']);
    });

    it('a quoted table alias read as a value is a whole row', () => {
      expect(show('SELECT "p" FROM hr.people "p"', ['p'])).toEqual(['p']);
      expect(show('SELECT "id", to_json("p") AS a FROM hr.people "p"', ['id', 'a'])).toEqual(['a']);
    });

    it('beside a star it is found by its name, and without a name everything is hidden', () => {
      expect(show('SELECT p.*, "E-Mail" AS a FROM hr.people p', ['id', 'name', 'a'])).toEqual(['a']);
      expect(of(`SELECT p.*, "E-Mail" || '' FROM hr.people p`, dialect).all).toBe(true);
    });

    it('a CTE with a quoted name', () => {
      expect(show('WITH "x" AS (SELECT "id", "E-Mail" AS "a" FROM hr.people) SELECT * FROM "x"', ['id', 'a'])).toEqual(['a']);
      expect(of('WITH "x" AS (SELECT "id" FROM hr.people) SELECT "id" FROM "x"', dialect).all).toBe(false);
    });

    it('the result name of another item carries what that item holds, in any order and over several steps', () => {
      expect(show(`SELECT "c", y || '' AS z, upper("x") AS y, "E-Mail" AS x FROM hr.people`, ['c', 'z', 'y', 'x'])).toEqual(['z', 'y', 'x']);
      expect(show('SELECT ssn AS a, a AS b, p.a AS c FROM hr.people p', ['a', 'b', 'c'])).toEqual(['a', 'b']);
    });

    // Where the derivation is not read column by column, a sensitive name still hides everything
    it.each([
      ['a CTE with a filter', 'WITH x AS (SELECT "id", "E-Mail" AS a FROM hr.people) SELECT a FROM x WHERE "id" > 1'],
      ['a CTE column called "*"', 'WITH x AS (SELECT "id", "E-Mail" AS a FROM hr.people) SELECT "*", a FROM x'],
      ['a subquery', 'SELECT q.a FROM (SELECT "E-Mail" AS a FROM hr.people) q'],
      ['a scalar subquery', 'SELECT "id", (SELECT max("E-Mail") FROM hr.people) AS a FROM hr.people'],
      ['a set operation', 'SELECT "city" FROM hr.people UNION ALL SELECT "E-Mail" FROM hr.people'],
      ['a quoted function', 'SELECT "ssn"("id") AS a FROM hr.people'],
      ['a PIVOT', `SELECT "'x'" AS a FROM hr.people PIVOT(MAX("ssn") FOR kind IN ('x'))`],
      ['a PIVOT read by a star', `SELECT * FROM hr.people PIVOT(MAX(ssn) FOR kind IN ('x'))`],
      ['an UNPIVOT', 'SELECT * FROM hr.people UNPIVOT(a FOR k IN (ssn, city))'],
      ['a flattened column', 'SELECT f.value AS a FROM hr.people, LATERAL FLATTEN(input => "E-Mail") f'],
      ['a renamed star', 'SELECT * RENAME ("E-Mail" AS a) FROM hr.people'],
    ])('a sensitive column does not escape through %s', (_title, sql) => {
      expect(of(sql, dialect).all).toBe(true);
    });
  });

  it('in a dialect where double quotes can hold a text, a sensitive name in them still hides everything', () => {
    expect(of('SELECT id, "E-Mail" AS a FROM people', 'mysql').all).toBe(true);
  });

  it('a text or a comment that holds the word is not a column', () => {
    expect(hidden("SELECT id, 'ssn' AS label /* ssn */ FROM hr.people", ['id', 'label'])).toEqual([]);
  });

  it('reads a query over several sources and Snowflake names the same way', () => {
    expect(hidden('SELECT o.id, c.email AS contact FROM shop.public.orders o JOIN crm.sales.customers c ON c.id = o.customer_id', ['id', 'contact'], 'duckdb')).toEqual(['contact']);
    expect(hidden('SELECT ID, SSN AS A FROM HR.PEOPLE', ['ID', 'A'], 'snowflake')).toEqual(['A']);
  });
});

describe('one rule for the test of a query, the value index and the profile (S4)', () => {
  const { maskRows, HIDDEN_VALUE } = require('../../dataset-queries/dataset-query-test');
  const { sensitiveFieldsOfQueryDataset } = require('../dataset-query');
  const { selectFieldCandidates } = require('../../../ontologies/value-index/field-selection');
  const { setDatasetQuery } = require('../dataset-source');
  const selectValueFields = (sql: string, fields: string[]) => {
    const dataset: any = { name: 'people', primary_key: ['id'], fields: fields.map((name) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } })) };
    setDatasetQuery(dataset, sql, ['shop']);
    return selectFieldCandidates({ semantic_model: [{ name: 'm', datasets: [dataset] }] }, 'db', { denyPatterns: ['ssn', 'e_?mail', 'full_?name'] });
  };

  it('the test of a query hides the values of a renamed sensitive column', () => {
    const sql = "SELECT id, ssn AS a, ssn || '' AS b, name FROM hr.people";
    const masked = maskRows([{ name: 'id' }, { name: 'a' }, { name: 'b' }, { name: 'name' }], [[1, '123-45-6789', '123-45-6789', 'Ada']], DENY, of(sql));
    expect(masked.hidden).toEqual([false, true, true, false]);
    expect(masked.rows).toEqual([[1, HIDDEN_VALUE, HIDDEN_VALUE, 'Ada']]);
    expect(JSON.stringify(masked.rows)).not.toContain('123-45');
  });

  it('a stored query dataset: the field that reads the renamed column is sensitive, in every dialect it may run in', () => {
    const dataset = { name: 'people', source: 'SELECT id, ssn AS a, name FROM hr.people' };
    const sensitive = sensitiveFieldsOfQueryDataset(dataset, DENY);
    expect(sensitive('a')).toBe(true);
    expect(sensitive('upper(a)')).toBe(true);
    expect(sensitive('name')).toBe(false);
    expect(sensitive("'a'")).toBe(false);
  });

  it('a quoted name with a space, a hyphen or a dot is one name, also inside an expression (#738)', () => {
    const plain = sensitiveFieldsOfQueryDataset({ source: 'SELECT p.id, p."E-Mail", p."Full Name", p."Order Status" FROM hr.people p' }, DENY);
    for (const c of ['"E-Mail"', 'E-Mail', 'upper("Full Name")', '`Full Name`', '[full.name]']) expect([c, plain(c)]).toEqual([c, true]);
    for (const c of ['"Order Status"', 'Order Status', 'id', "'E-Mail'", "'Full Name'"]) expect([c, plain(c)]).toEqual([c, false]);

    // Renamed to a name with a space: found by that whole name, quoted or as the profile passes it
    const renamed = sensitiveFieldsOfQueryDataset({ source: 'SELECT p.id, p."E-Mail" AS "Contact Info", p.city FROM hr.people p' }, DENY);
    for (const c of ['"Contact Info"', 'Contact Info', 'lower("Contact Info")']) expect([c, renamed(c)]).toEqual([c, true]);
    expect(renamed('city')).toBe(false);
  });

  it('the value index skips the fields of such columns, renamed ones too (#738)', () => {
    const out = selectValueFields('SELECT p.id, p."E-Mail" AS a, p."Full Name" AS b, p."Order Status" AS c FROM hr.people p', ['a', 'b', 'c']);
    expect(out.skipped.map((s: any) => [s.field, s.reason])).toEqual([['a', 'deny_pattern'], ['b', 'deny_pattern']]);
    expect(out.candidates.map((c: any) => c.field)).toEqual(['c']);
  });

  it('the value index keeps the other fields of a query that writes a quoted name without its table (#738)', () => {
    const out = selectValueFields('SELECT "id", "E-Mail" AS a, "Order Status" AS c FROM hr.people', ['a', 'c']);
    expect(out.skipped.map((s: any) => [s.field, s.reason])).toEqual([['a', 'deny_pattern']]);
    expect(out.candidates.map((c: any) => c.field)).toEqual(['c']);
  });

  it('a query no dialect reads is sensitive as a whole', () => {
    expect(sensitiveFieldsOfQueryDataset({ source: 'SELECT ((( ssn' }, DENY)('name')).toBe(true);
  });

  it('the value index skips the field of a renamed sensitive column of a query dataset, and keeps the others', () => {
    const out = selectValueFields('SELECT id, ssn AS a, name FROM hr.people', ['a', 'name']);
    expect(out.skipped).toContainEqual({ dataset: 'people', field: 'a', reason: 'deny_pattern' });
    expect(out.candidates.map((c: any) => c.field)).toEqual(['name']);
  });

  it('the value index skips every field when the derivation is not certain', () => {
    const out = selectValueFields('WITH x AS (SELECT id, ssn AS a, name FROM hr.people) SELECT a, name FROM x', ['a', 'name']);
    expect(out.candidates).toEqual([]);
  });
});
