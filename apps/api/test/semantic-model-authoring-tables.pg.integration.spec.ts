/**
 * SMA.3 (#621) against a real PostgreSQL: the catalog reads behind "add a
 * dataset from a table" through the real discovery service and driver, and
 * the regression of `listColumns`, which repeated every column of a table
 * whose name another schema also had.
 *
 * Opt-in: runs only when SMA_TABLES_IT_DATABASE names a throwaway database on
 * the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test drops and recreates the schemas sma_tables_a and
 * sma_tables_b in it.
 *   SMA_TABLES_IT_DATABASE=sma_621 POSTGRES_HOST=127.0.0.1 \
 *     npx jest --config ./test/jest.config.js semantic-model-authoring-tables.pg
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { randomBytes } from 'crypto';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { PostgreSQLDriver } from '../src/connections/drivers/postgresql.driver';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { SourceChoiceService } from '../src/semantic-models/sources/source-choice';
import { AuthoringTablesService } from '../src/semantic-models/authoring-tables/authoring-tables.service';
import { asAdmin } from './helpers/people';

const database = process.env.SMA_TABLES_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

const DROP = 'DROP SCHEMA IF EXISTS sma_tables_a CASCADE; DROP SCHEMA IF EXISTS sma_tables_b CASCADE;';
const SETUP = `${DROP}
  CREATE SCHEMA sma_tables_a; CREATE SCHEMA sma_tables_b;
  CREATE TABLE sma_tables_a.customers (customer_id int PRIMARY KEY);
  CREATE TABLE sma_tables_a.orders (order_id int PRIMARY KEY, customer_id int REFERENCES sma_tables_a.customers);
  CREATE TABLE sma_tables_a.outside (outside_id int PRIMARY KEY);
  CREATE TABLE sma_tables_a.returns (
    return_id int PRIMARY KEY, order_id int NOT NULL REFERENCES sma_tables_a.orders,
    outside_id int REFERENCES sma_tables_a.outside, parent_id int REFERENCES sma_tables_a.returns,
    code varchar(20) UNIQUE, region text, day date, returned_at timestamptz, amount numeric(12,2), UNIQUE (region, day));
  COMMENT ON TABLE sma_tables_a.returns IS 'Items sent back';
  COMMENT ON COLUMN sma_tables_a.returns.order_id IS 'Order of the return';
  CREATE VIEW sma_tables_a.returns_v AS SELECT * FROM sma_tables_a.returns;
  CREATE TABLE sma_tables_b.notes (note_id int PRIMARY KEY, return_id int REFERENCES sma_tables_a.returns);
  CREATE TABLE sma_tables_b.orders (id int, order_id int, placed date);
  COMMENT ON COLUMN sma_tables_b.orders.order_id IS 'Order number of the second schema';`;

describeIfDb('Catalog reads for a dataset from a table (PostgreSQL integration)', () => {
  jest.setTimeout(60000);
  let discovery: DiscoveryService;
  let service: AuthoringTablesService;

  const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
  const doc = () => {
    const dataset = (name: string, source: string, fields: string[]) => ({
      name,
      source: `${database}.${source}`,
      fields: fields.map(field),
    });
    return {
      semantic_model: [
        {
          name: 'shop',
          datasets: [
            dataset('customers', 'sma_tables_a.customers', ['customer_id']),
            dataset('orders', 'sma_tables_a.orders', ['order_id', 'customer_id']),
            dataset('notes', 'sma_tables_b.notes', ['note_id', 'return_id']),
          ],
        },
      ],
    };
  };

  const run = async (sql: string) => {
    const client = new Client({ ...pg, database });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    await run(SETUP);
    const connection = {
      id: 'conn-it', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database,
      username: pg.user, encryptedCredential: encrypt(pg.password, getEncryptionKey()), useSsl: false, options: null,
    };
    const model = {
      id: 'model-it',
      model: doc(),
      sources: [{ key: 'shop', connectionId: 'conn-it', databaseName: database, connection: { name: 'shop', dbType: 'postgresql' } }],
    };
    const prisma = {
      dataConnection: { findUnique: async () => connection },
      semanticModel: { findUnique: async () => model },
    };
    discovery = new DiscoveryService(prisma as any);
    service = new AuthoringTablesService(prisma as any, discovery, new SourceChoiceService(prisma as any, {} as never));
  });

  afterAll(async () => {
    await run(DROP);
  });

  it('lists each column once, with its own comment, when two schemas share a table name', async () => {
    const a = (await discovery.listColumns('conn-it', database!, 'sma_tables_a', 'orders')).data;
    expect(a.map((c) => [c.name, c.isPrimaryKey, c.comment])).toEqual([
      ['order_id', true, null],
      ['customer_id', false, null],
    ]);
    const b = (await discovery.listColumns('conn-it', database!, 'sma_tables_b', 'orders')).data;
    expect(b.map((c) => [c.name, c.comment])).toEqual([
      ['id', null],
      ['order_id', 'Order number of the second schema'],
      ['placed', null],
    ]);
  });

  it('lists the tables and views of a schema that are not in the model', async () => {
    const res = await service.listAvailable('model-it', { schema: 'sma_tables_a', page: 1, pageSize: 50 }, asAdmin());
    expect(res.items.map((i) => [i.table, i.type])).toEqual([
      ['outside', 'TABLE'],
      ['returns', 'TABLE'],
      ['returns_v', 'VIEW'],
    ]);
    expect(res.schemas.filter((s) => s.inModel).map((s) => s.name)).toEqual(['sma_tables_a', 'sma_tables_b']);
  });

  it('builds the dataset and its relationships from the catalog, and it fits the model', async () => {
    const { fragment, relationships, warnings } = await service.datasetFromTable('model-it', { table: 'sma_tables_a.returns' }, asAdmin());
    expect(warnings).toEqual([]);
    expect(fragment).toMatchObject({
      name: 'returns',
      source: `${database}.sma_tables_a.returns`,
      primary_key: ['return_id'],
      description: 'Items sent back',
    });
    expect(fragment.unique_keys).toEqual(expect.arrayContaining([['code'], ['region', 'day']]));
    expect(fragment.fields!.map((f) => f.name)).toEqual([
      'return_id', 'order_id', 'outside_id', 'parent_id', 'code', 'region', 'day', 'returned_at', 'amount',
    ]);
    // The key to `outside` (not in the model) and the key to itself are left out
    expect(relationships.map((r) => [r.fragment.from, r.fragment.from_columns, r.fragment.to, r.fragment.to_columns])).toEqual([
      ['returns', ['order_id'], 'orders', ['order_id']],
      ['notes', ['return_id'], 'returns', ['return_id']],
    ]);

    const inserted: any = doc();
    inserted.semantic_model[0].datasets.push(JSON.parse(JSON.stringify(fragment)));
    inserted.semantic_model[0].relationships = relationships.map((r) => r.fragment);
    expect(validateAndFixModel(inserted).fatalIssues).toEqual([]);
    expect(checkOssieDocument(inserted).schema.valid).toBe(true);
  });

  it('names a table whose name a dataset has after its schema, with its own columns', async () => {
    const { fragment } = await service.datasetFromTable('model-it', { table: 'sma_tables_b.orders' }, asAdmin());
    expect(fragment.name).toBe('sma_tables_b_orders');
    expect(fragment.fields!.map((f) => f.name)).toEqual(['id', 'order_id', 'placed']);
  });
});

/**
 * #657: a login with only USAGE and SELECT, the one Knecta recommends, must see
 * the primary keys. `information_schema.table_constraints` hides them from it,
 * so a superuser connection cannot prove this. The login is created with a
 * random password and dropped afterwards.
 */
