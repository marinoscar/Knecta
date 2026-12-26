import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ConnectionFailureReason, DiscoveryService } from '../../discovery/discovery.service';
import type { ColumnInfo, TableInfo } from '../../connections/drivers/driver.interface';
import {
  CatalogReadOptions,
  CatalogReadReason,
  applyTableAccess,
  catalogSchemas,
  isTableMissing,
  modelSources,
  orAborted,
  readModelColumns,
  readSchemaTables,
  readTableAccess,
} from '../../semantic-models/catalog/catalog-listing';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { selectionOfRun, type TableReference } from '../../semantic-models/sources/run-selection';
import { DriftCatalog, modelTables } from '../../semantic-models/regeneration/schema-drift';

/** Runs of the model whose selected schemas are listed too, as in the drift route. */
const RUNS_READ = 50;

/** The stored model to read the catalog for, and where: one connection and database (`catalog-parts.ts`). */
export interface CatalogModel {
  id: string;
  connectionId: string;
  databaseName: string;
  /** The stored Ossie document; never changed. */
  model: unknown;
  /** Datasets of the model that are not there: nothing is read for them. */
  notRead?: ReadonlySet<string>;
  /** Whether a table that a run selected is there. Absent: every one is. */
  isIn?: (table: TableReference) => boolean;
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
  otherTables: [],
  drift: { schemas: new Map(), columns: new Map() },
  ...over,
});

/**
 * OD.4 (#572): reads the live catalog for the Doctor's warehouse checks. The
 * listing is the drift route's (`semantic-models/catalog`); this adds what the
 * Doctor must tell apart: an engine with no catalog read, a connection that
 * does not open, and a single table that cannot be read. One call reads one
 * connection and database; a model with several sources takes several. Names and types only;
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
  async read(target: CatalogModel, options: { signal?: AbortSignal } = {}): Promise<CatalogResult> {
    const { signal } = options;
    signal?.throwIfAborted();
    // First: for these engines every discovery call fails, which would look like unreadable tables
    if (!(await this.discovery.supportsCatalog(target.connectionId))) return notRead({ engineSupported: false });

    const runs = await this.prisma.semanticModelRun.findMany({
      where: { semanticModelId: target.id },
      select: { selectedSchemas: true, selection: true, connectionId: true, databaseName: true, selectedTables: true },
      take: RUNS_READ,
    });
    const { isIn, notRead: elsewhere } = target;
    const selectedSchemas = runs.flatMap((r) =>
      isIn ? selectionOfRun(r).filter(isIn).map((t) => t.schema) : (r.selectedSchemas ?? []),
    );
    const readOptions: CatalogReadOptions = {
      signal,
      onReadFailed: (errorName, reason) => this.logger.warn(`Catalog read failed for model ${target.id} (${errorName}, ${reason})`),
    };
    const schemas = await readSchemaTables(
      this.discovery,
      target,
      catalogSchemas(target.model, selectedSchemas, elsewhere),
      readOptions,
    );

    // Nothing answered (or there was nothing to list): is it the connection itself?
    if (![...schemas.values()].some((read) => read.status === 'checked')) {
      signal?.throwIfAborted();
      const probe = await orAborted(this.discovery.probeConnection(target.connectionId, target.databaseName), signal);
      if (!probe.available) return notRead({ connectionAvailable: false, connectionReason: probe.reasonCode });
    }

    const columns = await readModelColumns(this.discovery, target, target.model, schemas, readOptions, elsewhere);
    const found = await readTableAccess(this.discovery, target, target.model, {
      signal,
      onReadFailed: (errorName) => this.logger.warn(`Existence lookup failed for model ${target.id} (${errorName})`),
    }, elsewhere);
    const access = found === 'failed' ? null : found;
    const hiddenColumns = applyTableAccess(access, target, schemas, columns) as Map<string, string[]>;
    // A table of the model always has columns. An empty listing means the catalog hides them
    // from this login, or the table is gone since; it is not proof that each column was removed.
    for (const [table, read] of columns) {
      if (read.status === 'checked' && read.items.length === 0) columns.set(table, { status: 'inconclusive', reasonCode: 'discovery_failed' });
    }
    return { ...this.toResult(target.model, { schemas, columns, ...(elsewhere?.size ? { notRead: elsewhere } : {}) }), hiddenColumns, missingIsCertain: access !== null };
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
      if (typeof ds?.name !== 'string' || drift.notRead?.has(ds.name)) continue;
      if (!withTable.has(ds.name)) result.datasetsWithoutTable.push(ds.name);
    }
    return result;
  }
}
