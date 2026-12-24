import { DuckDBSession, sqlIdentifier, sqlString } from './duckdb.util';

/**
 * Rows that Knecta holds in memory, joined in DuckDB: the combine step of Deep
 * research (#345) and the proof of a relationship across connections (#645).
 * An error of DuckDB can quote a value of a row: a caller never logs, returns
 * or stores its text.
 */

/** The part of a `DuckDBSession` that is needed here. */
export type TableSession = Pick<DuckDBSession, 'exec' | 'query' | 'lockDown' | 'close'>;

export interface TypedTable {
  name: string;
  columns: ReadonlyArray<{ name: string; type: string }>;
  rows: readonly unknown[][];
}

/** Rows per INSERT statement. */
const INSERT_CHUNK = 500;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/**
 * A cell that is written into the INSERT as it stands: SQL that code built
 * from a value it checked (`from_hex('00ff')`, a list). Never text of a person
 * or a model.
 */
export class RawSqlCell {
  constructor(readonly sql: string) {}
}

/** A SQL literal for one cell; DuckDB casts it to the column type on insert. */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (v instanceof RawSqlCell) return v.sql;
  // Bytes as bytes, never as the JSON of a buffer
  if (v instanceof Uint8Array) return `from_hex(${sqlString(Buffer.from(v).toString('hex'))})`;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : sqlString(String(v));
  if (v instanceof Date) {
    const d = v;
    return sqlString(
      // Four digits: the year 1 is `0001`, which DuckDB reads; `1-01-01` it does not
      `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
        `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`,
    );
  }
  if (typeof v === 'object') return sqlString(JSON.stringify(v));
  return sqlString(String(v));
}

/** Creates the table with its rows. The caller gives unique, non-empty column names. */
export async function createTypedTable(session: Pick<TableSession, 'exec'>, { name, columns, rows }: TypedTable): Promise<void> {
  const table = sqlIdentifier(name);
  const defs = columns.length > 0 ? columns.map((c) => `${sqlIdentifier(c.name)} ${c.type}`).join(', ') : '"empty" VARCHAR';
  await session.exec(`CREATE TABLE ${table} (${defs});`);
  if (columns.length === 0) return;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const chunk = rows.slice(i, i + INSERT_CHUNK);
    const values = chunk.map((r) => `(${columns.map((_, j) => sqlLiteral(r[j])).join(', ')})`).join(',\n');
    await session.exec(`INSERT INTO ${table} VALUES ${values};`);
  }
}

/**
 * Runs `use` on an in-memory session (`DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS`)
 * that holds only these tables and is locked down before `use` starts. The
 * session is closed whatever happens.
 */
export async function withLockedTables<T, S extends TableSession = DuckDBSession>(
  tables: readonly TypedTable[],
  use: (session: S) => Promise<T>,
  open: () => Promise<S> = () => DuckDBSession.createInMemory() as Promise<TableSession> as Promise<S>,
): Promise<T> {
  const session = await open();
  try {
    for (const table of tables) await createTypedTable(session, table);
    await session.lockDown();
    return await use(session);
  } finally {
    await session.close();
  }
}
