/**
 * The generated scale pack (BM.22, #259; docs/specs/BENCHMARKS.md §4.4):
 * deterministic, wide, exact gold model, and every reference SQL runs and
 * returns rows on a DuckDB copy of the warehouse.
 */
import { DuckPack } from '../fixture/duckdb-pack';
import { generateScalePack, SCALE_SEED, SCALE_SCHEMA, resolveTables } from '../../../src/benchmarks/packs/knecta-scale/generator';
import { BUSINESS_DOMAINS, METRICS, TABLES } from '../../../src/benchmarks/packs/knecta-scale/spec';
import { KNECTA_SCALE_PACK, scalePack } from '../../../src/benchmarks/packs/knecta-scale/pack';
import { canonicalJson } from '../../../src/benchmarks/suites/pack-fingerprint';
import { loadPack } from '../../../src/benchmarks/suites/suite-registry';
import { goldEdges } from '../../../src/benchmarks/checks/component-checks.service';
import { deriveExpectedJoins } from '../../../src/benchmarks/checks/join-paths';
import { extractReferenceTables } from '../../../src/benchmarks/grading/retrieval';
import { compareResultSets } from '../../../src/benchmarks/grading/compare';
import { normalizeQuestion } from '../../../src/benchmarks/suites/verified-queries';
import { selectFieldCandidates } from '../../../src/ontologies/value-index/field-selection';
import { normalizeValue, questionPhrases } from '../../../src/ontologies/value-index/normalize';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../src/common/schemas/settings.schema';

const pack = scalePack();
const model = pack.model.semantic_model[0];
const suite = loadPack(KNECTA_SCALE_PACK);

