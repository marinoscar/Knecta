/**
 * Which source of the model a stored statement runs on (#648). Pure: no
 * connection is opened and no text of the statement leaves this file.
 *
 * A statement runs on one connection, so with several sources its tables
 * decide: each table is one of the datasets of the model, and those of all of
 * them must be in one source. A table that datasets of two sources could mean
 * is not guessed: the caller says which source, or the statement names its
 * schema or database.
 *
 * With one source nothing is read: every statement runs on it.
 */
import { UnprocessableEntityException } from '@nestjs/common';
import { analyzeSql, ident, parseSelect, sqlDialectOf, type SqlDialect } from '../../data-agent/agent/sql/sql-analysis';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { datasetTable, parseDatasetSource } from '../../semantic-models/sources/dataset-source';
import type { RunSource } from '../../semantic-models/sources/run-sources';
import { CROSS_SOURCE_ENGINE, isCrossSourceQueryDataset } from '../../semantic-models/sources/dataset-relation';
import type { VerifiedQueryConnection } from './verified-query-dry-run';

export const CROSS_SOURCE_CODE = 'VERIFIED_QUERY_CROSS_SOURCE';
export const AMBIGUOUS_SOURCE_CODE = 'VERIFIED_QUERY_SOURCE_AMBIGUOUS';
export const INVALID_SOURCE_CODE = 'VERIFIED_QUERY_SOURCE_INVALID';

export type QuerySourceRefusal = 'cross_source' | 'ambiguous' | 'invalid_source';

/** `sourceKeys`: the sources it reads, or those it could be about. */
export type QuerySourceDecision<S extends RunSource = RunSource> =
  | { status: 'source'; source: S; database: string }
  | { status: QuerySourceRefusal; sourceKeys: string[] };

interface TableName {
  database: string | null;
  schema: string | null;
  table: string;
}

/**
 * A dataset's table; `sourceKey` is null when the model does not tell its
 * source. A query dataset (#674) has no table: a statement reads it by the
 * dataset's own name, with no schema (`query`), on the one source its query
 * reads.
 */
interface ModelTable extends TableName {
  sourceKey: string | null;
  dataset: string;
  query?: true;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The base tables a statement reads, with the database where it names one; null when it cannot be read. */
function tablesOf(sql: string, dialect: SqlDialect): TableName[] | null {
  const analysis = analyzeSql(sql, dialect);
  const statement = parseSelect(sql, dialect);
  if (!analysis.parsed || !statement.parsed) return null;

  // A name with a schema is never a CTE; the database is only in the statement itself
  const names: TableName[] = analysis.tables.filter((t) => !t.schema).map((t) => ({ database: null, schema: null, table: t.name }));
  const seen = new Set<unknown>();
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    for (const item of Array.isArray(node.from) ? node.from : []) {
      const table = ident(item?.table);
      const [database, schema] = ident(item?.schema) ? [ident(item.db), ident(item.schema)] : [null, ident(item?.db)];
      if (table && schema) names.push({ database, schema, table });
    }
    Object.values(node).forEach(walk);
  };
  walk(statement.root);
  return names;
}

function modelTables(model: unknown, sources: readonly RunSource[], engineKey: string | null = null): ModelTable[] {
  const datasets = definitionOf(model)?.datasets;
  return (Array.isArray(datasets) ? datasets : []).flatMap((d: { name?: unknown }): ModelTable[] => {
    const ref = datasetTable(d, sources);
    if (ref) return [{ sourceKey: ref.sourceKey, database: ref.database, schema: ref.schema, table: ref.table, dataset: String(d.name ?? '') }];
    const parsed = parseDatasetSource(d, sources);
    if (parsed.kind !== 'query' || typeof d.name !== 'string' || !d.name.trim()) return [];
    // Over several sources no connection runs it (#676): it is of the engine that does
    const sourceKey = parsed.sourceKeys.length === 1 ? parsed.sourceKeys[0] : engineKey;
    return [{ sourceKey, database: null, schema: null, table: d.name, dataset: d.name, query: true as const }];
  });
}

function hasCrossSourceQuery(model: unknown, sources: readonly RunSource[]): boolean {
  const datasets = definitionOf(model)?.datasets;
  return (Array.isArray(datasets) ? datasets : []).some((d: unknown) => isCrossSourceQueryDataset(d, sources));
}

/** The datasets a table of the statement can be: by its names, else by the dataset's own name. */
function datasetsOfTable(name: TableName, tables: readonly ModelTable[]): ModelTable[] {
  // A name with no schema that is a query dataset's name is that dataset, before any table of the name
  const queries = name.schema ? [] : tables.filter((t) => t.query && same(t.dataset, name.table));
  if (queries.length > 0) return queries;
  const found = tables.filter(
    (t) =>
      !t.query &&
      same(t.table, name.table) &&
      (!name.schema || same(t.schema!, name.schema)) &&
      (!name.database || !t.database || same(t.database, name.database)),
  );
  return found.length > 0 || name.schema ? found : tables.filter((t) => !t.query && same(t.dataset, name.table));
}

