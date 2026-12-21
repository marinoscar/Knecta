/**
 * Frozen schema dump of a suite database (BM.18, #255;
 * docs/specs/BENCHMARKS.md §14).
 *
 * What the schema-only control arm is told about the warehouse: tables,
 * columns, types and the keys the DDL declares (primary keys, unique keys,
 * foreign keys). Nothing else: no descriptions, no relationships the database
 * does not declare, no metrics, no values. Built from the pack's DDL by a
 * pure, deterministic function and stored with the pack
 * (`packs/<key>/schema-dump.txt`), so the dump is versioned with the suite
 * and is part of its fingerprint. Changing the format changes what "schema
 * only" means: raise `SCHEMA_DUMP_FORMAT` and the suite version.
 */

/** Version of the dump format; printed in the dump's first line. */
export const SCHEMA_DUMP_FORMAT = 1;

interface DumpColumn {
  name: string;
  type: string;
  notNull: boolean;
}

interface DumpTable {
  name: string;
  columns: DumpColumn[];
  primaryKey: string[];
  unique: string[][];
  foreignKeys: Array<{ columns: string[]; table: string; refColumns: string[] }>;
}

/** Removes `--` line comments and block comments (the DDL has no string literals holding them). */
function stripComments(sql: string): string {
  return sql
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, '');
}

/** Splits on commas outside parentheses. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);
  return parts.map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

const unquote = (id: string) => id.trim().replace(/^"(.*)"$/, '$1');
const columnList = (list: string) => list.split(',').map(unquote);

const REFERENCES = /\bREFERENCES\s+([\w."]+)\s*\(([^)]*)\)/i;
const COLUMN_KEYWORDS = /\s+(?:NOT\s+NULL|NULL|PRIMARY\s+KEY|UNIQUE|REFERENCES|DEFAULT|CHECK|CONSTRAINT|COLLATE)\b/i;

function parseTable(name: string, body: string): DumpTable {
  const table: DumpTable = { name, columns: [], primaryKey: [], unique: [], foreignKeys: [] };
  for (const raw of splitTopLevel(body)) {
    const item = raw.replace(/^CONSTRAINT\s+[\w"]+\s+/i, '');
    let m: RegExpMatchArray | null;
    if ((m = item.match(/^PRIMARY\s+KEY\s*\(([^)]*)\)$/i))) {
      table.primaryKey = columnList(m[1]);
    } else if ((m = item.match(/^UNIQUE\s*\(([^)]*)\)$/i))) {
      table.unique.push(columnList(m[1]));
    } else if ((m = item.match(/^FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+([\w."]+)\s*\(([^)]*)\)/i))) {
      table.foreignKeys.push({ columns: columnList(m[1]), table: unquote(m[2]), refColumns: columnList(m[3]) });
    } else if (/^(?:CHECK|EXCLUDE)\b/i.test(item)) {
      // Not a key: left out of the dump.
    } else {
      m = item.match(/^("[^"]+"|\w+)\s+(.+)$/);
      if (!m) throw new Error(`Schema dump: cannot read "${item}" in table ${name}`);
      const column = unquote(m[1]);
      const rest = m[2];
      const keyword = rest.match(COLUMN_KEYWORDS);
      const type = (keyword ? rest.slice(0, keyword.index) : rest).trim();
      const constraints = keyword ? rest.slice(keyword.index) : '';
      table.columns.push({ name: column, type, notNull: /\bNOT\s+NULL\b/i.test(constraints) });
      if (/\bPRIMARY\s+KEY\b/i.test(constraints)) table.primaryKey = [column];
      if (/\bUNIQUE\b/i.test(constraints)) table.unique.push([column]);
      const ref = constraints.match(REFERENCES);
      if (ref) table.foreignKeys.push({ columns: [column], table: unquote(ref[1]), refColumns: columnList(ref[2]) });
    }
  }
  return table;
}

/** Tables of the DDL, in the order they are created. */
export function parseSchemaTables(schemaSql: string): DumpTable[] {
  const sql = stripComments(schemaSql);
  const tables: DumpTable[] = [];
  const create = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = create.exec(sql))) {
    // The body ends at the parenthesis that closes the one after the name.
    let depth = 1;
    let i = create.lastIndex;
    for (; i < sql.length && depth > 0; i++) {
      if (sql[i] === '(') depth++;
      if (sql[i] === ')') depth--;
    }
    if (depth !== 0) throw new Error(`Schema dump: unbalanced parentheses in table ${m[1]}`);
    tables.push(parseTable(m[1].split('.').map(unquote).join('.'), sql.slice(create.lastIndex, i - 1)));
    create.lastIndex = i;
  }
  return tables;
}

/**
 * The dump text: one block per table, in DDL order; columns in DDL order with
 * their declared type and NOT NULL; then the table's primary key, unique keys
 * and foreign keys. Ends with a newline.
 */
export function buildSchemaDump(schemaSql: string): string {
  const tables = parseSchemaTables(schemaSql);
  if (tables.length === 0) throw new Error('Schema dump: the DDL creates no table');
  const lines = [
    `# Schema dump, format ${SCHEMA_DUMP_FORMAT}: tables, columns, types and declared keys of the suite database.`,
  ];
  for (const t of tables) {
    lines.push('', `TABLE ${t.name}`);
    for (const c of t.columns) lines.push(`  ${c.name} ${c.type}${c.notNull ? ' NOT NULL' : ''}`);
    if (t.primaryKey.length > 0) lines.push(`  PRIMARY KEY (${t.primaryKey.join(', ')})`);
    for (const u of t.unique) lines.push(`  UNIQUE (${u.join(', ')})`);
    for (const fk of t.foreignKeys) {
      lines.push(`  FOREIGN KEY (${fk.columns.join(', ')}) REFERENCES ${fk.table} (${fk.refColumns.join(', ')})`);
    }
  }
  return `${lines.join('\n')}\n`;
}
