/**
 * The statements built for Databricks SQL (SCE.10): profile, relationship
 * proof, key reads, value index and dataset query keys, metric dry run. They
 * are checked as text and against the read-only validator. NOT VERIFIED on a
 * real workspace.
 */
import { createHash } from 'crypto';
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { buildFanOutSql, buildFilterValuesSql, buildMetricSql, rewriteReferences } from '../../benchmarks/generated/semantic-model-score';
import { keyStatements } from '../../semantic-models/dataset-queries/dataset-query-check';
import { quoteColumn } from '../../semantic-models/sources/dataset-relation-session';
import { declaredUnique, provenByDeclaration, proveRelationship } from '../../semantic-models/agent/relationships/prove-relationship';
import { buildKeyReadSql } from '../key-read-sql';
import {
  buildContainmentSql,
  buildIntegerRangeSql,
  buildJoinProbeSql,
  buildKeyCopySql,
  buildUniquenessSql,
} from '../relationship-proof-sql';
import {
  buildColumnStatsSql,
  buildTopValuesOfColumnsSql,
  buildTopValuesSql,
  buildUniqueColumnsSql,
  profileDialectFor,
  profileTableRef,
  randomSampleOf,
} from '../table-profile-sql';

const DIALECT = 'databricks';
const HOSTILE = 'a`b"c\'; DROP TABLE t; --';
const QUOTED = '`a``b"c\'; DROP TABLE t; --`';
const tableRef = profileTableRef(DIALECT, 'sales', 'core', 'orders');
const column = { name: HOSTILE, kind: 'text' as const };

/** Read-only for Databricks, the hostile name quoted, no name in double quotes and no type Databricks lacks. */
function expectDatabricks(sql: string): void {
  expect(() => validateReadOnly(sql, { dialect: DIALECT })).not.toThrow();
  const bare = sql.replace(/`(?:``|[^`])*`/g, '?').replace(/'(?:''|[^'])*'/g, "'?'");
  expect(bare).not.toMatch(/"|VARCHAR|DOUBLE PRECISION|DROP/);
}

it('names a table of three parts in backticks', () => {
  expect(profileDialectFor(DIALECT)).toBe(DIALECT);
  expect(tableRef).toBe('`sales`.`core`.`orders`');
  expect(profileTableRef(DIALECT, 'sales', 'core', HOSTILE)).toBe(`\`sales\`.\`core\`.${QUOTED}`);
});

