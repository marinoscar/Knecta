import { DuckFixture } from '../fixture/duckdb-fixture';
import { FIXTURE_SCHEMA, TABLE_ORDER, buildFixtureData, insertStatements, sqlLiteral } from '../../../src/benchmarks/packs/knecta-fixture/data';
import { buildOsiModel, osiModelFingerprint } from '../../../src/benchmarks/packs/knecta-fixture/osi-model';
import { loadQuestions } from '../../../src/benchmarks/suites/questions';
import { QUESTIONS_PATH } from '../lib/pack';
import { compareResultSets } from '../../../src/benchmarks/grading/compare';
import { looksNonText, selectFieldCandidates } from '../../../src/ontologies/value-index/field-selection';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../src/common/schemas/settings.schema';

describe('fixture data', () => {
  it('is deterministic', () => {
    expect(buildFixtureData()).toEqual(buildFixtureData());
    expect(buildFixtureData(1)).not.toEqual(buildFixtureData(2));
  });

  it('quotes SQL literals safely', () => {
    expect(sqlLiteral("O'Brien")).toBe("'O''Brien'");
    expect(sqlLiteral(null)).toBe('NULL');
    expect(sqlLiteral(true)).toBe('TRUE');
    expect(sqlLiteral(12.5)).toBe('12.5');
  });

  it('batches inserts', () => {
    const orders = buildFixtureData().orders;
    const statements = insertStatements(orders, 200);
    expect(statements).toHaveLength(Math.ceil(orders.rows.length / 200));
    expect(statements[0]).toMatch(new RegExp(`^INSERT INTO ${FIXTURE_SCHEMA}\\.orders`));
  });
});

