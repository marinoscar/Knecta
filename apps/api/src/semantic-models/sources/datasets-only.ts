/**
 * A statement reads the datasets of its model and nothing else (#736): the
 * rule for a semantic model with no query dataset. A model with one has the
 * stricter rule of `QueryDatasets.expand` (#674), whatever any setting says.
 * Pure: no I/O, no logging.
 *
 * Every relation of a statement has to be
 * - the table of a table dataset of the model, on the connection the
 *   statement runs on, named as the engine resolves names: folded when bare,
 *   exact when quoted (PostgreSQL, Snowflake), without case where the engine
 *   has none. A name without its schema counts only when one dataset has it
 *   and its schema is the one the engine looks in by default, or when the
 *   dataset's own `source` is that bare name;
 * - a CTE that can be read where the relation stands;
 * - a derived table, a VALUES list or a LATERAL subquery;
 * - a function that makes rows from its arguments only (`GENERATORS`).
 * Anything else is refused by name: another table, a system catalog, a
 * function that reads data, a file, a stage.
 *
 * The statement is read twice (`readStatement`). When the two readings
 * differ, or something that may read data has no name, it is refused: it is
 * never sent on a guess. When no grammar reads the statement and its tokens
 * name every relation, and all are allowed, it is sent and the outcome is
 * `inconclusive`: every relation was checked, by one reading.
 */
import { readStatement, type SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { foldName } from './dataset-query';
import type { NamePart, RelationToken } from './relation-tokens';

/** A table a statement may read. Without a schema: a dataset whose `source` is one bare name. */
export interface AllowedTable {
  dataset: string;
  database: string | null;
  schema: string | null;
  table: string;
}

/**
 * Functions after FROM that make rows from their arguments and read no table,
 * per dialect. One that is given text and runs it, or names a table, a file
 * or a past result in it, is not here and is refused.
 */
const EVERYWHERE = ['generate_series', 'unnest'];
export const GENERATORS: Readonly<Record<SqlDialect, ReadonlySet<string>>> = {
  postgresql: new Set([
    ...EVERYWHERE,
    'json_array_elements',
    'json_array_elements_text',
    'jsonb_array_elements',
    'jsonb_array_elements_text',
    'json_each',
    'json_each_text',
    'jsonb_each',
    'jsonb_each_text',
    'json_object_keys',
    'jsonb_object_keys',
    'regexp_split_to_table',
    'regexp_matches',
    'string_to_table',
  ]),
  snowflake: new Set([...EVERYWHERE, 'flatten', 'split_to_table', 'strtok_split_to_table', 'generator']),
  duckdb: new Set([...EVERYWHERE, 'range', 'generate_subscripts']),
  mysql: new Set(['json_table']),
  sqlserver: new Set(['generate_series', 'string_split', 'openjson']),
  databricks: new Set(['explode', 'explode_outer', 'posexplode', 'posexplode_outer', 'inline', 'inline_outer', 'stack', 'range']),
};

/** The schema an engine looks in for a table named without one, when nobody changed it. MySQL: the database itself. */
const DEFAULT_SCHEMA: Partial<Record<SqlDialect, string>> = {
  postgresql: 'public',
  snowflake: 'public',
  sqlserver: 'dbo',
  duckdb: 'main',
  databricks: 'default',
};

export type DatasetsOnlyCheck =
  /** Every relation is allowed. `inconclusive`: no grammar reads the statement, its tokens name every relation. */
  | { status: 'passed' | 'inconclusive' }
  /** `relations`: the names that are no dataset; empty when the statement could not be read. */
  | { status: 'refused'; reason: 'not_a_dataset' | 'not_read'; relations: string[]; message: string };

const MAX_NAMES = 10;
const MAX_NAME_LENGTH = 120;

/** A relation as written, for a message: names only, never more of the statement. */
const written = (r: RelationToken): string => {
  const name = r.parts.map((p) => (p.quoted ? `"${p.text}"` : p.text)).join('.');
  return `${name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH)}…` : name}${r.fn ? '(…)' : ''}`;
};

const lc = (s: string) => s.trim().toLowerCase();

/** A stored table as a statement writes it, quoted where the engine would fold the name to another one. */
function writtenTable(t: AllowedTable, dialect: SqlDialect): string {
  const part = (name: string) => {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && (dialect !== 'postgresql' || foldName(name, false, dialect) === name)) return name;
    const quote = dialect === 'mysql' || dialect === 'databricks' ? '`' : '"';
    return `${quote}${name.split(quote).join(quote + quote)}${quote}`;
  };
  return [t.schema, t.table].filter((p): p is string => p !== null).map(part).join('.');
}

