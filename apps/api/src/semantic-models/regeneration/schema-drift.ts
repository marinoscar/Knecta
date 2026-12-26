/**
 * SMQ.16 (#324): schema drift of a semantic model, the difference between its
 * datasets and the live catalog: new tables in the model's schemas, tables
 * that are gone, new columns, removed columns and changed column types.
 * Pure: the caller reads the catalog (read-only discovery calls, no model
 * call). Names and types only, never a value.
 */
import type { ColumnInfo, TableInfo } from '../../connections/drivers/driver.interface';
import { definitionOf } from '../elements/element-document';
import { knectaValue } from '../agent/osi/knecta-extensions';
import { fieldColumn } from './merge-regeneration';
import { datasetTable, tableKey } from '../sources/dataset-source';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export type CatalogRead<T> = { status: 'checked'; items: T[] } | { status: 'inconclusive'; reasonCode: string };

/** What the comparison needs of a live column. */
export type LiveColumn = Pick<ColumnInfo, 'name' | 'dataType'>;

export interface DriftCatalog<C extends LiveColumn = ColumnInfo> {
  /** Per schema (lower case): its tables, or why they could not be listed. */
  schemas: Map<string, CatalogRead<TableInfo>>;
  /** Per `schema.table` (lower case) of a model dataset: its columns, or why they could not be listed. */
  columns: Map<string, CatalogRead<C>>;
  /** Datasets these reads do not cover: they are in another source of the model, and nothing is said about them. */
  notRead?: ReadonlySet<string>;
}

export interface SchemaDrift {
  /** `checked`: every read answered; `partial`: some did not; `inconclusive`: none did. */
  status: 'checked' | 'partial' | 'inconclusive';
  schemas: { schema: string; status: 'checked' | 'inconclusive'; reasonCode?: string }[];
  newTables: { table: string; type: string; previouslyFailed: boolean }[];
  removedTables: { dataset: string; table: string }[];
  newColumns: { dataset: string; table: string; column: string; dataType: string }[];
  removedColumns: { dataset: string; table: string; field: string; column: string }[];
  changedTypes: { dataset: string; table: string; field: string; column: string; modelType: string; liveType: string }[];
  /**
   * Tables of model datasets whose columns could not be read. `column`: of a query dataset over several
   * sources, the column of `table` that the reason is about (`input_type_not_supported`, #676); a name only.
   */
  inconclusiveTables: { dataset: string; table: string; column?: string; reasonCode: string }[];
  /** Fields with a computed expression: no column to compare. */
  uncheckedFields: number;
  counts: { newTables: number; removedTables: number; newColumns: number; removedColumns: number; changedTypes: number };
}

export interface ModelTable {
  dataset: string;
  /** `schema.table`, lower case. */
  table: string;
  /** Lower case. */
  schema: string;
  fields: Obj[];
}

/** Schemas the model's datasets live in (lower case). */
export function modelSchemas(doc: unknown): string[] {
  return [...new Set(modelTables(doc).map((t) => t.schema))];
}

/** The table of every model dataset that has one, except those in `notRead`. */
export function modelTables(doc: unknown, notRead?: ReadonlySet<string>): ModelTable[] {
  const def = definitionOf(doc);
  return (Array.isArray(def?.datasets) ? def!.datasets : [])
    .filter((ds: unknown): ds is Obj => isObj(ds) && typeof ds.name === 'string' && !notRead?.has(ds.name))
    .flatMap((ds: Obj) => {
      const ref = datasetTable(ds);
      const fields = Array.isArray(ds.fields) ? ds.fields.filter(isObj) : [];
      return ref ? [{ dataset: ds.name, table: tableKey(ref), schema: ref.schema.toLowerCase(), fields }] : [];
    });
}

const normType = (t: unknown) => (typeof t === 'string' ? t.trim().toLowerCase() : '');

export function computeSchemaDrift(doc: unknown, catalog: DriftCatalog<LiveColumn>, failedTables: string[] = []): SchemaDrift {
  const tables = modelTables(doc, catalog.notRead);
  const inModel = new Set(tables.map((t) => t.table));
  const failed = new Set(failedTables.map((t) => t.toLowerCase()));
  const drift: SchemaDrift = {
    status: 'checked',
    schemas: [],
    newTables: [],
    removedTables: [],
    newColumns: [],
    removedColumns: [],
    changedTypes: [],
    inconclusiveTables: [],
    uncheckedFields: 0,
    counts: { newTables: 0, removedTables: 0, newColumns: 0, removedColumns: 0, changedTypes: 0 },
  };
  let reads = 0;
  let failedReads = 0;

  for (const [schema, read] of [...catalog.schemas.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    reads += 1;
    if (read.status !== 'checked') {
      failedReads += 1;
      drift.schemas.push({ schema, status: 'inconclusive', reasonCode: read.reasonCode });
      continue;
    }
    drift.schemas.push({ schema, status: 'checked' });
    const live = new Set(read.items.map((t) => `${schema}.${t.name}`.toLowerCase()));
    for (const t of read.items) {
      const st = `${schema}.${t.name}`.toLowerCase();
      if (!inModel.has(st)) drift.newTables.push({ table: `${schema}.${t.name}`, type: t.type ?? 'TABLE', previouslyFailed: failed.has(st) });
    }
    for (const t of tables) {
      if (t.schema === schema && !live.has(t.table)) drift.removedTables.push({ dataset: t.dataset, table: t.table });
    }
  }

  const removed = new Set(drift.removedTables.map((t) => t.table));
  for (const t of tables) {
    if (removed.has(t.table)) continue;
    const read = catalog.columns.get(t.table);
    if (!read) continue;
    reads += 1;
    if (read.status !== 'checked') {
      failedReads += 1;
      drift.inconclusiveTables.push({ dataset: t.dataset, table: t.table, reasonCode: read.reasonCode });
      continue;
    }
    const liveByName = new Map(read.items.map((c) => [c.name.toLowerCase(), c]));
    const used = new Set<string>();
    for (const f of t.fields) {
      const column = fieldColumn(f);
      if (!column) {
        drift.uncheckedFields += 1;
        continue;
      }
      used.add(column);
      const live = liveByName.get(column);
      if (!live) {
        drift.removedColumns.push({ dataset: t.dataset, table: t.table, field: `${t.dataset}.${f.name}`, column });
        continue;
      }
      const modelType = normType(knectaValue(f, 'data_type'));
      const liveType = normType(live.dataType);
      if (modelType && liveType && modelType !== liveType) {
        drift.changedTypes.push({ dataset: t.dataset, table: t.table, field: `${t.dataset}.${f.name}`, column, modelType, liveType });
      }
    }
    for (const c of read.items) {
      if (!used.has(c.name.toLowerCase())) drift.newColumns.push({ dataset: t.dataset, table: t.table, column: c.name, dataType: c.dataType });
    }
  }

  drift.status = reads > 0 && failedReads === reads ? 'inconclusive' : failedReads > 0 ? 'partial' : 'checked';
  drift.counts = {
    newTables: drift.newTables.length,
    removedTables: drift.removedTables.length,
    newColumns: drift.newColumns.length,
    removedColumns: drift.removedColumns.length,
    changedTypes: drift.changedTypes.length,
  };
  return drift;
}
