/**
 * #740 against a real PostgreSQL: the driver, and the discovery service over
 * it, read the table they are asked for, whatever its name. Every odd name has
 * decoys beside it: the names it becomes when characters are stripped, the case
 * is folded or it is split at its dot.
 * Each table holds other rows, so a read of the wrong one shows in the values.
 *
 * Opt-in: runs only when DRIVER_NAMES_IT_DATABASE names a throwaway database
 * on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. The test creates and drops its own schemas (it740*, and
 * for #904 it904*) and one role named after the database (knecta_it904_*).
 *   DRIVER_NAMES_IT_DATABASE=it740 npx jest --config ./test/jest.config.js driver-names.pg
 */
import { randomBytes, randomUUID } from 'crypto';
import { Client } from 'pg';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { PostgreSQLDriver } from '../src/connections/drivers/postgresql.driver';
import { DiscoveryService } from '../src/discovery/discovery.service';

const database = process.env.DRIVER_NAMES_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};
const params = { host: pg.host, port: pg.port, username: pg.user, password: pg.password, databaseName: database, useSsl: false };

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const LONGEST = 'l'.repeat(63);

const SCHEMAS = ['it740', 'it740-odd "Schema".x', 'it740oddSchemax', 'it740_'];
/** What the odd names become when a driver rewrites them. */
const DECOYS = ['secret', 'SECRET', 'ret', 'sec', 'sec_ret', 'schémaret', 'schmaret', LONGEST];
const ODD = [
  ['a hyphen', 'sec-ret'],
  ['a space', 'sec ret'],
  ['a dot', 'sec.ret'],
  ['a quote', 'sec"ret'],
  ['mixed case', 'SecRet'],
  ['an accent', 'schéma-ret'],
  ['a quote, a semicolon and a comment', 'sec"; DROP TABLE it740.secret; --'],
  ['63 bytes, the longest PostgreSQL keeps', LONGEST],
];
const TABLES = [...new Set([...DECOYS, ...ODD.map(([, name]) => name)])];

/** The values of one column of one table: found in no other column of any schema. */
const valueOf = (schema: string, table: string, column: string, row: number) =>
  `${SCHEMAS.indexOf(schema)}/${TABLES.indexOf(table)}/${column}/${row}`;

const COLUMN = 'the "Na-me".x';
const COLUMN_DECOYS = ['theNamex', 'thenamex', 'x', 'name'];

