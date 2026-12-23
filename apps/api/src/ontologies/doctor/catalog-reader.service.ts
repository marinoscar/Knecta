import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ConnectionFailureReason, DiscoveryService } from '../../discovery/discovery.service';
import type { ColumnInfo, TableAccess, TableInfo } from '../../connections/drivers/driver.interface';
import {
  CatalogReadOptions,
  CatalogReadReason,
  catalogSchemas,
  isTableMissing,
  modelSources,
  orAborted,
  readModelColumns,
  readSchemaTables,
} from '../../semantic-models/catalog/catalog-listing';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { SourceRef, datasetsNotRead } from '../../semantic-models/sources/dataset-source';
import { DriftCatalog, modelTables } from '../../semantic-models/regeneration/schema-drift';

/** Runs of the model whose selected schemas are listed too, as in the drift route. */
const RUNS_READ = 50;

/** The stored model to read the catalog for. */
export interface CatalogModel {
  id: string;
  connectionId: string;
  databaseName: string;
  /** The stored Ossie document; never changed. */
  model: unknown;
  /** The sources of the model, the one that is read first. Absent or one: every dataset is read. */
  sources?: readonly SourceRef[];
}

/**
 * The live catalog of a model's tables. Tables are keyed by `schema.table` in
 * lower case, as in `computeSchemaDrift`.
 */
export interface CatalogResult {
  /** False: the engine has no catalog read. Nothing was read. */
  engineSupported: boolean;
  /** False: the connection does not open. Nothing was read. */
  connectionAvailable: boolean;
  /** Set when `connectionAvailable` is false. */
  connectionReason: ConnectionFailureReason | null;
  /** The columns of every model table that was read. */
  tables: Map<string, ColumnInfo[]>;
  /** Model tables that are not in their schema's listing. */
  missingTables: string[];
  /**
   * False: the engine lists only what the login may see (or the existence
   * lookup failed), so a missing table may exist without a grant.
   */
  missingIsCertain: boolean;
  /** Model tables that could not be checked, and why. */
  unreadable: { source: string; reason: CatalogReadReason }[];
  /**
   * Columns that exist and the login may not read, in the warehouse's letter
   * case, per table of `tables` (compare with `isHiddenColumn`). The listing
   * leaves most of them out: they are not removed, and `computeSchemaDrift`
   * over `drift` does not know it.
   */
  hiddenColumns: Map<string, string[]>;
  /** Schemas whose tables could not be listed: new tables are unknown there. */
  unreadableSchemas: { schema: string; reason: CatalogReadReason }[];
  /** Datasets whose source is not a `schema.table` name, so there is no table to look up. */
  datasetsWithoutTable: string[];
  /** Datasets of another source of the model, or whose source cannot be told: nothing was read for them. */
  datasetsNotRead: string[];
  /** Tables of the model's schemas that are not in the model. */
  otherTables: TableInfo[];
  /** The same reads as `computeSchemaDrift` takes them; an unreadable table is `inconclusive` here too. */
  drift: DriftCatalog;
}

/** Whether the column (any letter case) exists and the login may not read it. `table` is a key of `tables`. */
export function isHiddenColumn(catalog: Pick<CatalogResult, 'hiddenColumns'>, table: string, column: string): boolean {
  const name = column.toLowerCase();
  return catalog.hiddenColumns.get(table)?.some((c) => c.toLowerCase() === name) ?? false;
}

const notRead = (over: Partial<CatalogResult>): CatalogResult => ({
  engineSupported: true,
  connectionAvailable: true,
  connectionReason: null,
  tables: new Map(),
  missingTables: [],
  missingIsCertain: false,
  unreadable: [],
  hiddenColumns: new Map(),
  unreadableSchemas: [],
  datasetsWithoutTable: [],
  datasetsNotRead: [],
  otherTables: [],
  drift: { schemas: new Map(), columns: new Map() },
  ...over,
});

/**
 * OD.4 (#572): reads the live catalog for the Doctor's warehouse checks. The
 * listing is the drift route's (`semantic-models/catalog`); this adds what the
 * Doctor must tell apart: an engine with no catalog read, a connection that
 * does not open, and a single table that cannot be read. Names and types only;
 * no query on warehouse data, and nothing is written.
 */
@Injectable()
export class CatalogReader {
  private readonly logger = new Logger(CatalogReader.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
  ) {}

