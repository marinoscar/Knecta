import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Prisma } from '@prisma/client';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import type { ForeignKeyInfo, TableInfo } from '../../connections/drivers/driver.interface';
import { sqlDialectOf } from '../../data-agent/agent/sql/sql-analysis';
import { DiscoveryService } from '../../discovery/discovery.service';
import { LlmService, type PhaseModelInfo } from '../../llm/llm.service';
import { InMemoryRateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { AgentService } from '../agent/agent.service';
import { warehouseEngineName } from '../agent/metrics/warehouse-engine';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';
import {
  CATALOG_CONCURRENCY,
  catalogUnavailable,
  readCatalog,
  readSchemas,
  readTableColumns,
  readTables,
  type CatalogReadOptions,
  type CatalogTarget,
} from '../catalog/catalog-listing';
import { normalizeGenerationContext } from '../context/generation-context';
import { definitionOf } from '../elements/element-document';
import type { CatalogRead } from '../regeneration/schema-drift';
import { analyzeDatasetQuery, type DatasetQueryOptions, type DatasetQueryRead } from '../sources/dataset-query';
import { datasetTable } from '../sources/dataset-source';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import type { ModelSource } from '../sources/source-rows';
import { tracedStructuredCall } from '../utils/traced-structured-call';
import {
  MAX_DRAFT_TABLES,
  catalogText,
  changedLines,
  draftTableKey,
  nearestTable,
  rankTables,
  requestWords,
  type DraftCatalogTable,
  type DraftCatalogText,
} from './dataset-query-draft.catalog';
import { buildQueryDraftPrompt, buildQueryDraftRetryPrompt, type DraftTurn } from './dataset-query-draft.prompt';
import {
  MAX_QUERY_DRAFT_CALLS,
  MAX_QUERY_DRAFT_COLUMN_READS,
  MAX_QUERY_DRAFT_SCHEMAS,
  QUERY_DRAFT_RATE_LIMIT,
  QUERY_DRAFT_RATE_WINDOW_MS,
  QueryDraftOutputSchema,
  WRITE_REQUESTED,
  readQueryDraftAnswer,
  type QueryDraftProblem,
  type QueryDraftResponse,
} from './dataset-query-draft.types';

/** Phase of `agentConfigs.semanticModel` the draft runs on. */
const PHASE = 'queryDraft';

export interface QueryDraftRequest {
  request: string;
  currentSql?: string | null;
  sourceKeys?: string[] | null;
  history?: DraftTurn[] | null;
}

/** How a draft request ended, for the audit entry. */
type Outcome = 'drafted' | 'no_query' | 'refused' | 'write_requested' | 'llm_error' | 'invalid_response';

/** The catalog of one source as far as it was read. */
interface DraftCatalog {
  /** The schemas of the database, in their letter case; null when they could not all be told. */
  schemaNames: string[];
  /** Per listed schema (lower case): its tables, or why they could not be listed. */
  listed: Map<string, CatalogRead<TableInfo>>;
  tables: DraftCatalogTable[];
  foreignKeys: ForeignKeyInfo[];
  text: DraftCatalogText;
}

/**
 * QDS.5 (#671; docs/research/datasets-from-a-query.md, section 13): the AI
 * drafts the query of a query dataset from a request in plain language.
 *
 * The prompt holds the request, the current query and the history as the
 * person typed them, the saved generation context, and the catalog of the
 * source as names only. This service reads the catalog (names, types, keys,
 * comments) and never a row: it calls no query, sample or statistics method
 * of the discovery service, and it never runs the draft.
 *
 * What the model answers is checked by `analyzeDatasetQuery`, the one decider
 * of #668, and against the tables of the catalog. A refused draft is retried
 * once with the problems named; after that the answer holds no query.
 *
 * Nothing is stored but the LLM trace of each call. The audit entry and the
 * logs hold ids, the outcome and counts: never the request or a query.
 */
@Injectable()
export class DatasetQueryDraftService {
  private readonly logger = new Logger(DatasetQueryDraftService.name);
  /** Per user; in memory, one API process (as the drafts limiter). */
  readonly limiter = new InMemoryRateLimiter(QUERY_DRAFT_RATE_LIMIT, QUERY_DRAFT_RATE_WINDOW_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly agentService: AgentService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly discovery: DiscoveryService,
    private readonly sources: SemanticModelSourcesService,
  ) {}

  /** Counts one draft request for the user; 429 `RATE_LIMITED` over the limit. */
  checkRateLimit(userId: string): void {
    const hit = this.limiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'RATE_LIMITED',
          message: 'Too many query drafts; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async draft(modelId: string, req: QueryDraftRequest, userId: string): Promise<QueryDraftResponse> {
    const { queryDatasets } = resolveSemanticModelSettings((await this.systemSettingsService.getSettings()).semanticModel);
    if (!queryDatasets.enabled) {
      throw new ForbiddenException({ code: 'QUERY_DATASETS_DISABLED', message: 'Datasets from a query are switched off' });
    }
    if (!queryDatasets.ai.enabled) {
      throw new ForbiddenException({ code: 'QUERY_DRAFT_DISABLED', message: 'AI drafts of a dataset query are switched off' });
    }

    const stored = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, model: true, generationContext: true },
    });
    if (!stored) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);

    const currentSql = typeof req.currentSql === 'string' && req.currentSql.trim() ? req.currentSql : null;
    if (currentSql && currentSql.length > queryDatasets.maxQueryLength) {
      throw new UnprocessableEntityException({
        code: 'QUERY_TOO_LONG',
        message: `The query is longer than ${queryDatasets.maxQueryLength} characters`,
        details: { maxQueryLength: queryDatasets.maxQueryLength },
      });
    }

    const sources = await this.sources.sourcesOf(modelId);
    const source = this.sourceOf(sources, req.sourceKeys ?? null);
    const dialect = sqlDialectOf(source.dbType);
    // An engine no grammar reads: its queries could not be checked
    if (!dialect) throw catalogUnavailable('engine_not_supported');
    const datasets = datasetsOf(stored.model);
    const rules: DatasetQueryOptions = { maxQueryLength: queryDatasets.maxQueryLength, sources, sourceKeys: [source.key], datasets };

    // Before the catalog: a deployment without a provider answers without a warehouse round trip
    const chat = await this.chatModel();

    const history = (req.history ?? []).filter((t) => t.text.trim());
    const queryReads = currentSql ? analyzeDatasetQuery(currentSql, dialect, rules).reads : [];
    const catalog = await this.readCatalog(modelId, source, {
      queryReads,
      words: requestWords(req.request, ...history.filter((t) => t.role === 'user').map((t) => t.text)),
      modelTables: datasets.flatMap((d) => {
        const table = datasetTable(d, sources);
        return table && (sources.length === 1 || table.sourceKey === source.key) ? [table] : [];
      }),
    });

    const context = normalizeGenerationContext(stored.generationContext);
    const prompt = buildQueryDraftPrompt({
      engine: warehouseEngineName(source.dbType) ?? 'ANSI SQL',
      database: source.databaseName,
      catalog: catalog.text.text,
      omittedTables: catalog.text.omitted,
      request: req.request,
      currentSql,
      history,
      context,
    });

    const auditBase = {
      semanticModelId: modelId,
      sourceKeys: [source.key],
      tableCount: catalog.text.considered.length,
      catalogTables: catalog.tables.length,
      refine: currentSql !== null,
      historyTurns: history.length,
    };
    const finish = async (outcome: Outcome, calls: number, traceId: string | null, problems: QueryDraftProblem[]) => {
      await this.audit(userId, modelId, { ...auditBase, outcome, calls, problemCodes: [...new Set(problems.map((p) => p.code))], traceId });
      this.logger.log(
        `Query draft on model ${modelId}: ${outcome}, ${calls} call(s), ${auditBase.tableCount} of ${auditBase.catalogTables} table(s) in the prompt`,
      );
    };

    let callPrompt = prompt;
    let traceId: string | null = null;
    let explanation = '';
    let problems: QueryDraftProblem[] = [];
    for (let attempt = 0; attempt < MAX_QUERY_DRAFT_CALLS; attempt += 1) {
      const call = await tracedStructuredCall(this.prisma, this.logger, {
        modelId,
        llm: chat.llm,
        provider: chat.provider,
        info: chat.info,
        phase: PHASE,
        purpose: 'draft_dataset_query',
        schema: QueryDraftOutputSchema,
        prompt: callPrompt,
        context,
        callIndex: attempt,
        what: 'query draft',
      });
      traceId = call.traceId ?? traceId;
      const answer = call.error ? null : readQueryDraftAnswer(call.candidate);
      if (!answer) {
        const outcome: Outcome = call.error ? 'llm_error' : 'invalid_response';
        await finish(outcome, attempt + 1, traceId, []);
        throw new BadGatewayException(
          call.error
            ? { code: 'DRAFT_FAILED', message: 'The model call failed; try again', details: { traceId } }
            : { code: 'DRAFT_INVALID_RESPONSE', message: 'The model answer could not be read; try again', details: { traceId } },
        );
      }
      explanation = answer.explanation;

      if (answer.writeRequested) {
        // Whatever the model wrote next to the flag is not returned
        problems = [{ code: WRITE_REQUESTED, line: 1, column: 1 }];
        await finish('write_requested', attempt + 1, traceId, problems);
        return {
          sql: null,
          explanation: explanation || 'A dataset query can only read data. Describe the rows the dataset should hold instead.',
          reads: [],
          changed: [],
          problems,
          traceId,
        };
      }
      if (!answer.sql) {
        await finish('no_query', attempt + 1, traceId, []);
        return { sql: null, explanation: this.withTables(explanation, catalog.text), reads: [], changed: [], problems: [], traceId };
      }

      const analysis = analyzeDatasetQuery(answer.sql, dialect, rules);
      problems = analysis.ok ? missingTables(answer.sql, analysis.reads, catalog) : analysis.problems;
      if (problems.length === 0) {
        await finish('drafted', attempt + 1, traceId, []);
        return {
          sql: answer.sql,
          explanation: this.withTables(explanation, catalog.text),
          reads: analysis.reads,
          changed: currentSql ? changedLines(currentSql, answer.sql) : [],
          problems: [],
          traceId,
        };
      }
      callPrompt = buildQueryDraftRetryPrompt(prompt, { sql: answer.sql, problems: problems.map(problemInWords) });
    }

    await finish('refused', MAX_QUERY_DRAFT_CALLS, traceId, problems);
    return {
      sql: null,
      explanation: 'The AI did not produce a query that passes the read-only rules of a dataset query. Change the request and ask again, or write the query yourself.',
      reads: [],
      changed: [],
      problems,
      traceId,
    };
  }

  /** The one source the draft reads; several sources in one query come with #676. */
  private sourceOf(sources: ModelSource[], keys: string[] | null): ModelSource {
    if (sources.length === 0) {
      throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model has no connection to read from' });
    }
    const asked = [...new Set(keys ?? [])];
    if (asked.length > 1) {
      throw new UnprocessableEntityException({
        code: 'MULTI_SOURCE_NOT_SUPPORTED',
        message: 'A dataset query over more than one source is not supported yet',
      });
    }
    if (asked.length === 0) {
      if (sources.length === 1) return sources[0];
      throw new UnprocessableEntityException({
        code: 'SOURCE_REQUIRED',
        message: 'The model has several sources: say which one the query reads (sourceKeys)',
        details: { sourceKeys: sources.map((s) => s.key) },
      });
    }
    const source = sources.find((s) => s.key === asked[0]);
    if (!source) {
      throw new UnprocessableEntityException({
        code: 'SOURCE_NOT_FOUND',
        message: 'The model has no source with that key',
        details: { sourceKeys: sources.map((s) => s.key) },
      });
    }
    return source;
  }

  /**
   * The catalog of the source: its schemas and tables, the columns of the
   * tables most likely to matter, the foreign keys, and the unique keys of the
   * tables that enter the prompt. Catalog reads only. 503 when the schemas or
   * every table listing cannot be read; a single failed read leaves its table
   * or keys out.
   */
  private async readCatalog(
    modelId: string,
    source: ModelSource,
    want: { queryReads: DatasetQueryRead[]; words: string[]; modelTables: { schema: string; table: string }[] },
  ): Promise<DraftCatalog> {
    if (!(await this.discovery.supportsCatalog(source.connectionId))) throw catalogUnavailable('catalog_not_supported');
    const target: CatalogTarget = { connectionId: source.connectionId, databaseName: source.databaseName ?? '' };
    const options: CatalogReadOptions = {
      onReadFailed: (errorName, reason) => this.logger.warn(`Catalog read failed for a query draft on model ${modelId} (${errorName}, ${reason})`),
    };
    const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);

    const schemasRead = await readSchemas(this.discovery, target, options);
    if (schemasRead.status !== 'checked') throw catalogUnavailable(schemasRead.reasonCode);
    const schemaNames = schemasRead.items.map((s) => s.name);
    const queryTables = new Set(want.queryReads.map(draftTableKey));
    const modelTables = new Set(want.modelTables.map(draftTableKey));
    const first = new Set([...want.queryReads, ...want.modelTables].map((t) => t.schema.toLowerCase()));
    const schemas = [...schemaNames.filter((s) => first.has(s.toLowerCase())), ...schemaNames.filter((s) => !first.has(s.toLowerCase()))].slice(
      0,
      MAX_QUERY_DRAFT_SCHEMAS,
    );

    const listed = new Map<string, CatalogRead<TableInfo>>();
    const foreignKeys: ForeignKeyInfo[] = [];
    await Promise.all(
      schemas.map((schema) =>
        limit(async () => {
          listed.set(schema.toLowerCase(), await readTables(this.discovery, target, schema, options));
          const keys = await readCatalog(() => this.discovery.getForeignKeys(target.connectionId, target.databaseName, schema), options);
          if (keys.status === 'checked') foreignKeys.push(...keys.items);
        }),
      ),
    );
    const reads = [...listed.values()];
    if (reads.length > 0 && reads.every((r) => r.status !== 'checked')) {
      throw catalogUnavailable(reads[0].status === 'inconclusive' ? reads[0].reasonCode : 'discovery_failed');
    }
    // In the order of the schemas, whatever order the listings came back in
    const tables: DraftCatalogTable[] = schemas.flatMap((schema) => {
      const read = listed.get(schema.toLowerCase());
      return read?.status === 'checked' ? read.items.map((t) => ({ schema, table: t.name, type: t.type, comment: t.comment ?? null })) : [];
    });

    // By name first: the columns of the most likely tables are read, then the choice is made again with them
    const rank = () => rankTables({ tables, queryTables, words: want.words, foreignKeys, modelTables });
    await Promise.all(
      rank()
        .slice(0, MAX_QUERY_DRAFT_COLUMN_READS)
        .map(({ table }) =>
          limit(async () => {
            const columns = await readTableColumns(this.discovery, target, table, options);
            if (columns.status === 'checked') table.columns = columns.items;
          }),
        ),
    );
    const ranked = rank().filter(({ table }) => (table.columns?.length ?? 0) > 0);
    await Promise.all(
      ranked.slice(0, MAX_DRAFT_TABLES).map(({ table }) =>
        limit(async () => {
          const unique = await readCatalog(
            () => this.discovery.listUniqueConstraints(target.connectionId, target.databaseName, table.schema, table.table),
            options,
          );
          if (unique.status === 'checked') table.uniqueKeys = unique.items;
        }),
      ),
    );
    return { schemaNames, listed, tables, foreignKeys, text: catalogText(ranked, foreignKeys) };
  }

  /** The explanation, with the tables considered when the catalog was cut to fit. */
  private withTables(explanation: string, text: DraftCatalogText): string {
    if (text.omitted === 0) return explanation;
    const note = `The catalog was cut to fit: ${text.considered.length} of ${text.considered.length + text.omitted} tables were considered (${text.considered.join(', ')}).`;
    return explanation ? `${explanation}\n\n${note}` : note;
  }

  /** The chat model of the phase; 409 `LLM_NOT_CONFIGURED` when none can be built. */
  private async chatModel(): Promise<{ llm: BaseChatModel; provider: string; info: PhaseModelInfo }> {
    try {
      const { provider, agentConfig } = await this.agentService.resolveAgentConfig();
      const { config, info } = await this.llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, PHASE);
      return { llm: await this.llmService.getChatModel(provider, config), provider, info };
    } catch (error) {
      this.logger.warn(`No chat model for the ${PHASE} phase (${(error as Error)?.name ?? 'Error'})`);
      throw new ConflictException({
        code: 'LLM_NOT_CONFIGURED',
        message: 'No LLM provider is configured for query drafts. Add or enable one under Administration, LLM providers.',
      });
    }
  }

  /** `semantic_model.dataset_query_drafted`: ids, source keys, outcome, codes and counts only. */
  private async audit(userId: string, modelId: string, meta: Record<string, unknown>): Promise<void> {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.dataset_query_drafted',
        targetType: 'semantic_model',
        targetId: modelId,
        meta: meta as Prisma.InputJsonValue,
      },
    });
  }
}

