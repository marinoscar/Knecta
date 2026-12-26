/**
 * #991 against a real PostgreSQL: the migrations of the usage ledger (#989), the
 * daily token cap and the permission `ai_usage:read` on a database that has users
 * and chats already, no cap on a fresh database, the CHECKs of the cap and of the
 * ledger, and what a budget counts.
 *
 * Opt-in: runs with MIGRATION_IT=1, or with SEMANTIC_AUTHORING_IT=1. The
 * connection comes from the AUTH_E2E_PG_* variables; the user needs CREATEDB:
 * the spec creates, migrates and drops a database of its own.
 *
 *   MIGRATION_IT=1 npx jest --config ./test/jest.config.js ai-usage-budget.pg -w 1
 */
import { randomUUID } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import type { Client } from 'pg';
import { TokenBudgetService } from '../src/ai-usage/token-budget.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings, seedDatabase } from './helpers/auth-pg.helper';

const describeIfDb = process.env.MIGRATION_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

const DB = 'knecta_991_token_budget';
const LEDGER_MIGRATION = '20261226000000_add_ai_usage_events';
const PERMISSION_MIGRATION = '20261226010100_seed_ai_usage_permission';
const MIGRATIONS = join(__dirname, '../prisma/migrations');

describeIfDb('Daily token caps on PostgreSQL (#991)', () => {
  jest.setTimeout(180_000);
  let db: Client;
  let prisma: PrismaClient;
  let settings: SystemSettingsService;
  let budgets: TokenBudgetService;
  const user = randomUUID();
  const other = randomUUID();

  const addUser = (id: string) =>
    db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [id, `${id}@example.com`]);
  /** A chat of the person, with the semantic model and ontology it needs. */
  const addChat = async (ownerId: string) => {
    const [model, ontology] = [randomUUID(), randomUUID()];
    await db.query(`INSERT INTO semantic_models (id, name, updated_at) VALUES ($1, 'Sales', now())`, [model]);
    await db.query(`INSERT INTO ontologies (id, name, semantic_model_id, updated_at) VALUES ($1, 'Sales', $2, now())`, [ontology, model]);
    await db.query(`INSERT INTO data_chats (id, name, ontology_id, owner_id, updated_at) VALUES ($1, 'Sales', $2, $3, now())`, [randomUUID(), ontology, ownerId]);
  };
  const rolesWithPermission = async () =>
    (await db.query(
      `SELECT r.name FROM roles r JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id WHERE p.name = 'ai_usage:read'`,
    )).rows.map((r) => r.name);
  const use = (userId: string, usageDate: string, totalTokens: number, countsTowardCap = true) =>
    prisma.aiUsageEvent.create({
      data: {
        occurredAt: new Date(`${usageDate}T12:00:00Z`), usageDate: new Date(usageDate), userId, countsTowardCap, inputTokens: totalTokens, totalTokens,
        feature: 'data_agent', kind: 'chat', provider: 'openai', model: 'test',
      },
    });

  const at = (now: string) => jest.useFakeTimers({ now: new Date(now), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'] });

  beforeAll(async () => {
    await createFreshDatabase(DB);
    // The release before: with its roles and a user
    const later = readdirSync(MIGRATIONS).filter((name) => /^\d/.test(name) && name >= LEDGER_MIGRATION);
    migrateDatabase(DB, { exclude: later });
    seedDatabase(DB);
    db = await openClient(DB);
    await db.query(`DELETE FROM permissions WHERE name = 'ai_usage:read'`);
    await addUser(user);
    await addChat(user);
    expect((await db.query(`SELECT to_regclass('ai_usage_events') AS ledger`)).rows).toEqual([{ ledger: null }]);
    migrateDatabase(DB);
    await addUser(other);

    const { host, port, user: login, password } = pgSettings;
    prisma = new PrismaClient({ datasources: { db: { url: `postgresql://${login}:${password}@${host}:${port}/${DB}` } } });
    settings = new SystemSettingsService(prisma as unknown as PrismaService);
    budgets = new TokenBudgetService(prisma as unknown as PrismaService, settings);
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    await db?.end();
    await dropDatabase(DB);
  });
  afterEach(() => jest.useRealTimers());

  it('adds an empty ledger to a database that has users and chats, and keeps them', async () => {
    const count = async (table: string) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
    expect([await count('users'), await count('data_chats'), await count('ai_usage_events')]).toEqual([2, 1, 0]);
  });

  it('refuses a ledger row whose total is not the sum of the five types, or with a negative number', async () => {
    // input, cached input, output, reasoning, embedding, total
    const insert = (tokens: number[]) =>
      db.query(
        `INSERT INTO ai_usage_events (id, usage_date, feature, kind, provider, model, counts_toward_cap,
           input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, embedding_tokens, total_tokens)
         VALUES (gen_random_uuid(), '2026-01-01', 'data_agent', 'chat', 'openai', 'test', false, $1, $2, $3, $4, $5, $6)`,
        tokens,
      );
    for (const total of [14, 16]) await expect(insert([1, 2, 3, 4, 5, total])).rejects.toThrow('ai_usage_events_total_is_sum');
    for (let type = 0; type < 5; type++) {
      const tokens = [10, 10, 10, 10, 10, 39];
      tokens[type] = -1;
      await expect(insert(tokens)).rejects.toThrow('ai_usage_events_tokens_not_negative');
    }
    await expect(insert([0, 0, 0, 0, 0, -1])).rejects.toThrow(/ai_usage_events_(tokens_not_negative|total_is_sum)/);
    await insert([1, 2, 3, 4, 5, 15]);
    await db.query('DELETE FROM ai_usage_events');
  });

  it('gives nobody a cap: no user, before or after the migration, and no default', async () => {
    expect((await db.query('SELECT daily_token_cap FROM users')).rows).toEqual([{ daily_token_cap: null }, { daily_token_cap: null }]);
    expect((await settings.getSettings()).aiUsage.defaultDailyTokenCap).toBeNull();
    for (const id of [user, other]) {
      expect(await budgets.getBudget(id)).toMatchObject({ limit: null, source: 'none', state: 'none' });
      await expect(budgets.assertWithinBudget(id)).resolves.toBeUndefined();
    }
  });

  it('gives ai_usage:read to the Admin role only, by the migration and by the seed', async () => {
    expect(await rolesWithPermission()).toEqual(['admin']);
    await db.query(readFileSync(join(MIGRATIONS, PERMISSION_MIGRATION, 'migration.sql'), 'utf8'));
    expect(await rolesWithPermission()).toEqual(['admin']);
    await db.query(`DELETE FROM permissions WHERE name = 'ai_usage:read'`);
    seedDatabase(DB);
    expect(await rolesWithPermission()).toEqual(['admin']);
  });

  it('keeps the cap in its range', async () => {
    const set = (cap: number | null) => db.query('UPDATE users SET daily_token_cap = $1 WHERE id = $2', [cap, other]);
    for (const cap of [0, 999, 2_000_000_001]) await expect(set(cap)).rejects.toThrow('users_daily_token_cap_range');
    for (const cap of [1000, 2_000_000_000, null]) await set(cap);
  });

  it('counts the tokens of the person and the UTC day, without those that do not count', async () => {
    at('2026-12-25T23:59:59Z');
    await prisma.user.update({ where: { id: user }, data: { dailyTokenCap: 10_000 } });
    await use(user, '2026-12-24', 50_000);
    await use(user, '2026-12-25', 4_000);
    await use(user, '2026-12-25', 3_999);
    await use(user, '2026-12-25', 70_000, false);
    await use(other, '2026-12-25', 60_000);
    expect(await budgets.getBudget(user)).toMatchObject({ limit: 10_000, source: 'user', used: 7_999, remaining: 2_001, state: 'ok' });
    await use(user, '2026-12-25', 1);
    expect(await budgets.getBudget(user)).toMatchObject({ used: 8_000, state: 'warning' });
    await use(user, '2026-12-25', 2_000);
    await expect(budgets.assertWithinBudget(user)).rejects.toMatchObject({ retryAfterSeconds: 1, details: { limit: 10_000, used: 10_000 } });

    jest.setSystemTime(new Date('2026-12-26T00:00:00Z'));
    expect(await budgets.getBudget(user)).toMatchObject({ used: 0, state: 'ok' });
    await expect(budgets.assertWithinBudget(user)).resolves.toBeUndefined();
  });

  it('adds up more than an integer column holds', async () => {
    at('2027-03-01T10:00:00Z');
    for (let i = 0; i < 3; i++) await use(other, '2027-03-01', 2_000_000_000);
    expect((await budgets.getBudget(other)).used).toBe(6_000_000_000);
  });
});
