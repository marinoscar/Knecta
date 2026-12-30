/**
 * The literal rule as a property (#1346): whatever place a literal stands in,
 * no claim, alias, filter or summary holds it, unless it is the value of a
 * filter on a column that may show it. Markers stand in the places; a claim
 * that held one would be a leak.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { defaultLexicalRules, tokenizeSqlSpans } from '../../../connections/drivers/read-only-sql';
import type { SqlDialect } from '../../../common/sql/sql-analysis';
import { aggregateClaims, claimsOfStatement } from '../aggregate';
import { shownValue } from '../literal-rule';
import { compileVocabulary, type EvidenceVocabulary, type EvidenceVocabularyInput, type VocabularyColumn } from '../vocabulary';
import { shopVocabulary, statement } from './fixtures';

const DIALECTS: SqlDialect[] = ['postgresql', 'snowflake', 'databricks'];

/** `MK` is a text marker and `73197` a number marker: neither occurs in a name of the vocabulary. */
const MARKER = /zqmk|73197/i;

/** Every statement puts markers where no filter value may be kept. */
const TEMPLATES: Record<string, string> = {
  like: "SELECT SUM(amount) AS t FROM orders WHERE status LIKE 'zqmk%' AND channel NOT LIKE '%zqmk' ESCAPE '!'",
  ilike: "SELECT COUNT(*) AS n FROM orders WHERE status ILIKE 'zqmk'",
  comparisons: "SELECT SUM(amount) AS t FROM orders WHERE status > 'zqmk1' AND channel <= 'zqmk2' AND amount >= 731971 AND 731972 < amount",
  between: "SELECT SUM(amount) AS t FROM orders WHERE status BETWEEN 'zqmk1' AND 'zqmk2' AND amount NOT BETWEEN 731971 AND 731972",
  dates: "SELECT SUM(amount) AS t FROM orders WHERE order_date >= DATE '2073-01-19' AND status = '2073-01-19' AND channel = '73197' AND region IS NULL",
  numbersAsText: "SELECT SUM(amount) AS t FROM orders WHERE status IN ('$73197', '73197%', '(73197) 731-972', '73197.5', 'January 19, 73197')",
  longText: `SELECT SUM(amount) AS t FROM orders WHERE status = '${'zqmk '.repeat(30)}'`,
  addressAndBackslash: "SELECT SUM(amount) AS t FROM orders WHERE status = 'zqmk@example.com' AND channel = 'zqmk\\\\x'",
  deniedColumn: "SELECT COUNT(*) AS n FROM customers WHERE email = 'zqmk' AND email IN ('zqmk1','zqmk2')",
  manyValuesColumn: "SELECT COUNT(*) AS n FROM orders WHERE payload = 'zqmk' AND payload <> 'zqmk2' AND payload IN ('zqmk3')",
  longInList: `SELECT SUM(amount) AS t FROM orders WHERE status IN (${Array.from({ length: 25 }, (_, i) => `'zqmk${i}'`).join(', ')})`,
  oneBadValueInList: "SELECT SUM(amount) AS t FROM orders WHERE status IN ('open', 'zqmk@example.com')",
  having: "SELECT channel, SUM(amount) AS t FROM orders GROUP BY channel HAVING SUM(amount) > 731971 AND MAX(status) = 'zqmk'",
  limit: 'SELECT SUM(amount) AS t FROM orders ORDER BY 1 LIMIT 731971 OFFSET 731972',
  caseArms: "SELECT SUM(CASE WHEN status = 'zqmk' THEN 731971 WHEN channel IN ('zqmk') THEN amount ELSE 731972 END) AS t FROM orders",
  concat: "SELECT COUNT(CONCAT(status, 'zqmk', channel)) AS n, MAX(status || 'zqmk') AS m FROM orders",
  functionArguments: "SELECT SUM(COALESCE(amount, 731971)) AS t, COUNT(NULLIF(status, 'zqmk')) AS n, MAX(SUBSTR(payload, 731971, 731972)) AS s FROM orders",
  castsAndInterval: "SELECT SUM(CAST('73197' AS INTEGER) + amount) AS t, MAX(CAST('zqmk' AS VARCHAR(73197))) AS m FROM orders WHERE order_date > CURRENT_DATE - INTERVAL '73197 days'",
  typed: "SELECT SUM(amount) AS t FROM orders WHERE status = CAST('73197' AS VARCHAR) OR status = UPPER('zqmk') OR channel = 'zq' || 'zqmk'",
  filterClause: "SELECT SUM(amount) FILTER (WHERE payload = 'zqmk') AS t FROM orders",
  dollarQuotes: 'SELECT COUNT(CASE WHEN payload = $$zqmk$$ THEN 1 END) AS n FROM orders WHERE payload = $tag$zqmk$tag$',
  jsonPaths: "SELECT SUM(amount) AS t, MAX(payload->>'zqmk') AS m FROM orders WHERE payload->'zqmk'->>'zqmk2' = 'zqmk3'",
  indexAndArray: "SELECT MAX(payload['zqmk']) AS m FROM orders WHERE status = ANY (ARRAY['zqmk@example.com'])",
  comments: "SELECT /* zqmk */ SUM(amount) AS t -- zqmk\n FROM orders /* 73197 */ WHERE amount > 1 -- zqmk",
  subqueries: "SELECT SUM(amount) AS t FROM orders WHERE status IN (SELECT 'zqmk' FROM customers) AND EXISTS (SELECT 731971 FROM customers WHERE email = 'zqmk')",
  derived: "SELECT SUM(x.a) AS t FROM (SELECT amount AS a, 'zqmk' AS label FROM orders WHERE payload = 'zqmk') x WHERE x.label = 'zqmk'",
  union: "SELECT 'zqmk' AS c, SUM(amount) AS t FROM orders WHERE payload = 'zqmk1' UNION ALL SELECT 'zqmk2', 731971 FROM customers",
  textAlias: "SELECT SUM(amount) AS 'zqmk@example.com', MAX(amount) 'zqmk2' FROM orders",
  doubleQuotedValue: 'SELECT COUNT(*) AS n FROM orders WHERE payload = "zqmk"',
  view: "CREATE VIEW v AS SELECT SUM(amount) AS t FROM orders WHERE payload = 'zqmk'",
  insert: "INSERT INTO totals SELECT SUM(amount) + 731971 AS t FROM orders WHERE payload = 'zqmk'",
};

