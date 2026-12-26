/**
 * PostgreSQL work of a suite install (BM.6, #243; docs/specs/BENCHMARKS.md
 * §4.2): the suite database on the Knecta PostgreSQL server, its schema and
 * seeded data, and a data fingerprint. Creating and dropping it, and the
 * read-only login of the suite's connection, are those of `ManagedDatabase`.
 */
import { createHash } from 'crypto';
import {
  ManagedDatabase,
  ManagedDatabasePrivilegeError,
  quoteIdent,
  readOnlyRoleName,
  type ManagedDatabaseConfig,
} from '../../common/managed-database/managed-database';
import type { BenchmarkPackManifest, PackTableData } from './suite.types';

export { ManagedDatabasePrivilegeError as SuitePrivilegeError, quoteIdent, readOnlyRoleName };

/** One batched INSERT per `batchSize` rows; values as SQL literals. */
export function insertStatementsFor(schema: string, table: PackTableData, batchSize = 200): string[] {
  const out: string[] = [];
  for (let i = 0; i < table.rows.length; i += batchSize) {
    const values = table.rows
      .slice(i, i + batchSize)
      .map((row) => `(${row.map(sqlLiteral).join(', ')})`)
      .join(',\n  ');
    out.push(
      `INSERT INTO ${quoteIdent(schema)}.${quoteIdent(table.name)} (${table.columns.map(quoteIdent).join(', ')}) VALUES\n  ${values}`,
    );
  }
  return out;
}

function sqlLiteral(value: string | number | boolean | null): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite number in pack data');
    return String(value);
  }
  return `'${value.replace(/'/g, "''")}'`;
}

export class SuiteDatabase extends ManagedDatabase {
  constructor(cfg: Omit<ManagedDatabaseConfig, 'noun' | 'nameFrom'>) {
    super({ ...cfg, noun: 'suite database', nameFrom: 'BENCHMARK_DB_NAME' });
  }

  /**
   * (Re)create the pack's schema and load its seeded data in one transaction
   * (`schema.sql` drops and recreates the schema). Returns the row count.
   */
  async loadData(manifest: BenchmarkPackManifest, schemaSql: string, onTable?: () => void): Promise<number> {
    const data = manifest.buildData();
    return this.withClient(this.cfg.database, async (c) => {
      let rows = 0;
      await c.query('BEGIN');
      try {
        await c.query(schemaSql);
        for (const name of manifest.tableOrder) {
          const table = data[name];
          if (!table) throw new Error(`Pack ${manifest.key}: no data for table ${name}`);
          for (const statement of insertStatementsFor(manifest.schemaName, table)) await c.query(statement);
          rows += table.rows.length;
          onTable?.();
        }
        await c.query('COMMIT');
      } catch (err) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
      return rows;
    });
  }

  /**
   * `sha256:<hex>` over every table of the pack: row count and an md5 of the
   * rows in a fixed order. Read from the database, so it proves what is
   * loaded, not what the generator would produce.
   */
  async fingerprint(manifest: BenchmarkPackManifest): Promise<string> {
    return this.withClient(this.cfg.database, async (c) => {
      const lines: string[] = [];
      for (const name of manifest.tableOrder) {
        const t = `${quoteIdent(manifest.schemaName)}.${quoteIdent(name)}`;
        const r = await c.query<{ n: number; h: string }>(
          `SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS h FROM ${t} AS x`,
        );
        lines.push(`${name}:${r.rows[0].n}:${r.rows[0].h}`);
      }
      return `sha256:${createHash('sha256').update(lines.join('\n')).digest('hex')}`;
    });
  }
}