function datasetsOf(doc: unknown): unknown[] {
  const datasets = definitionOf(doc)?.datasets;
  return Array.isArray(datasets) ? datasets : [];
}

/**
 * The tables a draft reads that the catalog says are not there. A table is
 * missing only when its schema was listed and does not hold it, or when the
 * database has no such schema; a schema that was not listed, or whose listing
 * failed, proves nothing and gives no problem.
 */
function missingTables(sql: string, reads: readonly DatasetQueryRead[], catalog: DraftCatalog): QueryDraftProblem[] {
  const schemas = new Set(catalog.schemaNames.map((s) => s.toLowerCase()));
  const problems: QueryDraftProblem[] = [];
  for (const read of reads) {
    const listing = catalog.listed.get(read.schema.toLowerCase());
    const missing = schemas.has(read.schema.toLowerCase())
      ? listing?.status === 'checked' && !listing.items.some((t) => t.name.toLowerCase() === read.table.toLowerCase())
      : true;
    if (!missing) continue;
    const suggestion = nearestTable(read, catalog.tables);
    problems.push({ code: 'unknown_table', ...placeOf(sql, read), table: `${read.schema}.${read.table}`, ...(suggestion ? { suggestion } : {}) });
  }
  return problems;
}

/** Where the text names the table as `schema.table`, quoted or not; line 1, column 1 when it is written another way. */
function placeOf(sql: string, read: { schema: string; table: string }): { line: number; column: number } {
  const part = (name: string) => `["\`\\[]?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["\`\\]]?`;
  const at = new RegExp(`${part(read.schema)}\\s*\\.\\s*${part(read.table)}`, 'i').exec(sql)?.index;
  if (at === undefined) return { line: 1, column: 1 };
  const before = sql.slice(0, at).split('\n');
  return { line: before.length, column: before[before.length - 1].length + 1 };
}

/** A problem for the retry prompt: its code and place, the table and the nearest name. Never the query. */
function problemInWords(p: QueryDraftProblem): string {
  return [
    `${p.code} at line ${p.line}, column ${p.column}`,
    p.table ? `: ${p.table} is not a table the query may read` : '',
    p.suggestion ? ` (the catalog has ${p.suggestion})` : '',
  ].join('');
}
