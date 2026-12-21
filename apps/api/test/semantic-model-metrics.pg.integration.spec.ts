/**
 * SMQ.8 (#316) against a real PostgreSQL: the mock 1 metrics through
 * `check_metrics` with the real dry run (DiscoveryService → PostgreSQL
 * driver, read-only validator, EXPLAIN, one row). Five are kept with a
 * passed dry run, five rejected by the deterministic checks; a metric that
 * returns NULL is rejected `returns_null`, one that fails at execution
 * `dry_run_failed`. No model, no token.
 *
 * Opt-in: runs only when SMQ_METRICS_PG_IT=1. It creates (and drops) the
 * database SMQ_METRICS_PG_DB (default `smq_316`) on the server given by the
 * POSTGRES_* variables.
 *
 *   SMQ_METRICS_PG_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *   npx jest --config ./test/jest.config.js semantic-model-metrics.pg -w 1
 */
import { Client } from 'pg';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { checkMetrics, createValidatedMetricDryRunner, ProposedMetric } from '../src/semantic-models/agent/metrics/metric-checks';
import {
  MOCK1_KEPT,
  MOCK1_METRICS,
  MOCK1_REJECTED,
  RETAIL_DATASETS,
  RETAIL_PROFILES,
  RETAIL_RELATIONSHIPS,
  RETAIL_SCHEMA,
} from '../src/semantic-models/agent/metrics/__tests__/mock1-fixture';

const enabled = process.env.SMQ_METRICS_PG_IT === '1';
const describeIf = enabled ? describe : describe.skip;

const DB = process.env.SMQ_METRICS_PG_DB || 'smq_316';
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

async function withClient<T>(database: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ ...pg, database });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const S = RETAIL_SCHEMA;

describeIf('check_metrics dry run on PostgreSQL (SMQ.8)', () => {
  let discovery: DiscoveryService;

  beforeAll(async () => {
    await withClient('postgres', async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${DB}`);
      await c.query(`CREATE DATABASE ${DB}`);
    });
    await withClient(DB, async (c) => {
      await c.query(`
        CREATE SCHEMA ${S};
        CREATE TABLE ${S}.stores (store_id int PRIMARY KEY, name varchar(50));
        CREATE TABLE ${S}.customers (customer_id int PRIMARY KEY, postal_code varchar(10));
        CREATE TABLE ${S}.orders (
          order_id int PRIMARY KEY, customer_id int REFERENCES ${S}.customers, store_id int REFERENCES ${S}.stores,
          status varchar(20), tax_amount numeric(10,2));
        CREATE TABLE ${S}.order_lines (
          line_id int PRIMARY KEY, order_id int REFERENCES ${S}.orders, quantity int, unit_price numeric(10,2));
        INSERT INTO ${S}.stores VALUES (1, 'North'), (2, 'South');
        INSERT INTO ${S}.customers VALUES (1, '10101'), (2, '20202'), (3, '10101');
        INSERT INTO ${S}.orders VALUES (1, 1, 1, 'paid', 1.50), (2, 2, 2, 'returned', 2.25), (3, 3, 1, 'paid', 0.75);
        INSERT INTO ${S}.order_lines VALUES (1, 1, 2, 10.00), (2, 1, 1, 5.50), (3, 2, 4, 3.00), (4, 3, 1, 99.99);
      `);
    });
    process.env.ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString('base64');
    discovery = new DiscoveryService({} as any);
    // The connection row is replaced by direct parameters; everything else is the real service and driver
    jest.spyOn(discovery as any, 'getConnectionParams').mockResolvedValue({
      dbType: 'postgresql',
      params: { host: pg.host, port: pg.port, username: pg.user, password: pg.password, databaseName: DB, useSsl: false },
    });
  });

  afterAll(async () => {
    if (!enabled) return;
    await withClient('postgres', (c) => c.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`));
  });

  const ctx = () => ({ datasets: RETAIL_DATASETS, relationships: RETAIL_RELATIONSHIPS, profiles: RETAIL_PROFILES });

  it('keeps the five mock 1 metrics with a passed dry run and rejects the other five', async () => {
    const executeQuery = jest.spyOn(discovery, 'executeQuery');
    const outcomes = await checkMetrics(MOCK1_METRICS, ctx(), {
      dryRunEnabled: true,
      dryRun: createValidatedMetricDryRunner(discovery, 'conn-it', DB),
    });
    expect(outcomes.filter((o) => o.kept).map((o) => [o.name, o.checkStatus])).toEqual(MOCK1_KEPT.map((n) => [n, 'passed']));
    expect(Object.fromEntries(outcomes.filter((o) => !o.kept).map((o) => [o.name, o.reasonCode]))).toEqual(MOCK1_REJECTED);
    for (const o of outcomes.filter((x) => x.kept)) expect(o.evidence.dryRun).toMatchObject({ outcome: 'passed', rows: 1 });
    // One-row cap on every execution
    expect(executeQuery.mock.calls.every((c) => c[2] === 1)).toBe(true);
    expect(executeQuery).toHaveBeenCalledTimes(5);
  });

  it('rejects a metric that returns NULL and one that fails at execution', async () => {
    const m = (name: string, expression: string): ProposedMetric => ({
      name,
      expression,
      description: '',
      question: 'Q?',
      datasets: [],
      synonyms: [],
    });
    const outcomes = await checkMetrics(
      [
        m('cancelled_tax', "SUM(orders.tax_amount) FILTER (WHERE orders.status = 'cancelled')"),
        m('broken_ratio', 'SUM(order_lines.quantity) / (COUNT(*) - COUNT(*))'),
      ],
      ctx(),
      { dryRunEnabled: true, dryRun: createValidatedMetricDryRunner(discovery, 'conn-it', DB) },
    );
    expect(outcomes.map((o) => [o.name, o.kept, o.reasonCode])).toEqual([
      ['cancelled_tax', false, 'returns_null'],
      ['broken_ratio', false, 'dry_run_failed'],
    ]);
    expect(outcomes[1].evidence.dryRun).toMatchObject({ outcome: 'failed', stage: 'execute' });
  });
});
