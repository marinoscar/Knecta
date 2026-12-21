/**
 * SMQ.6 (#314) against a real PostgreSQL: profile the built-in fixture suite
 * tables (`knecta-fixture`, schema knecta_bench) through the real discovery
 * service and PostgreSQL driver, with no model call, and check the unique and
 * empty flags, the table comment, date formats and the deny-pattern rule.
 *
 * Opt-in: runs only when SMQ_PROFILE_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test drops and recreates the schemas knecta_bench and
 * smq_profile_extra in it.
 *   SMQ_PROFILE_IT_DATABASE=smq_314 POSTGRES_HOST=127.0.0.1 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-profile.pg
 * Set SMQ_PROFILE_IT_OUT to a file path to write the profile summary (flags
 * and counts only) of every fixture table.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Client } from 'pg';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { buildFixtureData, insertStatements, TABLE_ORDER, FIXTURE_SCHEMA } from '../src/benchmarks/packs/knecta-fixture/data';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../src/common/schemas/settings.schema';
import { profileTable, summarizeTableProfile, TableProfile } from '../src/semantic-models/agent/profile/table-profile';

const database = process.env.SMQ_PROFILE_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};

describeIfDb('Table profiling on the fixture database (PostgreSQL integration, no model call)', () => {
  jest.setTimeout(120000);
  let discovery: DiscoveryService;
  const profiles = new Map<string, TableProfile>();
  const settings = { sampleRows: 1000, maxSampleValues: 5, denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS };

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'smq-314-profile-it-key-32-bytes!';
    const client = new Client({ ...pg, database });
    await client.connect();
    try {
      const schemaSql = fs.readFileSync(path.join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql'), 'utf8');
      await client.query(schemaSql);
      const data = buildFixtureData();
      for (const name of TABLE_ORDER) {
        for (const statement of insertStatements(data[name])) await client.query(statement);
      }
      await client.query(`COMMENT ON TABLE ${FIXTURE_SCHEMA}.orders IS 'One row per customer order'`);
      await client.query('ANALYZE');
      await client.query(`DROP SCHEMA IF EXISTS smq_profile_extra CASCADE; CREATE SCHEMA smq_profile_extra;
        CREATE TABLE smq_profile_extra.notes (note_id INTEGER PRIMARY KEY, always_null VARCHAR, blank_text VARCHAR, created_txt VARCHAR, contact_email VARCHAR);
        INSERT INTO smq_profile_extra.notes
          SELECT i, NULL, '  ', to_char(DATE '2024-01-01' + i, 'YYYY-MM-DD'), 'person' || i || '@example.invalid'
          FROM generate_series(1, 40) AS i;`);
    } finally {
      await client.end();
    }

    const key = getEncryptionKey();
    const connection = {
      id: 'conn-it', dbType: 'postgresql', host: pg.host, port: pg.port, databaseName: database,
      username: pg.user, encryptedCredential: encrypt(pg.password, key), useSsl: false, options: null,
    };
    const prisma = { dataConnection: { findUnique: async () => connection } };
    discovery = new DiscoveryService(prisma as any);

    for (const table of [...TABLE_ORDER.map((t) => `${FIXTURE_SCHEMA}.${t}`), 'smq_profile_extra.notes']) {
      const p = await profileTable(discovery, {
        connectionId: 'conn-it', databaseName: database!, tableFQN: table, foreignKeys: [], rowCountEstimate: null, settings,
      });
      profiles.set(table, p);
    }
    if (process.env.SMQ_PROFILE_IT_OUT) {
      fs.writeFileSync(process.env.SMQ_PROFILE_IT_OUT, JSON.stringify([...profiles.values()].map(summarizeTableProfile), null, 2));
    }
  });

  const columnOf = (table: string, name: string) => profiles.get(table)!.columns.find((c) => c.name === name)!;

  it('profiles every fixture table with no inconclusive column', () => {
    for (const name of TABLE_ORDER) {
      const p = profiles.get(`${FIXTURE_SCHEMA}.${name}`)!;
      expect(p.status).toBe('profiled');
      expect(p.sampledRows).toBeGreaterThan(0);
      expect(p.columns.every((c) => c.status === 'profiled')).toBe(true);
    }
  });

  it('flags keys and unique codes as unique, and repeated values as not unique', () => {
    expect(columnOf(`${FIXTURE_SCHEMA}.customers`, 'customer_id').isUnique).toBe(true);
    expect(columnOf(`${FIXTURE_SCHEMA}.promotions`, 'promo_code').isUnique).toBe(true);
    expect(columnOf(`${FIXTURE_SCHEMA}.orders`, 'status').isUnique).toBe(false);
    expect(columnOf(`${FIXTURE_SCHEMA}.orders`, 'customer_id').isUnique).toBe(false);
    // promo_code has a declared UNIQUE constraint; email is unique over 120 rows
    expect(profiles.get(`${FIXTURE_SCHEMA}.promotions`)!.declaredUniqueKeys).toEqual([['promo_code']]);
    expect(profiles.get(`${FIXTURE_SCHEMA}.customers`)!.uniqueKeyCandidates).toEqual(['email']);
    // Small tables (stores has 8 rows) give no sample-based unique key
    expect(profiles.get(`${FIXTURE_SCHEMA}.stores`)!.uniqueKeyCandidates).toEqual([]);
  });

  it('reports empty shares and all-empty columns', () => {
    const shipDate = columnOf(`${FIXTURE_SCHEMA}.orders`, 'ship_date');
    expect(shipDate.allEmpty).toBe(false);
    expect(shipDate.emptyShare).toBeGreaterThanOrEqual(0);
    expect(columnOf(`${FIXTURE_SCHEMA}.orders`, 'order_date').emptyShare).toBe(0);
    expect(columnOf('smq_profile_extra.notes', 'always_null')).toMatchObject({ allEmpty: true, emptyShare: 1, isUnique: false });
    expect(columnOf('smq_profile_extra.notes', 'blank_text')).toMatchObject({ allEmpty: true, emptyShare: 1 });
  });

  it('reads the table comment, min and max, and text date formats', () => {
    expect(profiles.get(`${FIXTURE_SCHEMA}.orders`)!.comment).toBe('One row per customer order');
    const orderDate = columnOf(`${FIXTURE_SCHEMA}.orders`, 'order_date');
    expect(orderDate.min).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(orderDate.max! >= orderDate.min!).toBe(true);
    expect(columnOf('smq_profile_extra.notes', 'created_txt').dateFormat).toBe('YYYY-MM-DD');
  });

  it('gives low-cardinality text sample values and deny-pattern columns none', () => {
    const status = columnOf(`${FIXTURE_SCHEMA}.orders`, 'status');
    expect(status.sampleValues.length).toBeGreaterThan(0);
    expect(status.sampleValues.length).toBeLessThanOrEqual(5);
    expect(status.sampleValues.every((v) => v.length <= 25)).toBe(true);
    expect(columnOf(`${FIXTURE_SCHEMA}.customers`, 'email')).toMatchObject({ sampleValues: [], sampleValuesReason: 'deny_pattern' });
    expect(columnOf(`${FIXTURE_SCHEMA}.customers`, 'customer_name')).toMatchObject({ sampleValues: [], sampleValuesReason: 'deny_pattern' });
    expect(columnOf('smq_profile_extra.notes', 'contact_email').sampleValues).toEqual([]);
  });

  it('leaves a column inconclusive when its query cannot run, and the table continues', async () => {
    const failing = Object.create(discovery) as DiscoveryService;
    failing.profileColumnStats = async (c, d, s, t, cols, n) => {
      if (cols.some((x) => x.name === 'status')) throw new Error('simulated failure');
      return discovery.profileColumnStats(c, d, s, t, cols, n);
    };
    const p = await profileTable(failing, {
      connectionId: 'conn-it', databaseName: database!, tableFQN: `${FIXTURE_SCHEMA}.orders`, foreignKeys: [], rowCountEstimate: null, settings,
    });
    expect(p.status).toBe('partial');
    expect(p.columns.find((c) => c.name === 'status')).toMatchObject({ status: 'inconclusive', reasonCode: 'query_failed' });
    expect(p.columns.filter((c) => c.status === 'profiled')).toHaveLength(p.columns.length - 1);
  });
});
