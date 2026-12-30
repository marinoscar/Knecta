/**
 * QDS.5 (#671; docs/research/datasets-from-a-query.md, section 13): the part
 * of a source's catalog the AI sees when it drafts a dataset query. Pure: no
 * I/O, no logging.
 *
 * Names only: tables, columns, data types, declared keys, foreign keys and
 * catalog comments. No function here takes a row, a sample or a statistic, so
 * no data value can reach the prompt through it.
 *
 * The tables are chosen in code, in this order, up to `MAX_DRAFT_TABLES` and
 * `DRAFT_CATALOG_TOKEN_BUDGET`: the tables the current query reads, the
 * tables whose name or column names match words of the request, the tables
 * one foreign key away from those, then the rest of the catalog while there
 * is room. When no table fits whole, tables are shown shortened.
 */
import type { ColumnInfo, ForeignKeyInfo } from '../../connections/drivers/driver.interface';

/** Most tables in one draft prompt (record, section 7). */
export const MAX_DRAFT_TABLES = 40;
/** Size of the catalog block of one draft prompt, in tokens (characters ÷ 4). */
export const DRAFT_CATALOG_TOKEN_BUDGET = 12_000;
const CHARS_PER_TOKEN = 4;
/** Columns of one table in the prompt; the rest are counted, not listed. */
export const MAX_COLUMNS_PER_TABLE = 150;
/** A catalog comment is a hint; a longer one is cut. */
const MAX_COMMENT_LENGTH = 300;

/** One table of the catalog. `columns` is absent when they were not read. */
export interface DraftCatalogTable {
  schema: string;
  table: string;
  type: 'TABLE' | 'VIEW';
  comment?: string | null;
  columns?: readonly Pick<ColumnInfo, 'name' | 'dataType' | 'isNullable' | 'isPrimaryKey' | 'comment'>[];
  /** Declared unique constraints, one column list each. */
  uniqueKeys?: readonly (readonly string[])[];
  /**
   * #676: what a query over several sources writes in front of `schema.table`
   * for a table of this source (`shop.`, or `lake.raw.` where the source covers
   * several databases). Absent for a query over one source.
   */
  prefix?: string;
}

export type DraftTableReason = 'current_query' | 'request' | 'foreign_key' | 'catalog';

export interface RankedTable {
  table: DraftCatalogTable;
  reason: DraftTableReason;
}

const lc = (s: string) => s.toLowerCase();
export const draftTableKey = (t: { schema: string; table: string }) => `${lc(t.schema)}.${lc(t.table)}`;

// ─── Words ───────────────────────────────────────────────────────────────────

/** Words that say nothing about which table is meant. */
const STOP_WORDS = new Set(
  (
    'the and for with from that this these those all each every per show list give get add want need only their its his her have has had are was were ' +
    'who which what where when not any one two into out new dataset datasets table tables column columns query data also include including remove ' +
    'please make use using can you should would could will how many much more most less than then them they our out but about between over under'
  ).split(' '),
);

/** A word without its plural ending, so "customers" finds `customer`. */
function stem(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(ss|us|is)$/.test(word)) return word;
  if (/(ches|shes|xes|sses|zes)$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
}

/** The parts of a name: `order_items`, `OrderItems` and `order-items` are `order` and `item`. */
function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2)
    .map(stem);
}

/** The words of the request that can name a table or a column, each once. */
export function requestWords(...texts: readonly (string | null | undefined)[]): string[] {
  const words = new Set<string>();
  for (const text of texts) {
    for (const token of nameTokens(text ?? '')) {
      if (token.length >= 3 && !STOP_WORDS.has(token)) words.add(token);
    }
  }
  return [...words];
}

// ─── Choice ──────────────────────────────────────────────────────────────────

interface Match {
  inName: Set<string>;
  inColumns: Set<string>;
}

function matchOf(table: DraftCatalogTable, words: ReadonlySet<string>): Match {
  const hit = (names: readonly string[]) => new Set(names.flatMap(nameTokens).filter((t) => words.has(t)));
  return {
    inName: hit([table.table, table.comment ?? '']),
    inColumns: hit((table.columns ?? []).map((c) => c.name)),
  };
}

/**
 * How well each table matches the words. A word that many tables hold (`id`,
 * `name`) counts for little; a table name counts three times a column name.
 */
