/**
 * #736: a FROM in brackets and FROM ONLY are read as PostgreSQL reads them,
 * and a statement with a FROM is never "parsed" with no table. A join inside
 * brackets goes through the declared-join check like any other.
 */
import { checkAllQueryJoins } from '../../utils/join-check';
import { analyzeSql, tableKey, type SqlDialect } from '../../../../common/sql/sql-analysis';
import type { JoinPlanArtifact, QuerySpec } from '../../types';

const read = (sql: string, dialect: SqlDialect = 'postgresql') => {
  const a = analyzeSql(sql, dialect);
  if (!a.parsed) return a.reason.split(':')[0];
  return { tables: a.tables.map((t) => tableKey(t)), joins: a.joins.map((j) => `${j.left}>${j.right}:${j.on.map((o) => `${o.leftColumn}=${o.rightColumn}`).join(',')}`) };
};

describe('analyzeSql: brackets and ONLY', () => {
  it.each<[string, string[], string[]]>([
    ['SELECT * FROM (a JOIN b ON a.id = b.a_id)', ['a', 'b'], ['a>b:id=a_id']],
    ['SELECT * FROM ((s.a JOIN s.b ON a.id = b.a_id))', ['s.a', 's.b'], ['s.a>s.b:id=a_id']],
    ['SELECT * FROM ((a JOIN b ON a.id = b.a_id) JOIN c ON c.id = b.c_id)', ['a', 'b', 'c'], ['a>b:id=a_id', 'b>c:c_id=id']],
    ['SELECT * FROM (a JOIN b ON a.id = b.a_id) JOIN c ON c.id = b.c_id', ['a', 'b', 'c'], ['a>b:id=a_id', 'b>c:c_id=id']],
    ['SELECT * FROM c JOIN (a JOIN b ON a.id = b.a_id) ON c.id = b.c_id', ['a', 'b', 'c'], ['a>b:id=a_id']],
    ['SELECT * FROM ONLY a', ['a'], []],
    ['SELECT * FROM ONLY (a) JOIN ONLY b ON a.id = b.a_id', ['a', 'b'], ['a>b:id=a_id']],
  ])('%s', (sql, tables, joins) => {
    const out = read(sql);
    expect(typeof out).toBe('object');
    if (typeof out === 'string') return;
    expect([...out.tables].sort()).toEqual(tables);
    for (const j of joins) expect(out.joins).toContain(j);
  });

  const FORMS = [
    'SELECT * FROM (a JOIN b ON a.id = b.a_id)',
    'SELECT * FROM (a JOIN b ON a.id = b.a_id) AS x',
    'SELECT * FROM (a CROSS JOIN b)',
    'SELECT * FROM (a, b)',
    'SELECT * FROM (a)',
    'SELECT * FROM a NATURAL JOIN b',
    'SELECT * FROM a JOIN b USING (id)',
    'SELECT * FROM a, LATERAL (SELECT * FROM b WHERE b.id = a.id) x',
    'SELECT * FROM a WHERE EXISTS (SELECT 1 FROM b WHERE b.id = a.id)',
    'SELECT id FROM a UNION SELECT id FROM (b JOIN a ON a.id = b.id)',
    'WITH x AS (SELECT * FROM (a JOIN b ON a.id = b.id)) SELECT * FROM x',
    'SELECT * FROM/* c */(/* c */a/* c */JOIN/* c */b ON a.id = b.a_id)',
    'SELECT * FROM ONLY (a) x',
  ];
  it.each((['postgresql', 'snowflake', 'duckdb', 'mysql', 'sqlserver', 'databricks'] as SqlDialect[]).flatMap((d) => FORMS.map((f) => [d, f] as const)))(
    '%s never parses with a table missing: %s',
    (dialect, sql) => {
      const out = read(sql, dialect);
      if (typeof out === 'string') return;
      const wanted = /\bb\b/.test(sql) ? ['a', 'b'] : ['a'];
      expect([...new Set(out.tables)].sort()).toEqual(wanted);
    },
  );
});

describe('checkAllQueryJoins: a join in brackets', () => {
  const DATASETS = ['orders', 'customers', 'regions'].map((name) => ({ name, description: '', source: `db.public.${name}`, yaml: `name: ${name}\n` }));
  const plan = {
    version: 2,
    relevantDatasets: DATASETS,
    joinPaths: [],
    notes: '',
    steps: [
      {
        stepId: 1, strategy: 'sql', datasets: ['orders', 'customers'], bridgeDatasets: [], status: 'ok', alternatives: [], droppedDatasets: [], warnings: [],
        tree: { datasets: ['orders', 'customers'], bridgeDatasets: [], edges: [{ relationshipName: 'oc', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['id'] }] },
      },
    ],
  } as unknown as JoinPlanArtifact;
  const violations = (sql: string) =>
    checkAllQueryJoins([{ stepId: 1, description: 'd', fullSql: sql, expectedColumns: [], notes: '', relationshipsUsed: ['oc'], datasetsUsed: ['orders', 'customers'], measureDatasets: ['orders'], groupByColumns: [] } as QuerySpec], plan, { dialect: 'postgresql' });

  it.each([
    'SELECT 1 FROM (public.orders o JOIN public.customers c ON o.customer_id = c.id)',
    'SELECT 1 FROM ONLY public.orders o JOIN ONLY (public.customers) c ON o.customer_id = c.id',
  ])('the declared one passes: %s', (sql) => expect(violations(sql)).toEqual([]));

  it.each([
    'SELECT 1 FROM (public.orders o JOIN public.customers c ON o.id = c.id)',
    'SELECT 1 FROM ((public.orders o JOIN public.customers c ON o.id = c.id))',
    'SELECT 1 FROM (public.orders o JOIN public.regions r ON o.customer_id = r.id)',
    'SELECT 1 FROM (public.orders o CROSS JOIN public.customers c)',
    'SELECT 1 FROM ONLY public.orders o JOIN ONLY public.customers c ON o.id = c.id',
    'SELECT 1 FROM (public.orders o NATURAL JOIN public.customers c)',
    'SELECT 1 FROM public.orders o NATURAL LEFT JOIN public.customers c',
    'SELECT 1 FROM public.orders NATURAL JOIN public.customers',
  ])('an undeclared one fails: %s', (sql) => expect(violations(sql).length).toBeGreaterThan(0));
});
