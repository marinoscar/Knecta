import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import type { ForeignKeyInfo, TableInfo } from '../../connections/drivers/driver.interface';
import { sqlDialectOf, type SqlDialect } from '../../common/sql/sql-analysis';
import { DiscoveryService } from '../../discovery/discovery.service';
import { LlmService, type PhaseModelInfo } from '../../llm/llm.service';
import { windowOf, type RegisteredModelFacts } from '../../llm/registered-model-facts';
import { RateLimiter } from '../../oauth/rate-limiter';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { ModelConnections } from '../access/model-connections';
import { AgentService } from '../agent/agent.service';
import { warehouseEngineName } from '../agent/metrics/warehouse-engine';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';
import {
  CATALOG_CONCURRENCY,
  catalogReadFailed,
  catalogUnavailable,
  readCatalog,
  readSchemas,
  readTables,
  type CatalogReadOptions,
  type CatalogTarget,
} from '../catalog/catalog-listing';
import type { PromptContext } from '../context/context-block';
import { ModelContextService, typedContext } from '../context/model-context.service';
import { resolveRequestContext } from '../context/generation-context';
import { definitionOf } from '../elements/element-document';
import type { CatalogRead } from '../regeneration/schema-drift';
import {
  analyzeDatasetQuery,
  crossSourceTableName,
  crossSourceTablePrefix,
  sourceAlias,
  datasetQueryNameMatch,
  foldName,
  type DatasetQueryNameMatch,
  type DatasetQueryOptions,
  type DatasetQueryRead,
} from '../sources/dataset-query';
import { datasetQueryDialect } from '../sources/dataset-relation';
import { datasetTable } from '../sources/dataset-source';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import { withSourceKeys, type RunSource } from '../sources/run-sources';
import { SourceChoiceService, databaseToName, type SourceChoice } from '../sources/source-choice';
import { tracedStructuredCall } from '../utils/traced-structured-call';
import {
  DRAFT_CATALOG_TOKEN_BUDGET,
  MAX_DRAFT_TABLES,
  catalogText,
  changedLines,
  draftTableKey,
  nearestTable,
  rankTables,
  requestWords,
  tableNamesIn,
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
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

/** Phase of `agentConfigs.semanticModel` the draft runs on. */
const PHASE = 'queryDraft';

export interface QueryDraftRequest {
  request: string;
  currentSql?: string | null;
  sourceKeys?: string[] | null;
  /** #1325: the one source of the query instead; the model need not have it yet, and none is stored. */
  datasetSource?: SourceChoice;
  history?: DraftTurn[] | null;
}

/**
 * How a draft request ended, for the audit entry. A request that ends in an
 * error of its own (`CONTEXT_EXCEEDS_MODEL_WINDOW`, `CATALOG_UNAVAILABLE`,
 * `LLM_NOT_CONFIGURED`) has the error's code in lower case,
 * and `error` when it has none.
 */
type Outcome = 'drafted' | 'no_query' | 'refused' | 'write_requested' | 'llm_error' | 'invalid_response';

/** What is known of a request so far, for its audit entry whichever way it ends. */
interface DraftProgress {
  meta: Record<string, unknown>;
  calls: number;
  traceId: string | null;
  audited: boolean;
}

/** The audit outcome of an error that left the draft: its code in lower case; never its message. */
function outcomeOfError(error: unknown): string {
  const response = error instanceof HttpException ? error.getResponse() : null;
  const code = typeof response === 'object' && response !== null ? (response as { code?: unknown }).code : null;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,60}$/.test(code) ? code.toLowerCase() : 'error';
}