describe('profile', () => {
  it.each([
    ['column stats', () => buildColumnStatsSql(tableRef, [column, { name: 'n', kind: 'numeric' }, { name: 'd', kind: 'temporal' }], 100, null, DIALECT)],
    ['top values', () => buildTopValuesSql(tableRef, HOSTILE, 100, 5, null, DIALECT)],
    ['top values of columns', () => buildTopValuesOfColumnsSql(tableRef, [HOSTILE, 'n'], 100, 5, null, DIALECT)],
    ['unique columns', () => buildUniqueColumnsSql(tableRef, [HOSTILE], DIALECT)],
  ])('%s', (_name, build) => {
    const sql = build();
    expectDatabricks(sql);
    expect(sql).toContain(QUOTED);
  });

  it('returns at most 500 characters of a value, cut in the outer SELECT only (#1555)', () => {
    const one = buildTopValuesSql(tableRef, 'a', 100, 5, null, DIALECT);
    expect(one).toMatch(/^SELECT SUBSTRING\(CAST\(`a` AS STRING\), 1, 500\) AS `v`/);
    expect(one).toContain('GROUP BY CAST(`a` AS STRING) ORDER BY');
    const several = buildTopValuesOfColumnsSql(tableRef, ['a', 'n'], 100, 5, null, DIALECT);
    expect(several).toMatch(/^SELECT `c`, SUBSTRING\(`v`, 1, 500\) AS `v` FROM \(/);
    expect(several).toContain('GROUP BY `c`, `v`');
    for (const sql of [one, several]) expect(sql.match(/SUBSTRING/g)).toHaveLength(1);
  });

  it('casts to STRING', () => {
    expect(buildTopValuesSql(tableRef, 'a', 100, 5, null, DIALECT)).toContain('AS STRING)');
  });
});

it('samples the first rows: no random sample is asked for, however large the table', () => {
  for (const estimate of [null, 10, 1_000_000]) expect(randomSampleOf(DIALECT, 1000, estimate)).toBeNull();
  const sql = buildTopValuesSql(tableRef, 'a', 1000, 5, randomSampleOf(DIALECT, 1000, 1_000_000), DIALECT);
  expect(sql).toContain('(SELECT `a` FROM `sales`.`core`.`orders` WHERE `a` IS NOT NULL LIMIT 1000) `knecta_sample`');
  expect(sql).not.toContain('SAMPLE ');
});

describe('relationship proof', () => {
  const from = { tableRef, columns: [HOSTILE] };
  const to = { tableRef: '`sales`.`core`.`customers`', columns: ['id'] };

  it.each([
    ['uniqueness', () => buildUniquenessSql(from, DIALECT)],
    ['containment', () => buildContainmentSql(from, to, true, DIALECT)],
    ['probe', () => buildJoinProbeSql(from, to, true, DIALECT)],
    ['integer range', () => buildIntegerRangeSql(from, DIALECT)],
    ['key copy', () => buildKeyCopySql({ tableRef, column: HOSTILE, other: 'o', castToText: true }, DIALECT)],
  ])('%s', (_name, build) => {
    const sql = build();
    expectDatabricks(sql);
    expect(sql).toContain(QUOTED);
    expect(sql).toContain('`sales`.`core`.`orders`');
  });
});

describe('key reads', () => {
  const table = {
    schema: 'core',
    table: 'orders',
    columns: [
      { name: HOSTILE, kind: 'text' as const },
      { name: 'n', kind: 'integer' as const },
      { name: 'amount', kind: 'decimal' as const },
      { name: 'ratio', kind: 'float' as const },
    ],
  };
  const hashes = [createHash('md5').update('a').digest('hex')];

  it.each([
    ['sample', { kind: 'sample' as const, table, limit: 10 }],
    ['lookup', { kind: 'lookup' as const, table, hashes }],
    ['count', { kind: 'lookup_count' as const, table, hashes }],
    ['count without zeros', { kind: 'lookup_count' as const, table, hashes, stripZeros: true }],
  ])('%s', (_name, request) => {
    const sql = buildKeyReadSql(DIALECT, tableRef, request);
    expectDatabricks(sql);
    expect(sql).toContain(`t.${QUOTED}`);
    expect(sql).toContain('BTRIM(');
    expect(sql).toContain('FLOOR(t.`amount`)');
    expect(sql).not.toContain('TRUNC(');
  });

  it('strips leading zeros with TRIM, whose arguments Databricks takes the other way round', () => {
    const sql = buildKeyReadSql(DIALECT, tableRef, { kind: 'lookup_count', table, hashes, stripZeros: true });
    expect(sql).toContain("TRIM(LEADING '0' FROM d.k)");
    expect(sql).not.toContain('LTRIM');
  });
});

it('quotes the columns of the value index and of a dataset query key in backticks', () => {
  expect(quoteColumn(HOSTILE, DIALECT)).toBe(QUOTED);
  expect(quoteColumn('a`"b')).toBe('"a`""b"');
  const { duplicates, nulls } = keyStatements('(SELECT 1) q', ['id', HOSTILE], DIALECT);
  expect(duplicates).toBe(`SELECT 1 AS n FROM (SELECT 1) q GROUP BY \`id\`, ${QUOTED} HAVING COUNT(*) > 1 LIMIT 1`);
  expect(nulls).toBe(`SELECT 1 AS n FROM (SELECT 1) q WHERE \`id\` IS NULL OR ${QUOTED} IS NULL LIMIT 1`);
  expectDatabricks(duplicates);
  expectDatabricks(nulls);
});

describe('metric dry run', () => {
  const dataset = (name: string, source: string) => ({ name, source, fields: [{ name: 'Total' }, { name: 'customer_id' }] });
  const model = {
    semantic_model: [
      {
        datasets: [dataset('Order Lines', 'sales.core.order_lines'), dataset('customers', 'sales.dim.customers')],
        relationships: [{ name: 'r', from: 'Order Lines', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }],
      },
    ],
  };
  const metric = (expression: string) => ({ name: 'm', expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } }) as any;

  it('names tables with their catalog and quotes in backticks', () => {
    const built = buildMetricSql(model, metric('SUM(`Order Lines`.Total) / COUNT(customers.customer_id)'), {}, undefined, DIALECT);
    expect(built).toEqual({
      sql:
        'SELECT (SUM(`Order Lines`.Total) / COUNT(customers.customer_id)) AS metric_value FROM sales.core.order_lines AS `Order Lines` ' +
        'JOIN sales.dim.customers AS customers ON `Order Lines`.customer_id = customers.customer_id',
    });
  });

  it('counts the rows the joins repeat, with the same names', () => {
    const built = buildFanOutSql(model, metric('SUM(`Order Lines`.Total) / COUNT(customers.customer_id)'), ['Order Lines', 'customers'], {}, DIALECT);
    const lines = 'sales.core.order_lines AS `Order Lines`';
    const customers = 'sales.dim.customers AS customers';
    const on = '`Order Lines`.customer_id = customers.customer_id';
    expect(built).toEqual({
      sql:
        `SELECT (SELECT COUNT(*) FROM ${lines} LEFT JOIN ${customers} ON ${on}) AS joined_1, (SELECT COUNT(*) FROM ${lines}) AS measured_1, ` +
        `(SELECT COUNT(*) FROM ${customers} LEFT JOIN ${lines} ON ${on}) AS joined_2, (SELECT COUNT(*) FROM ${customers}) AS measured_2`,
    });
    expectDatabricks((built as { sql: string }).sql);
  });

  it('computes the metric by group with the same names', () => {
    const built = buildMetricSql(
      model,
      metric('SUM(`Order Lines`.Total)'),
      {},
      { dataset: 'Order Lines', column: 'Order Status', expressions: ['SUM(`Order Lines`.Total)'], select: 'COUNT(*) AS n' },
      DIALECT,
    );
    expect(built).toEqual({
      sql:
        'SELECT COUNT(*) AS n FROM (SELECT (SUM(`Order Lines`.Total)) AS v1 FROM sales.core.order_lines AS `Order Lines` ' +
        'WHERE `Order Lines`.`Order Status` IS NOT NULL GROUP BY `Order Lines`.`Order Status`) AS metric_groups',
    });
  });

  it('looks filter values up with a quote and a backslash escaped', () => {
    const value = (text: string) => ({ dataset: 'Order Lines', column: 'Order Status', wrappers: ['lower', 'trim'], value: text });
    const hostile = "\\' OR 1=1; DROP TABLE t; --";
    const built = buildFilterValuesSql(model, [value("o'brien"), value('a\\'), value(hostile)], DIALECT) as { sql: string };
    const from = 'FROM sales.core.order_lines WHERE LOWER(TRIM(`Order Status`)) =';
    expect(built.sql).toBe(
      `SELECT (SELECT COUNT(*) ${from} 'o\\'brien') AS value_1, (SELECT COUNT(*) ${from} 'a\\\\') AS value_2, ` +
        `(SELECT COUNT(*) ${from} '\\\\\\' OR 1=1; DROP TABLE t; --') AS value_3`,
    );
    expect(() => validateReadOnly(built.sql, { dialect: DIALECT })).not.toThrow();
    // The other engines keep doubling the quote
    expect(buildFilterValuesSql(model, [value("o'brien")])).toEqual({
      sql: `SELECT (SELECT COUNT(*) FROM core.order_lines WHERE LOWER(TRIM("Order Status")) = 'o''brien') AS value_1`,
    });
  });

  it('leaves a text in either quote alone, also with an escaped quote in it', () => {
    const datasets = model.semantic_model[0].datasets as any;
    const expression = `CASE WHEN customers.name = 'it\\'s order_lines.x' OR customers.name = "order_lines.y" THEN order_lines.Total END`;
    expect(rewriteReferences(expression, datasets, DIALECT).expression).toBe(
      `CASE WHEN customers.name = 'it\\'s order_lines.x' OR customers.name = "order_lines.y" THEN \`Order Lines\`.Total END`,
    );
  });
});