  /** Rejects only when the signal aborts, the connection row is gone or PostgreSQL fails. */
  async read(model: CatalogModel, options: { signal?: AbortSignal } = {}): Promise<CatalogResult> {
    const { signal } = options;
    signal?.throwIfAborted();
    // First: for these engines every discovery call fails, which would look like unreadable tables
    if (!(await this.discovery.supportsCatalog(model.connectionId))) return notRead({ engineSupported: false });

    const runs = await this.prisma.semanticModelRun.findMany({
      where: { semanticModelId: model.id },
      select: { selectedSchemas: true },
      take: RUNS_READ,
    });
    const elsewhere = datasetsNotRead(definitionOf(model.model)?.datasets ?? [], model.sources);
    const readOptions: CatalogReadOptions = {
      signal,
      onReadFailed: (errorName, reason) => this.logger.warn(`Catalog read failed for model ${model.id} (${errorName}, ${reason})`),
    };
    const schemas = await readSchemaTables(
      this.discovery,
      model,
      catalogSchemas(model.model, runs.flatMap((r) => r.selectedSchemas ?? []), elsewhere),
      readOptions,
    );

    // Nothing answered (or there was nothing to list): is it the connection itself?
    if (![...schemas.values()].some((read) => read.status === 'checked')) {
      signal?.throwIfAborted();
      const probe = await orAborted(this.discovery.probeConnection(model.connectionId, model.databaseName), signal);
      if (!probe.available) return notRead({ connectionAvailable: false, connectionReason: probe.reasonCode });
    }

    const columns = await readModelColumns(this.discovery, model, model.model, schemas, readOptions, elsewhere);
    const access = await this.readAccess(model, elsewhere, readOptions);
    const hiddenColumns = this.applyAccess(model, access, schemas, columns);
    // A table of the model always has columns. An empty listing means the catalog hides them
    // from this login, or the table is gone since; it is not proof that each column was removed.
    for (const [table, read] of columns) {
      if (read.status === 'checked' && read.items.length === 0) columns.set(table, { status: 'inconclusive', reasonCode: 'discovery_failed' });
    }
    return { ...this.toResult(model.model, { schemas, columns, ...(elsewhere.size > 0 ? { notRead: elsewhere } : {}) }), hiddenColumns, missingIsCertain: access !== null };
  }

  /** By `schema.table` in lower case; null when existence cannot be told. */
  private async readAccess(model: CatalogModel, elsewhere: ReadonlySet<string>, options: CatalogReadOptions): Promise<Map<string, TableAccess> | null> {
    const { signal } = options;
    const sources = modelSources(model.model, elsewhere);
    signal?.throwIfAborted();
    try {
      const rows = await orAborted(this.discovery.listTableAccess(model.connectionId, model.databaseName, [...sources.values()]), signal);
      if (!rows) return null;
      const out = new Map<string, TableAccess>();
      for (const row of rows) {
        const key = `${row.schema}.${row.table}`.toLowerCase();
        const stored = sources.get(key);
        // Two tables can differ in letter case only: the one spelled as in the model wins
        if (!out.has(key) || (row.schema === stored?.schema && row.table === stored.table)) out.set(key, row);
      }
      return out;
    } catch (error) {
      signal?.throwIfAborted();
      this.logger.warn(`Existence lookup failed for model ${model.id} (${(error as Error)?.name ?? 'Error'})`);
      return null;
    }
  }

  /**
   * Corrects the listing with what exists: a table the login may not read, or
   * that exists without being listed, is `inconclusive` and not gone. Returns
   * the columns the login may not read, for the tables that were read.
   */
  private applyAccess(
    model: CatalogModel,
    access: Map<string, TableAccess> | null,
    schemas: DriftCatalog['schemas'],
    columns: DriftCatalog['columns'],
  ): Map<string, string[]> {
    const hidden = new Map<string, string[]>();
    for (const [table, row] of access ?? []) {
      if (isTableMissing(schemas, row)) {
        const listing = schemas.get(row.schema.toLowerCase());
        if (listing?.status === 'checked') listing.items.push({ name: row.table, schema: row.schema, database: model.databaseName, type: 'TABLE' });
        // Readable but not listed: a kind of table the listing does not cover
        columns.set(table, { status: 'inconclusive', reasonCode: row.readable ? 'discovery_failed' : 'permission_denied' });
      } else if (!row.readable) {
        columns.set(table, { status: 'inconclusive', reasonCode: 'permission_denied' });
      } else if (row.unreadableColumns.length > 0 && columns.get(table)?.status === 'checked') {
        hidden.set(table, row.unreadableColumns);
      }
    }
    return hidden;
  }

  private toResult(doc: unknown, drift: DriftCatalog): CatalogResult {
    const result = notRead({ drift });
    const inModel = modelSources(doc, drift.notRead);
    for (const table of [...inModel.keys()].sort()) {
      const read = drift.columns.get(table);
      if (read?.status === 'checked') result.tables.set(table, read.items);
      else if (isTableMissing(drift.schemas, inModel.get(table)!)) result.missingTables.push(table);
      else result.unreadable.push({ source: table, reason: (read?.reasonCode as CatalogReadReason) ?? 'discovery_failed' });
    }
    for (const [schema, read] of [...drift.schemas].sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (read.status !== 'checked') {
        result.unreadableSchemas.push({ schema, reason: read.reasonCode as CatalogReadReason });
        continue;
      }
      result.otherTables.push(...read.items.filter((t) => !inModel.has(`${schema}.${t.name}`.toLowerCase())));
    }
    const withTable = new Set(modelTables(doc).map((t) => t.dataset));
    const datasets: unknown = definitionOf(doc)?.datasets;
    for (const ds of Array.isArray(datasets) ? datasets : []) {
      if (typeof ds?.name === 'string' && drift.notRead?.has(ds.name)) result.datasetsNotRead.push(ds.name);
      else if (typeof ds?.name === 'string' && !withTable.has(ds.name)) result.datasetsWithoutTable.push(ds.name);
    }
    return result;
  }
}