describe('scale pack generator', () => {
  it('is deterministic: two generations with the same seed are byte-identical', () => {
    const a = generateScalePack(SCALE_SEED);
    const b = generateScalePack(SCALE_SEED);
    for (const file of Object.keys(a.files) as Array<keyof typeof a.files>) expect(b.files[file]).toBe(a.files[file]);
    expect(canonicalJson(b.data)).toBe(canonicalJson(a.data));
    expect(canonicalJson(b.model)).toBe(canonicalJson(a.model));
    expect(canonicalJson(b)).toBe(canonicalJson(a));
  });

  it('changes with the seed', () => {
    const other = generateScalePack(SCALE_SEED + 1);
    expect(canonicalJson(other.data)).not.toBe(canonicalJson(pack.data));
    expect(other.files.schema).toBe(pack.files.schema); // the shape comes from the specification
  });

  it('has at least 120 tables over the four business domains', () => {
    expect(pack.tableOrder.length).toBeGreaterThanOrEqual(120);
    for (const domain of BUSINESS_DOMAINS) {
      expect(TABLES.filter((t) => t.domain === domain).length).toBeGreaterThanOrEqual(20);
    }
    expect(new Set(pack.tableOrder).size).toBe(pack.tableOrder.length);
  });

  it('loads parents before children', () => {
    const position = new Map(pack.tableOrder.map((t, i) => [t, i]));
    for (const t of resolveTables()) {
      for (const c of t.columns.filter((x) => x.parent && x.declared)) {
        expect({ table: t.name, parentFirst: position.get(c.parent!)! < position.get(t.name)! }).toEqual({ table: t.name, parentFirst: true });
      }
    }
  });

  it('has near-duplicate tables, role-playing dimensions, bridge tables and tables with no relationship', () => {
    const rels = model.relationships!;
    const related = new Set(rels.flatMap((r) => [r.from, r.to]));
    const isolated = model.datasets.map((d) => d.name).filter((n) => !related.has(n));
    expect(isolated.length).toBeGreaterThanOrEqual(25);
    for (const name of ['customer_master_legacy', 'stg_customers', 'vendors', 'employee_directory', 'fx_rate_snapshots', 'sales_orders_archive', 'etl_job_runs']) {
      expect(isolated).toContain(name);
    }
    const between = (a: string, b: string) => rels.filter((r) => r.from === a && r.to === b);
    expect(between('sales_orders', 'dim_date')).toHaveLength(3);
    expect(between('shipments', 'warehouses')).toHaveLength(2);
    expect(between('journal_entries', 'employees')).toHaveLength(2);
    const bridges = TABLES.filter((t) => t.kind === 'bridge').map((t) => t.name);
    expect(bridges.length).toBeGreaterThanOrEqual(6);
    for (const b of bridges) expect(rels.filter((r) => r.from === b)).toHaveLength(2);
  });

  it('emits a gold model that matches the DDL: every table a dataset, every declared key a relationship', () => {
    const tables = resolveTables();
    expect(model.datasets.map((d) => d.name)).toEqual(tables.map((t) => t.name));
    for (const t of tables) {
      const ds = model.datasets.find((d) => d.name === t.name)!;
      expect(ds.source).toBe(`${SCALE_SCHEMA}.${t.name}`);
      expect(ds.fields!.map((f) => f.name)).toEqual(t.columns.map((c) => c.name));
      expect(ds.primary_key).toEqual(t.primaryKey);
    }
    const declared = tables.flatMap((t) => t.columns.filter((c) => c.parent && c.declared).map((c) => `${t.name}.${c.name}>${c.parent}`));
    expect(model.relationships!.map((r) => `${r.from}.${r.from_columns[0]}>${r.to}`).sort()).toEqual(declared.sort());
    expect(new Set(model.relationships!.map((r) => r.name)).size).toBe(model.relationships!.length);
    expect(model.metrics!.map((m) => m.name)).toEqual(METRICS.map((m) => m.name));
  });

  it('has at least 150 templated questions spread over categories and domains', () => {
    expect(suite.questions.length).toBeGreaterThanOrEqual(150);
    for (const category of ['single_table', 'join_2', 'join_3_4', 'join_5', 'bridge', 'ambiguous_join', 'metric', 'cannot_answer'] as const) {
      expect({ category, n: suite.categories[category] }).toEqual({ category, n: expect.any(Number) });
      expect(suite.categories[category]).toBeGreaterThanOrEqual(8);
    }
    for (const domain of BUSINESS_DOMAINS) {
      const ids = Object.entries(pack.questionDomains).filter(([, d]) => d === domain).map(([id]) => id);
      expect(ids.length).toBeGreaterThanOrEqual(30);
      const categories = new Set(suite.questions.filter((q) => ids.includes(q.id)).map((q) => q.category));
      expect(categories.size).toBeGreaterThanOrEqual(9);
    }
    expect(new Set(suite.questions.map((q) => normalizeQuestion(q.question))).size).toBe(suite.questions.length);
    for (const q of suite.questions.filter((x) => x.category === 'cannot_answer')) expect(q.referenceSql).toBeUndefined();
  });

  it('joins only along declared relationships, with the join count its category names', () => {
    const gold = goldEdges(KNECTA_SCALE_PACK.buildSemanticModel());
    const expectedTables: Record<string, [number, number]> = {
      single_table: [1, 1],
      join_2: [2, 2],
      join_3_4: [3, 4],
      join_5: [5, 5],
      bridge: [3, 5],
      ambiguous_join: [2, 5],
    };
    for (const q of suite.questions.filter((x) => x.referenceSql)) {
      const sql = suite.referenceSql[q.id];
      const tables = extractReferenceTables(sql);
      const range = expectedTables[q.category];
      if (range) {
        expect({ id: q.id, ok: tables.length >= range[0] && tables.length <= range[1] }).toEqual({ id: q.id, ok: true });
      }
      const expected = deriveExpectedJoins(sql, gold);
      expect({ id: q.id, status: expected.status }).toEqual({ id: q.id, status: tables.length > 1 ? 'ok' : 'single_table' });
    }
  });

  it('labels value phrases on value-index fields, with values the data holds', () => {
    const { candidates } = selectFieldCandidates(pack.model, 'bench', { denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS });
    expect(suite.valuePhrases.length).toBeGreaterThanOrEqual(12);
    expect(new Set(suite.valuePhrases.map((p) => `${p.dataset}.${p.field}`)).size).toBeGreaterThanOrEqual(8);
    for (const p of suite.valuePhrases) {
      expect({ id: p.id, candidate: candidates.some((c) => c.dataset === p.dataset && c.field === p.field) }).toEqual({ id: p.id, candidate: true });
      const table = pack.data[p.dataset];
      const col = table.columns.indexOf(p.field);
      expect(table.rows.some((r) => r[col] === p.value)).toBe(true);
      expect(questionPhrases(p.question)).toContain(normalizeValue(p.phrase));
    }
    // Under the default field cap, every labelled field is among the candidates the index can keep
    expect(candidates.length).toBeLessThanOrEqual(400);
  });

  it('has verified examples that are siblings, never a benchmark question', () => {
    const asked = new Set(suite.questions.map((q) => normalizeQuestion(q.question)));
    expect(suite.verifiedQueries.length).toBeGreaterThanOrEqual(8);
    for (const v of suite.verifiedQueries) expect(asked.has(normalizeQuestion(v.question))).toBe(false);
  });
});