/** All that leaves the library for a statement, except its fingerprint (a hash). */
const everything = (text: string, dialect: SqlDialect, vocabulary: EvidenceVocabulary) => {
  const input = statement(text, { dialect });
  const one = claimsOfStatement(input, vocabulary);
  const many = aggregateClaims([input], vocabulary);
  const claims = many.claims.map(({ fingerprintHashes: _f, subjectHash: _s, expressionHash: _e, ...claim }) => claim);
  return { parsed: one.parsed, output: JSON.stringify([one.parsed ? one.claims : one.reason, claims, many.summary]) };
};

describe('literals in every place', () => {
  const vocabulary = shopVocabulary();

  it.each(Object.entries(TEMPLATES))('%s: no marker comes out in any dialect', (_name, text) => {
    const results = DIALECTS.map((dialect) => ({ dialect, ...everything(text, dialect, vocabulary) }));

    for (const { dialect, output } of results) expect({ dialect, leak: MARKER.exec(output)?.input ?? null }).toEqual({ dialect, leak: null });
    // A template no grammar reads would prove nothing
    expect(results.some((r) => r.parsed)).toBe(true);
  });

  it('keeps the value of a filter on a column that may show it, and only there', () => {
    const result = everything("SELECT SUM(CASE WHEN status = 'open' THEN amount END) AS t FROM orders WHERE channel IN ('web', 'store') AND status <> 'TEST'", 'postgresql', vocabulary);

    expect(result.output).toContain("IN ('store', 'web')");
    expect(result.output).toContain("<> 'TEST'");
    expect(result.output).toContain('SUM(CASE WHEN orders.status = ? THEN orders.amount END)');
  });

  it('keeps no alias that is written as a text, and keeps one written as a name', () => {
    const aliases = (text: string, dialect: SqlDialect) => {
      const result = claimsOfStatement(statement(text, { dialect }), vocabulary);
      return result.parsed ? result.claims.filter((c) => c.kind === 'expression').map((c) => c.alias) : result.reason;
    };

    for (const dialect of ['snowflake', 'databricks'] as const) {
      expect(aliases("SELECT SUM(amount) AS 'ana@example.com' FROM orders", dialect)).toEqual([]);
      expect(aliases("SELECT SUM(amount) 'Ana Garcia' FROM orders", dialect)).toEqual([]);
    }
    // Double quotes are a text on Databricks and a name elsewhere
    expect(aliases('SELECT SUM(amount) AS "Ana Garcia" FROM orders', 'databricks')).toEqual([]);
    expect(aliases('SELECT SUM(amount) AS "Net sales" FROM orders', 'postgresql')).toEqual(['Net sales']);
    expect(aliases('SELECT SUM(amount) AS `Net sales` FROM orders', 'databricks')).toEqual(['Net sales']);
    expect(aliases('SELECT SUM(amount) AS net_sales FROM orders', 'databricks')).toEqual(['net_sales']);
  });

  it.each([
    'January 5, 2026',
    'sept 2025',
    '5 marzo 2026',
    '2026-01',
    '20260105',
    '2026-01-05T10:00:00Z',
    '05/01/26',
    '$1,200',
    '45%',
    '(555) 123-4567',
    '+1 555 0100',
    '1 200 €',
  ])('replaces %p, a number or a date written as text', (value) => {
    const column: VocabularyColumn = { name: 'status', isText: true, keepsValues: true };

    expect(shownValue({ type: 'single_quote_string', value }, column, vocabulary)).toBeNull();
  });

  it.each(['open', 'web', 'Tier 2', 'Marketing', 'May be late', 'North-East'])('shows %p, a plain value of a column that may show it', (value) => {
    const column: VocabularyColumn = { name: 'status', isText: true, keepsValues: true };

    expect(shownValue({ type: 'single_quote_string', value }, column, vocabulary)).toBe(`'${value}'`);
  });
});

