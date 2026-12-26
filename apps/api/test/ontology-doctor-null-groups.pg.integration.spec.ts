/**
 * #883: the full examination tests a ratio by group against a real PostgreSQL,
 * through the real discovery service, over tables, over a dataset from a query
 * and over a query of two connections (DuckDB). A numerator that no row of a
 * group is in gives `metric_null_for_groups`; the COALESCE form does not, and
 * neither does a null that is right. No model call, nothing is written.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { engineWarehouse, ExaminationGate, type FullCheckContext } from '../src/ontologies/doctor/checks/full/examination';
import { runMetricDryRuns } from '../src/ontologies/doctor/checks/full/metric-dry-runs';
import type { ValueIndexFieldStat } from '../src/ontologies/doctor/checks/ontology-checks';
import { buildDependencyIndex } from '../src/ontologies/doctor/dependency-index';
import { metric, plainField, relationship } from '../src/ontologies/doctor/__tests__/doctor-fixture';
import { setDatasetQuery, setSourceKey } from '../src/semantic-models/sources/dataset-source';
import { createFreshDatabase, describeDoctorPg, dropDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `it_883_null_groups_${process.pid}`;
const DB2 = `it_883_null_groups_two_${process.pid}`;
/** A value of the dimension: it may be in no finding. */
const CHANNEL = 'zzchannel_883';

const RETURNS = (t: string) => `SUM(CASE WHEN ${t}.status = 'returned' THEN ${t}.amount END)`;
const RATIO = (t = 'orders') => `${RETURNS(t)} / NULLIF(SUM(${t}.amount), 0)`;

