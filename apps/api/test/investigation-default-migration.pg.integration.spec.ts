/**
 * #970: the data migration `20261225190000_default_research_investigation_tools`.
 * It moves a stored `dataAgent.research.investigation.mode` of `"pipeline"` in
 * the `global` system settings to `"tools"`, and changes nothing else. The
 * first test applies it with `prisma migrate deploy` to a database on the schema
 * before it; the others run its SQL again, one stored value at a time.
 *
 * Opt-in: runs with MIGRATION_IT=1, or with SEMANTIC_AUTHORING_IT=1. The
 * connection comes from the AUTH_E2E_PG_* variables; the user needs CREATEDB:
 * the spec creates, migrates and drops a database of its own.
 *
 *   MIGRATION_IT=1 npx jest --config ./test/jest.config.js investigation-default-migration -w 1
 */
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient } from './helpers/auth-pg.helper';

const describeIfDb = process.env.MIGRATION_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

const DB = 'knecta_970_investigation_default';
const MIGRATION = '20261225190000_default_research_investigation_tools';
const MIGRATIONS = join(__dirname, '../prisma/migrations');

const migrationsFrom = (keep: (name: string) => boolean) =>
  readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && keep(e.name))
    .map((e) => e.name);

const settingsWith = (research: unknown) => ({
  ui: { allowUserThemeOverride: true },
  features: {},
  // A key of the same name elsewhere is not the setting
  mcp: { investigation: { mode: 'pipeline' } },
  dataAgent: { fastPath: { enabled: false }, research },
});

const PIPELINE = settingsWith({
  maxQueries: 7,
  budgetUsd: 3.5,
  investigation: { mode: 'pipeline', maxToolCallsPerSubQuestion: 12, maxProbesPerSubQuestion: 0, probeRowCap: 50 },
});

describeIfDb('Migration to the investigation mode `tools` (PostgreSQL, #970)', () => {
  jest.setTimeout(180_000);
  let db: Client;

  const row = async (key = 'global') =>
    (await db.query('SELECT to_jsonb(t) AS row, xmin::text AS written FROM system_settings t WHERE key = $1', [key])).rows[0];
  const store = async (value: unknown, key = 'global') => {
    await db.query('DELETE FROM system_settings WHERE key = $1', [key]);
    await db.query(
      `INSERT INTO system_settings (id, key, value, version, updated_at) VALUES ($1, $2, $3, 4, '2026-01-02T03:04:05Z')`,
      [randomUUID(), key, JSON.stringify(value)],
    );
  };
  const migrate = async () => (await db.query(readFileSync(join(MIGRATIONS, MIGRATION, 'migration.sql'), 'utf8'))).rowCount;

  let before: Record<string, any>;

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB, { exclude: migrationsFrom((name) => name >= MIGRATION) });
    db = await openClient(DB);
    await db.query('DELETE FROM system_settings');
    await store(PIPELINE);
    before = (await row()).row;
    migrateDatabase(DB, { exclude: migrationsFrom((name) => name > MIGRATION) });
  });

  afterAll(async () => {
    await db?.end();
    await dropDatabase(DB);
  });

  afterEach(async () => {
    await db.query('DELETE FROM system_settings');
  });

  it('moves a stored pipeline to tools and changes nothing else in the JSON or the row', async () => {
    const applied = await db.query('SELECT 1 FROM _prisma_migrations WHERE migration_name = $1 AND finished_at IS NOT NULL', [MIGRATION]);
    expect(applied.rowCount).toBe(1);

    const expected = structuredClone(before);
    expected.value.dataAgent.research.investigation.mode = 'tools';
    expect((await row()).row).toEqual(expected);
  });

  it('does nothing on an empty table', async () => {
    expect((await db.query('SELECT 1 FROM system_settings')).rowCount).toBe(0);
    expect(await migrate()).toBe(0);
    expect((await db.query('SELECT 1 FROM system_settings')).rowCount).toBe(0);
  });

  it.each([
    ['a stored tools', settingsWith({ investigation: { mode: 'tools', probeRowCap: 50 } })],
    ['a mode the schema does not know', settingsWith({ investigation: { mode: 'auto' } })],
    ['no mode', settingsWith({ investigation: { probeRowCap: 50 } })],
    ['no research.investigation', settingsWith({ maxQueries: 7 })],
    ['a null research.investigation', settingsWith({ investigation: null })],
    ['no dataAgent.research', { dataAgent: { fastPath: { enabled: true } } }],
    ['no dataAgent', { ui: { allowUserThemeOverride: true } }],
  ])('leaves %s as it is, without writing the row', async (_name, value) => {
    await store(value);
    const stored = await row();
    expect(await migrate()).toBe(0);
    expect(await row()).toEqual(stored);
  });

  it('leaves a row with another key as it is, beside the global one it changes', async () => {
    await store(PIPELINE);
    await store(PIPELINE, 'other');
    const other = await row('other');

    expect(await migrate()).toBe(1);

    expect(await row('other')).toEqual(other);
    expect((await row()).row.value.dataAgent.research.investigation.mode).toBe('tools');
  });

  it('is a no-op the second time', async () => {
    await store(PIPELINE);
    expect(await migrate()).toBe(1);
    const once = await row();

    expect(await migrate()).toBe(0);

    expect(await row()).toEqual(once);
  });
});
