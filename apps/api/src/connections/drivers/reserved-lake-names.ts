/**
 * Buckets, containers and folders whose name DuckDB keeps for itself (#706).
 *
 * `main`, `temp` and `system` cannot be the name of an attached catalog, and
 * `memory` is the catalog of the session itself: a bucket of that name would
 * share it with the folders of the default bucket. The tables of such a bucket
 * go to a catalog with an alias. A folder called `temp`, `system` or `memory`
 * needs no alias, but `temp.orders` is ambiguous until the session's own
 * catalog is written in front of it.
 *
 * The statement is not searched for these names. DuckDB parses it and says
 * where each table and column name starts; only the first identifier there is
 * replaced, and the result is parsed again: its tree must be the first one with
 * those names changed and nothing else. Anything that does not add up is an
 * error, never a guess. Pure, except for the parser it is given.
 */

/** The catalog of an in-memory database. */
export const OWN_CATALOG = 'memory';

const ALIAS_PREFIX = '__knecta_lake_';
const RESERVED_CATALOGS = new Set(['main', 'temp', 'system', OWN_CATALOG]);
/** `main` is not here: DuckDB reads `main.orders` from the session's own tables. */
const AMBIGUOUS_SCHEMAS = new Set(['temp', 'system', OWN_CATALOG]);

const lower = (name: string) => name.toLowerCase();

/** The catalog that holds the views of a bucket or container. */
export function catalogOf(database: string): string {
  return RESERVED_CATALOGS.has(lower(database)) ? ALIAS_PREFIX + lower(database) : database;
}

/** Whether DuckDB reads something else, or nothing, under the name of this table as a statement writes it. */
export function hasReservedName(ref: { database: string | null; schema: string | null }): boolean {
  if (ref.database) return RESERVED_CATALOGS.has(lower(ref.database));
  return ref.schema !== null && AMBIGUOUS_SCHEMAS.has(lower(ref.schema));
}

/**
 * Whether a statement could read a table of the session through `temp.` or
 * `memory.` that the SQL analysis did not report. `temp.main.orders` is the
 * session's own `orders`, so it must not reach DuckDB unseen. (An unseen
 * `main.` or `system.` reads nothing: it is an error in DuckDB.) A cheap filter
 * for asking the parser, which then decides.
 */
export function mayNameOwnTables(sql: string): boolean {
  return /\b(?:temp|memory)"?(?:\s|--[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*\./i.test(sql);
}

/** DuckDB's parse tree of a statement (`json_serialize_sql`). */
export type ParseTree = Record<string, unknown>;

interface Edit {
  /** Byte offsets in the UTF-8 text, `end` exclusive. */
  start: number;
  end: number;
  text: string;
}

/**
 * The statement with the reserved names replaced; the same string when it has
 * none. Throws when DuckDB cannot parse it or a name is not where it says.
 */
export async function withoutReservedNames(sql: string, parse: (sql: string) => Promise<ParseTree>): Promise<string> {
  const tree = await parsed(sql, parse);
  const text = Buffer.from(sql, 'utf8');
  const edits = new Map<number, Edit>();
  /** Checks the identifier at the reported position and records what replaces it. */
  const edit = (node: ParseTree, name: string, replacement: (written: string) => string) => {
    const at = Number(node.query_location);
    const written = identifierAt(text, at);
    if (!written || lower(written.name) !== lower(name)) throw unreadable('a table name is not where the parser reports it');
    edits.set(at, { start: at, end: written.end, text: replacement(text.toString('utf8', at, written.end)) });
  };

  // The tree is changed along with the text: it is what the new text has to parse to
  const tables = new Set<string>();
  for (const node of nodesOf(tree)) {
    // They read the table whose name is in a string or an expression, which no position leads to
    if (/^query(?:_table)?$/i.test(String(node.function_name ?? ''))) throw unreadable(`${String(node.function_name)}() hides the table it reads`);
    if (node.type !== 'BASE_TABLE') continue;
    const [catalog, schema, table] = [node.catalog_name, node.schema_name, node.table_name].map((n) => String(n ?? ''));
    if (!hasReservedName({ database: catalog || null, schema: schema || null })) continue;
    if (catalog) {
      tables.add(keyOf([catalog, schema, table]));
      node.catalog_name = catalogOf(catalog);
      edit(node, catalog, () => `"${catalogOf(catalog)}"`);
    } else {
      node.catalog_name = OWN_CATALOG;
      edit(node, schema, (written) => `"${OWN_CATALOG}".${written}`);
    }
  }
  if (tables.size > 0) {
    // `main.sales.orders.id`: a column with the full name of its table
    for (const node of nodesOf(tree)) {
      refuseInStarLists(node, tables);
      const names = node.column_names;
      if (!Array.isArray(names) || names.length < 4 || !tables.has(keyOf(names.slice(0, 3)))) continue;
      const catalog = String(names[0]);
      node.column_names = [catalogOf(catalog), ...names.slice(1)];
      edit(node, catalog, () => `"${catalogOf(catalog)}"`);
    }
  }
  if (edits.size === 0) return sql;

  const rewritten = applyEdits(text, [...edits.values()]);
  if (shapeOf(await parsed(rewritten, parse)) !== shapeOf(tree)) throw unreadable('replacing the name changes the statement');
  return rewritten;
}

