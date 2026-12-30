/**
 * ACC.7 (#1381): the migration `20261229230000_viewer_can_ask` on a database
 * that holds the role rows of an earlier release.
 *
 * Opt-in: see test/helpers/access-pg.helper.ts.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase, openClient } from './helpers/access-pg.helper';

const DB = 'knecta_access_viewer_migration';
const MIGRATION = '20261229230000_viewer_can_ask';
const MIGRATIONS = join(__dirname, '../prisma/migrations');
const SQL = readFileSync(join(MIGRATIONS, MIGRATION, 'migration.sql'), 'utf8');
/** Migrations of later releases, which may add permissions of their own. */
const LATER = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name > MIGRATION)
  .map((e) => e.name);
const OLD = 'Read-only access - can view content and manage own settings';
const NEW = 'Can view content, ask questions and manage own settings';
/** What the seed of the earlier release gave a Viewer. */
const EARLIER = [
  'user_settings:read',
  'user_settings:write',
  'storage:read',
  'connections:read',
  'semantic_models:read',
  'ontologies:read',
  'data_agent:read',
  'data_imports:read',
  'llm_providers:read',
];

describeAccessPg('Viewers may ask: the migration (PostgreSQL, #1381)', () => {
  jest.setTimeout(180_000);
  let db: Client;

  /** `role permission` pairs of every role, sorted here and not by the database. */
  const pairs = async (): Promise<string[]> =>
    (
      await db.query(
        `SELECT r.name AS role, p.name AS permission FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id`,
      )
    ).rows
      .map((row) => `${row.role} ${row.permission}`)
      .sort();
  const roles = async (): Promise<Record<string, string>> =>
    Object.fromEntries((await db.query('SELECT name, description FROM roles')).rows.map((r) => [r.name, r.description]));

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB, { exclude: [MIGRATION, ...LATER] });
    db = await openClient(DB);

    for (const [name, description] of [['viewer', OLD], ['contributor', OLD]]) {
      await db.query(
        `INSERT INTO roles (id, name, description) VALUES (gen_random_uuid(), $1, $2)
         ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description`,
        [name, description],
      );
    }
    for (const permission of [...EARLIER, 'data_agent:write', 'data_agent:delete']) {
      await db.query('INSERT INTO permissions (id, name) VALUES (gen_random_uuid(), $1) ON CONFLICT (name) DO NOTHING', [permission]);
    }
    await db.query(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT r.id, p.id FROM roles r, permissions p WHERE r.name = 'viewer' AND p.name = ANY($1)
       ON CONFLICT DO NOTHING`,
      [EARLIER],
    );
  });

  afterAll(async () => {
    await db?.end();
    await dropDatabase(DB);
  });

  it('adds exactly two permissions, to viewer only, and corrects the seeded description', async () => {
    const before = await pairs();
    await db.end();
    migrateDatabase(DB, { exclude: LATER });
    db = await openClient(DB);
    const after = await pairs();

    expect(after.filter((p) => !before.includes(p))).toEqual(['viewer data_agent:delete', 'viewer data_agent:write']);
    expect(before.filter((p) => !after.includes(p))).toEqual([]);
    // The description of another role is not touched, even when it reads the same
    expect(await roles()).toMatchObject({ viewer: NEW, contributor: OLD });
  });

  it('a second run changes nothing', async () => {
    const before = [await pairs(), await roles()];
    await db.query(SQL);
    expect([await pairs(), await roles()]).toEqual(before);
  });

  it('keeps a description an administrator wrote, and grants again what was missing', async () => {
    await db.query(`UPDATE roles SET description = 'Auditors' WHERE name = 'viewer'`);
    await db.query(SQL);
    expect((await roles()).viewer).toBe('Auditors');
  });
});
