/**
 * OD.10 (#578, epic #565): the full examination's checks against a real
 * PostgreSQL, as a login that only reads: a join with orphan rows, an empty
 * join, a metric and a verified query on a dropped column, a table without a
 * grant and a server that refuses the connection. Nothing is written: the
 * tables, the model and the queries are as they were. No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 * The user also needs CREATEROLE.
 */
import { createHash } from 'crypto';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { ExaminationGate, type FullCheckContext } from '../src/ontologies/doctor/checks/full/examination';
import { runMetricDryRuns } from '../src/ontologies/doctor/checks/full/metric-dry-runs';
import { runRelationshipProofs } from '../src/ontologies/doctor/checks/full/relationship-proofs';
import { runVerifiedQueryDryRuns } from '../src/ontologies/doctor/checks/full/verified-query-dry-runs';
import { buildDependencyIndex } from '../src/ontologies/doctor/dependency-index';
import type { RawFinding } from '../src/ontologies/doctor/doctor.types';
import { doctorFixture, metric, VERIFIED_QUERY_IDS } from '../src/ontologies/doctor/__tests__/doctor-fixture';
import { warehouseOf } from '../src/ontologies/doctor/__tests__/fake-warehouse';
import { createFreshDatabase, describeDoctorPg, dropDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_578_doctor_examination_${process.pid}`;
const ROLE = `od_578_examiner_${process.pid}`;
const PASSWORD = 'od-578-reader';
const VALUE = 'Lucía Hernández';

async function sql(...statements: string[]) {
  const client = await openClient(DB);
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Every row count, so that a write by a check would show. */
async function rowCounts(tables: string[]) {
  const client = await openClient(DB);
  try {
    const counts: string[] = [];
    for (const table of tables) counts.push((await client.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);
    return counts;
  } finally {
    await client.end();
  }
}

describeDoctorPg('The full examination on PostgreSQL (OD.10, #578)', () => {
  jest.setTimeout(120_000);

  const input = doctorFixture((i) => {
    i.model.semantic_model[0].metrics = [metric('Revenue', 'SUM(orders.amount)'), metric('Orders', 'COUNT(DISTINCT orders.order_id)')];
  });
  const tables = [...warehouseOf(input).tables];
  const names = tables.map(([key]) => key);
  const schemas = [...new Set(names.map((key) => key.split('.')[0]))];
  let connection: Record<string, unknown>;

  const dropRole = async () => {
    const client = await openClient('postgres');
    try {
      await client.query(`DROP ROLE IF EXISTS ${ROLE}`);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'od-578-examination-it-key-32byte';
    await createFreshDatabase(DB);
    await dropRole();
    await sql(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
    connection = {
      id: 'connection-1',
      dbType: 'postgresql',
      host: pgSettings.host,
      port: pgSettings.port,
      databaseName: DB,
      username: ROLE,
      encryptedCredential: encrypt(PASSWORD, getEncryptionKey()),
      useSsl: false,
    };
  });

  beforeEach(async () => {
    for (const schema of schemas) {
      await sql(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, `CREATE SCHEMA ${schema}`, `GRANT USAGE ON SCHEMA ${schema} TO ${ROLE}`);
    }
    for (const [key, columns] of tables) {
      await sql(`CREATE TABLE ${key} (${columns.map((c) => `${c.name} ${c.dataType}`).join(', ')})`, `GRANT SELECT ON ${key} TO ${ROLE}`);
    }
    // 100 customers in 4 regions, 100 orders of which 5 have no customer, shipments that all match,
    // invoices that match no order
    await sql(
      `INSERT INTO sales.sales_regions SELECT 'R' || g, 'Region ' || g, '${VALUE}' FROM generate_series(1, 4) g`,
      `INSERT INTO crm.customers (customer_id, name, email, region_code)
         SELECT g, '${VALUE}', 'c' || g || '@example.com', 'R' || (1 + g % 4) FROM generate_series(1, 100) g`,
      `INSERT INTO sales.orders (order_id, customer_id, amount, order_date)
         SELECT 1000 + g * 3, CASE WHEN g <= 5 THEN 900000 + g ELSE g END, 10, DATE '2026-01-01' FROM generate_series(1, 100) g`,
      `INSERT INTO ops.shipments_legacy SELECT g, 1000 + g * 3, 'carrier' FROM generate_series(1, 50) g`,
      `INSERT INTO finance.invoices SELECT g, 500000 + g, 10 FROM generate_series(1, 50) g`,
    );
  });

  afterAll(async () => {
    // The role can go once the database that holds its grants is gone
    await dropDatabase(DB);
    await dropRole();
  });

  /** The three checks of one run, through the real discovery service. */
  async function examine(over: Record<string, unknown> = {}) {
    const prisma = { dataConnection: { findUnique: async () => ({ ...connection, ...over }) } };
    const gate = new ExaminationGate({ concurrency: 2, deadlineAt: Date.now() + 60_000, signal: new AbortController().signal });
    const ctx: FullCheckContext = {
      gate,
      warehouse: { discovery: new DiscoveryService(prisma as never), connectionId: 'connection-1', databaseName: DB, databaseType: 'postgresql' },
    };
    const index = buildDependencyIndex(input);
    const before = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const relationships = await runRelationshipProofs(ctx, {
      model: input.model,
      elements: [],
      index,
      known: new Set(),
      max: 50,
      orphanWarnPercent: 1,
    });
    const metrics = await runMetricDryRuns(ctx, { model: input.model, elements: [], index, known: new Set(), max: 50 });
    const queries = await runVerifiedQueryDryRuns(ctx, { queries: input.verifiedQueries, index, known: new Set(), max: 50 });
    gate.close();

    expect(createHash('sha256').update(JSON.stringify(input)).digest('hex')).toBe(before);
    const results = [relationships, metrics, queries];
    const text = JSON.stringify(results);
    expect(text).not.toContain(VALUE);
    expect(text).not.toMatch(/SELECT|SUM\(|does not exist|permission denied|ECONNREFUSED|@example/);
    const all: RawFinding[] = results.flatMap((r) => r.findings);
    return {
      relationships,
      metrics,
      queries,
      find: (key: string) => all.find((f) => f.subject.key === key),
      lines: all.map((f) => `${f.code} ${f.severity} ${f.subject.key}`),
    };
  }

  const { customersByRegion, revenueByRegion } = VERIFIED_QUERY_IDS;

  it('finds the orphan rows and the empty join, and nothing else, and writes nothing', async () => {
    const counts = await rowCounts(names);
    const result = await examine();
    expect(result.lines).toEqual([
      'relationship_orphan_rows degraded orders_to_customers',
      'relationship_proof_failed breaking invoices_to_orders',
    ]);
    expect(result.find('orders_to_customers')!.evidence).toMatchObject({ orphanRows: 5, fromRows: 100, orphanPercent: 5 });
    expect(result.find('invoices_to_orders')!.evidence).toMatchObject({ reason: 'join_empty', orphanRows: 50 });
    expect([result.metrics.layer.checked, result.queries.layer.checked]).toEqual([2, 2]);
    expect(await rowCounts(names)).toEqual(counts);
  });

  it('reports the metric and the queries that use a dropped column, with the engine code only', async () => {
    await sql('ALTER TABLE sales.orders DROP COLUMN amount', 'ALTER TABLE crm.customers DROP COLUMN region_code');
    const result = await examine();
    expect(result.find('Revenue')).toMatchObject({
      code: 'metric_dry_run_failed',
      severity: 'breaking',
      evidence: { reason: 'dry_run_failed', engineCode: '42703' },
    });
    expect(result.find('Orders')).toBeUndefined();
    for (const id of [customersByRegion, revenueByRegion]) {
      expect(result.find(id)).toMatchObject({
        code: 'verified_query_dry_run_failed',
        severity: 'breaking',
        evidence: { reason: 'query_failed', engineCode: '42703' },
      });
    }
  });

  it('reports a metric over a table with no value as returning null', async () => {
    await sql('UPDATE sales.orders SET amount = NULL');
    const result = await examine();
    expect(result.find('Revenue')).toMatchObject({ severity: 'degraded', evidence: { reason: 'returns_null' } });
  });

  it('is inconclusive about everything behind a table it may not read, and checks the rest', async () => {
    await sql(`REVOKE SELECT ON sales.orders FROM ${ROLE}`);
    const result = await examine();
    expect(result.lines.filter((l) => l.includes('failed '))).toEqual([]);
    for (const key of ['orders_to_customers', 'shipments_to_orders', 'invoices_to_orders']) {
      expect(result.find(key)).toMatchObject({ code: 'relationship_proof_inconclusive', evidence: { reason: 'permission_denied' } });
    }
    for (const key of ['Revenue', 'Orders']) {
      expect(result.find(key)).toMatchObject({
        code: 'metric_dry_run_inconclusive',
        evidence: { reason: 'permission_denied', engineCode: '42501' },
      });
    }
    expect(result.find(revenueByRegion)).toMatchObject({
      code: 'verified_query_dry_run_inconclusive',
      evidence: { reason: 'permission_denied', engineCode: '42501' },
    });
    expect(result.find(customersByRegion)).toBeUndefined();
    expect(result.find('customers_to_sales_regions')).toBeUndefined();
    expect(result.queries.layer).toMatchObject({ status: 'inconclusive', checked: 1 });
  });

  it('reports nothing as failed when the server refuses the connection, and stops trying', async () => {
    const result = await examine({ port: 1 });
    expect(result.lines.length).toBeGreaterThan(0);
    for (const line of result.lines) expect(line).toMatch(/_inconclusive inconclusive /);
    // Two at a time: three failures stop the run within the relationships
    expect(result.relationships.notChecked.connection_lost).toBeGreaterThan(0);
    expect(result.metrics.notChecked).toEqual({ connection_lost: 2 });
    expect(result.queries.notChecked).toEqual({ connection_lost: 2 });
    expect([result.metrics.findings, result.queries.findings]).toEqual([[], []]);
  });
});
