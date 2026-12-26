/**
 * Schema drift of a query dataset (#673, docs/research/datasets-from-a-query.md
 * sections 14.4 and 21, point 93). A query has no table of its own, so its
 * drift is that of what it reads and returns:
 *
 * - a table it reads that the catalog no longer lists is a removed table;
 * - its result columns, read by a run of zero rows in a read-only session,
 *   are compared with its fields as the columns of a table are: a field whose
 *   column left the result, a changed type, a new column.
 *
 * A query that cannot be read (the rules refuse it, the connection does not
 * answer, the statement fails) is "not checked" with a reason code, never "no
 * drift". No "new table" comes from a query. Names and types only: no row is
 * read, and nothing here logs or returns the query text.
 */
import type { TableInfo } from '../../connections/drivers/driver.interface';
import { knectaValue } from '../agent/osi/knecta-extensions';
import {
  type RelationDiscovery,
  type RelationSource,
  prepareDatasetRelation,
  relationFailureCode,
  relationFailureInput,
  withDatasetRelation,
} from '../sources/dataset-relation-session';
import { tableKey } from '../sources/dataset-source';
import { fieldColumn } from './merge-regeneration';
import type { CatalogRead, SchemaDrift } from './schema-drift';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const normType = (t: unknown) => (typeof t === 'string' ? t.trim().toLowerCase() : '');
/** The kind of a type name: every number is one kind, every text another. */
function typeKind(type: string): string {
  if (/^(tinyint|smallint|int|integer|bigint|hugeint|int\d|real|float|double|numeric|decimal|number)/.test(type)) return 'number';
  if (/^(text|varchar|character|char|string|uuid)/.test(type)) return 'text';
  if (/^timestamp|^datetime/.test(type)) return 'timestamp';
  return type;
}

/** An entry of the drift that comes from a query dataset. Absent on an entry of a table dataset. */
export interface FromQuery {
  sourceKind: 'query';
}

export interface QueryDriftOptions {
  discovery: RelationDiscovery;
  /** The sources of the model, with their engines. */
  sources: readonly RelationSource[];
  /** `semanticModel.queryDatasets.testTimeoutSeconds`, in milliseconds. */
  statementTimeoutMs: number;
  /** The tables of one schema, or why they could not be listed. Shared with the table drift. */
  listTables(source: RelationSource, database: string, schema: string): Promise<CatalogRead<TableInfo>>;
  /**
   * Those of the tables that exist, listed or not (#1135): empty when the engine cannot tell,
   * null when it could not be asked.
   */
  existingTables?(source: RelationSource, database: string, tables: { schema: string; table: string }[]): Promise<{ schema: string; table: string }[] | null>;
  /** Told the name of an error, never its message. */
  onReadFailed?: (errorName: string, reasonCode: string) => void;
}

/** The drift of one query dataset. `checked` false: its result was not compared, `reasonCode` says why. */
export interface QueryDatasetDrift {
  dataset: string;
  sourceKey?: string;
  /** #676: every source of a query over several sources; `sourceKey` is then absent. */
  sourceKeys?: string[];
  checked: boolean;
  reasonCode?: string;
  /** #676: of a query over several sources, each with the source the table was on. */
  removedTables: Array<SchemaDrift['removedTables'][number] & { sourceKey?: string }>;
  /**
   * #676: the table of a query over several sources that `reasonCode` is about, with its source,
   * and its column when the reason is about one (`input_type_not_supported`). Names only.
   */
  input?: { sourceKey: string; table: string; column?: string };
  newColumns: SchemaDrift['newColumns'];
  removedColumns: SchemaDrift['removedColumns'];
  changedTypes: SchemaDrift['changedTypes'];
  uncheckedFields: number;
}

/** In an entry of a query dataset `table` is empty: the columns are those of the result. */
const NO_TABLE = '';

