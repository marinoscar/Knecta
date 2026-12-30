import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import type { ForeignKeyInfo, TableInfo } from '../../connections/drivers/driver.interface';
import { DiscoveryService } from '../../discovery/discovery.service';
import { RateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import { ModelConnections } from '../access/model-connections';
import type { OSIDataset, OSIRelationship } from '../agent/osi/types';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';
import {
  CATALOG_CONCURRENCY,
  CatalogReadOptions,
  CatalogTarget,
  catalogSchemas,
  catalogReadFailed,
  matchName,
  readCatalog,
  readSchemas,
  readTableColumns,
  readTables,
  rowEstimateOf,
} from '../catalog/catalog-listing';
import type { AvailableTablesQuery, DatasetFromTableBody } from '../dto/authoring-tables.dto';
import { definitionOf } from '../elements/element-document';
import { datasetNameFor, datasetTable, tableKey } from '../sources/dataset-source';
import { ChosenSource, SourceChoice, SourceChoiceService } from '../sources/source-choice';
import { sourceChoiceOf } from '../sources/source-choice.dto';
import { connectionOfDataset, severalSources } from '../sources/run-sources';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../sources/source-rows';
import type { CatalogRead } from '../regeneration/schema-drift';
import { datasetFromCatalog, relationshipsFromForeignKeys } from './table-dataset';
import { totalPagesOf } from '../../common/utils/paging';

/** Requests per user and minute, for each of the two routes. */
export const AUTHORING_TABLES_RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

export interface AvailableTablesResponse {
  schemas: { name: string; inModel: boolean }[];
  /** The schema listed; null when the database has none this login may see. */
  schema: string | null;
  items: { schema: string; table: string; type: TableInfo['type']; rowCountEstimate?: number }[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /**
   * #676: the database that was read (empty when the connection has none to name), and whether the
   * source fixes it. A query over several sources names a table `<source>.<schema>.<table>`, with
   * the database in front of the schema when the source does not fix one.
   */
  database: string;
  databaseFixed: boolean;
}

export type FromTableWarningCode = 'table_comment_unreadable' | 'unique_keys_unreadable' | 'foreign_keys_unreadable';

export interface DatasetFromTableResponse {
  fragment: OSIDataset;
  warnings: { code: FromTableWarningCode; message: string }[];
  relationships: { fragment: OSIRelationship; source: 'foreign_key' }[];
}

interface LoadedModel {
  id: string;
  /** The source and database that are read. */
  at: CatalogTarget;
  model: unknown;
  datasets: OSIDataset[];
  relationshipNames: string[];
  /** Datasets that are not in the source and database the catalog is read from. */
  notRead: ReadonlySet<string>;
  /** True when the source names its database; false for a source of a whole connection. */
  databaseFixed: boolean;
  /** The source the catalog is read from; only when the model has, or is about to get, several. */
  sourceKey?: string;
}

/**
 * SMA.3 (#621): the tables a dataset can be added from, and the dataset of
 * one of them. Catalog reads only: no row is sampled, no model is called and
 * nothing is written. Logs hold ids, counts and reason codes.
 */
@Injectable()
export class AuthoringTablesService {
  private readonly logger = new Logger(AuthoringTablesService.name);
  readonly listLimiter = new RateLimiter('semantic-model.tables-available', AUTHORING_TABLES_RATE_LIMIT, RATE_WINDOW_MS);
  readonly fromTableLimiter = new RateLimiter('semantic-model.from-table', AUTHORING_TABLES_RATE_LIMIT, RATE_WINDOW_MS);

  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly sourceChoice: SourceChoiceService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** Counts one request of the route for the user; 429 (details.retryAfterSeconds) over 60 per minute. */
  async checkRateLimit(route: 'list' | 'fromTable', userId: string): Promise<void> {
    const hit = await (route === 'list' ? this.listLimiter : this.fromTableLimiter).hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many requests for tables; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** `GET /api/semantic-models/:id/tables/available`. */
  async listAvailable(modelId: string, query: AvailableTablesQuery, person: PersonActor): Promise<AvailableTablesResponse> {
    const model = await this.loadModel(modelId, sourceChoiceOf(query), person);
    const modelSchemas = catalogSchemas(model.model, [], model.notRead);
    const names = this.itemsOf(model, await this.readSchemas(model)).map((s) => s.name);
    const schemas = names.map((name) => ({ name, inModel: modelSchemas.has(name.toLowerCase()) }));

    const schema = query.schema ? matchName(names, query.schema) : this.defaultSchema(names, modelSchemas);
    if (query.schema && !schema) this.schemaNotFound();
    const { page, pageSize } = query;
    const rest = (total: number) => ({
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
      database: model.at.databaseName,
      databaseFixed: model.databaseFixed,
    });
    if (!schema) return { schemas, schema: null, items: [], ...rest(0) };

    const inModel = modelTableKeys(model);
    const q = query.q?.toLowerCase();
    const tables = this.itemsOf(model, await this.readTables(model, schema)).filter(
      (t) => !inModel.has(tableKey({ schema, table: t.name })) && (!q || t.name.toLowerCase().includes(q)),
    );
    const start = (page - 1) * pageSize;
    return {
      schemas,
      schema,
      items: tables.slice(start, start + pageSize).map((t) => ({
        schema,
        table: t.name,
        type: t.type,
        ...rowEstimateOf(t),
      })),
      ...rest(tables.length),
    };
  }

  /** `POST /api/semantic-models/:id/elements/from-table`; `table` is `schema.table`. */
  async datasetFromTable(modelId: string, { table, ...at }: DatasetFromTableBody, person: PersonActor): Promise<DatasetFromTableResponse> {
    const model = await this.loadModel(modelId, sourceChoiceOf(at), person);
    if (modelTableKeys(model).has(table.trim().toLowerCase())) {
      throw new ConflictException({ code: 'TABLE_IN_MODEL', message: 'The table is already a dataset of the semantic model' });
    }
    const source = await this.findTable(model, table);
    const place = [model.at.connectionId, model.at.databaseName, source.schema, source.table] as const;
    const warnings: DatasetFromTableResponse['warnings'] = [];

    const [columnsRead, comment, uniqueKeys, foreignKeys] = await Promise.all([
      readTableColumns(this.discovery, model.at, source, this.readOptions(modelId)),
      readCatalog(async () => ({ data: [(await this.discovery.getTableComment(...place)).data] }), this.readOptions(modelId)),
      readCatalog(() => this.discovery.listUniqueConstraints(...place), this.readOptions(modelId)),
      this.readForeignKeys(model, source.schema),
    ]);
    const columns = this.itemsOf(model, columnsRead);
    // A table always has columns: an empty listing means this login may not see them
    if (columns.length === 0) this.unavailable(model, 'columns_not_listed');
    if (comment.status !== 'checked') {
      warnings.push({ code: 'table_comment_unreadable', message: 'The comment of the table could not be read' });
    }
    if (uniqueKeys.status !== 'checked') {
      warnings.push({ code: 'unique_keys_unreadable', message: 'The unique keys of the table could not be read' });
    }
    if (!foreignKeys.complete) {
      warnings.push({
        code: 'foreign_keys_unreadable',
        message: 'The foreign keys could not all be read, so relationships may be missing',
      });
    }

    const fragment = datasetFromCatalog(
      {
        ...source,
        sourceKey: model.sourceKey,
        columns,
        comment: comment.status === 'checked' ? comment.items[0] : null,
        uniqueKeys: uniqueKeys.status === 'checked' ? uniqueKeys.items : [],
      },
      model.at.databaseName,
      datasetNameFor({ ...source, sourceKey: model.sourceKey }, model.datasets.map((d) => d.name)),
    );
    const relationships = relationshipsFromForeignKeys(foreignKeys.items, fragment, datasetsRead(model), model.relationshipNames);
    this.logger.log(
      `Dataset fragment built from the catalog for model ${modelId}: ${columns.length} field(s), ` +
        `${relationships.length} relationship(s), ${warnings.length} warning(s)`,
    );
    return { fragment, warnings, relationships: relationships.map((r) => ({ fragment: r, source: 'foreign_key' as const })) };
  }

  /** The model and the source to read; without a choice, its first source. */
  private async loadModel(id: string, choice: SourceChoice | undefined, person: PersonActor): Promise<LoadedModel> {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id },
      select: { id: true, model: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw itemNotFound('semantic_model', id);
    const def = definitionOf(model.model);
    if (!def) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    const stored = sourcesToRead(model);
    const { source, database, sources }: Omit<ChosenSource, 'added'> = choice
      ? await this.sourceChoice.choose(stored, choice, person)
      : { source: stored[0], database: stored[0].databaseName ?? '', sources: stored };
    await this.connections.assertMayRead(person, [source]);
    if (!(await this.discovery.supportsCatalog(source.connectionId))) {
      throw new BadRequestException(`Schema discovery not yet implemented for ${source.dbType}`);
    }
    const named = (list: unknown): any[] => (Array.isArray(list) ? list.filter((x) => typeof x?.name === 'string') : []);
    const datasets = named(def.datasets);
    const inSource = datasets.map((d) => ({ name: d.name as string, at: connectionOfDataset(d, sources) })).filter((d) => d.at?.sourceKey === source.key);
    // A source of the whole connection is read in the database of its datasets, unless the request names one
    const databaseName = database || inSource.find((d) => d.at!.database)?.at!.database || '';
    const read = new Set(inSource.filter((d) => d.at!.database.toLowerCase() === databaseName.toLowerCase()).map((d) => d.name));
    return {
      id,
      at: { connectionId: source.connectionId, databaseName },
      databaseFixed: Boolean(source.databaseName),
      model: model.model,
      datasets,
      notRead: new Set(datasets.map((d) => d.name).filter((name) => !read.has(name))),
      ...(severalSources(sources) ? { sourceKey: source.key } : {}),
      relationshipNames: named(def.relationships).map((r) => r.name),
    };
  }

  /** The first schema the model uses that the database still has, else the first of the database. */
  private defaultSchema(names: string[], modelSchemas: ReadonlyMap<string, string>): string | undefined {
    for (const used of modelSchemas.values()) {
      const name = matchName(names, used);
      if (name) return name;
    }
    return names[0];
  }

  /** The table in its letter case in the catalog; 404 when the schema or the table is not there. */
  private async findTable(model: LoadedModel, asked: string): Promise<{ schema: string; table: string }> {
    const dot = asked.indexOf('.');
    // The engines answer an unknown schema differently (an error or no table), so it is looked up first
    const schema = matchName(this.itemsOf(model, await this.readSchemas(model)).map((s) => s.name), asked.slice(0, dot));
    if (!schema) this.tableNotFound();
    const table = matchName(this.itemsOf(model, await this.readTables(model, schema)).map((t) => t.name), asked.slice(dot + 1));
    if (!table) this.tableNotFound();
    return { schema, table };
  }

  private readSchemas(model: LoadedModel) {
    return readSchemas(this.discovery, model.at, this.readOptions(model.id));
  }

  private readTables(model: LoadedModel, schema: string) {
    return readTables(this.discovery, model.at, schema, this.readOptions(model.id));
  }

  /**
   * The keys that start in the table's schema or in a schema of the model: a
   * listing holds the keys that start in one schema, so keys into the table
   * need each of them.
   */
  private async readForeignKeys(model: LoadedModel, schema: string): Promise<{ items: ForeignKeyInfo[]; complete: boolean }> {
    const schemas = catalogSchemas(model.model, [], model.notRead);
    schemas.set(schema.toLowerCase(), schema);
    const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);
    const reads = await Promise.all(
      [...schemas.values()].map((s) =>
        limit(() => readCatalog(() => this.discovery.getForeignKeys(model.at.connectionId, model.at.databaseName, s), this.readOptions(model.id))),
      ),
    );
    return {
      items: reads.flatMap((r) => (r.status === 'checked' ? r.items : [])),
      complete: reads.every((r) => r.status === 'checked'),
    };
  }

  private readOptions(modelId: string): CatalogReadOptions {
    return {
      onReadFailed: (errorName, reason) => this.logger.warn(`Catalog read failed for model ${modelId} (${errorName}, ${reason})`),
    };
  }

  /** The items of a read; 503 when it failed, 422 when the connection has no catalog Knecta reads. */
  private itemsOf<T>(model: LoadedModel, read: CatalogRead<T>): T[] {
    if (read.status !== 'checked') this.unavailable(model, read.reasonCode);
    return read.items;
  }

  private unavailable(model: LoadedModel, reason: string): never {
    throw catalogReadFailed(model.at.connectionId, reason);
  }

  private schemaNotFound(): never {
    throw new NotFoundException({ code: 'SCHEMA_NOT_FOUND', message: 'The database has no such schema, or the connection may not see it' });
  }

  private tableNotFound(): never {
    throw new NotFoundException({ code: 'TABLE_NOT_FOUND', message: 'The database has no such table, or the connection may not see it' });
  }
}

const datasetsRead = (model: LoadedModel): OSIDataset[] => model.datasets.filter((d) => !model.notRead.has(d.name));

/** `schema.table` in lower case of every dataset of the source that is read. */
function modelTableKeys(model: LoadedModel): Set<string> {
  return new Set(datasetsRead(model).flatMap((d) => datasetTable(d) ?? []).map(tableKey));
}
