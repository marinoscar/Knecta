/**
 * Which source, database, schema and table a dataset refers to (#639,
 * docs/research/semantic-models-across-connections.md section 7). The only
 * file that takes a dataset `source` apart or puts one together;
 * `test/architecture/dataset-source.spec.ts` keeps it that way. Pure.
 *
 * `source` is `database.schema.table`. A part is bare unless it needs quotes;
 * a quoted part is in double quotes, with each `"` inside doubled. On reading,
 * a part in backticks or brackets is quoted too. A source that names no table
 * (one part, an empty part, an unclosed quote, a query) gives null: the caller
 * says so, nothing is guessed.
 *
 * With one source, every dataset belongs to it. With several, the Knecta
 * extension value `source_key` says which; without it, the database in
 * `source` does when exactly one source of the model covers it.
 */
import { readKnectaExtension, setKnectaValues } from '../agent/osi/knecta-extensions';

/** The Knecta extension value of a dataset that names its source. */
export const SOURCE_KEY_VALUE = 'source_key';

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

export interface DatasetSource {
  /** Null when it cannot be told which source the dataset belongs to. */
  sourceKey: string | null;
  connectionId: string | null;
  /** As `source` names it, else that of the source; null when neither does. */
  database: string | null;
  schema: string;
  table: string;
}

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
const QUERY = /^(\(|(select|with)\s)/i;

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
  const database = [...databases]
    .filter((d): d is string => !!d && text.toLowerCase().startsWith(`${d.toLowerCase()}.`))
    .sort((a, b) => b.length - a.length)[0];
  // `Select Sales.dbo.t` is a table when `Select Sales` is a database of the model
  if (!database && QUERY.test(text)) return null;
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
  /[."]/.test(name) || /^[`[]/.test(name) || name !== name.trim() || (isFirst && QUERY.test(name));

/** The `source` of a table. Without a database it names schema and table only. */
export function formatDatasetSource(ref: { database?: string | null; schema: string; table: string }): string {
  return [ref.database, ref.schema, ref.table]
    .filter((name): name is string => !!name)
    .map((name, i) => (needsQuotes(name, i === 0) ? `"${name.replace(/"/g, '""')}"` : name))
    .join('.');
}

// ─── The source of a dataset ─────────────────────────────────────────────────

/** The `source_key` a dataset states, or null. */
export function statedSourceKey(dataset: unknown): string | null {
  const value = readKnectaExtension(dataset)[SOURCE_KEY_VALUE];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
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
  return sourceCovering(databaseOfSource(isObj(dataset) ? dataset.source : null, databasesOf(sources)), sources);
}

const databasesOf = (sources: readonly SourceRef[]) => sources.map((s) => s.databaseName);

/**
 * The source, database, schema and table of a dataset; null when its `source`
 * names no table. Without `sources`, only what the document says is known.
 */
export function parseDatasetSource(dataset: unknown, sources: readonly SourceRef[] = []): DatasetSource | null {
  const names = sourceNames(isObj(dataset) ? dataset.source : null, databasesOf(sources));
  if (!names || names.length < 2) return null;
  const source = sourceOfDataset(dataset, sources);
  return {
    sourceKey: source?.key ?? (sources.length === 0 ? statedSourceKey(dataset) : null),
    connectionId: source?.connectionId ?? null,
    database: names.length === 3 ? names[0] : source?.databaseName || null,
    schema: names[names.length - 2],
    table: names[names.length - 1],
  };
}

/** Whether a read of the model's first source is about this dataset (#647 reads each dataset from its own). */
export function inFirstSource(dataset: unknown, sources: readonly SourceRef[]): boolean {
  return sources.length <= 1 || sourceOfDataset(dataset, sources)?.key === sources[0].key;
}

/** Writes the source key of a dataset (mutates it); null removes it. */
export function setSourceKey(dataset: object, key: string | null): void {
  if (key === null && statedSourceKey(dataset) === null) return;
  setKnectaValues(dataset as Obj, { [SOURCE_KEY_VALUE]: key ?? undefined });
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
    const refs = [...datasets].map((d) => parseDatasetSource(d, sources)).filter((r): r is DatasetSource => r !== null);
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
    const ref = parseDatasetSource(dataset, this.sources);
    return ref ? this.of(ref) : '';
  }

  /** What to write on something derived from a dataset so that it finds it again; undefined while `schema.table` does. */
  labelOf(dataset: unknown): SourceScope | undefined {
    const ref = parseDatasetSource(dataset, this.sources);
    if (!ref || this.of(ref) === tableKey(ref)) return undefined;
    return { sourceKey: ref.sourceKey, database: ref.database };
  }

  private databasesOf(key: string, at: SourceScope): number {
    return this.databases.get(JSON.stringify([this.scopeOf(at), key]))?.size ?? 0;
  }
}

/**
 * Finds what belongs to a dataset (its profile) among items that name their
 * table. An item that cannot be told apart belongs to none.
 */
export function byDataset<T extends SourceScope & { table: string }>(
  datasets: Iterable<unknown>,
  items: readonly T[],
  keys = new TableKeys(datasets),
): (dataset: unknown) => T | undefined {
  const byKey = new Map(items.map((item) => [keys.ofName(item.table, item), item]));
  byKey.delete('');
  return (dataset) => byKey.get(keys.ofDataset(dataset));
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
    const ref = parseDatasetSource(dataset, sources);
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
