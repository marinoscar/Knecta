/**
 * Plain `pg_dump` scripts of public packs, read without `psql` (BM.21, #258).
 *
 * Both BIRD Mini-Dev (PostgreSQL) and LiveSQLBench ship plain dumps that
 * `psql -f` would load: `SET` lines, `CREATE TABLE public.…`, `COPY … FROM
 * stdin` blocks and constraints. The API has no `psql`, and the `pg` driver
 * cannot stream `COPY FROM STDIN`, so this parser turns a dump into
 * statements the driver can run:
 *
 * - every `public.<name>` becomes `"<schema>"."<prefix><name>"`, so the pack
 *   loads into its own schema, and several source databases whose names
 *   collide (LiveSQLBench) can share it through a per-database prefix;
 *   constraint and index names get the prefix too (they are unique per schema);
 * - `COPY` blocks become batched multi-row `INSERT`s of text literals (the
 *   column types convert them, as `COPY` would);
 * - ownership, grants, extensions and `psql` meta-commands are dropped: the
 *   Knecta user owns everything and the read-only login gets SELECT later.
 *
 * Data never reaches a log: errors name the statement kind and table only.
 */

export interface DumpRewrite {
  /** Target schema (created by the loader). */
  schema: string;
  /** Prefix for every object name of this dump ('' for none). */
  prefix: string;
}

export type DumpItem =
  | { kind: 'ddl'; sql: string; createsTable: string | null }
  | { kind: 'insert'; sql: string; table: string; rows: number };

const IDENT = '"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*';

/** `"<inner>"` of an identifier as written (quoted or not; unquoted folds to lower case). */
function identText(id: string): string {
  return id.startsWith('"') ? id.slice(1, -1).replace(/""/g, '"') : id.toLowerCase();
}

export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** The final name of an object: prefix plus its name, at most 63 bytes as PostgreSQL keeps. */
export function prefixedName(prefix: string, id: string): string {
  return `${prefix}${identText(id)}`.slice(0, 63);
}

/** Rewrite the object names of one DDL statement. */
export function rewriteDdl(sql: string, rw: DumpRewrite): string {
  const schema = quoteIdentifier(rw.schema);
  let out = sql.replace(new RegExp(`\\bpublic\\.(${IDENT})`, 'g'), (_m, id: string) => `${schema}.${quoteIdentifier(prefixedName(rw.prefix, id))}`);
  if (rw.prefix) {
    out = out
      .replace(new RegExp(`\\bCONSTRAINT\\s+(${IDENT})`, 'gi'), (_m, id: string) => `CONSTRAINT ${quoteIdentifier(prefixedName(rw.prefix, id))}`)
      .replace(
        new RegExp(`\\bCREATE\\s+(UNIQUE\\s+)?INDEX\\s+(${IDENT})\\s+ON\\b`, 'gi'),
        (_m, unique: string | undefined, id: string) => `CREATE ${unique ?? ''}INDEX ${quoteIdentifier(prefixedName(rw.prefix, id))} ON`,
      );
  }
  return out;
}

/** Statements dropped from a dump: ownership, privileges, extensions, schema `public` itself. */
const DROPPED = [
  /^ALTER\s[\s\S]*\bOWNER\s+TO\s/i,
  /^GRANT\s/i,
  /^REVOKE\s/i,
  /^(CREATE|COMMENT\s+ON|DROP)\s+EXTENSION\b/i,
  /^COMMENT\s+ON\s+SCHEMA\b/i,
  /^(CREATE|ALTER|DROP)\s+SCHEMA\b/i,
  /^SET\s+default_table_access_method\b/i,
  /^SELECT\s+pg_catalog\.set_config\('search_path'/i,
];

export function isDropped(statement: string): boolean {
  const s = statement.trim();
  return DROPPED.some((re) => re.test(s));
}

/** One field of `COPY` text format: `\N` is NULL; backslash escapes decoded. */
export function decodeCopyField(field: string): string | null {
  if (field === '\\N') return null;
  if (!field.includes('\\')) return field;
  let out = '';
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    if (ch !== '\\' || i === field.length - 1) {
      out += ch;
      continue;
    }
    const next = field[++i];
    switch (next) {
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'v':
        out += '\v';
        break;
      case 'x': {
        const hex = /^[0-9a-fA-F]{1,2}/.exec(field.slice(i + 1));
        if (hex) {
          out += String.fromCharCode(parseInt(hex[0], 16));
          i += hex[0].length;
        } else {
          out += 'x';
        }
        break;
      }
      default:
        if (next >= '0' && next <= '7') {
          const oct = /^[0-7]{1,3}/.exec(field.slice(i))![0];
          out += String.fromCharCode(parseInt(oct, 8));
          i += oct.length - 1;
        } else {
          out += next;
        }
    }
  }
  return out;
}