function scores(tables: readonly DraftCatalogTable[], words: readonly string[]): Map<string, number> {
  const wordSet = new Set(words);
  const matches = tables.map((t) => matchOf(t, wordSet));
  const tablesWith = new Map<string, number>();
  for (const m of matches) {
    for (const w of new Set([...m.inName, ...m.inColumns])) tablesWith.set(w, (tablesWith.get(w) ?? 0) + 1);
  }
  const weight = (w: string) => Math.log(1 + tables.length / (tablesWith.get(w) ?? 1));
  const out = new Map<string, number>();
  tables.forEach((t, i) => {
    let score = 0;
    for (const w of matches[i].inName) score += 3 * weight(w);
    for (const w of matches[i].inColumns) if (!matches[i].inName.has(w)) score += weight(w);
    if (score > 0) out.set(draftTableKey(t), score);
  });
  return out;
}

export interface RankInput {
  tables: readonly DraftCatalogTable[];
  /** `schema.table` in lower case of the tables the current query reads. */
  queryTables: ReadonlySet<string>;
  words: readonly string[];
  foreignKeys: readonly ForeignKeyInfo[];
  /** `schema.table` in lower case of the model's table datasets: first among the rest. */
  modelTables?: ReadonlySet<string>;
}

/**
 * Every table of the catalog in the order it enters the prompt, with why. The
 * order within a group is the catalog's, except for request matches (best
 * first), so the same input gives the same prompt.
 */
export function rankTables(input: RankInput): RankedTable[] {
  const { tables, queryTables, words, foreignKeys } = input;
  const byKey = new Map(tables.map((t) => [draftTableKey(t), t]));
  const out: RankedTable[] = [];
  const taken = new Set<string>();
  const take = (key: string, reason: DraftTableReason) => {
    const table = byKey.get(key);
    if (!table || taken.has(key)) return;
    taken.add(key);
    out.push({ table, reason });
  };

  for (const t of tables) if (queryTables.has(draftTableKey(t))) take(draftTableKey(t), 'current_query');
  const score = scores(tables, words);
  // A stable sort: equal scores keep the catalog's order
  for (const [key] of [...score].sort((a, b) => b[1] - a[1])) take(key, 'request');

  const anchors = out.map((r) => draftTableKey(r.table));
  const neighbours = new Map<string, string[]>();
  const link = (a: string, b: string) => neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
  for (const fk of foreignKeys) {
    const from = draftTableKey({ schema: fk.fromSchema, table: fk.fromTable });
    const to = draftTableKey({ schema: fk.toSchema, table: fk.toTable });
    link(from, to);
    link(to, from);
  }
  for (const anchor of anchors) for (const key of neighbours.get(anchor) ?? []) take(key, 'foreign_key');

  for (const t of tables) if (input.modelTables?.has(draftTableKey(t))) take(draftTableKey(t), 'catalog');
  for (const t of tables) take(draftTableKey(t), 'catalog');
  return out;
}

// ─── Text ────────────────────────────────────────────────────────────────────

const oneLine = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_COMMENT_LENGTH ? `${flat.slice(0, MAX_COMMENT_LENGTH - 1)}…` : flat;
};

const columnList = (columns: readonly string[]) => `(${columns.join(', ')})`;

/** The foreign keys that start or end at the table, as `(a) -> schema.table (b)` lines. */
function foreignKeyLines(table: DraftCatalogTable, foreignKeys: readonly ForeignKeyInfo[]): string[] {
  const key = draftTableKey(table);
  // A foreign key stays inside its source: both ends are written the same way
  const prefix = table.prefix ?? '';
  const lines: string[] = [];
  for (const fk of foreignKeys) {
    if (draftTableKey({ schema: fk.fromSchema, table: fk.fromTable }) === key) {
      lines.push(`  foreign key: ${columnList(fk.fromColumns)} -> ${prefix}${fk.toSchema}.${fk.toTable} ${columnList(fk.toColumns)}`);
    } else if (draftTableKey({ schema: fk.toSchema, table: fk.toTable }) === key) {
      lines.push(`  referenced by: ${prefix}${fk.fromSchema}.${fk.fromTable} ${columnList(fk.fromColumns)} -> ${columnList(fk.toColumns)}`);
    }
  }
  return lines;
}

