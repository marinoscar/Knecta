import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import type { ColumnInfo } from '../../connections/drivers/driver.interface';
import { DiscoveryService } from '../../discovery/discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ModelConnections } from '../access/model-connections';
import { listedSource, readSchemaTables, readTableColumns } from '../catalog/catalog-listing';
import type { QueryResultColumn } from '../dataset-queries/dataset-query-check';
import { DatasetQueryCheckService, type QueryColumns } from '../dataset-queries/dataset-query-check.service';
import { datasetTable, isQueryDataset } from '../sources/dataset-source';
import { RunSource, connectionOfDataset } from '../sources/run-sources';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../sources/source-rows';
import { extractElements } from './element-document';
import { QueryColumnsCache } from './source-columns';

type Obj = Record<string, any>;

/** The model a read of columns is about. */
export interface ColumnsModel {
  id: string;
  modelVersion: number;
}

export interface DatasetColumns {
  modelVersion: number;
  dataset: string;
  /** `query`: the columns are those of the result of the dataset's query. */
  sourceKind: 'table' | 'query';
  /** Names and types: never a value. */
  columns: { name: string; dataType: string }[];
  /** A query dataset only: the columns were read earlier for this model version. */
  cached: boolean;
}

/**
 * The columns behind a dataset (#673): of its table, read from the live
 * catalog, or, for a query dataset, of the result of its query, by a run of
 * zero rows in the read-only session (`DatasetQueryCheckService.columns`),
 * remembered per model version. "Add from columns", the remap of a field and
 * the check of a field read them here: all three are authoring, refused with
 * 403 `QUERY_DATASETS_DISABLED` while datasets from a query are switched off,
 * a remembered answer included.
 *
 * Only an answer with columns is remembered: a query that fails, or cannot be
 * run now, is asked again the next time. Logs hold ids, codes and counts:
 * never a query, a column value or a message of the database.
 */
@Injectable()
export class DatasetColumnsService {
  private readonly logger = new Logger(DatasetColumnsService.name);
  readonly cache = new QueryColumnsCache<QueryResultColumn[]>();
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    @Optional() private readonly queryChecks?: DatasetQueryCheckService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /**
   * The result columns of a query dataset, or why they cannot be told.
   * `beforeRun` is called when a statement is about to be sent (a route counts
   * it against the limit of the query test); it may throw.
   *
   * `mustHave` is the column the caller is about to look for. A remembered
   * answer that lacks it is not trusted: the tables under the query may have
   * gained the column since, so the query is run again. "The query returns no
   * such column" is therefore always the answer of a run made now.
   *
   * Every caller is authoring ("Add from columns", the remap of a field, the
   * check of a field), so the switch is looked at first, before a remembered
   * answer: 403 `QUERY_DATASETS_DISABLED` from the moment it is turned off.
   * The readers that are not authoring (drift, regeneration, the value index,
   * the proofs) do not come through here and keep working.
   */
  async queryColumns(model: ColumnsModel, dataset: Obj, beforeRun?: () => Promise<void>, mustHave?: string): Promise<QueryColumns & { cached: boolean }> {
    if (!this.queryChecks) throw new Error('DatasetQueryCheckService is not provided');
    await this.queryChecks.assertEnabled();
    const known = this.cache.get(model.id, model.modelVersion, dataset);
    const lacks = mustHave !== undefined && !known?.some((c) => c.name.toLowerCase() === mustHave.toLowerCase());
    if (known && !lacks) return { status: 'found', columns: known, sourceKeys: [], cached: true };
    await beforeRun?.();
    const result = await this.queryChecks.columns(model.id, dataset);
    if (result.status === 'found') this.cache.set(model.id, model.modelVersion, dataset, result.columns);
    return { ...result, cached: false };
  }

