/**
 * In-memory DuckDB copy of any built-in suite pack (BM.22, #259): its DDL and
 * seeded data, loaded with the same INSERT statements the PostgreSQL install
 * uses (`insertStatementsFor`). Used by unit tests to run every reference
 * query without a database server, as `duckdb-fixture.ts` does for the fixture.
 */
import { insertStatementsFor } from '../../../src/benchmarks/suites/suite-database';
import { readPackFile } from '../../../src/benchmarks/suites/suite-registry';
import type { BenchmarkPackManifest } from '../../../src/benchmarks/suites/suite.types';
import type { DuckResult } from './duckdb-fixture';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const duckdb = require('duckdb');

export class DuckPack {
  private constructor(private readonly db: any) {}

  /** Load the pack; `loadMs` is how long the DDL and the data took. */
  static async create(manifest: BenchmarkPackManifest): Promise<{ db: DuckPack; loadMs: number; rows: number }> {
    const db = new DuckPack(new duckdb.Database(':memory:'));
    const started = Date.now();
    await db.exec(readPackFile(manifest, 'schema').text);
    const data = manifest.buildData();
    let rows = 0;
    for (const name of manifest.tableOrder) {
      for (const statement of insertStatementsFor(manifest.schemaName, data[name], 1000)) await db.exec(statement);
      rows += data[name].rows.length;
    }
    return { db, loadMs: Date.now() - started, rows };
  }

  exec(sql: string): Promise<void> {
    return new Promise((resolve, reject) => this.db.exec(sql, (err: Error | null) => (err ? reject(err) : resolve())));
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
