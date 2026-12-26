/**
 * Which source, database, schema and table a dataset refers to (#639,
 * docs/research/semantic-models-across-connections.md section 7). The only
 * file that takes a dataset `source` apart or puts one together;
 * `test/architecture/dataset-source.spec.ts` keeps it that way. Pure.
 *
 * `source` is `database.schema.table`. A part is bare unless it needs quotes;
 * a quoted part is in double quotes, with each `"` inside doubled. On reading,
 * a part in backticks or brackets is quoted too.
 *
 * A `source` may also be a query (#668, docs/research/datasets-from-a-query.md
 * section 6.1). `parseDatasetSource` says which: `table`, `query`, or `none`
 * for what names no table and is no query (one part, an empty part, an
 * unclosed quote); the caller says so, nothing is guessed. A text is
 * classified before it is split at dots, so a query is never read as a table.
 * Whether a query may run is decided by `dataset-query.ts`, never here.
 *
 * With one source, every dataset belongs to it. With several, the Knecta
 * extension value `source_key` says which; without it, the database in
 * `source` does when exactly one source of the model covers it.
 */
import { readKnectaExtension, setKnectaValues } from '../agent/osi/knecta-extensions';

/** The Knecta extension value of a table dataset that names its source. */
export const SOURCE_KEY_VALUE = 'source_key';
/** The Knecta extension value that marks a query dataset: `"query"`. Absent on a table dataset. */
export const SOURCE_KIND_VALUE = 'source_kind';
/** The Knecta extension value of a query dataset: every source its query reads. It has no `source_key`. */
export const SOURCE_KEYS_VALUE = 'source_keys';

/** A source of the model, as far as it takes to resolve a dataset (`ModelSource` fits). */
export interface SourceRef {
  key: string;
  connectionId: string;
  /** Null: whatever database the dataset's source names. */
  databaseName: string | null;
}

/** Where a table is, as far as it is known. */
export interface SourceScope {
  sourceKey?: string | null;
  database?: string | null;
}

export interface TableRef extends SourceScope {
  schema: string;
  table: string;
}

/** A dataset over one table or view. */
export interface DatasetSource {
  /** Null when it cannot be told which source the dataset belongs to. */
  sourceKey: string | null;
  connectionId: string | null;
  /** As `source` names it, else that of the source; null when neither does. */
  database: string | null;
  schema: string;
  table: string;
}

/** A dataset whose `source` is a query. */
export interface DatasetQuerySource {
  /** The sources the query reads; empty when that cannot be told. */
  sourceKeys: string[];
  /** Where it runs: on the connection of its one source, or in DuckDB over several. Derived, never stored. */
  engine: 'connection' | 'duckdb';
  /** The query: the `source` text as stored. */
  sql: string;
}

/** What the `source` of a dataset is. `none`: no table and no query, so not checkable and never guessed. */
export type ParsedSource = ({ kind: 'table' } & DatasetSource) | ({ kind: 'query' } & DatasetQuerySource) | { kind: 'none' };

