import * as fs from 'fs';
import { Client, ClientConfig, types } from 'pg';
import { allInsertStatements, buildFixtureData } from '../../../src/benchmarks/packs/knecta-fixture/data';
import { SCHEMA_SQL_PATH } from './pack';
import { ResultSet } from './types';

export interface WarehouseConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  ssl: boolean;
  /** database that holds the fixture schema */
  database: string;
}

export function warehouseConfigFromEnv(env: NodeJS.ProcessEnv = process.env): WarehouseConfig {
  return {
    host: env.POSTGRES_HOST || 'localhost',
    port: parseInt(env.POSTGRES_PORT || '5432', 10),
    user: env.POSTGRES_USER || 'postgres',
    password: env.POSTGRES_PASSWORD || 'postgres',
    ssl: env.POSTGRES_SSL === 'true',
    database: env.BENCHMARK_DB_NAME || 'knecta_benchmark',
  };
}

function clientConfig(cfg: WarehouseConfig, database: string): ClientConfig {
  return {
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database,
    ssl: cfg.ssl ? { rejectUnauthorized: false } : undefined,
    // Return DATE columns as plain 'YYYY-MM-DD' strings (no timezone shifts).
    types: {
      getTypeParser: (oid: number, format?: any) =>
        oid === 1082 ? (v: string) => v : (types.getTypeParser as any)(oid, format),
    } as any,
  };
}

/** Create the fixture database if needed, then (re)create schema and data. */
export async function loadFixture(cfg: WarehouseConfig, log: (msg: string) => void = () => undefined): Promise<void> {
  const admin = new Client(clientConfig(cfg, 'postgres'));
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [cfg.database]);
    if (exists.rowCount === 0) {
      if (!/^[a-z0-9_]+$/i.test(cfg.database)) throw new Error(`Unsafe database name: ${cfg.database}`);
      await admin.query(`CREATE DATABASE "${cfg.database}"`);
      log(`created database ${cfg.database}`);
    }
  } finally {
    await admin.end();
  }

  const client = new Client(clientConfig(cfg, cfg.database));
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(fs.readFileSync(SCHEMA_SQL_PATH, 'utf8'));
    const statements = allInsertStatements(buildFixtureData());
    for (const statement of statements) await client.query(statement);
    await client.query('COMMIT');
    log(`loaded fixture: ${statements.length} insert statements`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
}

/** Read-only access to the fixture warehouse, used to grade results. */
export class Warehouse {
  private client: Client | null = null;

  constructor(private readonly cfg: WarehouseConfig) {}

  async connect(): Promise<void> {
    this.client = new Client(clientConfig(this.cfg, this.cfg.database));
    await this.client.connect();
    await this.client.query("SET statement_timeout = '30s'");
    await this.client.query('SET default_transaction_read_only = on');
  }

  async query(sql: string): Promise<ResultSet> {
    if (!this.client) throw new Error('Warehouse not connected');
    const res = await this.client.query({ text: sql.trim().replace(/;+\s*$/, ''), rowMode: 'array' });
    return { columns: res.fields.map((f) => f.name), rows: res.rows as unknown[][] };
  }

  async close(): Promise<void> {
    await this.client?.end();
    this.client = null;
  }
}
