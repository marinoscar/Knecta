/**
 * #1375: the migration `20261229220000_access_control`, on an empty database and
 * on one that already has items (owner = creator, everyone keeps access), and
 * what the database itself refuses and cascades. Migrations after it are not applied.
 *
 * Opt-in: see test/helpers/access-pg.helper.ts.
 */
import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { createFreshDatabase, describeAccessPg, dropDatabase, migrateDatabase, openClient } from './helpers/access-pg.helper';

const DB = 'knecta_access_migration';
const MIGRATION = '20261229220000_access_control';

const migrationsFrom = (keep: (name: string) => boolean) =>
  readdirSync(join(__dirname, '../prisma/migrations'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && keep(e.name))
    .map((e) => e.name);

const ITEMS = ['data_connections', 'semantic_models', 'ontologies'] as const;

describeAccessPg('Access control migration (PostgreSQL, #1375)', () => {
  jest.setTimeout(180_000);
  let db: Client;

  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
  const user = async () => {
    const id = randomUUID();
    await db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [id, `${id}@example.com`]);
    return id;
  };
  const group = async (name: string = randomUUID(), createdBy: string | null = null) => {
    const id = randomUUID();
    await db.query('INSERT INTO user_groups (id, name, created_by_user_id, updated_at) VALUES ($1, $2, $3, now())', [id, name, createdBy]);
    return id;
  };
  const item = async (table: (typeof ITEMS)[number], creator: string | null = null) => {
    const id = randomUUID();
    const columns = table === 'data_connections' ? ', db_type, host, port' : '';
    const values = table === 'data_connections' ? `, 'postgresql', 'localhost', 5432` : '';
    await db.query(
      `INSERT INTO ${table} (id, name, created_by_user_id, updated_at${columns}) VALUES ($1, 'it', $2, now()${values})`,
      [id, creator],
    );
    return id;
  };
  const grant = (columns: Record<string, string>) => {
    const all: Record<string, string> = { id: randomUUID(), level: 'use', subject: 'everyone', ...columns };
    const names = Object.keys(all);
    return db.query(
      `INSERT INTO access_grants (${names.join(', ')}, updated_at) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')}, now())`,
      Object.values(all),
    );
  };
  const grantsOf = async (column: string, id: string) =>
    rows(`SELECT subject, level, user_id, group_id, created_by_user_id FROM access_grants WHERE ${column} = $1`, [id]);

  afterAll(async () => {
    await db?.end();
    await dropDatabase(DB);
  });

  describe('on an empty database', () => {
    beforeAll(async () => {
      await createFreshDatabase(DB);
      migrateDatabase(DB, { exclude: migrationsFrom((name) => name > MIGRATION) });
      db = await openClient(DB);
    });
    afterAll(async () => {
      await db.end();
    });

    it('adds the tables and the owner columns, and grants nothing', async () => {
      expect(await rows('SELECT 1 FROM access_grants')).toEqual([]);
      expect(await rows('SELECT 1 FROM user_groups')).toEqual([]);
      const columns = await rows(
        `SELECT table_name FROM information_schema.columns WHERE column_name = 'owner_user_id' AND table_name = ANY($1) ORDER BY table_name`,
        [ITEMS],
      );
      expect(columns.map((c) => c.table_name)).toEqual([...ITEMS].sort());
    });
  });

  describe('on a database with items', () => {
    let creator: string;
    const made: Record<string, { with: string; without: string }> = {};

    beforeAll(async () => {
      await createFreshDatabase(DB);
      migrateDatabase(DB, { exclude: migrationsFrom((name) => name >= MIGRATION) });
      db = await openClient(DB);
      expect((await rows(`SELECT to_regclass('public.access_grants') AS t`))[0].t).toBeNull();
      creator = await user();
      for (const table of ITEMS) made[table] = { with: await item(table, creator), without: await item(table) };
      migrateDatabase(DB, { exclude: migrationsFrom((name) => name > MIGRATION) });
    });

    it('makes the creator the owner, and leaves an item without one without an owner', async () => {
      for (const table of ITEMS) {
        const owners = await rows(`SELECT id, owner_user_id, created_by_user_id FROM ${table}`);
        expect(owners).toHaveLength(2);
        expect(owners.find((o) => o.id === made[table].with)).toMatchObject({ owner_user_id: creator, created_by_user_id: creator });
        expect(owners.find((o) => o.id === made[table].without)).toMatchObject({ owner_user_id: null, created_by_user_id: null });
      }
    });

    it('gives everyone use of each connection, and edit of each model and ontology', async () => {
      const expected = [
        ['connection_id', 'data_connections', 'use'],
        ['semantic_model_id', 'semantic_models', 'edit'],
        ['ontology_id', 'ontologies', 'edit'],
      ] as const;
      for (const [column, table, level] of expected) {
        for (const id of Object.values(made[table])) {
          expect(await grantsOf(column, id)).toEqual([{ subject: 'everyone', level, user_id: null, group_id: null, created_by_user_id: null }]);
        }
      }
      expect(await rows('SELECT 1 FROM access_grants')).toHaveLength(6);
    });

    it('refuses a grant with no item or two items', async () => {
      const connectionId = await item('data_connections');
      const modelId = await item('semantic_models');
      const refused = { code: '23514', constraint: 'access_grants_one_item_check' };
      await expect(grant({})).rejects.toMatchObject(refused);
      await expect(grant({ connection_id: connectionId, semantic_model_id: modelId })).rejects.toMatchObject(refused);
    });

    it('refuses a subject that does not match its columns, and edit on a connection', async () => {
      const ontologyId = await item('ontologies');
      const userId = await user();
      const groupId = await group();
      const wrong: Record<string, string>[] = [
        { subject: 'user' },
        { subject: 'group' },
        { subject: 'everyone', user_id: userId },
        { subject: 'everyone', group_id: groupId },
        { subject: 'user', group_id: groupId },
        { subject: 'group', user_id: userId },
        { subject: 'user', user_id: userId, group_id: groupId },
      ];
      for (const columns of wrong) {
        await expect(grant({ ontology_id: ontologyId, ...columns })).rejects.toMatchObject({ code: '23514', constraint: 'access_grants_subject_check' });
      }
      await expect(grant({ connection_id: await item('data_connections'), level: 'edit' })).rejects.toMatchObject({
        code: '23514',
        constraint: 'access_grants_connection_level_check',
      });
    });

    it('allows one grant per item and subject', async () => {
      const userId = await user();
      const groupId = await group();
      for (const [column, table] of [
        ['connection_id', 'data_connections'],
        ['semantic_model_id', 'semantic_models'],
        ['ontology_id', 'ontologies'],
      ] as const) {
        const id = await item(table);
        const subjects: Record<string, string>[] = [{ subject: 'everyone' }, { subject: 'user', user_id: userId }, { subject: 'group', group_id: groupId }];
        for (const subject of subjects) {
          await grant({ [column]: id, ...subject });
          await expect(grant({ [column]: id, ...subject })).rejects.toMatchObject({ code: '23505' });
        }
        // Another user and another group may have their own
        await grant({ [column]: id, subject: 'user', user_id: await user() });
        await grant({ [column]: id, subject: 'group', group_id: await group() });
      }
    });

    it('keeps group names unique without case, and between 1 and 80 characters', async () => {
      await group('Finance');
      await expect(group('FINANCE')).rejects.toMatchObject({ code: '23505', constraint: 'user_groups_name_lower_key' });
      await expect(group('')).rejects.toMatchObject({ code: '23514' });
      await expect(group('a'.repeat(81))).rejects.toMatchObject({ code: '22001' });
    });

    it('removes the grants and memberships of a deleted user, group or item', async () => {
      const userId = await user();
      const adder = await user();
      const groupId = await group('Cascade', adder);
      const ontologyId = await item('ontologies');
      await db.query('INSERT INTO user_group_members (group_id, user_id, added_by_user_id) VALUES ($1, $2, $3)', [groupId, userId, adder]);
      await grant({ ontology_id: ontologyId, subject: 'user', user_id: userId, created_by_user_id: adder });
      await grant({ ontology_id: ontologyId, subject: 'group', group_id: groupId });

      // Who added or created it may go; the rows stay
      await db.query('DELETE FROM users WHERE id = $1', [adder]);
      expect(await rows('SELECT added_by_user_id FROM user_group_members WHERE group_id = $1', [groupId])).toEqual([{ added_by_user_id: null }]);
      expect(await rows('SELECT created_by_user_id FROM user_groups WHERE id = $1', [groupId])).toEqual([{ created_by_user_id: null }]);
      expect(await grantsOf('ontology_id', ontologyId)).toHaveLength(2);

      await db.query('DELETE FROM users WHERE id = $1', [userId]);
      expect(await rows('SELECT 1 FROM user_group_members WHERE group_id = $1', [groupId])).toEqual([]);
      expect((await grantsOf('ontology_id', ontologyId)).map((g) => g.subject)).toEqual(['group']);
      await db.query('DELETE FROM user_groups WHERE id = $1', [groupId]);
      expect(await grantsOf('ontology_id', ontologyId)).toEqual([]);

      for (const [column, table] of [
        ['connection_id', 'data_connections'],
        ['semantic_model_id', 'semantic_models'],
        ['ontology_id', 'ontologies'],
      ] as const) {
        const id = await item(table);
        await grant({ [column]: id });
        await db.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
        expect(await grantsOf(column, id)).toEqual([]);
      }
    });

    it('leaves an item without an owner when its owner is deleted', async () => {
      const owner = await user();
      for (const table of ITEMS) {
        const id = await item(table);
        await db.query(`UPDATE ${table} SET owner_user_id = $1 WHERE id = $2`, [owner, id]);
      }
      await db.query('DELETE FROM users WHERE id = $1', [owner]);
      for (const table of ITEMS) {
        expect(await rows(`SELECT 1 FROM ${table} WHERE owner_user_id = $1`, [owner])).toEqual([]);
        expect((await rows(`SELECT count(*)::int AS n FROM ${table}`))[0].n).toBeGreaterThanOrEqual(3);
      }
    });
  });
});
