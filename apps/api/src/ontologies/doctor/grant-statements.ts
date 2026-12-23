/**
 * The read-access template of the `grant_read_access` treatment (OD.7, #575).
 * Pure: text for a person to read, change and run. Knecta never runs it.
 */
import { quoteIdent } from '../../discovery/table-profile-sql';

/** Stands for a role Knecta does not know. Never quoted, so the statement fails until a person replaces it. */
export const ROLE_PLACEHOLDER = '<role>';

export interface GrantConnection {
  dbType: string;
  userName: string | null;
  /** The role the connection names in its options (Snowflake); null when it names none. */
  role: string | null;
}

export interface GrantInput {
  dbType: string;
  /** Who gets the grant, from `granteeOf`. Null = the placeholder. */
  grantee: string | null;
  /** The dataset's source as the model writes it: `schema.table` or `database.schema.table`. */
  source: string;
  /** Only these columns are hidden; empty or absent = the whole table. */
  hiddenColumns?: readonly string[];
}

/** One name of a source: wholly quoted (`"a.b"`, `` `a` ``, `[a]`), or everything up to the next dot. */
const SOURCE_PART = /"((?:[^"]|"")*)"(?=\.|$)|`((?:[^`]|``)*)`(?=\.|$)|\[((?:[^\]]|\]\])*)\](?=\.|$)|([^.]+)(?=\.|$)/y;

/**
 * The names of a source, last one the table. Unlike `splitSource` it keeps a
 * quote character that is part of a name. Null when it is not one to three
 * names: which dots separate names is then unknown.
 */
function sourceNames(source: string): string[] | null {
  const text = source.trim();
  const names: string[] = [];
  for (let at = 0; at <= text.length; ) {
    SOURCE_PART.lastIndex = at;
    const m = SOURCE_PART.exec(text);
    const name = m && (m[1]?.replace(/""/g, '"') ?? m[2]?.replace(/``/g, '`') ?? m[3]?.replace(/\]\]/g, ']') ?? m[4]);
    if (!m || !name) return null;
    names.push(name);
    at += m[0].length + 1;
  }
  return names.length <= 3 ? names : null;
}

const quoted = (names: readonly string[]) => names.map(quoteIdent).join('.');

/** A Snowflake name that needs no quotes. Snowflake reads it without letter case, as it does the connection's role. */
const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_$]*$/;

/**
 * The grantee of a connection, ready to put in a statement; null when it is
 * not known. In PostgreSQL a user is a role; in Snowflake it is not, so only
 * the connection's role counts there.
 */
export function granteeOf({ dbType, userName, role }: GrantConnection): string | null {
  const name = (dbType === 'postgresql' ? userName : dbType === 'snowflake' ? role : null)?.trim();
  if (!name) return null;
  if (dbType === 'postgresql') return quoteIdent(name);
  if (PLAIN_NAME.test(name)) return name;
  const alreadyQuoted = /^"((?:[^"]|"")+)"$/.exec(name);
  return quoteIdent(alreadyQuoted ? alreadyQuoted[1].replace(/""/g, '"') : name);
}

/**
 * PostgreSQL: `USAGE` on the schema and `SELECT` on the table; with hidden
 * columns, `SELECT` on those columns only, since the table is already readable.
 *
 * Snowflake: `SELECT` on the table. It has no grant on a column, so hidden
 * columns give the same statement.
 *
 * Data lakes, and a source that cannot be read as a table name: a sentence.
 */
export function buildGrantStatement({ dbType, grantee, source, hiddenColumns = [] }: GrantInput): string {
  const names = sourceNames(source);
  const to = grantee ?? ROLE_PLACEHOLDER;
  switch (dbType) {
    case 'postgresql': {
      if (!names) break;
      // A grant names a table of the connected database: without the database
      const table = names.slice(-2);
      if (hiddenColumns.length > 0) return `GRANT SELECT (${hiddenColumns.map(quoteIdent).join(', ')}) ON ${quoted(table)} TO ${to};`;
      const usage = table.length === 2 ? `GRANT USAGE ON SCHEMA ${quoteIdent(table[0])} TO ${to};\n` : '';
      return `${usage}GRANT SELECT ON ${quoted(table)} TO ${to};`;
    }
    case 'snowflake':
      if (!names) break;
      return `GRANT SELECT ON TABLE ${quoted(names)} TO ROLE ${to};`;
    case 's3':
      return `Give the connection's access key permission to list and read the files of ${source} in the bucket.`;
    case 'azure_blob':
      return `Give the connection's identity permission to list and read the files of ${source} in the storage container.`;
  }
  return `Give the connection's user read access to ${source}.`;
}