  /** The same as catalog columns, for a remap; 503 `CATALOG_UNAVAILABLE` when they cannot be told. */
  async resultColumns(model: ColumnsModel, dataset: Obj, mustHave?: string, beforeRun?: () => Promise<void>): Promise<ColumnInfo[]> {
    const result = await this.queryColumns(model, dataset, beforeRun, mustHave);
    if (result.status !== 'found') this.unavailable(result.reasonCode);
    const key = new Set((Array.isArray(dataset.primary_key) ? dataset.primary_key : []).map((k: unknown) => String(k).toLowerCase()));
    return result.columns.map((c) => ({
      name: c.name,
      dataType: c.dataType,
      nativeType: c.dataType,
      isNullable: true,
      isPrimaryKey: key.has(c.name.toLowerCase()),
    }));
  }

  /** The live columns of a table dataset, on its own connection; 503 when they cannot be told. */
  async tableColumns(semanticModelId: string, dataset: unknown, sources: readonly RunSource[]): Promise<ColumnInfo[]> {
    const table = datasetTable(dataset, sources);
    if (!table) this.unavailable('no_table');
    const at = connectionOfDataset(dataset, sources);
    if (!at) this.unavailable('source_unknown');
    if (!(await this.discovery.supportsCatalog(at.connectionId))) this.unavailable('unsupported_engine');
    const from = { connectionId: at.connectionId, databaseName: at.database };
    const options = {
      onReadFailed: (errorName: string, reason: string) => this.logger.warn(`Catalog read failed for model ${semanticModelId} (${errorName}, ${reason})`),
    };
    let read = await readTableColumns(this.discovery, from, table, options);
    // #1135: nothing under the stored names may be another letter case; ask again by the listed ones
    if (read.status === 'checked' && read.items.length === 0) {
      const schemas = await readSchemaTables(this.discovery, from, new Map([[table.schema.toLowerCase(), table.schema]]), options);
      const listed = listedSource(schemas, table);
      if (listed.schema !== table.schema || listed.table !== table.table) read = await readTableColumns(this.discovery, from, listed, options);
    }
    if (read.status !== 'checked') this.unavailable(read.reasonCode);
    // A table always has columns: an empty listing means it is gone or hidden from this login
    if (read.items.length === 0) this.unavailable('table_not_listed');
    return read.items;
  }

  /** The columns behind one stored dataset, for "Add from columns". */
  async ofElement(semanticModelId: string, elementId: string, person: PersonActor, beforeRun?: () => Promise<void>): Promise<DatasetColumns> {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId } });
    if (!row) throw new NotFoundException({ code: 'ELEMENT_NOT_FOUND', message: 'The element is not in this semantic model' });
    if (row.kind !== 'dataset') throw new BadRequestException({ code: 'NOT_A_DATASET', message: 'Only a dataset has columns to add fields from' });
    const dataset = row.inModel ? extractElements(model.model).find((e) => e.kind === 'dataset' && e.key === row.key)?.fragment : undefined;
    if (!dataset) throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The dataset is rejected or not in the model document' });

    const sources = sourcesToRead(model);
    // Also before a remembered answer
    await this.connections.assertMayReadDatasets(person, sources, [dataset]);
    const ofQuery = isQueryDataset(dataset, sources);
    let cached = false;
    let columns: { name: string; dataType: string }[];
    if (ofQuery) {
      const result = await this.queryColumns(model, dataset, beforeRun);
      if (result.status !== 'found') this.unavailable(result.reasonCode);
      ({ cached, columns } = result);
    } else {
      columns = await this.tableColumns(semanticModelId, dataset, sources);
    }
    this.logger.log(
      `Model ${semanticModelId}: ${columns.length} columns of dataset element ${elementId} (${ofQuery ? 'query' : 'table'}${cached ? ', cached' : ''})`,
    );
    return {
      modelVersion: model.modelVersion,
      dataset: row.key,
      sourceKind: ofQuery ? 'query' : 'table',
      columns: columns.map(({ name, dataType }) => ({ name, dataType })),
      cached,
    };
  }

  private unavailable(reason: string): never {
    throw new ServiceUnavailableException({
      code: 'CATALOG_UNAVAILABLE',
      message: 'The columns of the table could not be read from the data source, so nothing was changed',
      details: { reason },
    });
  }
}