/** The catalog of one source as far as it was read. */
interface DraftCatalog {
  /** The schemas of the database, in their letter case; null when they could not all be told. */
  schemaNames: string[];
  /** Per listed schema (lower case): its tables, or why they could not be listed. */
  listed: Map<string, CatalogRead<TableInfo>>;
  tables: DraftCatalogTable[];
  foreignKeys: ForeignKeyInfo[];
  text: DraftCatalogText;
  /** Schemas whose tables are unknown: beyond the schema limit, or their listing failed. */
  schemasNotListed: number;
  /** #676: the catalog of each source of a query over several; the fields above then hold their sum. */
  bySource?: Map<string, DraftCatalog>;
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
 * logs hold ids, the outcome and counts: never the request or a query. Every
 * request on a model that exists is audited once, also one that ends in an
 * error.
 */
@Injectable()
export class DatasetQueryDraftService {
  private readonly logger = new Logger(DatasetQueryDraftService.name);
  /** Per user, counted over all API processes. */
  readonly limiter = new RateLimiter('semantic-model.query-draft', QUERY_DRAFT_RATE_LIMIT, QUERY_DRAFT_RATE_WINDOW_MS);

  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly agentService: AgentService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly discovery: DiscoveryService,
    private readonly sources: SemanticModelSourcesService,
    private readonly sourceChoice: SourceChoiceService,
    @Optional() private readonly modelContext?: ModelContextService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** Counts one draft request for the user; 429 `RATE_LIMITED` over the limit. */
  async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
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

  async draft(modelId: string, req: QueryDraftRequest, person: PersonActor): Promise<QueryDraftResponse> {
    return startAiUsage({ userId: person.id, feature: 'semantic_model_drafts', sourceType: 'semantic_model', sourceId: modelId }, () =>
      this.draftQuery(modelId, req, person),
    );
  }

