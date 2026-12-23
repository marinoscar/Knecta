/**
 * #638: the migration `20261224090000_semantic_model_sources` on a database
 * that already has models and runs. It only adds: one source per model, no
 * other column changed. Migrations after it are not applied.
 *
 * Opt-in: see test/helpers/semantic-sources-pg.helper.ts.
 */
import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { createFreshDatabase, describeSourcesPg, dropDatabase, migrateDatabase, openClient } from './helpers/semantic-sources-pg.helper';
import { sourceKeySlug } from '../src/semantic-models/sources/source-key';

const DB = 'knecta_smc_sources_migration';
const MIGRATION = '20261224090000_semantic_model_sources';

const migrationsFrom = (keep: (name: string) => boolean) =>
  readdirSync(join(__dirname, '../prisma/migrations'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && keep(e.name))
    .map((e) => e.name);

/** Connection names and the database of their model; the key must be `sourceKeySlug(name)`. */
const CASES: [name: string, database: string][] = [
  ['Ventas Warehouse', 'ventas'],
  ['Almacén de Operación (Peña)', 'operacion'],
  ['ÁÉÍÓÚ Ñandú & Co.', 'db'],
  ['!!! ??? ///', 'db'],
  ['Склад', 'db'],
  [`${'a'.repeat(39)} bcd`, 'db'],
  ['w'.repeat(200), 'db'],
  ['  --Ventas__2026!!  ', 'db'],
  ['İstanbul Kelvin\u212A ß', 'db'],
  ['Sin base', ''],
];

describeSourcesPg('Migration to model sources (PostgreSQL, #638)', () => {
  jest.setTimeout(180_000);
  let db: Client;
  const models: { id: string; connectionId: string; name: string; database: string }[] = [];
  let modelsBefore: unknown[];
  let runsBefore: unknown[];

  const rows = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows;
  const snapshot = async (table: string) => (await rows(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY id`)).map((r) => r.row);
  const insertSource = (modelId: string, connectionId: string, database: string | null, key: string) =>
    db.query(
      `INSERT INTO semantic_model_sources (id, semantic_model_id, connection_id, database_name, key, position, updated_at)
       VALUES ($1, $2, $3, $4, $5, 1, now())`,
      [randomUUID(), modelId, connectionId, database, key],
    );

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB, { exclude: migrationsFrom((name) => name >= MIGRATION) });
    db = await openClient(DB);
    expect((await rows(`SELECT to_regclass('public.semantic_model_sources') AS t`))[0].t).toBeNull();

    for (const [name, database] of CASES) {
      const connectionId = randomUUID();
      await db.query(
        `INSERT INTO data_connections (id, name, db_type, host, port, updated_at) VALUES ($1, $2, 'postgresql', 'localhost', 5432, now())`,
        [connectionId, name],
      );
      // Two models on the first connection, so that one key repeats across models
      for (let i = 0; i < (models.length === 0 ? 2 : 1); i++) {
        const id = randomUUID();
        await db.query(
          `INSERT INTO semantic_models (id, name, connection_id, database_name, model, updated_at)
           VALUES ($1, $2, $3, $4, '{"semantic_model":[]}', '2026-01-02T03:04:05Z')`,
          [id, `model of ${name}`, connectionId, database],
        );
        await db.query(
          `INSERT INTO semantic_model_runs (id, semantic_model_id, connection_id, database_name, selected_schemas, selected_tables, updated_at)
           VALUES ($1, $2, $3, $4, '{public}', '{public.orders}', now())`,
          [randomUUID(), id, connectionId, database],
        );
        models.push({ id, connectionId, name, database });
      }
    }
    modelsBefore = await snapshot('semantic_models');
    runsBefore = await snapshot('semantic_model_runs');

    migrateDatabase(DB, { exclude: migrationsFrom((name) => name > MIGRATION) });
  });

  afterAll(async () => {
    await db?.end();
    await dropDatabase(DB);
  });

  it('gives every model that existed exactly one source, with the key of its connection name', async () => {
    const sources = await rows('SELECT semantic_model_id, connection_id, database_name, key, position FROM semantic_model_sources');
    expect(sources).toHaveLength(models.length);
    for (const model of models) {
      expect(sources.filter((s) => s.semantic_model_id === model.id)).toEqual([
        {
          semantic_model_id: model.id,
          connection_id: model.connectionId,
          database_name: model.database || null,
          key: sourceKeySlug(model.name),
          position: 0,
        },
      ]);
    }
  });

  it('changes no other column; runs get an empty selection', async () => {
    expect(await snapshot('semantic_models')).toEqual(modelsBefore);
    const runs = (await snapshot('semantic_model_runs')) as Record<string, unknown>[];
    expect(runs.map((r) => r.selection)).toEqual(models.map(() => null));
    expect(runs.map(({ selection: _selection, ...rest }) => rest)).toEqual(runsBefore);
  });

  it('allows one source without a database per connection, and each database once', async () => {
    const { id, connectionId } = models[0];
    await insertSource(id, connectionId, null, 'null-1');
    await expect(insertSource(id, connectionId, null, 'null-2')).rejects.toMatchObject({
      code: '23505',
      constraint: 'semantic_model_sources_model_connection_no_database_key',
    });
    await insertSource(id, connectionId, 'other', 'other');
    await expect(insertSource(id, connectionId, 'other', 'other-2')).rejects.toMatchObject({ code: '23505' });
    await expect(insertSource(id, connectionId, 'third', 'other')).rejects.toMatchObject({ code: '23505' });
    // The index is per model: the second model of the connection may have its own
    await insertSource(models[1].id, connectionId, null, 'null-1');
  });

  it('keeps a connection while a source names it, and deletes sources with their model', async () => {
    const { id, connectionId } = models[0];
    await db.query('UPDATE semantic_model_runs SET connection_id = NULL');
    await db.query('UPDATE semantic_models SET connection_id = NULL');
    await expect(db.query('DELETE FROM data_connections WHERE id = $1', [connectionId])).rejects.toThrow(
      /semantic_model_sources_connection_id_fkey/,
    );
    await db.query('DELETE FROM semantic_models WHERE id = $1', [id]);
    expect(await rows('SELECT 1 FROM semantic_model_sources WHERE semantic_model_id = $1', [id])).toEqual([]);
  });
});