describe('fixture warehouse and reference queries (DuckDB)', () => {
  let db: DuckFixture;
  beforeAll(async () => {
    db = await DuckFixture.create();
  }, 60000);
  afterAll(() => db.close());

  it('loads every table with data, honouring the foreign keys in schema.sql', async () => {
    for (const table of TABLE_ORDER) {
      const res = await db.query(`SELECT COUNT(*) AS n FROM ${FIXTURE_SCHEMA}.${table}`);
      expect(Number(res.rows[0][0])).toBeGreaterThan(0);
    }
  });

  it('has about 12 tables, two fact tables sharing dimensions, a bridge table and two date relationships', () => {
    expect(TABLE_ORDER.length).toBeGreaterThanOrEqual(12);
    const model = buildOsiModel().semantic_model[0];
    const rels = model.relationships!;
    const between = (a: string, b: string) => rels.filter((r) => (r.from === a && r.to === b) || (r.from === b && r.to === a));
    expect(between('orders', 'dim_date')).toHaveLength(2);
    expect(between('stores', 'employees')).toHaveLength(2);
    expect(rels.filter((r) => r.from === 'product_promotions')).toHaveLength(2);
    // both facts reach products and stores
    const reach = (fact: string) => new Set(rels.filter((r) => r.from === fact).map((r) => r.to));
    expect(reach('inventory').has('products')).toBe(true);
    expect(reach('order_items').has('products')).toBe(true);
  });

  it('stores values that differ from how people say them', async () => {
    const states = await db.query(`SELECT DISTINCT state_code FROM ${FIXTURE_SCHEMA}.customers`);
    expect(states.rows.map((r) => r[0])).toContain('CA');
    expect(states.rows.map((r) => r[0])).not.toContain('California');
    const statuses = await db.query(`SELECT DISTINCT status FROM ${FIXTURE_SCHEMA}.orders`);
    expect(statuses.rows.map((r) => r[0])).toContain('Cancelled');
  });

  it('has an order line total equal to quantity x price after discount', async () => {
    const bad = await db.query(
      `SELECT COUNT(*) FROM ${FIXTURE_SCHEMA}.order_items
       WHERE ABS(line_total - ROUND(CAST(quantity AS DOUBLE) * CAST(unit_price AS DOUBLE) * (100 - CAST(discount_pct AS DOUBLE)) / 100, 2)) > 0.011`,
    );
    expect(Number(bad.rows[0][0])).toBe(0);
  });

  it('holds empty_result literals the value index does not cover (DA3.2)', async () => {
    const { candidates, skipped } = selectFieldCandidates(buildOsiModel(), 'bench', { denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS });
    // promo_code is a unique key: never indexed
    expect(skipped).toContainEqual({ dataset: 'promotions', field: 'promo_code', reason: 'key' });
    // postal_code has no recorded type and only number-like values: the build skips it
    expect(candidates.some((c) => c.field === 'postal_code')).toBe(true);
    const zips = await db.query(`SELECT DISTINCT postal_code FROM ${FIXTURE_SCHEMA}.customers`);
    expect(looksNonText(zips.rows.map((r) => String(r[0])))).toBe(true);
    // The literals people type match nothing; the stored forms do
    const count = async (sql: string) => Number((await db.query(sql)).rows[0][0]);
    expect(await count(`SELECT COUNT(*) FROM ${FIXTURE_SCHEMA}.promotions WHERE promo_code = 'HOLIDAY24'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) FROM ${FIXTURE_SCHEMA}.customers WHERE postal_code = '2108'`)).toBe(0);
    expect(await count(`SELECT COUNT(*) FROM ${FIXTURE_SCHEMA}.product_promotions pp JOIN ${FIXTURE_SCHEMA}.promotions pr ON pr.promotion_id = pp.promotion_id WHERE pr.promo_code = 'holiday24'`)).toBeGreaterThan(0);
    expect(await count(`SELECT COUNT(*) FROM ${FIXTURE_SCHEMA}.customers WHERE postal_code = '02108'`)).toBeGreaterThan(0);
  });

  it('has a genuinely empty slice whose filters each match rows on their own (DA3.2)', async () => {
    const count = async (where: string) =>
      Number((await db.query(`SELECT COUNT(*) FROM ${FIXTURE_SCHEMA}.orders o JOIN ${FIXTURE_SCHEMA}.customers c ON c.customer_id = o.customer_id WHERE ${where}`)).rows[0][0]);
    expect(await count(`o.status = 'Cancelled' AND c.segment = 'Corporate' AND c.state_code = 'FL'`)).toBe(0);
    for (const filter of [`o.status = 'Cancelled'`, `c.segment = 'Corporate'`, `c.state_code = 'FL'`]) {
      expect(await count(filter)).toBeGreaterThan(0);
    }
  });

  const questions = loadQuestions(QUESTIONS_PATH).filter((q) => q.referenceSql);

  it.each(questions.map((q) => [q.id, q.referenceSql!] as const))('reference query %s runs and returns rows', async (_id, sql) => {
    const res = await db.query(sql);
    expect(res.rows.length).toBeGreaterThan(0);
  });

  it('is self-consistent: each reference result compares equal to itself, and unequal to a perturbed copy', async () => {
    for (const q of questions.slice(0, 10)) {
      const res = await db.query(q.referenceSql!);
      expect(compareResultSets(res, res, { orderMatters: q.orderMatters }).equal).toBe(true);
      const perturbed = { columns: res.columns, rows: res.rows.slice(0, -1) };
      expect(compareResultSets(res, perturbed).equal).toBe(false);
    }
  });

  it('has no ties at the cut-off of top-N and top-1 questions', async () => {
    const strictlyAfter = async (sql: string) => {
      const res = await db.query(sql);
      // columns: boundary value, next value
      expect(Number(res.rows[0][0])).toBeGreaterThan(Number(res.rows[1][0]));
    };
    // 5th and 6th most expensive products
    await strictlyAfter(`SELECT unit_price FROM ${FIXTURE_SCHEMA}.products ORDER BY unit_price DESC LIMIT 6 OFFSET 4`);
    // 5th and 6th product by units sold
    await strictlyAfter(
      `SELECT SUM(quantity) AS u FROM ${FIXTURE_SCHEMA}.order_items GROUP BY product_id ORDER BY u DESC LIMIT 6 OFFSET 4`,
    );
    // busiest month of 2024 and the runner-up
    await strictlyAfter(
      `SELECT COUNT(*) AS n FROM ${FIXTURE_SCHEMA}.orders WHERE order_date >= DATE '2024-01-01' AND order_date < DATE '2025-01-01'
       GROUP BY date_trunc('month', order_date) ORDER BY n DESC LIMIT 2`,
    );
    // state with the most customers and the runner-up
    await strictlyAfter(`SELECT COUNT(*) AS n FROM ${FIXTURE_SCHEMA}.customers GROUP BY state_code ORDER BY n DESC LIMIT 2`);
    // store with the highest gross revenue in 2024 and the runner-up (chain fc_top_*, CTX.2)
    await strictlyAfter(
      `SELECT SUM(oi.line_total) AS r FROM ${FIXTURE_SCHEMA}.order_items oi JOIN ${FIXTURE_SCHEMA}.orders o ON o.order_id = oi.order_id
       WHERE o.order_date >= DATE '2024-01-01' AND o.order_date < DATE '2025-01-01' GROUP BY o.store_id ORDER BY r DESC LIMIT 2`,
    );
  });
});