describe('scale pack warehouse and reference queries (DuckDB)', () => {
  let db: DuckPack;
  let loadMs = 0;
  let rows = 0;
  beforeAll(async () => {
    ({ db, loadMs, rows } = await DuckPack.create(KNECTA_SCALE_PACK));
    // eslint-disable-next-line no-console
    console.log(`scale pack: ${rows} rows in ${KNECTA_SCALE_PACK.tableOrder.length} tables loaded into DuckDB in ${loadMs} ms`);
  }, 180000);
  afterAll(() => db?.close());

  it('loads every table with rows, well under two minutes', async () => {
    expect(rows).toBe(KNECTA_SCALE_PACK.counts.rows);
    expect(loadMs).toBeLessThan(120000);
    for (const table of KNECTA_SCALE_PACK.tableOrder) {
      const res = await db.query(`SELECT COUNT(*) AS n FROM ${SCALE_SCHEMA}.${table}`);
      expect({ table, n: Number(res.rows[0][0]) > 0 }).toEqual({ table, n: true });
    }
  });

  it('matches the gold model columns exactly', async () => {
    const cols = await db.query(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = '${SCALE_SCHEMA}' ORDER BY table_name, ordinal_position`,
    );
    const byTable = new Map<string, string[]>();
    for (const [t, c] of cols.rows as string[][]) byTable.set(t, [...(byTable.get(t) ?? []), c]);
    for (const ds of model.datasets) expect({ ds: ds.name, cols: byTable.get(ds.name) }).toEqual({ ds: ds.name, cols: ds.fields!.map((f) => f.name) });
  });

  const withSql = suite.questions.filter((q) => q.referenceSql);
  it.each(withSql.map((q) => [q.id, q.referenceSql!] as const))('reference query %s runs and returns rows', async (_id, sql) => {
    const res = await db.query(sql);
    expect(res.rows.length).toBeGreaterThan(0);
    // An aggregate over an empty slice is one row of nulls: not an answer
    expect(res.rows.some((r) => r.every((v) => v !== null))).toBe(true);
  });

  it('is self-consistent: a reference result equals itself and differs from a perturbed copy', async () => {
    for (const q of withSql.slice(0, 20)) {
      const res = await db.query(q.referenceSql!);
      expect(compareResultSets(res, res).equal).toBe(true);
      if (res.rows.length > 1) expect(compareResultSets(res, { columns: res.columns, rows: res.rows.slice(1) }).equal).toBe(false);
    }
  });

  it('runs every metric expression on its base table and joins', async () => {
    for (const m of METRICS) {
      const joins = m.joins
        .map(([from, column]) => {
          const parent = resolveTables().find((t) => t.name === from)!.columns.find((c) => c.name === column)!.parent!;
          const pk = resolveTables().find((t) => t.name === parent)!.primaryKey[0];
          return `JOIN ${SCALE_SCHEMA}.${parent} ${parent} ON ${parent}.${pk} = ${from}.${column}`;
        })
        .join(' ');
      const res = await db.query(`SELECT ${m.expression} FROM ${SCALE_SCHEMA}.${m.base} ${m.base} ${joins}`);
      expect({ metric: m.name, value: res.rows[0][0] !== null }).toEqual({ metric: m.name, value: true });
    }
  });

  it('runs every verified example', async () => {
    for (const v of suite.verifiedQueries) expect((await db.query(v.sql)).rows.length).toBeGreaterThan(0);
  });

  it('declares foreign keys DuckDB enforces: every child value has a parent', async () => {
    // DuckDB checks REFERENCES on insert, so loading proves it; spot-check one role-playing key too.
    const res = await db.query(
      `SELECT COUNT(*) FROM ${SCALE_SCHEMA}.sales_orders o LEFT JOIN ${SCALE_SCHEMA}.dim_date d ON d.date_key = o.ship_date WHERE d.date_key IS NULL`,
    );
    expect(Number(res.rows[0][0])).toBe(0);
  });
});
