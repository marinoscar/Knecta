/**
 * OD.4 (#572, epic #565): the Doctor's catalog read against a real PostgreSQL,
 * as a login that only reads: a revoked table grant, a dropped table, a revoked
 * column grant and a lost schema grant must be told apart. No query on the data
 * of the model's tables, and no model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 * The user also needs CREATEROLE.
 */
import { runWarehouseChecks } from '../src/ontologies/doctor/checks/warehouse-checks';
import { CatalogReader } from '../src/ontologies/doctor/catalog-reader.service';
import { buildDependencyIndex } from '../src/ontologies/doctor/dependency-index';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { catalogModel, warehouseOf } from '../src/ontologies/doctor/__tests__/fake-warehouse';
import { doctorFixture } from '../src/ontologies/doctor/__tests__/doctor-fixture';
import { createFreshDatabase, describeDoctorPg, dropDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_572_doctor_catalog_${process.pid}`;
const ROLE = `od_572_catalog_reader_${process.pid}`;
const PASSWORD = 'od-572-reader';
const VALUE = 'Lucía Hernández';

async function sql(...statements: string[]) {
  const client = await openClient(DB);
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
}

describeDoctorPg("The Doctor's catalog read on PostgreSQL (OD.4, #572)", () => {
  jest.setTimeout(120_000);

  const input = doctorFixture();
  const tables = [...warehouseOf(input).tables];
  const schemas = [...new Set(tables.map(([key]) => key.split('.')[0]))];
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
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'od-572-catalog-it-key-32-bytes!!';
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
    await sql(`INSERT INTO crm.customers (customer_id, name) VALUES (1, '${VALUE}')`);
  });

  afterAll(async () => {
    // The role can go once the database that holds its grants is gone
    await dropDatabase(DB);
    await dropRole();
  });

  async function check(over: Record<string, unknown> = {}) {
    const prisma = {
      dataConnection: { findUnique: async () => ({ ...connection, ...over }) },
      semanticModelRun: { findMany: async () => [] },
    };
    const reader = new CatalogReader(prisma as never, new DiscoveryService(prisma as never));
    const catalog = await reader.read({ ...catalogModel(input), databaseName: DB });
    const result = runWarehouseChecks({ model: input.model, catalog, index: buildDependencyIndex(input), renameSuggestion: true });
    expect(JSON.stringify([result, [...catalog.tables], catalog.otherTables])).not.toContain(VALUE);
    return { catalog, ...result, lines: result.findings.map((f) => `${f.code} ${f.severity} ${f.subject.key}`) };
  }

  it('finds nothing on an unchanged warehouse', async () => {
    const result = await check();
    expect(result.lines).toEqual([]);
    expect(result.layer).toEqual({ layer: 'warehouse', status: 'ok', checked: 5 });
    expect(result.catalog.missingIsCertain).toBe(true);
  });

  it('calls a table without a grant unreadable, not removed, and checks the others', async () => {
    await sql(`REVOKE SELECT ON crm.customers FROM ${ROLE}`, 'ALTER TABLE sales.orders DROP COLUMN amount');
    const result = await check();
    expect(result.lines).toEqual(['column_removed breaking orders.amount', 'table_unreadable inconclusive warehouse.crm.customers']);
    expect(result.findings[1].evidence).toEqual({ reason: 'permission_denied', datasets: ['customers'] });
    expect(result.catalog.otherTables).toEqual([]);
  });

  it('calls a dropped table removed, and confirmed', async () => {
    await sql('DROP TABLE ops.shipments_legacy');
    const result = await check();
    expect(result.lines).toEqual(['table_removed breaking warehouse.ops.shipments_legacy']);
    expect(result.findings[0].evidence).toEqual({ datasets: ['shipments_legacy'], existenceConfirmed: true });
  });

  it('calls a column without a grant hidden, not removed', async () => {
    await sql(
      `REVOKE SELECT ON crm.customers FROM ${ROLE}`,
      `GRANT SELECT (customer_id, name, email) ON crm.customers TO ${ROLE}`,
    );
    const result = await check();
    expect(result.lines).toEqual(['table_unreadable inconclusive warehouse.crm.customers']);
    expect(result.findings[0].evidence).toMatchObject({ partial: true, count: 1, hiddenColumns: ['region_code'] });
  });

  it('calls the tables of a schema without usage unreadable, not removed', async () => {
    await sql(`REVOKE USAGE ON SCHEMA sales FROM ${ROLE}`);
    const result = await check();
    expect(result.lines).toEqual([
      'table_unreadable inconclusive warehouse.sales.orders',
      'table_unreadable inconclusive warehouse.sales.sales_regions',
    ]);
    expect(result.findings.map((f) => f.evidence.reason)).toEqual(['permission_denied', 'permission_denied']);
    expect(result.layer.status).toBe('inconclusive');
  });

  it('lists a new table and column and a renamed column with its candidate', async () => {
    await sql(
      'ALTER TABLE crm.customers RENAME COLUMN region_code TO region_cd',
      'ALTER TABLE sales.orders ADD COLUMN channel text',
      'CREATE TABLE sales.returns (id integer)',
      `GRANT SELECT ON sales.returns TO ${ROLE}`,
    );
    const result = await check();
    expect(result.lines).toEqual(['column_removed breaking customers.region_code', 'new_column info orders', 'new_table info sales.*']);
    expect(result.findings[0].evidence.renameCandidates).toEqual(['region_cd']);
  });

  it('says the connection is unavailable when it does not open', async () => {
    const result = await check({ port: 1 });
    expect(result.lines).toEqual(['connection_unavailable inconclusive ontology']);
    // `unreachable` outside Jest. Inside its VM the socket error fails the driver's `instanceof Error`,
    // so the message is lost. The codes per message: src/discovery/__tests__/probe-connection.spec.ts
    expect(['unreachable', 'connection_failed']).toContain(result.findings[0].evidence.reason);
  });
});
