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
  withDatasetRelation,
} from '../sources/dataset-relation-session';
import { tableKey } from '../sources/dataset-source';
import { fieldColumn } from './merge-regeneration';
import type { CatalogRead, SchemaDrift } from './schema-drift';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const normType = (t: unknown) => (typeof t === 'string' ? t.trim().toLowerCase() : '');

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
  /** Told the name of an error, never its message. */
  onReadFailed?: (errorName: string, reasonCode: string) => void;
}

/** The drift of one query dataset. `checked` false: its result was not compared, `reasonCode` says why. */
export interface QueryDatasetDrift {
  dataset: string;
  sourceKey?: string;
  checked: boolean;
  reasonCode?: string;
  removedTables: SchemaDrift['removedTables'];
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
  const prepared = prepareDatasetRelation(dataset, options.sources);
  if (!prepared.ok) return notChecked(prepared.reasonCode);
  out.sourceKey = prepared.source.key;

  // The tables it reads, by the catalog listing
  let unlisted: string | undefined;
  const schemas = new Map<string, { database: string; schema: string }>();
  for (const read of prepared.reads) {
    const database = read.database ?? prepared.database ?? '';
    schemas.set(`${database}\u0000${read.schema}`.toLowerCase(), { database, schema: read.schema });
  }
  const listings = new Map<string, CatalogRead<TableInfo>>();
  await Promise.all(
    [...schemas].map(async ([key, at]) => {
      listings.set(key, await options.listTables(prepared.source, at.database, at.schema));
    }),
  );
  for (const read of prepared.reads) {
    const listing = listings.get(`${read.database ?? prepared.database ?? ''}\u0000${read.schema}`.toLowerCase())!;
    if (listing.status !== 'checked') {
      unlisted ??= listing.reasonCode;
      continue;
    }
    const table = tableKey(read);
    const live = listing.items.some((t) => t.name.toLowerCase() === read.table.toLowerCase());
    if (!live && !out.removedTables.some((t) => t.table === table)) out.removedTables.push({ dataset: name, table });
  }
  // Without one of its tables the query cannot run: the removed table is the finding
  if (out.removedTables.length > 0) return notChecked('query_table_missing');

  let columns: { name: string; dataType: string }[];
  try {
    columns = await withDatasetRelation(options.discovery, prepared, { statementTimeoutMs: options.statementTimeoutMs }, (session) => session.columns());
  } catch (error) {
    const reasonCode = relationFailureCode(error);
    options.onReadFailed?.((error as { name?: string } | null)?.name ?? 'Error', reasonCode);
    return notChecked(reasonCode);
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
    // An engine that tells no type of a result says `unknown`: nothing to compare
    if (modelType && liveType && liveType !== 'unknown' && modelType !== liveType) {
      out.changedTypes.push({ dataset: name, table: NO_TABLE, field: `${name}.${field.name}`, column, modelType, liveType });
    }
  }
  for (const c of columns) {
    if (!used.has(c.name.toLowerCase())) out.newColumns.push({ dataset: name, table: NO_TABLE, column: c.name, dataType: c.dataType });
  }
  // The result was compared; a listing that did not answer leaves "is a table gone" open
  return unlisted ? { ...out, checked: false, reasonCode: unlisted } : { ...out, checked: true };
}
