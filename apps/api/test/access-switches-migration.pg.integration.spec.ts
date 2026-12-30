/**
 * ACC.8 (#1382): the migration `20261230000000_access_switches` on a new
 * database and on one that holds users, settings and roles.
 *
 * Opt-in: see test/helpers/access-pg.helper.ts.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase, openClient } from './helpers/access-pg.helper';
import { seedDatabase } from './helpers/auth-pg.helper';

const DB = 'knecta_access_switches_migration';
const MIGRATION = '20261230000000_access_switches';
const MIGRATIONS = join(__dirname, '../prisma/migrations');
const SQL = readFileSync(join(MIGRATIONS, MIGRATION, 'migration.sql'), 'utf8');
/** Migrations of later releases, which may change settings of their own. */
const LATER = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name > MIGRATION)
  .map((entry) => entry.name);
const STORED = { ui: { allowUserThemeOverride: false }, features: { webSearchEnabled: true }, aiUsage: { retentionDays: 90 }, desconocido: [1, null] };

describeAccessPg('Access switches: the migration (PostgreSQL, #1382)', () => {
  jest.setTimeout(240_000);
  let db: Client;

  const settings = async () => (await db.query(`SELECT value, version, updated_at, updated_by_user_id FROM system_settings WHERE key = 'global'`)).rows;
  const store = (value: object) => db.query(`UPDATE system_settings SET value = $1 WHERE key = 'global'`, [JSON.stringify(value)]);
  const sharers = async () =>
    (
      await db.query(
        `SELECT r.name FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE p.name = 'data_agent:share'`,
      )
    ).rows.map((row) => row.name).sort();
  const addUser = () => db.query(`INSERT INTO users (id, email, updated_at) VALUES (gen_random_uuid(), 'mariana.quiroga@example.com', now())`);

  afterEach(async () => {
    await db?.end();
    await dropDatabase(DB);
  });

  it('a new installation: migrated, then seeded, both switches stay off', async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    db = await openClient(DB);
    expect(await settings()).toEqual([]);

    seedDatabase(DB);
    const [row] = await settings();
    expect(row.value).not.toHaveProperty('access');
    expect(await sharers()).toEqual(['admin', 'contributor']);
    // The seed adds no user of its own, so running the statement again changes nothing either
    await db.query(SQL);
    expect(await settings()).toEqual([row]);
  });

  it('an existing deployment keeps its links, and nothing else of its settings changes', async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB, { exclude: [MIGRATION, ...LATER] });
    db = await openClient(DB);
    for (const role of ['admin', 'contributor', 'viewer']) {
      await db.query('INSERT INTO roles (id, name) VALUES (gen_random_uuid(), $1) ON CONFLICT (name) DO NOTHING', [role]);
    }
    await addUser();
    await db.query(`INSERT INTO system_settings (id, key, value, version, updated_at) VALUES (gen_random_uuid(), 'global', $1, 7, '2026-01-02T03:04:05Z')`, [JSON.stringify(STORED)]);
    const [before] = await settings();
    await db.end();

    migrateDatabase(DB, { exclude: LATER });
    db = await openClient(DB);
    expect(await settings()).toEqual([{ ...before, value: { ...STORED, access: { publicChatLinks: { enabled: true } } } }]);
    expect(await sharers()).toEqual(['admin', 'contributor']);

    // A choice an administrator stored is kept, by the statement and by the seed
    migrateDatabase(DB);
    const chosen = { ...STORED, access: { publicChatLinks: { enabled: false }, contributorsCreateConnections: true } };
    await store(chosen);
    await db.query(SQL);
    seedDatabase(DB);
    expect((await settings())[0].value).toEqual(chosen);

    // The other switch alone is kept beside it
    await store({ ...STORED, access: { contributorsCreateConnections: true } });
    await db.query(SQL);
    expect((await settings())[0].value.access).toEqual({ contributorsCreateConnections: true, publicChatLinks: { enabled: true } });

    // Users without a settings row: the row the API would make, with the links on
    await db.query('DELETE FROM system_settings');
    await db.query(SQL);
    expect((await settings()).map(({ value }) => value)).toEqual([
      { ui: { allowUserThemeOverride: true }, features: {}, access: { publicChatLinks: { enabled: true } } },
    ]);
  });
});