/** Where the statement runs, read in one dialect; null when that dialect cannot tell. */
function decide<S extends RunSource>(sql: string, dialect: SqlDialect, model: readonly ModelTable[], sources: readonly S[], stated: S | null) {
  const matches = (tablesOf(sql, dialect) ?? []).map((name) => datasetsOfTable(name, model)).filter((m) => m.length > 0);
  if (matches.length === 0) return null;
  const all = sources.map((s) => s.key);
  // A dataset whose source the model does not tell can be in any of them
  const candidates = matches.map((m) => (m.some((t) => t.sourceKey === null) ? all : [...new Set(m.map((t) => t.sourceKey!))]));
  const common = candidates.reduce((a, b) => a.filter((key) => b.includes(key)));
  const named = all.filter((key) => candidates.some((c) => c.includes(key)));

  if (common.length === 0) return { status: 'cross_source' as const, sourceKeys: named };
  if (stated && !common.includes(stated.key)) return { status: 'invalid_source' as const, sourceKeys: common };
  if (!stated && candidates.some((c) => c.length > 1)) return { status: 'ambiguous' as const, sourceKeys: named };

  const source = stated ?? sources.find((s) => s.key === common[0])!;
  const databases = new Set(matches.flat().filter((t) => t.sourceKey === source.key && t.database).map((t) => t.database!.toLowerCase()));
  const first = matches.flat().find((t) => t.sourceKey === source.key && t.database);
  return { status: 'source' as const, source, database: source.databaseName ?? (databases.size === 1 ? first!.database! : '') };
}

/**
 * The source of a statement over a model. `sourceKey` is what a person said,
 * in the request or stored with the query, for a table that two sources could
 * hold. One the model does not have is refused, also when only one is left.
 */
export function decideQuerySource<S extends RunSource>(
  model: unknown,
  modelSources: readonly S[],
  sql: string,
  sourceKey?: string | null,
): QuerySourceDecision<S> {
  if (modelSources.length === 1) {
    const only = sourceKey ? modelSources.find((s) => s.key === sourceKey) : modelSources[0];
    if (!only) return { status: 'invalid_source', sourceKeys: modelSources.map((s) => s.key) };
    return { status: 'source', source: only, database: only.databaseName ?? '' };
  }
  // #676: a dataset whose query reads several sources is on no connection. A statement over such datasets
  // runs in DuckDB, which stands here as one more source a statement can be routed to
  const engine = hasCrossSourceQuery(model, modelSources) ? (CROSS_SOURCE_ENGINE as unknown as S) : null;
  const sources: readonly S[] = engine ? [...modelSources, engine] : modelSources;
  const stated = sourceKey ? (sources.find((s) => s.key === sourceKey) ?? null) : null;
  if (sourceKey && !stated) return { status: 'invalid_source', sourceKeys: sources.map((s) => s.key) };

  const dialectOf = (s: RunSource) => sqlDialectOf(s.dbType);
  const dialects = new Set([...(stated ? [stated] : []), ...sources].map(dialectOf).filter((d): d is SqlDialect => d !== null));
  const tables = modelTables(model, modelSources, engine?.key ?? null);
  let refused: QuerySourceDecision<S> | null = null;
  for (const dialect of dialects) {
    const decision = decide(sql, dialect, tables, sources, stated);
    // Read in the dialect of the source it runs on, or not decided by that reading
    if (decision?.status === 'source' && dialectOf(decision.source) === dialect) return decision;
    if (decision && decision.status !== 'source') refused ??= decision;
  }
  if (refused) return refused;
  // Not readable, or no table of the model in it: only the request can say
  if (stated) return { status: 'source', source: stated, database: stated.databaseName ?? '' };
  return { status: 'ambiguous', sourceKeys: sources.map((s) => s.key) };
}

/** What to store of the source key given with a statement: nothing when its tables tell the source alone, or when it was refused. */
export function sourceKeyToStore(model: unknown, sources: readonly RunSource[], sql: string, sourceKey: string | null | undefined): string | null {
  if (!sourceKey || decideQuerySource(model, sources, sql, sourceKey).status !== 'source') return null;
  return decideQuerySource(model, sources, sql).status === 'source' ? null : sourceKey;
}

export function connectionOfDecision(decision: Extract<QuerySourceDecision, { status: 'source' }>): VerifiedQueryConnection {
  return { connectionId: decision.source.connectionId, databaseName: decision.database, dbType: decision.source.dbType ?? '' };
}

const REFUSALS: Record<QuerySourceRefusal, { code: string; text: string }> = {
  cross_source: {
    code: CROSS_SOURCE_CODE,
    text: 'The SQL reads tables of more than one connection of the model; a verified query runs on one',
  },
  ambiguous: {
    code: AMBIGUOUS_SOURCE_CODE,
    text: 'The model has several connections and the SQL does not tell which one it reads; name the schema or database of its tables, or send sourceKey',
  },
  invalid_source: { code: INVALID_SOURCE_CODE, text: 'The connection given for the SQL is not in the model, or does not hold its tables' },
};

/** What is stored and shown for a refused statement: the source keys, never the SQL. */
export function sourceRefusal(decision: Extract<QuerySourceDecision, { sourceKeys: string[] }>): { code: string; message: string } {
  const { code, text } = REFUSALS[decision.status];
  return { code, message: `${text} (${decision.sourceKeys.join(', ')})` };
}

/** 422 with the code of the refusal; the details hold source keys only. */
export function sourceRefusedError(decision: Extract<QuerySourceDecision, { sourceKeys: string[] }>): UnprocessableEntityException {
  const { code, text } = REFUSALS[decision.status];
  return new UnprocessableEntityException({ code, message: text, details: { sourceKeys: decision.sourceKeys } });
}
