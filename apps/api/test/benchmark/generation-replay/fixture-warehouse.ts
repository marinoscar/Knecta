/**
 * The fixture warehouse behind the generation replay (SMQ.10, #318): the
 * built-in `knecta-fixture` suite (schema.sql and its seeded data) loaded into
 * an engine, and a discovery stand-in that answers the generation graph's
 * warehouse calls on it with the product's own SQL builders
 * (`discovery/table-profile-sql.ts`, `discovery/relationship-proof-sql.ts`)
 * and the read-only validator. No connection row, no encryption key, no pool.
 *
 * Engines:
 * - DuckDB in memory (default; an API dependency, no server needed).
 * - PostgreSQL (opt-in, `GENERATION_REPLAY_PG=1`): the fixture is loaded into
 *   its own database on the configured server (POSTGRES_HOST/PORT/USER/
 *   PASSWORD; database `GENERATION_REPLAY_PG_DB`, default `knecta_generation_replay`).
 *
 * Catalog facts the engines expose differently (primary, foreign and unique
 * keys) come from schema.sql itself, the declared catalog of the suite.
 * Column types come from the engine's own `information_schema.columns`, so
 * datatype accuracy measures what discovery reports, not schema.sql.
 */
import * as fs from 'fs';
import { Client } from 'pg';
import { allInsertStatements, buildFixtureData, FIXTURE_SCHEMA } from '../../../src/benchmarks/packs/knecta-fixture/data';
import { SCHEMA_SQL_PATH } from '../lib/pack';
import { DuckFixture } from '../fixture/duckdb-fixture';
import { validateReadOnly } from '../../../src/connections/drivers/read-only-sql';
import type { ColumnInfo, ForeignKeyInfo } from '../../../src/connections/drivers/driver.interface';
import {
  buildColumnStatsSql,
  buildTopValuesOfColumnsSql,
  buildTopValuesSql,
  buildUniqueColumnsSql,
  parseColumnStatsRow,
  parseTopValuesOfColumns,
  parseUniqueColumnsRow,
  profileTableRef,
  type ProfileColumnSpec,
} from '../../../src/discovery/table-profile-sql';
import {
  buildContainmentSql,
  buildIntegerRangeSql,
  buildJoinProbeSql,
  buildKeyCopySql,
  buildUniquenessSql,
  parseContainmentRow,
  parseIntegerRangeRow,
  parseKeyCopyRow,
  parseUniquenessRow,
  type RelationshipProofRequest,
  type RelationshipProofResult,
} from '../../../src/discovery/relationship-proof-sql';

export interface Engine {
  name: 'duckdb' | 'postgresql';
  query(sql: string): Promise<{ columns: string[]; rows: unknown[][] }>;
  close(): Promise<void>;
}

export async function duckEngine(): Promise<Engine> {
  const fx = await DuckFixture.create();
  return {
    name: 'duckdb',
    query: (sql) => fx.query(sql),
    close: async () => fx.close(),
  };
}