/** The same property over the fixed statements of the component check, with their literals replaced by markers. */
describe('literals of the fixed statements', () => {
  interface Fixture {
    defaults: { defaultDatabase: string; defaultSchema: string };
    vocabulary: Omit<EvidenceVocabularyInput, 'denyPatterns'>;
    statements: Array<{ id: string; sql: string; failure?: string }>;
  }

  const withMarkers = (sql: string, dialect: SqlDialect): string => {
    const literals = tokenizeSqlSpans(sql, defaultLexicalRules(dialect)).filter(
      (t) => t.type === 'string' || t.type === 'number' || (dialect === 'databricks' && t.type === 'quoted_identifier' && t.value.startsWith('"')),
    );
    return literals.reduceRight((text, t, i) => `${text.slice(0, t.start)}${t.type === 'number' ? `73197${i}` : `'zqmk${i}'`}${text.slice(t.end)}`, sql);
  };

  it.each(DIALECTS)('%s: no marker survives where no column may show a value', (dialect) => {
    const fixture: Fixture = JSON.parse(readFileSync(join(__dirname, '../../../../test/semantic-context-checks/evidence-claims', `${dialect}.json`), 'utf8'));
    // No profile: no column shows anything
    const vocabulary = compileVocabulary({
      ...fixture.vocabulary,
      denyPatterns: [],
      tables: fixture.vocabulary.tables.map((t) => ({ ...t, columns: t.columns.map((c) => ({ ...c, distinctCount: null })) })),
    });
    let replaced = 0;

    for (const { id, sql, failure } of fixture.statements) {
      if (failure) continue;
      const text = withMarkers(sql, dialect);
      if (text !== sql) replaced++;
      const result = claimsOfStatement({ text, dialect, ...fixture.defaults }, vocabulary);
      const output = JSON.stringify(result.parsed ? result.claims : result.reason);
      expect({ id, leak: MARKER.test(output) ? output : null }).toEqual({ id, leak: null });
    }
    expect(replaced).toBeGreaterThan(2);
  });
});