/** One table as the prompt shows it. */
export function tableBlock(table: DraftCatalogTable, foreignKeys: readonly ForeignKeyInfo[] = []): string {
  const columns = table.columns ?? [];
  const comment = table.comment ? oneLine(table.comment) : '';
  const primaryKey = columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
  const shown = columns.slice(0, MAX_COLUMNS_PER_TABLE);
  return [
    `${table.prefix ?? ''}${table.schema}.${table.table} (${table.type === 'VIEW' ? 'view' : 'table'})${comment ? `: ${comment}` : ''}`,
    primaryKey.length > 0 ? `  primary key: ${columnList(primaryKey)}` : null,
    ...(table.uniqueKeys ?? []).filter((k) => k.length > 0).map((k) => `  unique: ${columnList(k)}`),
    ...foreignKeyLines(table, foreignKeys),
    '  columns:',
    ...shown.map((c) => `    ${c.name} ${c.dataType}${c.isNullable ? '' : ' not null'}${c.comment ? ` -- ${oneLine(c.comment)}` : ''}`),
    columns.length > shown.length ? `    (${columns.length - shown.length} more columns not listed)` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/** The fewest columns a shortened table shows: with less it is left out. */
const MIN_SHORT_COLUMNS = 3;

/**
 * One table in at most `maxLength` characters: its name, keys and foreign
 * keys, then as many columns as fit, by name and type only, and how many are
 * left out. Null when the header and `MIN_SHORT_COLUMNS` columns do not fit.
 */
export function shortTableBlock(table: DraftCatalogTable, foreignKeys: readonly ForeignKeyInfo[], maxLength: number): string | null {
  const columns = table.columns ?? [];
  const primaryKey = columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
  const head = [
    `${table.prefix ?? ''}${table.schema}.${table.table} (${table.type === 'VIEW' ? 'view' : 'table'})`,
    primaryKey.length > 0 ? `  primary key: ${columnList(primaryKey)}` : null,
    ...foreignKeyLines(table, foreignKeys),
    '  columns (names and types only):',
  ].filter((line) => line !== null);
  const more = (left: number) => `    (${left} more columns not listed)`;
  const lines: string[] = [];
  let length = head.join('\n').length;
  for (const c of columns.slice(0, MAX_COLUMNS_PER_TABLE)) {
    const line = `    ${c.name} ${c.dataType}`;
    const left = columns.length - lines.length - 1;
    if (length + 1 + line.length + (left > 0 ? 1 + more(left).length : 0) > maxLength) break;
    lines.push(line);
    length += 1 + line.length;
  }
  if (lines.length < Math.min(MIN_SHORT_COLUMNS, columns.length)) return null;
  if (columns.length > lines.length) lines.push(more(columns.length - lines.length));
  return [...head, ...lines].join('\n');
}

export interface DraftCatalogText {
  /** The catalog block of the prompt; empty when no table fits. */
  text: string;
  /** The tables in the block, as `schema.table`, in prompt order. */
  considered: string[];
  /** The same tables by schema and name. */
  tables: { schema: string; table: string }[];
  /** Tables of the catalog that are not in the block. */
  omitted: number;
  /** Tables of the block that are shown by column name and type only, some without all their columns. */
  shortened: number;
}

/**
 * The catalog block within the limits. Every table of `ranked` counts: one
 * whose columns were not read (beyond the read limit, or a failed read)
 * cannot be shown and is omitted; a table that does not fit is left out and
 * smaller ones after it may still enter. A table the current query reads
 * enters even when it goes over the size (never over the table count).
 *
 * When no table fits whole, the first ones are shown shortened
 * (`shortTableBlock`), each in at most half of the room that is left, so the
 * model never gets an empty catalog while there are columns to show.
 */
export function catalogText(
  ranked: readonly RankedTable[],
  foreignKeys: readonly ForeignKeyInfo[] = [],
  limits: { maxTables?: number; tokenBudget?: number } = {},
): DraftCatalogText {
  const maxTables = limits.maxTables ?? MAX_DRAFT_TABLES;
  const budget = (limits.tokenBudget ?? DRAFT_CATALOG_TOKEN_BUDGET) * CHARS_PER_TOKEN;
  const blocks: string[] = [];
  const considered: string[] = [];
  const tables: { schema: string; table: string }[] = [];
  let used = 0;
  let shortened = 0;
  const add = (table: DraftCatalogTable, block: string) => {
    blocks.push(block);
    considered.push(`${table.prefix ?? ''}${table.schema}.${table.table}`);
    tables.push({ schema: table.schema, table: table.table });
    used += block.length + 2;
  };
  const readable = ranked.filter(({ table }) => (table.columns?.length ?? 0) > 0);
  for (const { table, reason } of readable) {
    if (considered.length >= maxTables) break;
    const block = tableBlock(table, foreignKeys);
    if (used + block.length > budget && reason !== 'current_query') continue;
    add(table, block);
  }
  if (considered.length === 0) {
    for (const { table } of readable) {
      if (considered.length >= maxTables) break;
      const room = budget - used;
      const block = shortTableBlock(table, foreignKeys, Math.floor(room / 2));
      if (!block) continue;
      add(table, block);
      shortened += 1;
    }
  }
  return { text: blocks.join('\n\n'), considered, tables, omitted: ranked.length - considered.length, shortened };
}

// ─── Tables of a text that does not parse ────────────────────────────────────

/**
 * Every `schema.table` pair a text may name, read without a grammar: for a
 * current query that does not parse, so that its tables still come first.
 * Quotes are ignored and each neighbouring pair of a dotted name counts, so
 * `alias.column` is in the list too: the caller keeps the pairs that are
 * tables of the catalog.
 */
export function tableNamesIn(sql: string): { schema: string; table: string }[] {
  const out = new Map<string, { schema: string; table: string }>();
  const text = sql.slice(0, 200_000).replace(/["`[\]]/g, '');
  for (const [dotted] of text.matchAll(/[\p{L}\p{N}_$]+(?:\s*\.\s*[\p{L}\p{N}_$]+)+/gu)) {
    // The names of the dotted name, not a dataset source: SQL text as a person typed it
    const parts = dotted.match(/[\p{L}\p{N}_$]+/gu) ?? [];
    for (let i = 0; i + 1 < parts.length; i += 1) {
      const pair = { schema: parts[i], table: parts[i + 1] };
      out.set(draftTableKey(pair), pair);
    }
  }
  return [...out.values()];
}

// ─── Names for a suggestion ──────────────────────────────────────────────────

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** The catalog table nearest to a name that is not there: the same table in another schema, else the closest spelling. */
export function nearestTable(asked: { schema: string; table: string }, tables: readonly { schema: string; table: string }[]): string | undefined {
  const sameName = tables.filter((t) => lc(t.table) === lc(asked.table));
  if (sameName.length === 1) return `${sameName[0].schema}.${sameName[0].table}`;
  if (sameName.length > 1) return undefined;
  const want = draftTableKey(asked);
  let best: { name: string; distance: number } | undefined;
  for (const t of tables) {
    const distance = editDistance(want, draftTableKey(t));
    if (!best || distance < best.distance) best = { name: `${t.schema}.${t.table}`, distance };
  }
  return best && best.distance <= Math.max(2, Math.floor(want.length / 4)) ? best.name : undefined;
}

// ─── Changed lines ───────────────────────────────────────────────────────────

/** Above this many line pairs the comparison is by line content alone. */
const MAX_DIFF_CELLS = 1_000_000;

/**
 * The lines of `next` that are not in `previous`, from 1: what a refinement
 * changed or added. Lines are compared without trailing white space; removed
 * lines have no place in the new text and are not reported.
 */
export function changedLines(previous: string, next: string): { line: number }[] {
  const norm = (text: string) => text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  const a = norm(previous);
  const b = norm(next);
  // Very long texts: a line is changed when the previous text has no such line
  if (a.length * b.length > MAX_DIFF_CELLS) {
    const before = new Set(a);
    return b.flatMap((line, index) => (before.has(line) ? [] : [{ line: index + 1 }]));
  }
  // Longest common subsequence of lines, from the end
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const changed: { line: number }[] = [];
  let i = 0;
  let j = 0;
  while (j < b.length) {
    if (i < a.length && a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1]) {
      i += 1;
    } else {
      changed.push({ line: j + 1 });
      j += 1;
    }
  }
  return changed;
}