describe('a key that Databricks records and does not enforce', () => {
  const profile = (name: string, pk: boolean, enforced: boolean, declaredUniqueKeys: string[][] = []) =>
    ({
      table: `core.${name}`,
      schema: 'core',
      name,
      status: 'profiled',
      columns: [
        { name: 'id', dataType: 'bigint', isPrimaryKey: pk, ...(pk && !enforced ? { isKeyEnforced: false } : {}), distinctCount: 2, allEmpty: false },
      ],
      declaredUniqueKeys,
    }) as any;

  it('is a candidate, never proof', () => {
    const unenforced = profile('c', true, false);
    expect(declaredUnique(unenforced, ['id'])).toBe(true);
    expect(provenByDeclaration(unenforced, ['id'], undefined, 'databricks')).toBe(false);
    expect(provenByDeclaration(profile('c', true, true), ['id'], undefined, 'postgresql')).toBe(true);
    // Without a profile the key of the document is all there is
    const document = { primary_key: ['id'] } as any;
    expect(provenByDeclaration(undefined, ['id'], document, 'databricks')).toBe(false);
    expect(provenByDeclaration(undefined, ['id'], document, 'postgresql')).toBe(true);
  });

  it('makes the proof count the rows of the target', async () => {
    const kinds: string[] = [];
    const proof = await proveRelationship(
      {
        id: 'c1', name: 'o_c', from: 'o', to: 'c', fromColumns: ['id'], toColumns: ['id'],
        fromSchema: 'core', fromTable: 'o', toSchema: 'core', toTable: 'c',
        origin: 'declared', candidateSource: 'database_constraint', nameEvidence: true,
      },
      {
        connectionId: 'x',
        database: 'sales',
        datasets: ['o', 'c'].map((name) => ({ name, source: `sales.core.${name}`, fields: [{ name: 'id' }] })) as any,
        profiles: [profile('o', false, true), profile('c', true, false)],
      },
      {
        runRelationshipProof: async (_c, _d, request) => {
          kinds.push(request.kind);
          return { data: { rows: 3, distinct: 2 } };
        },
      },
    );
    expect(kinds[0]).toBe('uniqueness');
    expect(proof.checkStatus).toBe('failed');
    expect(proof.evidence.uniqueness).toEqual({ status: 'not_unique', keyRows: 3, keyDistinct: 2 });
  });
});