/** One name of a `source`, and whether it can only be written in quotes. */
export interface SourcePart {
  name: string;
  quoted: boolean;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const lc = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase();

// ─── Reading and writing `source` ────────────────────────────────────────────

const CLOSING: Record<string, string> = { '"': '"', '`': '`', '[': ']' };

/**
 * The text reads as a query: after comments, spaces and opening parentheses it
 * starts with the word SELECT or WITH. `with.schema.table` is a name.
 */
function startsAsQuery(text: string): boolean {
  let at = 0;
  for (;;) {
    if (/[\s(]/.test(text[at] ?? '')) at += 1;
    else if (text.startsWith('--', at)) {
      const end = text.indexOf('\n', at);
      if (end < 0) return false;
      at = end + 1;
    } else if (text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2);
      if (end < 0) return false;
      at = end + 2;
    } else break;
  }
  return /^(select|with)(?![\w$.])/i.test(text.slice(at));
}

/** Not a name: a query, or a text in parentheses. Tested before a text is split at dots. */
const notAName = (text: string) => text.startsWith('(') || startsAsQuery(text);

/** The database of the model's sources the text starts with, the longest first. */
function leadingDatabase(text: string, databases: Iterable<string | null>): string | undefined {
  return [...databases]
    .filter((d): d is string => !!d && text.toLowerCase().startsWith(`${d.toLowerCase()}.`))
    .sort((a, b) => b.length - a.length)[0];
}

/** Every part of the text, or null when a quote is not closed or a part is empty. */
function splitParts(text: string): SourcePart[] | null {
  const parts: SourcePart[] = [];
  let at = 0;
  for (;;) {
    while (/\s/.test(text[at] ?? '')) at += 1;
    const close = CLOSING[text[at]];
    let name = '';
    if (close) {
      at += 1;
      for (; ; at += 1) {
        if (at >= text.length) return null;
        if (text[at] !== close) name += text[at];
        else if (text[at + 1] === close) {
          name += close;
          at += 1;
        } else break;
      }
      at += 1;
      while (/\s/.test(text[at] ?? '')) at += 1;
      if (at < text.length && text[at] !== '.') return null;
    } else {
      const dot = text.indexOf('.', at);
      const end = dot < 0 ? text.length : dot;
      name = text.slice(at, end).trim();
      at = end;
    }
    if (name === '') return null;
    parts.push({ name, quoted: close !== undefined });
    if (at >= text.length) return parts;
    at += 1;
  }
}

/**
 * The names of a `source`, the last one the table: one to three, or null.
 * `databases` are those of the model's sources: a source stored before names
 * were quoted, with a dot in its schema or table, is read by the database it
 * starts with.
 */
export function sourceParts(source: unknown, databases: Iterable<string | null> = []): SourcePart[] | null {
  if (typeof source !== 'string') return null;
  const text = source.trim();
  if (text === '') return null;
  const database = leadingDatabase(text, databases);
  // `Select Sales.dbo.t` is a table when `Select Sales` is a database of the model
  if (!database && notAName(text)) return null;
  const parts = splitParts(text);
  if (!parts || parts.length <= 3) return parts;
  if (!database || parts.some((p) => p.quoted)) return null;
  const rest = text.slice(database.length + 1);
  const dot = rest.indexOf('.');
  if (dot < 0) return null;
  return [text.slice(0, database.length), rest.slice(0, dot), rest.slice(dot + 1)].map((name, i) => ({ name, quoted: needsQuotes(name, i === 0) }));
}

/** `sourceParts` without the quoting. */
export function sourceNames(source: unknown, databases: Iterable<string | null> = []): string[] | null {
  return sourceParts(source, databases)?.map((p) => p.name) ?? null;
}

/** The first name is quoted too when the text would read as a query with it bare. */
const needsQuotes = (name: string, isFirst: boolean) =>
  /[."]/.test(name) || /^[`[]/.test(name) || name !== name.trim() || (isFirst && notAName(name));

/** Characters a statement is written with, and no name of a table has outside quotes. */
const SQL_CHARACTERS = /[;(),'=<>*]|--|\/\*/;
/** The words a statement that is not a query starts with. */
const STATEMENT_START =
  /^(delete|insert|update|merge|upsert|replace|drop|truncate|alter|create|grant|revoke|call|exec|execute|do|copy|set|reset|vacuum|analyze|attach|detach|install|load|export|import|pragma|use|begin|commit|rollback|lock|comment|refresh|explain|show|describe|values|table)\s/i;

/**
 * Why a `source` a person writes is not stored as the name of a table (#676):
 * it is neither names separated by dots, nor a query. `DELETE FROM shop.decoy`
 * split at its dot into two "names", and was stored and reported as valid;
 * nothing ever ran it, since a name reaches a database in quotes, but a
 * statement is not a dataset. A name that starts as a statement or holds a
 * character of SQL is written in quotes (`"update log".items`). Null when the text is a name; the
 * caller has ruled out a query. Reading a stored source does not use this.
 */
export function tableSourceProblem(source: unknown, databases: Iterable<string | null> = []): string | null {
  if (typeof source !== 'string' || source.trim() === '') return null;
  const parts = sourceParts(source, databases);
  if (!parts) return 'the source is neither the name of a table nor a query';
  const unquoted = parts.filter((p) => !p.quoted).map((p) => p.name);
  // A name may hold a space (`Sales.Order Lines`); a statement starts with its word and goes on after a space
  const statement = STATEMENT_START.test(source.trim()) && !parts[0].quoted;
  return statement || unquoted.some((name) => SQL_CHARACTERS.test(name))
    ? 'the source is neither the name of a table nor a read-only query; a name that reads as SQL is written in quotes'
    : null;
}

/** The `source` of a table. Without a database it names schema and table only. */
export function formatDatasetSource(ref: { database?: string | null; schema: string; table: string }): string {
  return [ref.database, ref.schema, ref.table]
    .filter((name): name is string => !!name)
    .map((name, i) => (needsQuotes(name, i === 0) ? `"${name.replace(/"/g, '""')}"` : name))
    .join('.');
}

/**
 * The `source` of a table given by its names, outermost first (the
 * `identifier` of Ossie 0.3); null when they are not one to three. Each is
 * known to be one name, so one that would read as SQL is quoted as well.
 */
export function sourceFromNames(names: readonly string[]): string | null {
  if (names.length < 1 || names.length > 3) return null;
  return names
    .map((name, i) => (needsQuotes(name, i === 0) || /\s/.test(name) || SQL_CHARACTERS.test(name) ? `"${name.replace(/"/g, '""')}"` : name))
    .join('.');
}

/** Both are a table and the same one, letter case included: source key, database, schema and table. */
export function sameTableSource(a: unknown, b: unknown, sources: readonly SourceRef[] = []): boolean {
  const table = datasetTable(a, sources);
  return table !== null && JSON.stringify(table) === JSON.stringify(datasetTable(b, sources));
}

// ─── The source of a dataset ─────────────────────────────────────────────────

/** The `source_key` a dataset states, or null. */
export function statedSourceKey(dataset: unknown): string | null {
  const value = readKnectaExtension(dataset)[SOURCE_KEY_VALUE];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** The `source_keys` a query dataset states; empty when it states none. */
export function statedSourceKeys(dataset: unknown): string[] {
  const value = readKnectaExtension(dataset)[SOURCE_KEYS_VALUE];
  return Array.isArray(value) ? [...new Set(value.filter((k): k is string => typeof k === 'string' && k.trim() !== ''))] : [];
}

/**
 * Whether the `source` of a dataset is a query, decided before the text is
 * split at dots: the extension says `source_kind: "query"`; or the text starts
 * as a query and is not a `database.schema.table` of a database of the model's
 * sources.
 */
export function isQueryDataset(dataset: unknown, sources: readonly SourceRef[] = []): boolean {
  if (!isObj(dataset) || typeof dataset.source !== 'string') return false;
  if (readKnectaExtension(dataset)[SOURCE_KIND_VALUE] === 'query') return true;
  const text = dataset.source.trim();
  return startsAsQuery(text) && !(leadingDatabase(text, databasesOf(sources)) && sourceParts(text, databasesOf(sources)));
}

/**
 * Reason code of a check that does not read a query dataset yet (#673 teaches
 * the relationship proof and the metric dry run to): the check is
 * `inconclusive` and sends nothing to the warehouse.
 */
export const QUERY_DATASET_NOT_SUPPORTED_YET = 'QUERY_DATASET_NOT_SUPPORTED_YET';

/** The sources a query dataset reads: those it states, else the one source of the model. */
function querySourceKeys(dataset: unknown, sources: readonly SourceRef[]): string[] {
  const stated = statedSourceKeys(dataset);
  if (stated.length > 0 || sources.length !== 1) return stated;
  return [sources[0].key];
}

/**
 * The source that covers a database: the one with exactly that database, else
 * the one that covers every database of its connection. Null when there is
 * none, or more than one.
 */
export function sourceCovering<T extends SourceRef>(database: string | null, sources: readonly T[]): T | null {
  if (!database) return null;
  const exact = sources.filter((s) => s.databaseName !== null && lc(s.databaseName) === lc(database));
  const matches = exact.length > 0 ? exact : sources.filter((s) => !s.databaseName);
  return matches.length === 1 ? matches[0] : null;
}

/** The database a `source` names; null when it names none. */
export function databaseOfSource(source: unknown, databases: Iterable<string | null> = []): string | null {
  const names = sourceNames(source, databases);
  return names?.length === 3 ? names[0] : null;
}

/** The source of the model a dataset belongs to; null when that cannot be told. */
export function sourceOfDataset<T extends SourceRef>(dataset: unknown, sources: readonly T[]): T | null {
  if (sources.length <= 1) return sources[0] ?? null;
  const key = statedSourceKey(dataset);
  if (key !== null) return sources.find((s) => s.key === key) ?? null;
  if (isQueryDataset(dataset, sources)) {
    // A query over one source belongs to it; over several, to none of them alone
    const keys = statedSourceKeys(dataset);
    return keys.length === 1 ? (sources.find((s) => s.key === keys[0]) ?? null) : null;
  }
  return sourceCovering(databaseOfSource(isObj(dataset) ? dataset.source : null, databasesOf(sources)), sources);
}

const databasesOf = (sources: readonly SourceRef[]) => sources.map((s) => s.databaseName);

/**
 * What the `source` of a dataset is: a table with its source, database, schema
 * and name, a query, or neither. Without `sources`, only what the document
 * says is known.
 */
export function parseDatasetSource(dataset: unknown, sources: readonly SourceRef[] = []): ParsedSource {
  if (isQueryDataset(dataset, sources)) {
    const sourceKeys = querySourceKeys(dataset, sources);
    return { kind: 'query', sourceKeys, engine: sourceKeys.length > 1 ? 'duckdb' : 'connection', sql: (dataset as Obj).source as string };
  }
  const names = sourceNames(isObj(dataset) ? dataset.source : null, databasesOf(sources));
  if (!names || names.length < 2) return { kind: 'none' };
  const source = sourceOfDataset(dataset, sources);
  return {
    kind: 'table',
    sourceKey: source?.key ?? (sources.length === 0 ? statedSourceKey(dataset) : null),
    connectionId: source?.connectionId ?? null,
    database: names.length === 3 ? names[0] : source?.databaseName || null,
    schema: names[names.length - 2],
    table: names[names.length - 1],
  };
}

/**
 * The table of a dataset whose `source` is one bare name (a hand-written
 * document), with its connection; null for every other dataset. No catalog
 * place is known for it, so it is read by that name only (#736).
 */
export function bareTable(dataset: unknown, sources: readonly SourceRef[] = []): { connectionId: string | null; table: string } | null {
  if (isQueryDataset(dataset, sources)) return null;
  const names = sourceNames(isObj(dataset) ? dataset.source : null, databasesOf(sources));
  if (names?.length !== 1) return null;
  return { connectionId: sourceOfDataset(dataset, sources)?.connectionId ?? null, table: names[0] };
}

/** The table of a table dataset; null for a query dataset and for a `source` that names no table. */
export function datasetTable(dataset: unknown, sources: readonly SourceRef[] = []): DatasetSource | null {
  const parsed = parseDatasetSource(dataset, sources);
  if (parsed.kind !== 'table') return null;
  const { kind: _kind, ...table } = parsed;
  return table;
}

/** Whether a read of the model's first source is about this dataset (#647 reads each dataset from its own). */
export function inFirstSource(dataset: unknown, sources: readonly SourceRef[]): boolean {
  return sources.length <= 1 || sourceOfDataset(dataset, sources)?.key === sources[0].key;
}

/**
 * Writes the source key of a table dataset (mutates it); null removes it. A
 * query dataset is skipped: it has `source_keys` and no `source_key`
 * (`setQuerySources`).
 */
export function setSourceKey(dataset: object, key: string | null): void {
  if (key === null && statedSourceKey(dataset) === null) return;
  if (key !== null && isQueryDataset(dataset)) return;
  setKnectaValues(dataset as Obj, { [SOURCE_KEY_VALUE]: key ?? undefined });
}

/**
 * Marks a dataset as a query dataset over these sources (mutates it):
 * `source_kind: "query"`, `source_keys`, and no `source_key`. The query is the
 * `source` text; it is never copied into the extension.
 */
export function setQuerySources(dataset: object, keys: readonly string[]): void {
  setKnectaValues(dataset as Obj, { [SOURCE_KIND_VALUE]: 'query', [SOURCE_KEYS_VALUE]: [...new Set(keys)], [SOURCE_KEY_VALUE]: undefined });
}

/**
 * Makes a dataset a query dataset (mutates it): the query becomes its `source`
 * as written, and the extension says so (`setQuerySources`).
 */
export function setDatasetQuery(dataset: object, sql: string, keys: readonly string[]): void {
  (dataset as Obj).source = sql;
  setQuerySources(dataset, keys);
}

/**
 * Gives a dataset the query of a stored query dataset, exactly (mutates it):
 * the same `source` text, the same `source_keys` and the same primary key. A
 * regeneration describes the fields of a query dataset and never rewrites its
 * query (#673), so what a run built is pinned to what is stored. Nothing is
 * written when `stored` is not a query dataset.
 */
export function keepDatasetQuery(dataset: object, stored: unknown): void {
  if (!isObj(stored) || !isQueryDataset(stored)) return;
  setDatasetQuery(dataset, stored.source as string, statedSourceKeys(stored));
  if (Array.isArray(stored.primary_key)) (dataset as Obj).primary_key = [...stored.primary_key];
  else delete (dataset as Obj).primary_key;
}

/**
 * Puts a table dataset of a document into another database (#958; mutates it):
 * the database its `source` names becomes `database`, and the one it named is
 * returned. Null when nothing moved: `database` is null, the same or not named
 * at all (a `source` gets no database it does not state), or the dataset is a
 * query, which is never rewritten. A name with a space that stands without
 * quotes, as Knecta writes it, gets them, so that it does not read as a
 * statement. What does read as a statement is left as it is, to be refused.
 */
export function moveSourceDatabase(dataset: object, database: string | null, sources: readonly SourceRef[] = []): string | null {
  const { source } = dataset as Obj;
  const databases = databasesOf(sources);
  const parts = isQueryDataset(dataset, sources) ? null : sourceParts(source, databases);
  if (!parts || tableSourceProblem(source, databases)) return null;
  const names = parts.map((p) => p.name);
  const from = names.length === 3 && database && lc(names[0]) !== lc(database) ? names[0] : null;
  if (from !== null) names[0] = database!;
  if (from !== null || parts.some((p) => !p.quoted && /\s/.test(p.name))) (dataset as Obj).source = sourceFromNames(names);
  return from;
}

// ─── Comparing tables ────────────────────────────────────────────────────────

/** Source key, database, schema and table in lower case, as one text. */
export function datasetKey(ref: TableRef): string {
  return JSON.stringify([lc(ref.sourceKey), lc(ref.database), lc(ref.schema), lc(ref.table)]);
}

/** The same table: all four parts are equal, letter case aside. */
export function sameTable(a: TableRef, b: TableRef): boolean {
  return datasetKey(a) === datasetKey(b);
}

/** Both read the same table, by the text of `source`; a source key that only one states does not tell them apart. */
export function sameSourceText(a: unknown, b: unknown): boolean {
  const text = (d: unknown) => (isObj(d) && typeof d.source === 'string' ? lc(d.source) : '');
  const [ka, kb] = [statedSourceKey(a), statedSourceKey(b)];
  return text(a) === text(b) && (ka === null || kb === null || ka === kb);
}

/** `schema.table` in lower case: the key of a table within one source. */
export function tableKey(ref: { schema: string; table: string }): string {
  return `${ref.schema}.${ref.table}`.trim().toLowerCase();
}

/**
 * Keys that find a table's dataset among those of one document, for maps and
 * comparisons with something that may not say where it is from (a profile, a
 * foreign key, a relationship candidate).
 *
 * The key is `schema.table` as long as that names one table. When the datasets
 * are in several sources it also holds the source, and when one `schema.table`
 * is in several databases of a source that covers them all, the database. What does not say its source or
 * database then has the key `''`, which no dataset has: it is not compared
 * instead of being taken for one of them.
 */
export class TableKeys {
  readonly severalSources: boolean;
  /** The one source that the datasets name, if any. */
  private readonly onlySource: string | null;
  private readonly databases = new Map<string, Set<string>>();

  constructor(
    datasets: Iterable<unknown>,
    private readonly sources: readonly SourceRef[] = [],
  ) {
    const refs = [...datasets].map((d) => datasetTable(d, sources)).filter((r): r is DatasetSource => r !== null);
    const named = new Set(refs.map((r) => lc(r.sourceKey)).filter(Boolean));
    this.severalSources = sources.length > 1 || named.size > 1;
    this.onlySource = named.size === 1 ? [...named][0] : null;
    // The database tells tables apart only where a source may have several. In a model
    // of one database, a `source` that names another one is the same table, as ever.
    const severalDatabases = this.severalSources || sources.some((s) => s.databaseName === null);
    for (const ref of severalDatabases ? refs : []) {
      if (!ref.database) continue;
      const at = JSON.stringify([this.scopeOf(ref), tableKey(ref)]);
      this.databases.set(at, (this.databases.get(at) ?? new Set()).add(lc(ref.database)));
    }
  }

  /**
   * The source as far as it has to be told apart: `''` while there is one, null when it is unknown. Something
   * that names another source than the only one of the datasets is about none of them.
   */
  scopeOf(ref: SourceScope): string | null {
    if (!this.severalSources) return this.onlySource && ref.sourceKey && lc(ref.sourceKey) !== this.onlySource ? null : '';
    return lc(ref.sourceKey) || null;
  }

  /** Datasets over this `schema.table` are in more than one database of the source. */
  inSeveralDatabases(ref: TableRef): boolean {
    return this.databasesOf(tableKey(ref), ref) > 1;
  }

  of(ref: TableRef): string {
    return this.ofName(tableKey(ref), ref);
  }

  /** The key of a table known by its plain `schema.table` name (a profile, a run's selection). */
  ofName(name: string, at: SourceScope = {}): string {
    const scope = this.scopeOf(at);
    if (scope === null) return '';
    const key = lc(name);
    const several = this.databasesOf(key, at) > 1;
    if (several && !at.database) return '';
    return scope || several ? JSON.stringify([scope, several ? lc(at.database) : '', key]) : key;
  }

  /** The key of a dataset; `''` when its `source` names no table. */
  ofDataset(dataset: unknown): string {
    const ref = datasetTable(dataset, this.sources);
    return ref ? this.of(ref) : '';
  }

  /** What to write on something derived from a dataset so that it finds it again; undefined while `schema.table` does. */
  labelOf(dataset: unknown): SourceScope | undefined {
    const ref = datasetTable(dataset, this.sources);
    if (!ref || this.of(ref) === tableKey(ref)) return undefined;
    return { sourceKey: ref.sourceKey, database: ref.database };
  }

  private databasesOf(key: string, at: SourceScope): number {
    return this.databases.get(JSON.stringify([this.scopeOf(at), key]))?.size ?? 0;
  }
}

/**
 * Finds what belongs to a dataset (its profile) among items that name their
 * table. An item that cannot be told apart belongs to none. A query dataset
 * has no table: its item names the dataset (`queryDataset`, #673).
 */
export function byDataset<T extends SourceScope & { table: string; queryDataset?: string }>(
  datasets: Iterable<unknown>,
  items: readonly T[],
  keys = new TableKeys(datasets),
): (dataset: unknown) => T | undefined {
  const byKey = new Map(items.map((item) => [keys.ofName(item.table, item), item]));
  byKey.delete('');
  const byName = new Map(items.filter((item) => item.queryDataset).map((item) => [item.queryDataset as string, item]));
  return (dataset) =>
    byName.size > 0 && isQueryDataset(dataset) ? byName.get(String((dataset as Obj).name)) : byKey.get(keys.ofDataset(dataset));
}

/**
 * Names of the datasets that one catalog read does not cover. Until #647 and
 * #648 a read is of the first source: a dataset of another source, or of one
 * that cannot be told, must not be looked up in it, since "not there" would
 * mean nothing. Nor must one of two datasets with the same `schema.table` in
 * another database than the one read.
 */
export function datasetsNotRead(datasets: readonly unknown[], sources: readonly SourceRef[] = []): Set<string> {
  const keys = new TableKeys(datasets, sources);
  const read = sources[0];
  const isRead = (dataset: unknown): boolean => {
    if (sources.length === 0 ? keys.severalSources : !inFirstSource(dataset, sources)) return false;
    const ref = datasetTable(dataset, sources);
    return !ref || !keys.inSeveralDatabases(ref) || (!!ref.database && lc(ref.database) === lc(read?.databaseName));
  };
  return new Set(datasets.filter((d) => isObj(d) && typeof d.name === 'string' && !isRead(d)).map((d) => (d as Obj).name as string));
}

// ─── Names ───────────────────────────────────────────────────────────────────

/** Element keys join `dataset.field` with a dot, so a dataset name holds none. */
const undotted = (name: string) => name.replace(/\./g, '_');

/**
 * The name of a new dataset: that of its table; when taken, with its schema in
 * front; then with its source key; then with a number. Letter case is ignored.
 */
export function datasetNameFor(ref: Pick<TableRef, 'schema' | 'table' | 'sourceKey'>, taken: Iterable<string>): string {
  const used = new Set([...taken].map(lc));
  const free = (name: string) => !used.has(lc(name));
  const names = [ref.table, `${ref.schema}_${ref.table}`, ...(ref.sourceKey ? [`${ref.sourceKey}_${ref.table}`] : [])].map(undotted);
  const found = names.find(free);
  if (found !== undefined) return found;
  const stem = undotted(`${ref.schema}_${ref.table}`);
  for (let n = 2; ; n += 1) if (free(`${stem}_${n}`)) return `${stem}_${n}`;
}
