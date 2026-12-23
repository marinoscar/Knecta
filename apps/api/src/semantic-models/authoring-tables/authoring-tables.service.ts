import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ForeignKeyInfo, TableInfo } from '../../connections/drivers/driver.interface';
import { DiscoveryService } from '../../discovery/discovery.service';
import { InMemoryRateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import type { OSIDataset, OSIRelationship } from '../agent/osi/types';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';
import { CATALOG_CONCURRENCY, CatalogReadOptions, catalogSchemas, readCatalog, readTableColumns } from '../catalog/catalog-listing';
import type { AvailableTablesQuery } from '../dto/authoring-tables.dto';
import { definitionOf } from '../elements/element-document';
import { schemaTableOf } from '../regeneration/regeneration-types';
import type { CatalogRead } from '../regeneration/schema-drift';
import { datasetFromCatalog, datasetNameFor, relationshipsFromForeignKeys } from './table-dataset';
import { firstSourceType, withFirstSource } from '../sources/legacy-source';

/** Requests per user and minute, for each of the two routes. */
export const AUTHORING_TABLES_RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

export interface AvailableTablesResponse {
  schemas: { name: string; inModel: boolean }[];
  /** The schema listed; null when the database has none this login may see. */
  schema: string | null;
  items: { schema: string; table: string; type: TableInfo['type']; rowCountEstimate?: number }[];
  total: number;
}

export type FromTableWarningCode = 'table_comment_unreadable' | 'unique_keys_unreadable' | 'foreign_keys_unreadable';

export interface DatasetFromTableResponse {
  fragment: OSIDataset;
  warnings: { code: FromTableWarningCode; message: string }[];
  relationships: { fragment: OSIRelationship; source: 'foreign_key' }[];
}

interface LoadedModel {
  id: string;
  connectionId: string;
  databaseName: string;
  model: unknown;
  datasets: OSIDataset[];
  relationshipNames: string[];
}

/**
 * SMA.3 (#621): the tables a dataset can be added from, and the dataset of
 * one of them. Catalog reads only: no row is sampled, no model is called and
 * nothing is written. Logs hold ids, counts and reason codes.
 */
@Injectable()
export class AuthoringTablesService {
  private readonly logger = new Logger(AuthoringTablesService.name);
  readonly listLimiter = new InMemoryRateLimiter(AUTHORING_TABLES_RATE_LIMIT, RATE_WINDOW_MS);
  readonly fromTableLimiter = new InMemoryRateLimiter(AUTHORING_TABLES_RATE_LIMIT, RATE_WINDOW_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
  ) {}

  /** Counts one request of the route for the user; 429 (details.retryAfterSeconds) over 60 per minute. */
  checkRateLimit(route: 'list' | 'fromTable', userId: string): void {
    const hit = (route === 'list' ? this.listLimiter : this.fromTableLimiter).hit(userId);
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
  async listAvailable(modelId: string, query: AvailableTablesQuery): Promise<AvailableTablesResponse> {
    const model = await this.loadModel(modelId);
    const modelSchemas = catalogSchemas(model.model);
    const names = this.itemsOf(await this.readSchemas(model)).map((s) => s.name);
    const schemas = names.map((name) => ({ name, inModel: modelSchemas.has(name.toLowerCase()) }));

    const schema = query.schema ? matchName(names, query.schema) : this.defaultSchema(names, modelSchemas);
    if (query.schema && !schema) this.schemaNotFound();
    if (!schema) return { schemas, schema: null, items: [], total: 0 };

    const inModel = modelTableKeys(model);
    const q = query.q?.toLowerCase();
    const tables = this.itemsOf(await this.readTables(model, schema)).filter(
      (t) => !inModel.has(schemaTableOf(`${schema}.${t.name}`)) && (!q || t.name.toLowerCase().includes(q)),
    );
    const start = (query.page - 1) * query.pageSize;
    return {
      schemas,
      schema,
      items: tables.slice(start, start + query.pageSize).map((t) => ({
        schema,
        table: t.name,
        type: t.type,
        // PostgreSQL says -1 for a table that was never analysed: not an estimate
        ...(typeof t.rowCountEstimate === 'number' && t.rowCountEstimate >= 0 ? { rowCountEstimate: t.rowCountEstimate } : {}),
      })),
      total: tables.length,
    };
  }

  /** `POST /api/semantic-models/:id/elements/from-table`; `table` is `schema.table`. */
  async datasetFromTable(modelId: string, table: string): Promise<DatasetFromTableResponse> {
    const model = await this.loadModel(modelId);
    if (modelTableKeys(model).has(schemaTableOf(table))) {
      throw new ConflictException({ code: 'TABLE_IN_MODEL', message: 'The table is already a dataset of the semantic model' });
    }
    const source = await this.findTable(model, table);
    const at = [model.connectionId, model.databaseName, source.schema, source.table] as const;
    const warnings: DatasetFromTableResponse['warnings'] = [];

    const [columnsRead, comment, uniqueKeys, foreignKeys] = await Promise.all([
      readTableColumns(this.discovery, model, source, this.readOptions(modelId)),
      readCatalog(async () => ({ data: [(await this.discovery.getTableComment(...at)).data] }), this.readOptions(modelId)),
      readCatalog(() => this.discovery.listUniqueConstraints(...at), this.readOptions(modelId)),
      this.readForeignKeys(model, source.schema),
    ]);
    const columns = this.itemsOf(columnsRead);
    // A table always has columns: an empty listing means this login may not see them
    if (columns.length === 0) this.unavailable('columns_not_listed');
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
        columns,
        comment: comment.status === 'checked' ? comment.items[0] : null,
        uniqueKeys: uniqueKeys.status === 'checked' ? uniqueKeys.items : [],
      },
      model.databaseName,
      datasetNameFor(source.schema, source.table, model.datasets.map((d) => d.name)),
    );
    const relationships = relationshipsFromForeignKeys(foreignKeys.items, fragment, model.datasets, model.relationshipNames);
    this.logger.log(
      `Dataset fragment built from the catalog for model ${modelId}: ${columns.length} field(s), ` +
        `${relationships.length} relationship(s), ${warnings.length} warning(s)`,
    );
    return { fragment, warnings, relationships: relationships.map((r) => ({ fragment: r, source: 'foreign_key' as const })) };
  }

  private async loadModel(id: string): Promise<LoadedModel> {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id },
      select: { id: true, connectionId: true, databaseName: true, model: true, connection: { select: { dbType: true } } },
    });
    if (!model) throw new NotFoundException(`Semantic model with ID ${id} not found`);
    const def = definitionOf(model.model);
    if (!def) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    const { connectionId, databaseName } = withFirstSource(model);
    if (!(await this.discovery.supportsCatalog(connectionId))) {
      throw new BadRequestException(`Schema discovery not yet implemented for ${firstSourceType(model)}`);
    }
    const named = (list: unknown): any[] => (Array.isArray(list) ? list.filter((x) => typeof x?.name === 'string') : []);
    return {
      id,
      connectionId,
      databaseName,
      model: model.model,
      datasets: named(def.datasets),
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
    const schema = matchName(this.itemsOf(await this.readSchemas(model)).map((s) => s.name), asked.slice(0, dot));
    if (!schema) this.tableNotFound();
    const table = matchName(this.itemsOf(await this.readTables(model, schema)).map((t) => t.name), asked.slice(dot + 1));
    if (!table) this.tableNotFound();
    return { schema, table };
  }

  private readSchemas(model: LoadedModel) {
    return readCatalog(() => this.discovery.listSchemas(model.connectionId, model.databaseName), this.readOptions(model.id));
  }

  private readTables(model: LoadedModel, schema: string) {
    return readCatalog(() => this.discovery.listTables(model.connectionId, model.databaseName, schema), this.readOptions(model.id));
  }

  /**
   * The keys that start in the table's schema or in a schema of the model: a
   * listing holds the keys that start in one schema, so keys into the table
   * need each of them.
   */
  private async readForeignKeys(model: LoadedModel, schema: string): Promise<{ items: ForeignKeyInfo[]; complete: boolean }> {
    const schemas = catalogSchemas(model.model);
    schemas.set(schema.toLowerCase(), schema);
    const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);
    const reads = await Promise.all(
      [...schemas.values()].map((s) =>
        limit(() => readCatalog(() => this.discovery.getForeignKeys(model.connectionId, model.databaseName, s), this.readOptions(model.id))),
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

  /** The items of a read; 503 when it failed. */
  private itemsOf<T>(read: CatalogRead<T>): T[] {
    if (read.status !== 'checked') this.unavailable(read.reasonCode);
    return read.items;
  }

  private unavailable(reason: string): never {
    throw new ServiceUnavailableException({
      code: 'CATALOG_UNAVAILABLE',
      message: 'The catalog of the data source could not be read',
      details: { reason },
    });
  }

  private schemaNotFound(): never {
    throw new NotFoundException({ code: 'SCHEMA_NOT_FOUND', message: 'The database has no such schema, or the connection may not see it' });
  }

  private tableNotFound(): never {
    throw new NotFoundException({ code: 'TABLE_NOT_FOUND', message: 'The database has no such table, or the connection may not see it' });
  }
}

/** The name as asked for, else the first one equal to it without letter case. */
function matchName(names: readonly string[], asked: string): string | undefined {
  return names.find((n) => n === asked) ?? names.find((n) => n.toLowerCase() === asked.toLowerCase());
}

/** `schema.table` in lower case of every dataset, as regeneration decides which tables are in the model. */
function modelTableKeys(model: LoadedModel): Set<string> {
  return new Set(model.datasets.map((d) => schemaTableOf(d.source)).filter(Boolean));
}