describeIfDb('PostgreSQLDriver reads the table it is asked for (#740)', () => {
  const driver = new PostgreSQLDriver();
  let client: Client;
  /** The real service over the real driver: the reads of the value index and of the proofs. */
  let discovery: DiscoveryService;

  const dropAll = async () => {
    for (const s of SCHEMAS) await client.query(`DROP SCHEMA IF EXISTS ${q(s)} CASCADE`);
  };

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
    const connection = { id: 'c1', dbType: 'postgresql', ...params, encryptedCredential: encrypt(pg.password, getEncryptionKey()), options: null };
    discovery = new DiscoveryService({ dataConnection: { findUnique: async () => connection } } as never);
    client = new Client({ ...pg, database });
    await client.connect();
    await dropAll();
    const columns = [COLUMN, ...COLUMN_DECOYS];
    for (const schema of SCHEMAS) {
      await client.query(`CREATE SCHEMA ${q(schema)}`);
      for (const table of TABLES) {
        const at = `${q(schema)}.${q(table)}`;
        await client.query(`CREATE TABLE ${at} (${columns.map((c) => `${q(c)} text`).join(', ')})`);
        for (const row of [1, 2]) {
          await client.query(
            `INSERT INTO ${at} VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
            columns.map((c) => valueOf(schema, table, c, row)),
          );
        }
      }
      // A parent of each table: the values of the odd column, and one more
      for (const table of TABLES) {
        const at = `${q(schema)}.${q(`p-${TABLES.indexOf(table)}`)}`;
        await client.query(`CREATE TABLE ${at} ("k-ey" text, key text)`);
        await client.query(`INSERT INTO ${at} SELECT ${q(COLUMN)}, 'decoy' FROM ${q(schema)}.${q(table)}`);
        await client.query(`INSERT INTO ${at} VALUES ('more', 'decoy')`);
      }
    }
  });

  afterAll(async () => {
    await dropAll();
    await client.end();
  });

  describe.each([SCHEMAS[0], SCHEMAS[1]])('in the schema %s', (schema) => {
    describe.each(ODD)('a table whose name has %s', (_title, table) => {
      const expected = [valueOf(schema, table, COLUMN, 1), valueOf(schema, table, COLUMN, 2)];

      it('gives its own sample rows', async () => {
        const sample = await driver.getSampleData(params, database!, schema, table);
        const at = sample.columns.indexOf(COLUMN);
        expect(sample.rows.map((r) => r[at]).sort()).toEqual(expected);
      });

      it('gives its own column statistics', async () => {
        const stats = await driver.getColumnStats(params, database!, schema, table, COLUMN);
        expect([...stats.sampleValues].sort()).toEqual(expected);
        expect(stats).toMatchObject({ distinctCount: 2, nullCount: 0, totalCount: 2, min: expected[0], max: expected[1] });
      });

      it('gives its own distinct values, as the value index reads them, whole and sampled', async () => {
        const at = ['c1', database!, schema, table, COLUMN] as const;
        expect((await discovery.getDistinctColumnValues(...at, undefined, 10, null)).sort()).toEqual(expected);
        expect((await discovery.getDistinctColumnValues(...at)).sort()).toEqual(expected);
        expect((await discovery.getDistinctColumnValues(...at, COLUMN_DECOYS[0], 10)).sort()).toEqual(expected);
      });

      it('gives its own value overlap, as the child and as the parent', async () => {
        const parent = `p-${TABLES.indexOf(table)}`;
        expect(
          await driver.getColumnValueOverlap(params, database!, schema, table, COLUMN, schema, parent, 'k-ey'),
        ).toMatchObject({ childDistinctCount: 2, parentDistinctCount: 3, overlapCount: 2, overlapRatio: 1 });
        expect(
          await driver.getColumnValueOverlap(params, database!, schema, parent, 'k-ey', schema, table, COLUMN),
        ).toMatchObject({ childDistinctCount: 3, parentDistinctCount: 2, overlapCount: 2 });
      });
    });
  });

  it('still has every decoy: no name ran as SQL', async () => {
    const { rows } = await client.query(`SELECT count(*)::int AS n FROM it740.secret`);
    expect(rows).toEqual([{ n: 2 }]);
  });

  it('refuses a name PostgreSQL would cut to the name of another table', async () => {
    const tooLong = `${LONGEST}-2`;
    // What the server does with it: no error, the rows of the 63-byte name
    expect((await client.query(`SELECT * FROM it740.${q(tooLong)}`)).rowCount).toBe(2);

    const refused = new RegExp(`Cannot read table "it740"."${tooLong}": .* longer than the 63 bytes`);
    await expect(driver.getSampleData(params, database!, 'it740', tooLong)).rejects.toThrow(refused);
    await expect(driver.getColumnStats(params, database!, 'it740', tooLong, 'x')).rejects.toThrow(refused);
    await expect(driver.getColumnValueOverlap(params, database!, 'it740', tooLong, 'x', 'it740', 'sec', 'x')).rejects.toThrow(refused);
    await expect(driver.getColumnValueOverlap(params, database!, 'it740', 'sec', 'x', 'it740', tooLong, 'x')).rejects.toThrow(refused);
    await expect(discovery.getDistinctColumnValues('c1', database!, 'it740', tooLong, 'x', undefined, 10, null)).rejects.toThrow(refused);
    await expect(discovery.runRelationshipProof('c1', database!, { kind: 'uniqueness', schema: 'it740', table: tooLong, columns: ['x'] })).rejects.toThrow(refused);
  });

  it('gives an error, not another table, for a name that is not there', async () => {
    await expect(driver.getSampleData(params, database!, 'it740', 'se-cret')).rejects.toThrow(/does not exist/);
  });
});

/**
 * #904: the columns of many tables at once are, per table, the names and types
 * `listColumns` gives, whatever the table's name and whatever the login may see.
 */
describeIfDb('PostgreSQLDriver.listColumnsOfTables against listColumns (#904)', () => {
  const driver = new PostgreSQLDriver();
  const S = 'it904 "Bulk".x';
  const OTHER = 'it904other';
  /** Beside the names of the suite above: those an array literal would have to escape. */
  const NAMES = [
    ...ODD.map(([, name]) => name),
    ...['sec,ret', '{secret}', 'sec\\ret', 'NULL', 'null', "sec'ret", 'Twin', 'twin', 'plain', 'sec'],
  ];
  const TOO_LONG = `${LONGEST}-2`;
  const ROLE = `knecta_it904_${(database ?? '').replace(/\W/g, '_')}`.slice(0, 63);
  const PASSWORD = randomUUID();
  let client: Client;

  const dropAll = async () => {
    for (const s of [S, OTHER]) await client.query(`DROP SCHEMA IF EXISTS ${q(s)} CASCADE`);
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [ROLE]);
    if (rowCount) {
      await client.query(`DROP OWNED BY ${q(ROLE)}`);
      await client.query(`DROP ROLE ${q(ROLE)}`);
    }
  };

  /** Per table of the bulk answer, its columns in the order given. */
  const bulk = async (as: typeof params, schema: string, tables: readonly string[]) => {
    const out: Record<string, [string, string][]> = {};
    for (const c of await driver.listColumnsOfTables(as, database!, schema, tables)) (out[c.table] ??= []).push([c.name, c.dataType]);
    return new Map(Object.entries(out));
  };
  /** The same from `listColumns`, a table with no column left out. */
  const single = async (as: typeof params, schema: string, tables: readonly string[]) => {
    const out = new Map<string, [string, string][]>();
    for (const table of tables) {
      const columns = await driver.listColumns(as, database!, schema, table);
      if (columns.length) out.set(table, columns.map((c) => [c.name, c.dataType]));
    }
    return out;
  };

  beforeAll(async () => {
    client = new Client({ ...pg, database });
    await client.connect();
    await dropAll();
    await client.query(`CREATE SCHEMA ${q(S)}`);
    await client.query(`CREATE SCHEMA ${q(OTHER)}`);
    for (const [i, name] of NAMES.entries()) {
      const at = `${q(S)}.${q(name)}`;
      await client.query(
        `CREATE TABLE ${at} (id int PRIMARY KEY, ${q(`own-${i}`)} numeric(10,2), dropped text, "Na me" timestamptz, tags text[])`,
      );
      await client.query(`ALTER TABLE ${at} DROP COLUMN dropped`);
    }
    // A table of the same name in another schema: none of its columns may appear
    await client.query(`CREATE TABLE ${q(OTHER)}.plain (elsewhere text)`);
    await client.query(`CREATE VIEW ${q(S)}.a_view AS SELECT id, id::text AS label FROM ${q(S)}.plain`);
    await client.query(`CREATE MATERIALIZED VIEW ${q(S)}.a_matview AS SELECT id FROM ${q(S)}.plain`);
    await client.query(`CREATE TABLE ${q(S)}.no_columns ()`);

    await client.query(`CREATE ROLE ${q(ROLE)} LOGIN PASSWORD '${PASSWORD}'`);
    await client.query(`GRANT USAGE ON SCHEMA ${q(S)} TO ${q(ROLE)}`);
    await client.query(`GRANT SELECT ON ${q(S)}.plain, ${q(S)}."Twin" TO ${q(ROLE)}`);
    await client.query(`GRANT SELECT ("Na me", id) ON ${q(S)}.sec TO ${q(ROLE)}`);
  });

  afterAll(async () => {
    if (!client) return;
    await dropAll();
    await client.end();
  });

  const ASKED = [...NAMES, 'a_view', 'a_matview', 'no_columns', 'not_there', 'PLAIN'];

  it('gives each table its own names and types, in the same order', async () => {
    const answer = await bulk(params, S, ASKED);
    expect(answer).toEqual(await single(params, S, ASKED));
    expect([...answer.keys()].sort()).toEqual([...NAMES, 'a_view'].sort());
    expect(answer.get('plain')!.map(([name]) => name)).toEqual(['id', `own-${NAMES.indexOf('plain')}`, 'Na me', 'tags']);
  });

  it('gives only the table asked for, of two that differ in letter case', async () => {
    expect([...(await bulk(params, S, ['Twin'])).keys()]).toEqual(['Twin']);
    expect([...(await bulk(params, S, ['twin'])).keys()]).toEqual(['twin']);
  });

  it('shows a restricted role what `listColumns` shows it: granted tables and columns only', async () => {
    const reader = { ...params, username: ROLE, password: PASSWORD };
    const answer = await bulk(reader, S, ASKED);
    expect(answer).toEqual(await single(reader, S, ASKED));
    expect([...answer.keys()].sort()).toEqual(['Twin', 'plain', 'sec']);
    expect(answer.get('sec')!.map(([name]) => name)).toEqual(['id', 'Na me']);
  });

  it('never answers for a longer name under that name when PostgreSQL would cut it', async () => {
    // `name` cuts at 63 bytes: rows may come back under the cut name, never under the one asked
    const answer = await bulk(params, S, [TOO_LONG]);
    expect(answer.has(TOO_LONG)).toBe(false);
  });

  it('gives nothing for a schema that is not there', async () => {
    await expect(driver.listColumnsOfTables(params, database!, 'it904-none', ['plain'])).resolves.toEqual([]);
  });
});