const DROP_KEYS = 'DROP SCHEMA IF EXISTS sma_keys_a CASCADE; DROP SCHEMA IF EXISTS sma_keys_b CASCADE;';
const SETUP_KEYS = `${DROP_KEYS}
  CREATE SCHEMA sma_keys_a; CREATE SCHEMA sma_keys_b;
  CREATE TABLE sma_keys_a.single (id int PRIMARY KEY, label text);
  CREATE TABLE sma_keys_a.composite (line int, note text, invoice int, PRIMARY KEY (invoice, line));
  CREATE TABLE sma_keys_a.keyless (id int, code text UNIQUE);
  CREATE VIEW sma_keys_a.single_v AS SELECT * FROM sma_keys_a.single;
  CREATE TABLE sma_keys_a.shared (a_id int, b_id int, CONSTRAINT shared_pkey PRIMARY KEY (a_id));
  CREATE TABLE sma_keys_b.shared (a_id int, b_id int, CONSTRAINT shared_pkey PRIMARY KEY (b_id));`;

/** Table, and its columns in table order with whether each is in the primary key. */
const EXPECTED_KEYS: Array<[string, string, Array<[string, boolean]>]> = [
  ['a single key', 'sma_keys_a.single', [['id', true], ['label', false]]],
  ['a composite key, columns still in table order', 'sma_keys_a.composite', [['line', true], ['note', false], ['invoice', true]]],
  ['a table with no key', 'sma_keys_a.keyless', [['id', false], ['code', false]]],
  ['a view', 'sma_keys_a.single_v', [['id', false], ['label', false]]],
  ['a table whose name another schema has', 'sma_keys_a.shared', [['a_id', true], ['b_id', false]]],
  ['its namesake in the other schema', 'sma_keys_b.shared', [['a_id', false], ['b_id', true]]],
];

describeIfDb('Primary keys for a login that can only read (PostgreSQL integration)', () => {
  jest.setTimeout(60000);
  const driver = new PostgreSQLDriver();
  const reader = `sma_keys_reader_${randomBytes(6).toString('hex')}`;
  const readerPassword = randomBytes(24).toString('hex');

  const run = async (sql: string) => {
    const client = new Client({ ...pg, database });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };

  const keys = async (user: string, password: string, source: string) => {
    const [schema, table] = source.split('.');
    const params = { host: pg.host, port: pg.port, username: user, password, databaseName: database, useSsl: false };
    const columns = await driver.listColumns(params, database!, schema, table);
    return columns.map((c) => [c.name, c.isPrimaryKey]);
  };

  beforeAll(async () => {
    await run(SETUP_KEYS);
    await run(`CREATE ROLE ${reader} LOGIN PASSWORD '${readerPassword}';
      GRANT USAGE ON SCHEMA sma_keys_a, sma_keys_b TO ${reader};
      GRANT SELECT ON ALL TABLES IN SCHEMA sma_keys_a, sma_keys_b TO ${reader};`);
  });

  // Runs also when a test or the setup failed; the grants go with the schemas.
  afterAll(async () => {
    await run(`${DROP_KEYS} DROP ROLE IF EXISTS ${reader};`);
  });

  it.each(EXPECTED_KEYS)('reports %s to the read-only login as to the owner', async (_case, source, expected) => {
    expect(await keys(reader, readerPassword, source)).toEqual(expected);
    expect(await keys(pg.user, pg.password, source)).toEqual(expected);
  });
});