describeDoctorPg('A metric that is empty for a group (#883)', () => {
  jest.setTimeout(120_000);
  let connections: Record<string, Record<string, unknown>>;

  const run = async (db: string, statements: string[]) => {
    const client = await openClient(db);
    try {
      for (const s of statements) await client.query(s);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'it-883-null-groups-key-32-bytes!';
    await createFreshDatabase(DB);
    await createFreshDatabase(DB2);
    const connection = (id: string, databaseName: string) => ({
      id,
      dbType: 'postgresql',
      host: pgSettings.host,
      port: pgSettings.port,
      databaseName,
      username: pgSettings.user,
      encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
      useSsl: false,
    });
    connections = { c1: connection('c1', DB), c2: connection('c2', DB2) };
    await run(DB, [
      'CREATE SCHEMA shop',
      'CREATE TABLE shop.stores (store_id integer, country text)',
      // `Sales Channel`: a column that needs quotes. `state` repeats the condition
      'CREATE TABLE shop.orders (order_id integer, store_id integer, "Sales Channel" text, status text, state text, amount numeric, fee numeric, cost numeric)',
      `INSERT INTO shop.stores VALUES (1, 'A'), (2, 'B'), (3, 'C')`,
      // web and shop have returns, the third channel has rows and none. Store 3 is that channel's only store.
      // The fees of returned orders of `shop` are missing, and the cost of the third channel adds up to 0
      `INSERT INTO shop.orders
         SELECT g, 1 + g % 3, CASE g % 3 WHEN 0 THEN 'web' WHEN 1 THEN 'shop' ELSE '${CHANNEL}' END,
                CASE WHEN g % 3 < 2 AND g % 4 = 0 THEN 'returned' ELSE 'kept' END,
                CASE WHEN g % 3 < 2 AND g % 4 = 0 THEN 'came back' ELSE 'delivered' END,
                10, CASE WHEN g % 3 = 1 THEN NULL ELSE 1 END, CASE WHEN g % 3 = 2 THEN 0 ELSE 5 END
         FROM generate_series(1, 60) g`,
    ]);
    await run(DB2, ['CREATE SCHEMA crm', 'CREATE TABLE crm.stores (store_id integer, country text)', `INSERT INTO crm.stores VALUES (1, 'A'), (2, 'B'), (3, 'C')`]);
  });

  afterAll(async () => {
    await dropDatabase(DB);
    await dropDatabase(DB2);
  });

  const orderFields = () => [
    plainField('order_id', 'order_id', 'integer'),
    plainField('store_id', 'store_id', 'integer'),
    plainField('channel', '"Sales Channel"'),
    plainField('status'),
    plainField('state'),
    plainField('amount', 'amount', 'numeric'),
    plainField('fee', 'fee', 'numeric'),
    plainField('cost', 'cost', 'numeric'),
  ];
  const stat = (field: string, distinctCount = 3, over: Partial<ValueIndexFieldStat> = {}): ValueIndexFieldStat => {
    const [dataset, name] = field.split('.');
    return { dataset, field: name, indexed: true, reasonSkipped: null, distinctCount, ...over };
  };

  async function examine(formula: string, fieldStats: ValueIndexFieldStat[], change: (input: { datasets: any[]; relationships: any[] }) => void = () => {}, two = false) {
    const datasets: any[] = [
      { name: 'orders', source: `${DB}.shop.orders`, primary_key: ['order_id'], fields: orderFields() },
      { name: 'stores', source: `${DB}.shop.stores`, primary_key: ['store_id'], fields: [plainField('store_id', 'store_id', 'integer'), plainField('country')] },
    ];
    const relationships = [relationship('orders_to_stores', 'orders', ['store_id'], 'stores', ['store_id'])];
    change({ datasets, relationships });
    const model: any = { version: '0.1.1', semantic_model: [{ name: 'shop', datasets, relationships, metrics: [metric('Return rate', formula)] }] };
    const sources = [
      { key: 'one', connectionId: 'c1', databaseName: DB, dbType: 'postgresql' },
      ...(two ? [{ key: 'two', connectionId: 'c2', databaseName: DB2, dbType: 'postgresql' }] : []),
    ] as any;
    const discovery = new DiscoveryService({ dataConnection: { findUnique: async ({ where }: any) => connections[where.id] } } as never);
    const statements: string[] = [];
    const execute = discovery.executeQuery.bind(discovery);
    discovery.executeQuery = ((...args: Parameters<typeof execute>) => {
      statements.push(args[1]);
      return execute(...args);
    }) as typeof execute;
    const gate = new ExaminationGate({ concurrency: 2, deadlineAt: Date.now() + 60_000, signal: new AbortController().signal });
    const warehouse = { discovery, connectionId: 'c1', databaseName: DB, databaseType: 'postgresql' };
    const ctx: FullCheckContext = {
      gate,
      warehouse,
      engine: discovery,
      ...(two ? { warehouseOf: (d: string) => (d === 'order_stores' ? engineWarehouse(discovery) : { ...warehouse, sourceKey: 'one' }) } : {}),
    };
    const index = buildDependencyIndex({ dialect: 'postgresql', model, conceptMappings: [], verifiedQueries: [], valueIndexFields: [], sources } as any);
    const result = await runMetricDryRuns(ctx, { model, sources, elements: [], index, known: new Set(), fieldStats, max: 10 });
    gate.close();
    expect(JSON.stringify(result)).not.toMatch(/zzchannel|SUM\(|SELECT|does not exist/);
    return { findings: result.findings.map(({ code, severity, evidence }) => ({ code, severity, evidence })), statements };
  }

  const EMPTY = (dimension: string) => [{ code: 'metric_null_for_groups', severity: 'info', evidence: { dimension, groups: 3, emptyGroups: 1 } }];

  it('finds the empty numerator of one group, and not in the COALESCE form', async () => {
    expect((await examine(RATIO(), [stat('orders.channel')])).findings).toEqual(EMPTY('orders.channel'));
    const repaired = await examine(`COALESCE(${RETURNS('orders')}, 0) / NULLIF(SUM(orders.amount), 0)`, [stat('orders.channel')]);
    expect(repaired.findings).toEqual([]);
    // Nothing to test: only the dry run itself was sent
    expect(repaired.statements).toHaveLength(1);
  });

  it.each([
    ['FILTER', `SUM(orders.amount) FILTER (WHERE orders.status = 'returned') / NULLIF(SUM(orders.amount), 0)`],
    ['a factor and a cast', `100.0 * SUM(CASE WHEN orders.status = 'returned' THEN orders.amount ELSE NULL END)::float / SUM(orders.amount)`],
    ['no NULLIF, inside a longer formula', `(1 - (${RETURNS('orders')})/SUM(orders.amount)) / COUNT(*)`],
    ['schema.table in front', `SUM(CASE shop.orders.status WHEN 'returned' THEN shop.orders.amount END) / NULLIF(SUM(shop.orders.amount), 0)`],
  ])('reads a formula with %s', async (_what, formula) => {
    expect((await examine(formula, [stat('orders.channel')])).findings).toEqual(EMPTY('orders.channel'));
  });

  it.each([
    ['a divisor of 0', `${RETURNS('orders')} / NULLIF(SUM(orders.cost), 0)`],
    ['a divisor of 0 without NULLIF', `${RETURNS('orders')} / SUM(orders.cost)`],
    ['a plain sum over a column with no value', 'SUM(orders.fee) / NULLIF(SUM(orders.amount), 0)'],
    ['an average, which has no value over nothing', `AVG(CASE WHEN orders.status = 'returned' THEN orders.amount END) / NULLIF(SUM(orders.amount), 0)`],
    ['both sides under the condition', `${RETURNS('orders')} / NULLIF(COUNT(CASE WHEN orders.status = 'returned' THEN 1 END), 0)`],
    ['rows that meet the condition and have no value', 'SUM(CASE WHEN orders.order_id % 2 = 0 THEN orders.fee END) / NULLIF(SUM(orders.amount), 0)'],
  ])('leaves out %s', async (_what, formula) => {
    expect((await examine(formula, [stat('orders.channel')])).findings).toEqual([]);
  });

  it('does not test by the condition, by a field that repeats it, by a key, by many values or by a field kept out of the value index', async () => {
    const { findings, statements } = await examine(RATIO(), [
      stat('orders.status', 2),
      stat('orders.state', 2),
      stat('orders.store_id'),
      stat('orders.channel', 101),
      stat('stores.country', 3, { indexed: false, reasonSkipped: 'deny_pattern' }),
    ]);
    expect(findings).toEqual([]);
    // The dry run, and `state`, in which no group has rows of both kinds
    expect(statements).toHaveLength(2);
  });

  it('tests by a field one relationship away', async () => {
    expect((await examine(RATIO(), [stat('stores.country')])).findings).toEqual(EMPTY('stores.country'));
  });

  it('is inconclusive when the test by group cannot run, and not when another dimension was judged', async () => {
    const gone = ({ datasets }: any) => datasets[0].fields.push(plainField('region'));
    expect((await examine(RATIO(), [stat('orders.region', 5)], gone)).findings).toEqual([
      { code: 'metric_dry_run_inconclusive', severity: 'inconclusive', evidence: { reason: 'query_failed', engineCode: '42703', dimension: 'orders.region' } },
    ]);
    expect((await examine(RATIO(), [stat('orders.region', 5), stat('orders.state', 2)], gone)).findings).toEqual([]);
  });

  it('reads a dataset from a query through its query', async () => {
    const view = ({ datasets }: any) => {
      const d = { name: 'order_view', source: 'placeholder', primary_key: ['order_id'], fields: ['order_id', 'channel', 'status', 'amount'].map((n) => plainField(n)) };
      setDatasetQuery(d as any, 'SELECT order_id, "Sales Channel" AS channel, status, amount FROM shop.orders', ['one']);
      datasets.push(d);
    };
    expect((await examine(RATIO('order_view'), [stat('order_view.channel')], view)).findings).toEqual(EMPTY('order_view.channel'));
  });

  it('reads a query over two connections in DuckDB', async () => {
    const view = ({ datasets }: any) => {
      for (const d of datasets) setSourceKey(d, 'one');
      const d = { name: 'order_stores', source: 'placeholder', primary_key: ['order_id'], fields: ['order_id', 'country', 'status', 'amount'].map((n) => plainField(n)) };
      setDatasetQuery(d as any, 'SELECT o.order_id, s.country, o.status, o.amount FROM one.shop.orders o JOIN two.crm.stores s ON s.store_id = o.store_id', ['one', 'two']);
      datasets.push(d);
    };
    expect((await examine(RATIO('order_stores'), [stat('order_stores.country')], view, true)).findings).toEqual(EMPTY('order_stores.country'));
  });
});