/** Whether the engine reads the written name as the stored one. */
function sameName(part: NamePart, stored: string, dialect: SqlDialect, storedInLowerCase: boolean): boolean {
  const name = foldName(part.text, part.quoted, dialect);
  // Snowflake: a document written by hand has its names in lower case, and a bare name then means the folded one
  if (dialect === 'snowflake' && !part.quoted && storedInLowerCase) return name === stored.toUpperCase();
  // A bare name of the document is what a statement writes bare
  if (dialect === 'duckdb' || dialect === 'databricks' || dialect === 'sqlserver') return part.text.toLowerCase() === stored.toLowerCase();
  return name === stored;
}

/**
 * Whether the statement reads datasets only. `tables` are the tables of the
 * table datasets on the connection of the statement, `database` the one it
 * runs in.
 */
export function checkDatasetsOnly(sql: string, dialect: SqlDialect, tables: readonly AllowedTable[], database?: string | null): DatasetsOnlyCheck {
  const reading = readStatement(sql, dialect);
  if (reading.state === 'unreadable') {
    const names = reading.names.slice(0, MAX_NAMES).map((n) => (n.length > MAX_NAME_LENGTH ? `${n.slice(0, MAX_NAME_LENGTH)}…` : n));
    return {
      status: 'refused',
      reason: 'not_read',
      relations: names,
      message:
        `The tables the statement reads could not be told for certain${names.length > 0 ? ` (${names.map((n) => `\`${n}\``).join(', ')})` : ''}, so it was not sent. ` +
        'Write one plain SELECT, with any WITH clause at its start and each table directly after FROM or JOIN as `schema.table`: ' +
        'no file, stage or parameter after FROM, no clause word as an alias, and no backslash before a quote in a string.',
    };
  }

  const inDatabase = lc(database ?? '');
  const isCte = (r: RelationToken): boolean => {
    if (r.parts.length !== 1 || r.fn) return false;
    const name = foldName(r.parts[0].text, r.parts[0].quoted, dialect);
    // SQL Server has no RECURSIVE: a CTE that names itself is recursive
    const ctes = dialect === 'sqlserver' ? [...r.visibleCtes, ...r.enclosingCtes] : r.visibleCtes;
    return ctes.some((c) => foldName(c.text, c.quoted, dialect) === name);
  };
  const isTable = (r: RelationToken): boolean => {
    if (r.fn || r.parts.length > 3) return false;
    const [table, schema, db] = [...r.parts].reverse() as Array<NamePart | undefined>;
    const found = tables.filter((t) => {
      const lower = t.table === t.table.toLowerCase() && (t.schema ?? '') === (t.schema ?? '').toLowerCase();
      if (!sameName(table!, t.table, dialect, lower)) return false;
      if (t.schema === null) return !schema;
      if (schema && !sameName(schema, t.schema, dialect, lower)) return false;
      // Its database: the one written, else the one the statement runs in; one that is not known decides nothing
      const own = t.database ? lc(t.database) : inDatabase;
      return db ? own !== '' && lc(db.text) === own : !inDatabase || !own || own === inDatabase;
    });
    if (schema || found.length === 0) return found.length > 0;
    const places = new Set(found.map((t) => `${t.database ?? ''}\u0000${t.schema ?? ''}`));
    if (places.size !== 1) return false;
    const place = found[0].schema;
    return place === null || lc(place) === (dialect === 'mysql' ? inDatabase : DEFAULT_SCHEMA[dialect]);
  };
  const isGenerator = (r: RelationToken) => r.fn && r.parts.length === 1 && GENERATORS[dialect].has(r.parts[0].text.toLowerCase());

  const others = reading.relations.filter((r) => !isCte(r) && !isTable(r) && !isGenerator(r));
  if (others.length === 0) return { status: reading.state === 'agreed' ? 'passed' : 'inconclusive' };

  const relations = [...new Set(others.map(written))].slice(0, MAX_NAMES);
  const meant = new Set<string>();
  for (const r of others) {
    const name = lc(r.parts[r.parts.length - 1].text);
    if (!r.fn) for (const t of tables) if (lc(t.table) === name) meant.add(`\`${writtenTable(t, dialect)}\``);
  }
  return {
    status: 'refused',
    reason: 'not_a_dataset',
    relations,
    message:
      `The statement reads ${relations.map((n) => `\`${n}\``).join(', ')}, which ${relations.length === 1 ? 'is not a dataset' : 'are not datasets'} of the semantic model here, so it was not sent. ` +
      'Read only the tables of the datasets, each written with its schema.' +
      (meant.size > 0 ? ` The dataset of that name is read as ${[...meant].slice(0, MAX_NAMES).join(' or ')}.` : ''),
  };
}
