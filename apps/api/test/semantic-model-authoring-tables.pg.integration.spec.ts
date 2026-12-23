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
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { AuthoringTablesService } from '../src/semantic-models/authoring-tables/authoring-tables.service';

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
    const model = { id: 'model-it', connectionId: 'conn-it', databaseName: database, model: doc(), connection: { dbType: 'postgresql' } };
    const prisma = {
      dataConnection: { findUnique: async () => connection },
      semanticModel: { findUnique: async () => model },
    };
    discovery = new DiscoveryService(prisma as any);
    service = new AuthoringTablesService(prisma as any, discovery);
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
    const res = await service.listAvailable('model-it', { schema: 'sma_tables_a', page: 1, pageSize: 50 });
    expect(res.items.map((i) => [i.table, i.type])).toEqual([
      ['outside', 'TABLE'],
      ['returns', 'TABLE'],
      ['returns_v', 'VIEW'],
    ]);
    expect(res.schemas.filter((s) => s.inModel).map((s) => s.name)).toEqual(['sma_tables_a', 'sma_tables_b']);
  });

  it('builds the dataset and its relationships from the catalog, and it fits the model', async () => {
    const { fragment, relationships, warnings } = await service.datasetFromTable('model-it', 'sma_tables_a.returns');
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
    const { fragment } = await service.datasetFromTable('model-it', 'sma_tables_b.orders');
    expect(fragment.name).toBe('sma_tables_b_orders');
    expect(fragment.fields!.map((f) => f.name)).toEqual(['id', 'order_id', 'placed']);
  });
});