  private async draftQuery(modelId: string, req: QueryDraftRequest, person: PersonActor): Promise<QueryDraftResponse> {
    const { queryDatasets } = resolveSemanticModelSettings((await this.systemSettingsService.getSettings()).semanticModel);
    if (!queryDatasets.enabled) {
      throw new ForbiddenException({ code: 'QUERY_DATASETS_DISABLED', message: 'Datasets from a query are switched off' });
    }
    if (!queryDatasets.ai.enabled) {
      throw new ForbiddenException({ code: 'QUERY_DRAFT_DISABLED', message: 'AI drafts of a dataset query are switched off' });
    }

    const stored = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, status: true, model: true, generationContext: true },
    });
    if (!stored) throw itemNotFound('semantic_model', modelId);
    assertModelNotDeleting(stored);

    const progress: DraftProgress = { meta: { semanticModelId: modelId }, calls: 0, traceId: null, audited: false };
    try {
      return await this.draftOf(stored, req, person, queryDatasets, progress);
    } catch (error) {
      if (!progress.audited) await this.auditFailure(person.id, modelId, progress, outcomeOfError(error));
      throw error;
    }
  }

  private async draftOf(
    stored: { id: string; model: unknown; generationContext: string | null },
    req: QueryDraftRequest,
    person: PersonActor,
    queryDatasets: { maxQueryLength: number },
    progress: DraftProgress,
  ): Promise<QueryDraftResponse> {
    const modelId = stored.id;
    const currentSql = typeof req.currentSql === 'string' && req.currentSql.trim() ? req.currentSql : null;
    if (currentSql && currentSql.length > queryDatasets.maxQueryLength) {
      throw new UnprocessableEntityException({
        code: 'QUERY_TOO_LONG',
        message: `The query is longer than ${queryDatasets.maxQueryLength} characters`,
        details: { maxQueryLength: queryDatasets.maxQueryLength },
      });
    }

    const modelSources: RunSource[] = await this.sources.sourcesOf(modelId);
    const choice = req.datasetSource ? await this.sourceChoice.choose(modelSources, req.datasetSource, person) : null;
    const sources = choice?.sources ?? modelSources;
    const chosen = choice ? [choice.source] : this.sourcesOf(sources, req.sourceKeys ?? null);
    await this.connections.assertMayRead(person, chosen);
    // The source reads every database of its connection: the query has to name the one asked for
    const askedDatabase = databaseToName(choice);
    const source = chosen[0];
    // #676: a query over several sources is DuckDB SQL, each table written with its source in front
    const cross = chosen.length > 1;
    const sourceKeys = chosen.map((s) => s.key);
    progress.meta = { ...progress.meta, sourceKeys, refine: currentSql !== null };
    const dialect = cross ? 'duckdb' : sqlDialectOf(source.dbType);
    // An engine no grammar reads: its queries could not be checked
    if (!dialect || (cross && chosen.some((s) => !datasetQueryDialect(s.dbType)))) throw catalogUnavailable('engine_not_supported');
    // With one more source, a dataset that names none is still in the source the model has
    const datasets = datasetsOf(choice ? withSourceKeys(stored.model, modelSources) : stored.model);
    const inFront = askedDatabase === null ? null : databasePrefix(askedDatabase, dialect);
    const rules: DatasetQueryOptions = { maxQueryLength: queryDatasets.maxQueryLength, sources, sourceKeys, datasets, ...(cross ? { crossSource: true } : {}) };

    // Before the catalog: a deployment without a provider answers without a warehouse round trip
    const chat = await this.chatModel();

    const history = (req.history ?? []).filter((t) => t.text.trim());
    const queryAnalysis = currentSql ? analyzeDatasetQuery(currentSql, dialect, rules) : null;
    // A current query that does not pass the check gives no reads: its tables are then found by name alone
    const queryReads: { sourceKey?: string | null; schema: string; table: string }[] = queryAnalysis
      ? queryAnalysis.ok
        ? queryAnalysis.reads
        : [...queryAnalysis.reads, ...tableNamesIn(currentSql!)]
      : [];
    const words = requestWords(req.request, ...history.filter((t) => t.role === 'user').map((t) => t.text));
    const catalogOf = (of: RunSource, limits?: { maxTables: number; tokenBudget: number }) =>
      this.readCatalog(
        modelId,
        of,
        {
          // A read that names its source counts for that source only; a name found without a grammar for each
          queryReads: queryReads.filter((r) => !cross || r.sourceKey == null || r.sourceKey === of.key),
          words,
          modelTables: datasets.flatMap((d) => {
            const table = datasetTable(d, sources);
            return table && (sources.length === 1 || table.sourceKey === of.key) ? [table] : [];
          }),
        },
        cross
          ? { prefix: (database: string) => crossSourceTablePrefix(of, database), limits }
          : askedDatabase !== null
            ? { prefix: () => inFront!, database: askedDatabase }
            : undefined,
      );
    let catalog: DraftCatalog;
    if (cross) {
      // The room of the prompt is shared out between the sources
      const limits = { maxTables: Math.max(1, Math.floor(MAX_DRAFT_TABLES / chosen.length)), tokenBudget: Math.floor(DRAFT_CATALOG_TOKEN_BUDGET / chosen.length) };
      const parts = await Promise.all(chosen.map((s) => catalogOf(s, limits)));
      catalog = {
        schemaNames: [],
        listed: new Map(),
        tables: parts.flatMap((c) => c.tables),
        foreignKeys: [],
        text: {
          text: parts.map((c) => c.text.text).filter((t) => t).join('\n\n'),
          considered: parts.flatMap((c) => c.text.considered),
          tables: parts.flatMap((c) => c.text.tables),
          omitted: parts.reduce((n, c) => n + c.text.omitted, 0),
          shortened: parts.reduce((n, c) => n + c.text.shortened, 0),
        },
        schemasNotListed: parts.reduce((n, c) => n + c.schemasNotListed, 0),
        bySource: new Map(chosen.map((s, i) => [s.key, parts[i]])),
      };
    } else {
      catalog = await catalogOf(source);
    }

    const request = {
      semanticModelId: modelId,
      ...resolveRequestContext(stored.generationContext, undefined),
      ...windowOf(chat),
      person,
    };
    // The files about the tables the prompt shows, each on its own source
    const shown = cross
      ? chosen.flatMap((s) => (catalog.bySource?.get(s.key)?.text.tables ?? []).map((table) => ({ ...table, sourceKey: s.key })))
      : catalog.text.tables.map((table) => ({ ...table, sourceKey: source.key }));
    const promptWith = (context: PromptContext) => buildQueryDraftPrompt({
      engine: cross ? 'DuckDB' : (warehouseEngineName(source.dbType) ?? 'ANSI SQL'),
      database: cross ? null : (askedDatabase ?? source.databaseName),
      nameDatabase: askedDatabase !== null,
      ...(cross ? { sources: chosen.map((s) => ({ name: sourceAlias(s.key), engine: warehouseEngineName(s.dbType) ?? 'files' })) } : {}),
      catalog: catalog.text.text,
      omittedTables: catalog.text.omitted,
      omittedSchemas: catalog.schemasNotListed,
      shortenedTables: catalog.text.shortened,
      request: req.request,
      currentSql,
      history,
      context,
    });
    const context = await (this.modelContext ? await this.modelContext.open(request) : typedContext(request)).forTables(shown, promptWith(null).length);
    const prompt = promptWith(context);

    const auditBase = {
      semanticModelId: modelId,
      sourceKeys,
      tableCount: catalog.text.considered.length,
      catalogTables: catalog.tables.length,
      refine: currentSql !== null,
      historyTurns: history.length,
    };
    progress.meta = auditBase;
    const finish = async (outcome: Outcome, calls: number, traceId: string | null, problems: QueryDraftProblem[]) => {
      progress.audited = true;
      await this.audit(person.id, modelId, { ...auditBase, outcome, calls, problemCodes: [...new Set(problems.map((p) => p.code))], traceId });
      this.logger.log(
        `Query draft on model ${modelId}: ${outcome}, ${calls} call(s), ${auditBase.tableCount} of ${auditBase.catalogTables} table(s) in the prompt`,
      );
    };

    let callPrompt = prompt;
    let traceId: string | null = null;
    let explanation = '';
    let problems: QueryDraftProblem[] = [];
    for (let attempt = 0; attempt < MAX_QUERY_DRAFT_CALLS; attempt += 1) {
      progress.calls = attempt + 1;
      const call = await tracedStructuredCall(this.prisma, this.logger, {
        modelId,
        llm: chat.llm,
        provider: chat.provider,
        info: chat.info,
        facts: chat.facts,
        phase: PHASE,
        purpose: 'draft_dataset_query',
        schema: QueryDraftOutputSchema,
        prompt: callPrompt,
        context,
        callIndex: attempt,
        what: 'query draft',
      });
      traceId = call.traceId ?? traceId;
      progress.traceId = traceId;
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
        return { sql: null, explanation: this.withTables(explanation, catalog), reads: [], changed: [], problems: [], traceId };
      }

      const analysis = analyzeDatasetQuery(answer.sql, dialect, rules);
      problems = !analysis.ok
        ? analysis.problems
        : cross
          ? missingTablesAcrossSources(analysis.reads, catalog, chosen)
          : missingTables(answer.sql, analysis.reads, catalog, datasetQueryNameMatch(answer.sql, dialect), askedDatabase === null ? null : { name: askedDatabase, prefix: inFront! });
      if (problems.length === 0) {
        await finish('drafted', attempt + 1, traceId, []);
        return {
          sql: answer.sql,
          explanation: this.withTables(explanation, catalog),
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

  /** The source the draft reads, or the sources of a query over several (#676), in the order asked for. */
  private sourcesOf(sources: RunSource[], keys: string[] | null): RunSource[] {
    if (sources.length === 0) {
      throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model has no connection to read from' });
    }
    const asked = [...new Set(keys ?? [])];
    if (asked.length === 0) {
      if (sources.length === 1) return [sources[0]];
      throw new UnprocessableEntityException({
        code: 'SOURCE_REQUIRED',
        message: 'The model has several sources: say which the query reads (sourceKeys)',
        details: { sourceKeys: sources.map((s) => s.key) },
      });
    }
    return asked.map((key) => {
      const source = sources.find((s) => s.key === key);
      if (!source) {
        throw new UnprocessableEntityException({
          code: 'SOURCE_NOT_FOUND',
          message: 'The model has no source with that key',
          details: { sourceKeys: sources.map((s) => s.key) },
        });
      }
      return source;
    });
  }

  /**
   * The catalog of the source: its schemas and tables, the columns of the
   * tables most likely to matter, the foreign keys, and the unique keys of the
   * tables that enter the prompt. Catalog reads only. 503 when the schemas or
   * every table listing cannot be read; a single failed read leaves its table
   * or keys out, and the table counts among those the prompt does not list.
   */
  private async readCatalog(
    modelId: string,
    source: RunSource,
    want: { queryReads: { schema: string; table: string }[]; words: string[]; modelTables: { schema: string; table: string }[] },
    /** #676: how a query over several sources writes the tables of this one, and its share of the prompt. #1325: `database`, the one asked for of a source that covers its whole connection. */
    across?: { prefix: (database: string) => string; database?: string; limits?: { maxTables: number; tokenBudget: number } },
  ): Promise<DraftCatalog> {
    if (!(await this.discovery.supportsCatalog(source.connectionId))) throw catalogUnavailable('catalog_not_supported');
    const target: CatalogTarget = { connectionId: source.connectionId, databaseName: source.databaseName ?? across?.database ?? '' };
    const options: CatalogReadOptions = {
      onReadFailed: (errorName, reason) => this.logger.warn(`Catalog read failed for a query draft on model ${modelId} (${errorName}, ${reason})`),
    };
    const limit = createConcurrencyLimiter(CATALOG_CONCURRENCY);

    const schemasRead = await readSchemas(this.discovery, target, options);
    if (schemasRead.status !== 'checked') throw catalogReadFailed(source.connectionId, schemasRead.reasonCode);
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
      throw catalogReadFailed(source.connectionId, reads[0].status === 'inconclusive' ? reads[0].reasonCode : 'discovery_failed');
    }
    // In the order of the schemas, whatever order the listings came back in
    const tables: DraftCatalogTable[] = schemas.flatMap((schema) => {
      const read = listed.get(schema.toLowerCase());
      return read?.status === 'checked'
        ? read.items.map((t) => ({ schema, table: t.name, type: t.type, comment: t.comment ?? null, ...(across ? { prefix: across.prefix(target.databaseName) } : {}) }))
        : [];
    });

    // By name first: the columns of the most likely tables are read, then the choice is made again with them
    const rank = () => rankTables({ tables, queryTables, words: want.words, foreignKeys, modelTables });
    await Promise.all(
      rank()
        .slice(0, MAX_QUERY_DRAFT_COLUMN_READS)
        .map(({ table }) =>
          limit(async () => {
            // Quiet: the discovery service would log the name of each table
            const columns = await readCatalog(
              () => this.discovery.listColumns(target.connectionId, target.databaseName, table.schema, table.table, { quiet: true }),
              options,
            );
            if (columns.status === 'checked') table.columns = columns.items;
          }),
        ),
    );
    // Every table of the source is ranked and counted; one without columns (not read, or the read failed) cannot be listed
    const ranked = rank();
    await Promise.all(
      ranked
        .filter(({ table }) => (table.columns?.length ?? 0) > 0)
        .slice(0, across?.limits?.maxTables ?? MAX_DRAFT_TABLES)
        .map(({ table }) =>
        limit(async () => {
          const unique = await readCatalog(
            () => this.discovery.listUniqueConstraints(target.connectionId, target.databaseName, table.schema, table.table),
            options,
          );
          if (unique.status === 'checked') table.uniqueKeys = unique.items;
        }),
      ),
    );
    const schemasNotListed = schemaNames.length - reads.filter((r) => r.status === 'checked').length;
    return { schemaNames, listed, tables, foreignKeys, text: catalogText(ranked, foreignKeys, across?.limits), schemasNotListed };
  }

  /** The explanation, with the tables considered when the catalog was cut to fit. */
  private withTables(explanation: string, catalog: DraftCatalog): string {
    const { text, schemasNotListed } = catalog;
    if (text.omitted === 0 && schemasNotListed === 0 && text.shortened === 0) return explanation;
    const note = [
      `The catalog was cut to fit: ${text.considered.length} of ${text.considered.length + text.omitted} tables were considered (${text.considered.join(', ')}).`,
      schemasNotListed > 0 ? `The tables of ${schemasNotListed} more ${schemasNotListed === 1 ? 'schema' : 'schemas'} were not read.` : null,
      text.shortened > 0 ? 'No table fits whole: the tables are listed without some of their columns.' : null,
    ]
      .filter((line) => line !== null)
      .join(' ');
    return explanation ? `${explanation}\n\n${note}` : note;
  }

  /** The audit entry of a request that ends in an error. A failed write is logged and never hides the error. */
  private async auditFailure(userId: string, modelId: string, progress: DraftProgress, outcome: string): Promise<void> {
    progress.audited = true;
    try {
      await this.audit(userId, modelId, { ...progress.meta, outcome, calls: progress.calls, problemCodes: [], traceId: progress.traceId });
      this.logger.log(`Query draft on model ${modelId}: ${outcome}, ${progress.calls} call(s)`);
    } catch (error) {
      this.logger.warn(`Could not audit a query draft on model ${modelId} (${(error as Error)?.name ?? 'Error'})`);
    }
  }

  /** The chat model of the phase; 409 `LLM_NOT_CONFIGURED` when none can be built. */
  private async chatModel(): Promise<{ llm: BaseChatModel; provider: string; info: PhaseModelInfo; facts: RegisteredModelFacts[] }> {
    try {
      const { provider, agentConfig, client, facts } = await this.agentService.resolveAgentConfig();
      const { config, info } = await this.llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, PHASE);
      return { llm: await this.llmService.getChatModel(provider, config, client), provider, info, facts };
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

/** `database.` as a query of the engine writes it: quoted when the bare name would mean another one. */
function databasePrefix(database: string, dialect: SqlDialect): string {
  const bare = /^[A-Za-z_][A-Za-z0-9_]*$/.test(database) && foldName(database, false, dialect) === database;
  const quoted = dialect === 'databricks' ? `\`${database.replace(/`/g, '``')}\`` : `"${database.replace(/"/g, '""')}"`;
  return `${bare ? database : quoted}.`;
}

function datasetsOf(doc: unknown): unknown[] {
  const datasets = definitionOf(doc)?.datasets;
  return Array.isArray(datasets) ? datasets : [];
}

/**
 * The tables a draft reads that the catalog says are not there. A table is
 * missing only when its schema was listed and does not hold it, or when the
 * database has no such schema; a schema that was not listed, or whose listing
 * failed, proves nothing and gives no problem. Names are compared as the
 * engine reads them (`same`, of the decider): `"Customers"` is not
 * `customers` in PostgreSQL. With `database` (#1325), a table that does not
 * name that database is a problem too.
 */
function missingTables(
  sql: string,
  reads: readonly DatasetQueryRead[],
  catalog: DraftCatalog,
  same: DatasetQueryNameMatch,
  database: { name: string; prefix: string } | null,
): QueryDraftProblem[] {
  const problems: QueryDraftProblem[] = [];
  for (const read of reads) {
    if (database && !(read.database && same(read.database, database.name))) {
      const table = `${read.schema}.${read.table}`;
      problems.push({ code: 'unknown_table', ...placeOf(sql, read), table: read.database ? `${read.database}.${table}` : table, suggestion: `${database.prefix}${table}` });
      continue;
    }
    const schemas = catalog.schemaNames.filter((s) => same(read.schema, s));
    // No schema of that name; or every one it can mean was listed and none holds the table
    const missing =
      schemas.length === 0 ||
      schemas.every((schema) => {
        const listing = catalog.listed.get(schema.toLowerCase());
        return listing?.status === 'checked' && !listing.items.some((t) => same(read.table, t.name));
      });
    if (!missing) continue;
    const suggestion = nearestTable(read, catalog.tables);
    problems.push({ code: 'unknown_table', ...placeOf(sql, read), table: `${read.schema}.${read.table}`, ...(suggestion ? { suggestion } : {}) });
  }
  return problems;
}

/**
 * #676: the tables a query over several sources reads that the catalog of
 * their source lacks. The names were read as the engine of each source reads
 * them, so they are compared as they are (without case for a file source).
 */
function missingTablesAcrossSources(reads: readonly DatasetQueryRead[], catalog: DraftCatalog, sources: readonly RunSource[]): QueryDraftProblem[] {
  const problems: QueryDraftProblem[] = [];
  for (const read of reads) {
    const source = sources.find((s) => s.key === read.sourceKey);
    const own = source && catalog.bySource?.get(source.key);
    if (!source || !own) continue;
    const exact = source.dbType === 'postgresql' || source.dbType === 'snowflake';
    const same = (a: string, b: string) => (exact ? a === b : a.toLowerCase() === b.toLowerCase());
    const schemas = own.schemaNames.filter((s) => same(read.schema, s));
    const missing =
      schemas.length === 0 ||
      schemas.every((schema) => {
        const listing = own.listed.get(schema.toLowerCase());
        return listing?.status === 'checked' && !listing.items.some((t) => same(read.table, t.name));
      });
    if (!missing) continue;
    const suggestion = nearestTable(read, own.tables);
    problems.push({
      code: 'unknown_table',
      line: 1,
      column: 1,
      table: crossSourceTableName(source, read),
      ...(suggestion ? { suggestion: `${crossSourceTablePrefix(source, read.database)}${suggestion}` } : {}),
    });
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
