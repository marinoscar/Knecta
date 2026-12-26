/**
 * #1135 against a real PostgreSQL: the drift check never reports a table or a
 * column as removed when it is still there, whether the model stores its name
 * in another letter case or the login has no grant on it. Also the Ontology
 * Doctor's catalog read and the column read behind a remap.
 *
 * Opt-in: runs only when CATALOG_IT_DATABASE names a throwaway database on the
 * server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The login must be allowed to create roles. The test
 * creates and drops its own schema and role.
 *   CATALOG_IT_DATABASE=it_1135 npx jest --config ./test/jest.config.js schema-drift-access.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { CatalogReader } from '../src/ontologies/doctor/catalog-reader.service';
import { DatasetColumnsService } from '../src/semantic-models/elements/dataset-columns.service';
import { ElementCheckService } from '../src/semantic-models/elements/element-check.service';
import { readModelDrift } from '../src/semantic-models/regeneration/source-drift';

const database = process.env.CATALOG_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const SCHEMA = 'drift1135';
const ROLE = 'drift1135_reader';
const ROLE_PASSWORD = randomUUID();

const DROP = `DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN
    EXECUTE 'DROP OWNED BY ${ROLE}'; EXECUTE 'DROP ROLE ${ROLE}';
  END IF;
END $$;`;

const SETUP = `
  CREATE SCHEMA ${SCHEMA};
  CREATE TABLE ${SCHEMA}.orders (id int, customer text);
  CREATE TABLE ${SCHEMA}."Customers" ("Id" int, "Name" text);
  CREATE TABLE ${SCHEMA}.some_columns (id int, secret text);
  CREATE TABLE ${SCHEMA}.hidden (id int);
  CREATE TABLE ${SCHEMA}.delete_only (id int);
  CREATE MATERIALIZED VIEW ${SCHEMA}.totals AS SELECT id FROM ${SCHEMA}.orders;
  CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}';
  GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE};
  GRANT SELECT ON ${SCHEMA}.orders, ${SCHEMA}."Customers", ${SCHEMA}.totals TO ${ROLE};
  GRANT SELECT (id) ON ${SCHEMA}.some_columns TO ${ROLE};
  GRANT DELETE ON ${SCHEMA}.delete_only TO ${ROLE};
`;

async function sql(text: string): Promise<void> {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const dataset = (name: string, source: string, ...fields: string[]) => ({ name, source, fields: fields.map(field) });
const document = (...datasets: unknown[]) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', datasets }] });
const table = (name: string, ...fields: string[]) => dataset(name, `${database}.${SCHEMA}.${name}`, ...fields);

describeIfDb('Schema drift: names and grants (PostgreSQL integration, #1135)', () => {
  jest.setTimeout(60_000);

  let discovery: DiscoveryService;
  const connectionId = randomUUID();
  const sources = () => [{ key: 'shop', connectionId, databaseName: database!, dbType: 'postgresql', position: 0 }];
  const drift = (doc: unknown) => readModelDrift(discovery, doc, sources(), [], []);
  const NONE = { newTables: expect.any(Number), removedTables: 0, removedColumns: 0 };

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    await sql(DROP);
    await sql(SETUP);
    const connection = {
      id: connectionId, name: 'it', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database,
      username: ROLE, encryptedCredential: encrypt(ROLE_PASSWORD, getEncryptionKey()), useSsl: false, options: null, updatedAt: new Date(),
    };
    discovery = new DiscoveryService({ dataConnection: { findUnique: async () => connection } } as any);
  });

  afterAll(async () => {
    if (database) await sql(DROP);
  });

  it.each([
    ['the table', `${SCHEMA}.ORDERS`],
    ['the schema', `DRIFT1135.orders`],
  ])('reports nothing as removed when the letter case of %s differs', async (_what, source) => {
    const out = await drift(document(dataset('orders', `${database}.${source}`, 'ID', 'Customer')));
    expect(out).toMatchObject({ status: 'checked', inconclusiveTables: [], counts: NONE });
  });

  it('reads a mixed-case table by the name the warehouse lists', async () => {
    const out = await drift(document(table('customers', 'id', 'name')));
    expect(out).toMatchObject({ status: 'checked', inconclusiveTables: [], counts: NONE });
  });

  it('reports a column without a grant as not readable, and a column that is gone as removed', async () => {
    const out = await drift(document(table('some_columns', 'id', 'secret', 'never_there')));
    expect(out.removedColumns.map((c) => c.column)).toEqual(['never_there']);
    expect(out.inconclusiveTables).toEqual([
      { dataset: 'some_columns', table: `${SCHEMA}.some_columns`, column: 'secret', reasonCode: 'permission_denied' },
    ]);
    expect(out.status).toBe('partial');
  });

  it.each(['hidden', 'delete_only'])('reports the table %s, which the login may not read, as not readable', async (name) => {
    const out = await drift(document(table(name, 'id'), table('orders', 'id')));
    expect(out.inconclusiveTables).toEqual([{ dataset: name, table: `${SCHEMA}.${name}`, reasonCode: 'permission_denied' }]);
    expect(out.counts).toMatchObject(NONE);
  });

  it('does not report a materialized view, which the listing leaves out, as removed', async () => {
    const out = await drift(document(table('totals', 'id'), table('orders', 'id')));
    expect(out.inconclusiveTables).toEqual([{ dataset: 'totals', table: `${SCHEMA}.totals`, reasonCode: 'discovery_failed' }]);
    expect(out.counts).toMatchObject(NONE);
  });

  it('still reports a table that is gone as removed', async () => {
    const out = await drift(document(table('never_there', 'id'), table('orders', 'id')));
    expect(out.removedTables).toEqual([{ dataset: 'never_there', table: `${SCHEMA}.never_there` }]);
  });

  it('does not report the hidden table of a query dataset as removed', async () => {
    const query = {
      name: 'from_query',
      source: `SELECT id FROM ${SCHEMA}.hidden`,
      primary_key: ['id'],
      fields: [field('id')],
    };
    const out = await readModelDrift(discovery, document(query), sources(), [], [], {
      queryDatasets: { discovery, sources: sources(), statementTimeoutMs: 10_000 },
    });
    expect(out.removedTables).toEqual([]);
    expect(out.inconclusiveTables).toEqual([expect.objectContaining({ dataset: 'from_query', reasonCode: 'permission_denied' })]);
  });

  it("the Doctor's catalog read finds a table whose name differs in letter case", async () => {
    const reader = new CatalogReader({ semanticModelRun: { findMany: async () => [] } } as any, discovery);
    const out = await reader.read({
      id: randomUUID(),
      connectionId,
      databaseName: database!,
      model: document(dataset('customers', `${database}.DRIFT1135.customers`, 'id', 'name')),
    });
    expect(out.missingTables).toEqual([]);
    expect(out.unreadable).toEqual([]);
    expect(out.tables.get(`${SCHEMA}.customers`)!.map((c) => c.name)).toEqual(['Id', 'Name']);
  });

  it('the columns behind a dataset (remap) are read by the names the warehouse lists', async () => {
    const columns = new DatasetColumnsService({} as any, discovery);
    const read = await columns.tableColumns(randomUUID(), dataset('customers', `${database}.DRIFT1135.customers`), sources());
    expect(read.map((c) => c.name)).toEqual(['Id', 'Name']);
  });

  it('the element check says a column or table is there and not readable, not missing', async () => {
    const check = new ElementCheckService({} as any, discovery, {} as any, {} as any) as any;
    const target = { id: randomUUID(), sources: sources() };
    await expect(check.checkDataset(target, table('some_columns', 'id', 'secret'))).resolves.toMatchObject({
      status: 'inconclusive', reasonCode: 'permission_denied',
    });
    await expect(check.checkDataset(target, table('some_columns', 'secret', 'never_there'))).resolves.toMatchObject({
      status: 'failed', reasonCode: 'COLUMN_NOT_FOUND', evidence: { missingColumns: ['never_there'] },
    });
    await expect(check.checkDataset(target, dataset('customers', `${database}.DRIFT1135.customers`, 'id', 'name'))).resolves.toMatchObject({
      status: 'passed',
    });
  });
});