export async function readQueryDatasetDrift(dataset: unknown, options: QueryDriftOptions): Promise<QueryDatasetDrift> {
  const name = isObj(dataset) && typeof dataset.name === 'string' ? dataset.name : '';
  const out: QueryDatasetDrift = { dataset: name, checked: false, removedTables: [], newColumns: [], removedColumns: [], changedTypes: [], uncheckedFields: 0 };
  const notChecked = (reasonCode: string): QueryDatasetDrift => ({ ...out, checked: false, reasonCode });

  // The rules first: a stored query that no longer passes reaches no warehouse
  // A query over several sources is read too (#676): no row, only the columns of each table and of the result
  const prepared = prepareDatasetRelation(dataset, options.sources, { crossSource: true });
  if (!prepared.ok) return notChecked(prepared.reasonCode);
  const cross = prepared.crossSource;
  if (cross) out.sourceKeys = [...cross.sourceKeys];
  else out.sourceKey = prepared.source.key;
  /** The source a table of the query is read on. */
  const sourceOf = (read: { sourceKey: string | null }): RelationSource =>
    (cross && options.sources.find((s) => s.key === read.sourceKey)) || prepared.source;
  const placeOf = (read: { sourceKey: string | null; database: string | null; schema: string }): string =>
    `${cross ? read.sourceKey : ''}\u0000${read.database ?? sourceOf(read).databaseName ?? prepared.database ?? ''}\u0000${read.schema}`.toLowerCase();

  // The tables it reads, by the catalog listing
  let unlisted: string | undefined;
  const schemas = new Map<string, { source: RelationSource; database: string; schema: string }>();
  for (const read of prepared.reads) {
    const source = sourceOf(read);
    const database = read.database ?? source.databaseName ?? prepared.database ?? '';
    schemas.set(placeOf(read), { source, database, schema: read.schema });
  }
  const listings = new Map<string, CatalogRead<TableInfo>>();
  await Promise.all(
    [...schemas].map(async ([key, at]) => {
      listings.set(key, await options.listTables(at.source, at.database, at.schema));
    }),
  );
  const unseen = new Map<string, (typeof prepared.reads)[number][]>();
  for (const read of prepared.reads) {
    const listing = listings.get(placeOf(read))!;
    if (listing.status !== 'checked') {
      unlisted ??= listing.reasonCode;
      continue;
    }
    if (listing.items.some((t) => t.name.toLowerCase() === read.table.toLowerCase())) continue;
    const at = placeOf(read);
    unseen.set(at, [...(unseen.get(at) ?? []), read]);
  }
  // The listing holds only what the login may see. A table that exists is not removed (#1135):
  // the run of the query below says whether it can be read
  for (const [place, missing] of unseen) {
    const { source, database } = schemas.get(place)!;
    const existing = options.existingTables ? await options.existingTables(source, database, missing) : [];
    if (!existing) continue;
    const exists = new Set(existing.map(tableKey));
    for (const read of missing) {
      const table = tableKey(read);
      const on = cross && read.sourceKey ? { sourceKey: read.sourceKey } : {};
      if (!exists.has(table) && !out.removedTables.some((t) => t.table === table && t.sourceKey === on.sourceKey)) {
        out.removedTables.push({ dataset: name, table, ...on });
      }
    }
  }
  // Without one of its tables the query cannot run: the removed table is the finding
  if (out.removedTables.length > 0) return notChecked('query_table_missing');

  let columns: { name: string; dataType: string }[];
  try {
    columns = await withDatasetRelation(options.discovery, prepared, { statementTimeoutMs: options.statementTimeoutMs, rows: 'none' }, (session) => session.columns());
  } catch (error) {
    const reasonCode = relationFailureCode(error);
    options.onReadFailed?.((error as { name?: string } | null)?.name ?? 'Error', reasonCode);
    const input = cross ? relationFailureInput(error) : undefined;
    return { ...notChecked(reasonCode), ...(input ? { input } : {}) };
  }

  const liveByName = new Map(columns.map((c) => [c.name.toLowerCase(), c]));
  const used = new Set<string>();
  for (const field of isObj(dataset) && Array.isArray(dataset.fields) ? dataset.fields.filter(isObj) : []) {
    const column = fieldColumn(field);
    if (!column) {
      out.uncheckedFields += 1;
      continue;
    }
    used.add(column);
    const live = liveByName.get(column);
    if (!live) {
      out.removedColumns.push({ dataset: name, table: NO_TABLE, field: `${name}.${field.name}`, column });
      continue;
    }
    const modelType = normType(knectaValue(field, 'data_type'));
    const liveType = normType(live.dataType);
    // An engine that tells no type of a result says `unknown`: nothing to compare.
    // Over several sources the result is typed by DuckDB from the rows it was given (#676): the width of
    // a number is not a fact of the sources, so only a change of kind (number, text, date, ...) is one
    const same = cross ? typeKind(modelType) === typeKind(liveType) : modelType === liveType;
    if (modelType && liveType && liveType !== 'unknown' && !same) {
      out.changedTypes.push({ dataset: name, table: NO_TABLE, field: `${name}.${field.name}`, column, modelType, liveType });
    }
  }
  for (const c of columns) {
    if (!used.has(c.name.toLowerCase())) out.newColumns.push({ dataset: name, table: NO_TABLE, column: c.name, dataType: c.dataType });
  }
  // The result was compared; a listing that did not answer leaves "is a table gone" open
  return unlisted ? { ...out, checked: false, reasonCode: unlisted } : { ...out, checked: true };
}
