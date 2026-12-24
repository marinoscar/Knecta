/** A live catalog for the Doctor's OD.4 specs (#572): the fixture's tables as discovery reports them, and a fake discovery service. */
import type { ColumnInfo, TableAccess } from '../../../connections/drivers/driver.interface';
import type { ConnectionProbe } from '../../../discovery/discovery.service';
import { knectaValue } from '../../../semantic-models/agent/osi/knecta-extensions';
import { fieldColumn } from '../../../semantic-models/regeneration/merge-regeneration';
import { parseDatasetSource, tableKey } from '../../../semantic-models/sources/dataset-source';
import { catalogPartsOf, type DoctorCatalog } from '../catalog-parts';
import { CatalogModel, CatalogReader, type CatalogResult } from '../catalog-reader.service';
import { buildDependencyIndex, DependencyInput } from '../dependency-index';

export function column(name: string, dataType = 'text', over: Partial<ColumnInfo> = {}): ColumnInfo {
  return { name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: false, ...over };
}

export interface Warehouse {
  /** `schema.table` (lower case) to its columns. */
  tables: Map<string, ColumnInfo[]>;
  supported: boolean;
  probe: ConnectionProbe;
  /** Schema to the error its table listing throws. */
  schemaErrors: Map<string, Error>;
  /** `schema.table` to the error its column listing throws. */
  columnErrors: Map<string, Error>;
  /** What `listTableAccess` returns: null for an engine that cannot tell, an Error to throw. */
  access: TableAccess[] | null | Error;
  /** Schemas the model's runs selected. */
  selectedSchemas: string[];
}

/** The warehouse the stored model describes: nothing has drifted. */
export function warehouseOf(input: DependencyInput, vary?: (w: Warehouse) => void): Warehouse {
  const w: Warehouse = {
    tables: new Map(),
    supported: true,
    probe: { available: true },
    schemaErrors: new Map(),
    columnErrors: new Map(),
    access: null,
    selectedSchemas: [],
  };
  for (const ds of input.model.semantic_model[0].datasets) {
    const columns: ColumnInfo[] = [];
    for (const f of ds.fields ?? []) {
      const name = fieldColumn(f as unknown as Record<string, unknown>);
      if (name) columns.push(column(name, String(knectaValue(f, 'data_type') ?? 'text')));
    }
    const ref = parseDatasetSource(ds);
    if (ref) w.tables.set(tableKey(ref), columns);
  }
  vary?.(w);
  return w;
}

export const columnsOfTable = (w: Warehouse, table: string): ColumnInfo[] => w.tables.get(table)!;

export const dropColumn = (w: Warehouse, table: string, name: string) =>
  w.tables.set(table, columnsOfTable(w, table).filter((c) => c.name !== name));

export const setType = (w: Warehouse, table: string, name: string, dataType: string, over: Partial<ColumnInfo> = {}) =>
  w.tables.set(table, columnsOfTable(w, table).map((c) => (c.name === name ? column(name, dataType, over) : c)));

export function fakeDiscovery(w: Warehouse) {
  return {
    supportsCatalog: jest.fn(async () => w.supported),
    probeConnection: jest.fn(async () => w.probe),
    listTables: jest.fn(async (_c: string, _d: string, schema: string) => {
      const error = w.schemaErrors.get(schema);
      if (error) throw error;
      const data = [...w.tables.keys()]
        .filter((k) => k.startsWith(`${schema.toLowerCase()}.`))
        .map((k) => ({ name: k.split('.')[1], schema, database: 'warehouse', type: 'TABLE' as const }));
      return { data };
    }),
    listColumns: jest.fn(async (_c: string, _d: string, schema: string, table: string) => {
      const key = `${schema}.${table}`.toLowerCase();
      const error = w.columnErrors.get(key);
      if (error) throw error;
      return { data: w.tables.get(key) ?? [] };
    }),
    listTableAccess: jest.fn(async () => {
      if (w.access instanceof Error) throw w.access;
      return w.access;
    }),
  };
}

export const catalogModel = (input: DependencyInput): CatalogModel => ({
  id: 'model-1',
  connectionId: 'connection-1',
  databaseName: 'warehouse',
  model: input.model,
});

export function catalogReader(w: Warehouse) {
  const discovery = fakeDiscovery(w);
  const prisma = { semanticModelRun: { findMany: jest.fn(async () => [{ selectedSchemas: w.selectedSchemas }]) } };
  return { discovery, prisma, reader: new CatalogReader(prisma as never, discovery as never) };
}

export async function readCatalog(input: DependencyInput, w: Warehouse) {
  return catalogReader(w).reader.read(catalogModel(input));
}

/** The source of `catalogModel`, as the model lists it. */
export const ONE_SOURCE = [{ key: 'main', connectionId: 'connection-1', connectionName: 'Main', databaseName: 'warehouse', dbType: 'postgresql' }];

/** A catalog read of a model with one source, as the checks over every source take it. */
export function oneSourceCatalog(input: DependencyInput, catalog: CatalogResult): DoctorCatalog {
  const { parts, unresolved } = catalogPartsOf(input.model, ONE_SOURCE);
  return { parts: parts.map((part) => ({ ...part, catalog })), unresolved };
}

export const indexOf = (input: DependencyInput) => buildDependencyIndex(input);