describe('fixture OSI model', () => {
  const model = buildOsiModel();
  const def = model.semantic_model[0];
  let db: DuckFixture;
  beforeAll(async () => {
    db = await DuckFixture.create();
  }, 60000);
  afterAll(() => db.close());

  it('has a dataset for every table, with synonyms, and at least 6 metrics', () => {
    expect(def.datasets.map((d) => d.name).sort()).toEqual([...TABLE_ORDER].sort());
    expect(def.metrics!.length).toBeGreaterThanOrEqual(6);
    expect(def.datasets.some((d) => (d.fields ?? []).some((f) => typeof f.ai_context === 'object' && (f.ai_context.synonyms ?? []).length > 0))).toBe(true);
  });

  it('matches the warehouse columns exactly', async () => {
    for (const ds of def.datasets) {
      const table = ds.source.replace(`${FIXTURE_SCHEMA}.`, '');
      const cols = await db.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = '${FIXTURE_SCHEMA}' AND table_name = '${table}'`,
      );
      expect(ds.fields!.map((f) => f.name).sort()).toEqual(cols.rows.map((r) => String(r[0])).sort());
    }
  });

  it('declares relationships between existing datasets and columns, many side to one side', async () => {
    const byName = new Map(def.datasets.map((d) => [d.name, d]));
    for (const r of def.relationships!) {
      const from = byName.get(r.from);
      const to = byName.get(r.to);
      expect({ rel: r.name, from: !!from, to: !!to }).toEqual({ rel: r.name, from: true, to: true });
      expect(r.from_columns).toHaveLength(r.to_columns.length);
      r.from_columns.forEach((c) => expect(from!.fields!.map((f) => f.name)).toContain(c));
      r.to_columns.forEach((c) => expect(to!.fields!.map((f) => f.name)).toContain(c));
      // the "to" columns are the primary key (or part of it) of the one side
      r.to_columns.forEach((c) => expect(to!.primary_key).toContain(c));
    }
  });

  it('declares metric expressions that run against the fixture', async () => {
    const sqlFor: Record<string, string> = {
      gross_revenue: `SELECT SUM(order_items.line_total) FROM ${FIXTURE_SCHEMA}.order_items`,
      units_on_hand: `SELECT SUM(inventory.units_on_hand) FROM ${FIXTURE_SCHEMA}.inventory`,
    };
    const from = `FROM ${FIXTURE_SCHEMA}.order_items order_items
      JOIN ${FIXTURE_SCHEMA}.orders orders ON orders.order_id = order_items.order_id
      JOIN ${FIXTURE_SCHEMA}.products products ON products.product_id = order_items.product_id`;
    for (const metric of def.metrics!) {
      const expression = metric.expression.dialects[0].expression;
      const sql = sqlFor[metric.name] ? sqlFor[metric.name].replace(/^SELECT .* FROM/, `SELECT ${expression} FROM`) : `SELECT ${expression} ${from}`;
      const res = await db.query(sql);
      expect({ metric: metric.name, rows: res.rows.length }).toEqual({ metric: metric.name, rows: 1 });
    }
  });

  it('has a stable fingerprint', () => {
    expect(osiModelFingerprint()).toBe(osiModelFingerprint());
    expect(osiModelFingerprint()).toMatch(/^[0-9a-f]+$/);
  });
});