/**
 * DuckDB's text about a statement of `withoutReservedNames`, with the real
 * names and the `^` still under the same place. A quote of the statement that
 * DuckDB cut short may hold half an alias, so it is left out.
 */
export function withRealNames(message: string): string {
  const lines = message.replace(/\n+LINE \d+: (?:\.\.\..*|.*\.\.\.)(?:\n\s*\^\s*)?$/, '').split('\n');
  return lines
    .map((line, i) => {
      if (/^\s*\^\s*$/.test(line) && i > 0) {
        const caret = line.indexOf('^');
        return `${' '.repeat(realNamesIn(lines[i - 1].slice(0, caret)).length)}^`;
      }
      return realNamesIn(line);
    })
    .join('\n');
}

function realNamesIn(text: string): string {
  return text
    .replace(/"__knecta_lake_(main|temp|system|memory)"|__knecta_lake_(main|temp|system|memory)/gi, (_m, quoted, bare) => quoted ?? bare)
    .replace(/"memory"\.(?="?(?:temp|system|memory)"?\.)/gi, '');
}

// ─── Helpers ───

interface QualifiedColumn {
  catalog?: string;
  schema?: string;
  table?: string;
  column?: string;
}

/**
 * `* EXCLUDE (main.sales.orders.id)` and `* RENAME (main.sales.orders.id AS k)`:
 * the tree has these names without a position, so they cannot be replaced, and
 * DuckDB ignores a RENAME of a name it does not know.
 */
function refuseInStarLists(node: ParseTree, tables: Set<string>): void {
  const ofTable = (c: QualifiedColumn) => tables.has(keyOf([c.catalog ?? '', c.schema ?? '', c.table ?? '']));
  const refuse = (list: string, c: QualifiedColumn, as = '') => {
    const full = [c.catalog, c.schema, c.table, c.column].join('.');
    throw new Error(
      `${list} (${full}${as}) cannot name the column with its full table name, because DuckDB reserves the name "${c.catalog}". ` +
        `Write the column alone: ${list} (${shown(c.column)}${as})`,
    );
  };
  for (const column of (node.qualified_exclude_list ?? []) as QualifiedColumn[]) {
    if (ofTable(column)) refuse('EXCLUDE', column);
  }
  for (const { key, value } of (node.rename_list ?? []) as Array<{ key: QualifiedColumn; value: string }>) {
    if (ofTable(key)) refuse('RENAME', key, ` AS ${shown(value)}`);
  }
}

/** A name as a statement can write it. */
const shown = (name = ''): string => (/^[a-z_][a-z0-9_]*$/i.test(name) ? name : `"${name.replace(/"/g, '""')}"`);

function unreadable(reason: string): Error {
  return new Error(
    'A table of this statement is in a bucket, container or folder called main, temp, system or memory, which DuckDB reserves, ' +
      `and the statement could not be prepared for it (${reason}). Write it as a plain SELECT with the table as "database"."schema"."table" and an alias`,
  );
}

async function parsed(sql: string, parse: (sql: string) => Promise<ParseTree>): Promise<ParseTree> {
  const tree = await parse(sql);
  if (tree.error === true) {
    const message = String(tree.error_message ?? 'unknown');
    // In DuckDB's words, which the error classes read
    throw tree.error_type === 'parser' ? new Error(`Parser Error: ${message}`) : unreadable(message);
  }
  return tree;
}

const keyOf = (names: unknown[]): string => JSON.stringify(names.map((n) => lower(String(n))));

/** Every object of the tree. */
function* nodesOf(value: unknown): Generator<ParseTree> {
  if (value === null || typeof value !== 'object') return;
  if (!Array.isArray(value)) yield value as ParseTree;
  for (const child of Object.values(value)) yield* nodesOf(child);
}

/** The tree without positions, which move when a name gets longer. */
const shapeOf = (tree: ParseTree): string => JSON.stringify(tree, (key, value) => (key === 'query_location' ? undefined : value));

/** The identifier that starts at a byte offset, quoted or bare. */
function identifierAt(text: Buffer, at: number): { name: string; end: number } | null {
  if (!Number.isSafeInteger(at) || at < 0 || at >= text.length) return null;
  const match = /^(?:"((?:[^"]|"")+)"|([A-Za-z_\u0080-\uffff][A-Za-z0-9_$\u0080-\uffff]*))/.exec(text.toString('utf8', at));
  if (!match) return null;
  return { name: match[1]?.replace(/""/g, '"') ?? match[2], end: at + Buffer.byteLength(match[0], 'utf8') };
}

function applyEdits(text: Buffer, edits: Edit[]): string {
  const parts: Buffer[] = [];
  let done = 0;
  for (const { start, end, text: replacement } of edits.sort((a, b) => a.start - b.start)) {
    parts.push(text.subarray(done, start), Buffer.from(replacement, 'utf8'));
    done = end;
  }
  return Buffer.concat([...parts, text.subarray(done)]).toString('utf8');
}
