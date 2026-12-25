/**
 * Loads an opened public pack into its PostgreSQL database (BM.21, #258).
 *
 * In one transaction on the pack database, as the Knecta database user: the
 * pack schema is dropped and created, every dump is run (DDL as written,
 * names rewritten, `COPY` data as batched INSERTs), and the column
 * descriptions that ship with the pack become column comments, which the
 * semantic-model agent reads as source metadata. The read-only login,
 * the connection and the gold SQL check come after (`PublicPackService`).
 *
 * Never logs data or SQL text: counts, table names and timings only.
 */
import { createHash } from 'crypto';
import type { Client } from 'pg';
import { parsePgDump, quoteIdentifier } from './pg-dump';
import type { ColumnDescription, OpenedPublicPack } from './public-pack.types';

export interface LoadResult {
  /** Tables created, in creation order. */
  tables: string[];
  rows: number;
  /** CREATE TABLE and key constraints, for the control arm's schema dump. */
  schemaSql: string;
  comments: { applied: number; unmatched: number };
}

/** Minimal client surface (tests use a fake). */
export type SqlClient = Pick<Client, 'query'>;

const KEY_DDL = /^(CREATE\s+(UNLOGGED\s+)?TABLE|ALTER\s+TABLE\b[\s\S]*\b(PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY)\b)/i;

export async function loadPublicPack(
  client: SqlClient,
  schema: string,
  opened: Pick<OpenedPublicPack, 'dumps' | 'columnDescriptions'>,
  onProgress: (message: string) => void = () => undefined,
  /** Tables whose rows are all in, so far. */
  onTables: (loaded: number) => void = () => undefined,
): Promise<LoadResult> {
  const tables: string[] = [];
  const schemaDdl: string[] = [];
  let rows = 0;
  let filled = 0;
  let lastFilled = '';
  await client.query('BEGIN');
  try {
    await client.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`);
    await client.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
    for (const dump of opened.dumps) {
      let dumpRows = 0;
      let current = '';
      try {
        for await (const item of parsePgDump(dump.lines(), { schema, prefix: dump.namePrefix })) {
          if (item.kind === 'insert') {
            if (item.table !== lastFilled) onTables(filled++);
            lastFilled = item.table;
            current = item.table;
            await client.query(item.sql);
            dumpRows += item.rows;
          } else {
            current = item.createsTable ?? 'a statement';
            await client.query(item.sql);
            if (item.createsTable) tables.push(item.createsTable);
            if (KEY_DDL.test(item.sql)) schemaDdl.push(`${item.sql.replace(/;\s*$/, '')};`);
          }
        }
      } catch (error) {
        throw new Error(`Loading ${dump.label} failed at ${current}: ${error instanceof Error ? error.message : String(error)}`);
      }
      rows += dumpRows;
      onProgress(`${dump.label}: ${dumpRows} rows`);
    }
    const comments = await applyColumnComments(client, schema, opened.columnDescriptions);
    await client.query('COMMIT');
    return { tables, rows, schemaSql: schemaDdl.join('\n\n'), comments };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

/**
 * Write each description as a column comment. Names are matched without case
 * and surrounding spaces (BIRD's CSVs name `CustomerID`, the dump `customerid`);
 * a description whose column is not found is counted, not fatal.
 */
export async function applyColumnComments(
  client: SqlClient,
  schema: string,
  descriptions: readonly ColumnDescription[],
): Promise<{ applied: number; unmatched: number }> {
  const res = await client.query<{ table_name: string; column_name: string }>(
    'SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1',
    [schema],
  );
  const actual = new Map<string, { table: string; column: string }>();
  for (const r of res.rows) actual.set(`${r.table_name.toLowerCase()}\u0000${r.column_name.trim().toLowerCase()}`, { table: r.table_name, column: r.column_name });
  let applied = 0;
  let unmatched = 0;
  const done = new Set<string>();
  for (const d of descriptions) {
    const k = `${d.table.toLowerCase()}\u0000${d.column.trim().toLowerCase()}`;
    const hit = actual.get(k);
    if (!hit || done.has(k)) {
      if (!hit) unmatched++;
      continue;
    }
    done.add(k);
    await client.query(
      `COMMENT ON COLUMN ${quoteIdentifier(schema)}.${quoteIdentifier(hit.table)}.${quoteIdentifier(hit.column)} IS '${d.description.replace(/'/g, "''")}'`,
    );
    applied++;
  }
  return { applied, unmatched };
}

/**
 * `sha256:<hex>` of the loaded data: per table its row count and a hash over
 * the md5 of each row (sorted), so a 1 GB table never becomes one string.
 */
export async function fingerprintSchema(client: SqlClient, schema: string, tables: readonly string[]): Promise<string> {
  const lines: string[] = [];
  for (const t of [...tables].sort()) {
    const r = await client.query<{ n: number; h: string }>(
      `SELECT count(*)::int AS n, md5(coalesce(string_agg(m, '' ORDER BY m), '')) AS h
         FROM (SELECT md5(x::text) AS m FROM ${quoteIdentifier(schema)}.${quoteIdentifier(t)} AS x) s`,
    );
    lines.push(`${t}:${r.rows[0].n}:${r.rows[0].h}`);
  }
  return `sha256:${createHash('sha256').update(lines.join('\n')).digest('hex')}`;
}
