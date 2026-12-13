/**
 * In-memory DuckDB copy of the fixture warehouse. Used by unit tests to run
 * every reference query without a PostgreSQL server. DuckDB is already an API
 * dependency (S3 and Azure Blob connections).
 */
import * as fs from 'fs';
import * as path from 'path';
import { buildFixtureData, allInsertStatements } from './data';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const duckdb = require('duckdb');

export const SCHEMA_SQL_PATH = path.join(__dirname, 'schema.sql');

export interface DuckResult {
  columns: string[];
  rows: unknown[][];
}

export class DuckFixture {
  private constructor(private readonly db: any) {}

  static async create(): Promise<DuckFixture> {
    const db = new duckdb.Database(':memory:');
    const fx = new DuckFixture(db);
    await fx.exec(fs.readFileSync(SCHEMA_SQL_PATH, 'utf8'));
    for (const stmt of allInsertStatements(buildFixtureData())) {
      await fx.exec(stmt);
    }
    return fx;
  }

  exec(sql: string): Promise<void> {
    return new Promise((resolve, reject) =>
      this.db.exec(sql, (err: Error | null) => (err ? reject(err) : resolve())),
    );
  }

  query(sql: string): Promise<DuckResult> {
    return new Promise((resolve, reject) =>
      this.db.all(sql, (err: Error | null, rows: Record<string, unknown>[]) => {
        if (err) return reject(err);
        const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
        resolve({ columns, rows: rows.map((r) => columns.map((c) => r[c])) });
      }),
    );
  }

  close(): void {
    this.db.close();
  }
}