export async function pgEngine(): Promise<Engine> {
  const base = {
    host: process.env.POSTGRES_HOST || '127.0.0.1',
    port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
    user: process.env.POSTGRES_USER || 'postgres',
    password: process.env.POSTGRES_PASSWORD || 'postgres',
  };
  const database = process.env.GENERATION_REPLAY_PG_DB || 'knecta_generation_replay';
  if (!/^[a-z_][a-z0-9_]*$/.test(database)) throw new Error('GENERATION_REPLAY_PG_DB must be a plain lower-case name');
  const admin = new Client({ ...base, database: 'postgres' });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${database}`);
  } finally {
    await admin.end();
  }
  const client = new Client({ ...base, database });
  await client.connect();
  await client.query(fs.readFileSync(SCHEMA_SQL_PATH, 'utf8'));
  for (const stmt of allInsertStatements(buildFixtureData())) await client.query(stmt);
  return {
    name: 'postgresql',
    async query(sql) {
      const r = await client.query({ text: sql, rowMode: 'array' });
      return { columns: r.fields.map((f) => f.name), rows: r.rows as unknown[][] };
    },
    close: () => client.end(),
  };
}

// ─── Declared catalog from schema.sql ────────────────────────────────────────

export interface CatalogTable {
  name: string;
  columns: string[];
  primaryKey: string[];
  unique: string[][];
}

export interface FixtureCatalog {
  tables: Map<string, CatalogTable>;
  foreignKeys: ForeignKeyInfo[];
}

/** Tables, keys and foreign keys of the suite's `schema.sql` (the declared catalog). */
export function fixtureCatalog(sql = fs.readFileSync(SCHEMA_SQL_PATH, 'utf8')): FixtureCatalog {
  const tables = new Map<string, CatalogTable>();
  const foreignKeys: ForeignKeyInfo[] = [];
  const text = sql.replace(/--[^\n]*/g, '');
  const create = /CREATE TABLE\s+(\w+)\.(\w+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = create.exec(text)) !== null) {
    const table = m[2];
    let depth = 1;
    let i = create.lastIndex;
    const start = i;
    for (; depth > 0; i++) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
    const parts: string[] = [];
    let cur = '';
    let d = 0;
    for (const ch of text.slice(start, i - 1)) {
      if (ch === '(') d++;
      if (ch === ')') d--;
      if (ch === ',' && d === 0) {
        parts.push(cur.trim());
        cur = '';
      } else cur += ch;
    }
    parts.push(cur.trim());
    const t: CatalogTable = { name: table, columns: [], primaryKey: [], unique: [] };
    for (const line of parts.filter(Boolean)) {
      const pk = /^PRIMARY KEY\s*\(([^)]+)\)/i.exec(line);
      if (pk) {
        t.primaryKey = pk[1].split(',').map((c) => c.trim());
        continue;
      }
      const col = /^(\w+)\s+/.exec(line)![1];
      t.columns.push(col);
      if (/\bPRIMARY KEY\b/i.test(line)) t.primaryKey = [col];
      if (/\bUNIQUE\b/i.test(line)) t.unique.push([col]);
      const ref = /\bREFERENCES\s+(\w+)\.(\w+)\s*\((\w+)\)/i.exec(line);
      if (ref) {
        foreignKeys.push({
          constraintName: `${table}_${col}_fkey`,
          fromSchema: FIXTURE_SCHEMA,
          fromTable: table,
          fromColumns: [col],
          toSchema: ref[1],
          toTable: ref[2],
          toColumns: [ref[3]],
        });
      }
    }
    tables.set(table, t);
  }
  return { tables, foreignKeys };
}

// ─── Discovery stand-in ──────────────────────────────────────────────────────

const timings = { elapsedMs: 1, connectMs: 0, reused: true };

/**
 * The discovery calls the generation graph makes, answered on `engine`. Every
 * statement passes `validateReadOnly` first, like `DiscoveryService`. Calls
 * are counted per method (`calls`).
 */
export function fixtureDiscovery(engine: Engine, catalog: FixtureCatalog = fixtureCatalog()) {
  const calls: Record<string, number> = {};
  const count = (name: string) => (calls[name] = (calls[name] ?? 0) + 1);
  const dialect = engine.name === 'duckdb' ? 'duckdb' : 'postgresql';
  const run = async (sql: string) => {
    validateReadOnly(sql, { dialect });
    return engine.query(sql);
  };
  // The PostgreSQL table reference ("schema"."table") is valid on both engines
  const ref = (schema: string, table: string) => profileTableRef('postgresql', 'fixture', schema, table);
  const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const table = (name: string) => {
    const t = catalog.tables.get(name);
    if (!t) throw new Error(`Unknown fixture table ${name}`);
    return t;
  };

  return {
    calls,
    async listTables(_c: string, _d: string, schema: string) {
      count('listTables');
      const data = [];
      for (const t of catalog.tables.values()) {
        const r = await run(`SELECT COUNT(*) FROM ${ref(schema, t.name)}`);
        data.push({ name: t.name, schema, database: 'fixture', type: 'TABLE', rowCountEstimate: Number(r.rows[0][0]) });
      }
      return { data };
    },
    async listColumns(_c: string, _d: string, schema: string, name: string): Promise<{ data: ColumnInfo[] }> {
      count('listColumns');
      const t = table(name);
      const r = await run(
        `SELECT column_name, data_type, is_nullable FROM information_schema.columns ` +
          `WHERE table_schema = ${lit(schema)} AND table_name = ${lit(name)} ORDER BY ordinal_position`,
      );
      return {
        data: r.rows.map(([col, type, nullable]) => ({
          name: String(col),
          dataType: String(type).toLowerCase(),
          nativeType: String(type).toLowerCase(),
          isNullable: String(nullable).toUpperCase() === 'YES',
          isPrimaryKey: t.primaryKey.includes(String(col)),
        })),
      };
    },
    async getTableComment() {
      count('getTableComment');
      return { data: null };
    },
    async listUniqueConstraints(_c: string, _d: string, _s: string, name: string) {
      count('listUniqueConstraints');
      return { data: table(name).unique };
    },
    async getForeignKeys(_c: string, _d: string, schema: string) {
      count('getForeignKeys');
      return { data: catalog.foreignKeys.filter((fk) => fk.fromSchema === schema) };
    },
    async profileColumnStats(_c: string, _d: string, schema: string, name: string, specs: ProfileColumnSpec[], sampleRows: number) {
      count('profileColumnStats');
      const r = await run(buildColumnStatsSql(ref(schema, name), specs, sampleRows));
      return { data: parseColumnStatsRow(r.rows[0] ?? [], specs.length) };
    },
    async getTopColumnValues(_c: string, _d: string, schema: string, name: string, column: string, sampleRows: number, limit: number) {
      count('getTopColumnValues');
      const r = await run(buildTopValuesSql(ref(schema, name), column, sampleRows, limit));
      return { data: r.rows.map((row) => (row[0] === null || row[0] === undefined ? '' : String(row[0]))).filter((v) => v !== '') };
    },
    async getTopValuesOfColumns(_c: string, _d: string, schema: string, name: string, columns: string[], sampleRows: number, limit: number) {
      count('getTopValuesOfColumns');
      const r = await run(buildTopValuesOfColumnsSql(ref(schema, name), columns, sampleRows, limit));
      return { data: parseTopValuesOfColumns(r.rows, columns.length) };
    },
    async countUniqueColumns(_c: string, _d: string, schema: string, name: string, columns: string[]) {
      count('countUniqueColumns');
      const r = await run(buildUniqueColumnsSql(ref(schema, name), columns));
      return { data: parseUniqueColumnsRow(r.rows[0] ?? [], columns.length) };
    },
    async runRelationshipProof(_c: string, _d: string, request: RelationshipProofRequest): Promise<{ data: RelationshipProofResult }> {
      count('runRelationshipProof');
      switch (request.kind) {
        case 'uniqueness':
          return { data: parseUniquenessRow((await run(buildUniquenessSql({ tableRef: ref(request.schema, request.table), columns: request.columns }))).rows[0]) };
        case 'containment': {
          const sql = buildContainmentSql(
            { tableRef: ref(request.from.schema, request.from.table), columns: request.from.columns },
            { tableRef: ref(request.to.schema, request.to.table), columns: request.to.columns },
            request.castToText,
          );
          return { data: parseContainmentRow((await run(sql)).rows[0]) };
        }
        case 'probe': {
          const sql = buildJoinProbeSql(
            { tableRef: ref(request.from.schema, request.from.table), columns: request.from.columns },
            { tableRef: ref(request.to.schema, request.to.table), columns: request.to.columns },
            request.castToText,
          );
          return { data: { hit: (await run(sql)).rows.length > 0 } };
        }
        case 'key_copy':
          return { data: parseKeyCopyRow((await run(buildKeyCopySql({ ...request, tableRef: ref(request.schema, request.table) }))).rows[0]) };
        case 'integer_range':
          return {
            data: parseIntegerRangeRow(
              (await run(buildIntegerRangeSql({ tableRef: ref(request.schema, request.table), columns: [request.column] }))).rows[0],
            ),
          };
      }
    },
    async getColumnValueOverlap(
      _c: string,
      _d: string,
      childSchema: string,
      childTable: string,
      childColumn: string,
      parentSchema: string,
      parentTable: string,
      parentColumn: string,
      sampleSize = 1000,
    ) {
      count('getColumnValueOverlap');
      const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
      const sql =
        `WITH child_sample AS (SELECT ${q(childColumn)} AS val FROM ${ref(childSchema, childTable)} LIMIT ${sampleSize}), ` +
        `child_values AS (SELECT DISTINCT CAST(val AS VARCHAR) AS val FROM child_sample WHERE val IS NOT NULL), ` +
        `parent_values AS (SELECT DISTINCT CAST(${q(parentColumn)} AS VARCHAR) AS val FROM ${ref(parentSchema, parentTable)} WHERE ${q(parentColumn)} IS NOT NULL) ` +
        `SELECT (SELECT COUNT(*) FROM child_values), (SELECT COUNT(*) FROM child_sample WHERE val IS NULL), (SELECT COUNT(*) FROM child_sample), ` +
        `(SELECT COUNT(*) FROM parent_values), (SELECT COUNT(*) FROM child_values c WHERE EXISTS (SELECT 1 FROM parent_values p WHERE p.val = c.val))`;
      const [childDistinct, childNull, sample, parentDistinct, overlap] = (await run(sql)).rows[0].map(Number);
      return {
        data: {
          childDistinctCount: childDistinct,
          childNullCount: childNull,
          childSampleSize: sample,
          parentDistinctCount: parentDistinct,
          overlapCount: overlap,
          overlapRatio: overlap / Math.max(childDistinct, 1),
          nullRatio: childNull / Math.max(sample, 1),
        },
      };
    },
    /** The metric dry run (SMQ.8): `runValidatedQuery` calls this, then `executeQuery`. */
    async validateQuery(_c: string, sql: string) {
      count('validateQuery');
      validateReadOnly(sql, { dialect }); // throws for a statement that is not read-only, like the service
      try {
        await engine.query(`EXPLAIN ${sql}`);
        return { data: { ok: true }, timings };
      } catch (error) {
        return { data: { ok: false, error: error instanceof Error ? error.message : String(error) }, timings };
      }
    },
    async executeQuery(_c: string, sql: string, maxRows = 100) {
      count('executeQuery');
      const r = await run(sql);
      const rows = r.rows.slice(0, maxRows);
      return {
        data: { columns: r.columns, rows, rowCount: rows.length, truncated: r.rows.length > maxRows },
        timings,
      };
    },
  };
}

export type FixtureDiscovery = ReturnType<typeof fixtureDiscovery>;