export function sqlTextLiteral(value: string | null): string {
  return value === null ? 'NULL' : `'${value.replace(/'/g, "''")}'`;
}

const COPY_HEADER = new RegExp(`^COPY\\s+((?:${IDENT})(?:\\.(?:${IDENT}))?)\\s*\\((.*)\\)\\s+FROM\\s+stdin;\\s*$`, 'is');

/** Dollar-quote tags opened or closed on a line (`$$`, `$body$`). */
function dollarTags(line: string): number {
  return (line.match(/\$[A-Za-z_]*\$/g) ?? []).length;
}

/**
 * Turn the lines of a plain dump into DDL statements and batched INSERTs.
 * `batchRows` rows per INSERT.
 */
export async function* parsePgDump(lines: AsyncIterable<string>, rw: DumpRewrite, batchRows = 500): AsyncIterable<DumpItem> {
  let buffer: string[] = [];
  let dollarOpen = false;
  let copy: { table: string; columns: string; rows: string[] } | null = null;
  let copied = 0;

  const flushCopy = (): DumpItem | null => {
    if (!copy || copy.rows.length === 0) return null;
    const item: DumpItem = {
      kind: 'insert',
      table: copy.table,
      rows: copy.rows.length,
      sql: `INSERT INTO ${copy.table} (${copy.columns}) VALUES\n${copy.rows.join(',\n')}`,
    };
    copy.rows = [];
    return item;
  };

  for await (const line of lines) {
    if (copy) {
      if (line === '\\.') {
        const item = flushCopy();
        if (item) yield item;
        copy = null;
        continue;
      }
      const fields = line.split('\t').map(decodeCopyField);
      copy.rows.push(`(${fields.map(sqlTextLiteral).join(', ')})`);
      copied++;
      if (copy.rows.length >= batchRows) {
        const item = flushCopy();
        if (item) yield item;
      }
      continue;
    }
    if (buffer.length === 0) {
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('--')) continue;
      // psql meta-commands (\connect, \restrict, ...): not SQL
      if (trimmed.startsWith('\\')) continue;
    }
    buffer.push(line);
    if (dollarTags(line) % 2 === 1) dollarOpen = !dollarOpen;
    if (dollarOpen || !line.trimEnd().endsWith(';')) continue;

    const statement = buffer.join('\n').trim();
    buffer = [];
    if (isDropped(statement)) continue;
    const rewritten = rewriteDdl(statement, rw);
    const header = COPY_HEADER.exec(rewritten);
    if (header) {
      copy = { table: header[1], columns: header[2], rows: [] };
      continue;
    }
    if (/^COPY\b[\s\S]*\bFROM\s+stdin\b/i.test(rewritten)) {
      throw new Error('Unsupported COPY statement in the dump (only COPY <table> (<columns>) FROM stdin is read)');
    }
    const created = new RegExp(`^CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:${IDENT})\\.(${IDENT})`, 'i').exec(rewritten);
    yield { kind: 'ddl', sql: rewritten, createsTable: created ? identText(created[1]) : null };
  }
  if (copy) throw new Error(`The dump ended inside the data of ${copy.table} (after ${copied} rows)`);
  const tail = buffer.join('\n').trim();
  if (tail && !isDropped(tail)) yield { kind: 'ddl', sql: rewriteDdl(tail, rw), createsTable: null };
}
