import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { RateLimiter } from '../../oauth/rate-limiter';
import { Prisma } from '@prisma/client';
import { assertAiBudget } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { commitWithinBudget } from '../../common/request-budget';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { ModelConnections } from '../access/model-connections';
import { SemanticModelsService } from '../semantic-models.service';
import { definitionOf } from '../elements/element-document';
import { LIVE_RUN_STATUSES } from '../agent/run-cancellation';
import { SemanticRunJobs } from '../runs/semantic-run-jobs.service';
import type { CreateRegenerationRunBody, RegenerationTable } from '../dto/create-regeneration-run.dto';
import { effectiveRunInstructions, normalizeGenerationContext } from '../context/generation-context';
import { textAsParts } from '../context/context-parts';
import { RunContextCheckService } from '../context/run-context-check.service';
import { RunContextService } from '../context/run-context.service';
import { modelVocabulary, placesOf, runVocabulary } from '../context/sections/section-vocabulary';
import { GenerationContextService } from '../context/generation-context.service';
import {
  OutstandingFailedTable,
  RegenerationPlan,
  namesDatasets,
  outstandingFailedTables,
  runsWithFailedTables,
  tableNameKey,
} from './regeneration-types';
import { readModelDrift } from './source-drift';
import { SourceRef, TableKeys, datasetTable, isQueryDataset, sourceOfDataset } from '../sources/dataset-source';
import { MODEL_SOURCES_INCLUDE, sourcesToRead, toModelSources } from '../sources/source-rows';
import { unknownSource } from '../sources/source-choice';
import { queryTableName, runTableName, sourceOfPair } from '../sources/run-sources';
import {
  TableReference,
  assertSelectionSize,
  normalizeSelection,
  runSelectionColumns,
  schemasOfRun,
  selectionOfLegacyBody,
  sourcesOfSelection,
} from '../sources/run-selection';
import { statementTimeoutSeconds } from '../../common/request-budget';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

/** Statuses of a run that is not over. */

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A table in a source of the model. The database is that of the source; `named` counts when the source covers them all. */
const tableIn = (source: SourceRef, schema: string, table: string, named?: string | null): TableReference => ({
  connectionId: source.connectionId,
  database: source.databaseName || named || '',
  schema,
  table,
});

const tableNameOf = (table: RegenerationTable): string => (typeof table === 'string' ? table : runTableName(table));

/** `tableIn` for a table known as `schema.table`. */
const tableNamed = (source: SourceRef, name: string, database?: string | null): TableReference =>
  selectionOfLegacyBody({ connectionId: source.connectionId, databaseName: source.databaseName || database || '', selectedTables: [name] })[0];

/** Where a failed table was read. */
function locateFailed(failed: OutstandingFailedTable, sources: readonly SourceRef[]): TableReference {
  const source = sources.find((s) => s.key === failed.sourceKey) ?? sources[0];
  return tableNamed(source, failed.table, failed.database);
}

const sameReference = (a: TableReference, b: TableReference): boolean =>
  a.connectionId.toLowerCase() === b.connectionId.toLowerCase() &&
  a.database === b.database &&
  tableNameKey(runTableName(a)) === tableNameKey(runTableName(b));

/**
 * SMQ.16 (#324): regenerate part of an existing semantic model (one or more
 * datasets, failed tables, new tables) and compare the model with the live
 * catalog (schema drift). The run is a background job like any generation
 * run; `persist_model` merges it into the model.
 */
/** Drift checks one user may ask for in a minute: each reads the catalog of every source and runs each dataset query with zero rows. */
export const DRIFT_RATE_LIMIT = 20;

@Injectable()
export class SemanticModelRegenerationService {
  private readonly logger = new Logger(SemanticModelRegenerationService.name);

  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly semanticModels: SemanticModelsService,
    private readonly generationContext: GenerationContextService,
    private readonly runs: SemanticRunJobs,
    @Optional() private readonly systemSettings?: SystemSettingsService,
    @Optional() private readonly contextCheck?: RunContextCheckService,
    @Optional() private readonly runContext?: RunContextService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** `semanticModel.queryDatasets`: the time limit of a read of a stored query. Reading one needs no switch. */
  private async queryDatasetLimits() {
    const settings = await this.systemSettings?.getSettings();
    return resolveSemanticModelSettings(settings?.semanticModel).queryDatasets;
  }

  /** `POST /api/semantic-models/:id/runs`: starts a run bound to the model. */
  async createRun(modelId: string, body: CreateRegenerationRunBody, person: PersonActor, expectedVersion?: number) {
    const userId = person.id;
    // `SemanticRunJobs.start` asks again; here it comes before the context of the request is saved
    await assertAiBudget({ userId, feature: 'semantic_model_generation' });
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: {
        id: true,
        name: true,
        status: true,
        model: true,
        modelVersion: true,
        generationContext: true,
        sources: MODEL_SOURCES_INCLUDE,
      },
    });
    if (!model) throw itemNotFound('semantic_model', modelId);
    assertModelNotDeleting(model);
    if (!model.model || !definitionOf(model.model)) {
      throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document to regenerate' });
    }
    if (expectedVersion !== undefined && expectedVersion !== model.modelVersion) {
      throw new ConflictException({
        code: 'MODEL_VERSION_STALE',
        message: 'The semantic model changed since you loaded it; reload and try again',
        details: { modelVersion: model.modelVersion },
      });
    }
    // Before anything is saved; `SemanticRunJobs.start` asks again under a lock
    const live = await this.prisma.semanticModelRun.findFirst({
      where: { semanticModelId: modelId, status: { in: [...LIVE_RUN_STATUSES] } },
      select: { id: true },
    });
    if (live) {
      throw new ConflictException({
        code: 'RUN_IN_PROGRESS',
        message: 'A run of this semantic model is already running',
        details: { runId: live.id },
      });
    }

    const sources: SourceRef[] = sourcesToRead(model);
    // Joins are looked for, and proven, between a table of the run and every dataset of the model: it reads all of its connections
    await this.connections.assertMayRead(person, sources);
    // Before the scope, whose refusals would tell something of a connection the person does not reach
    await this.semanticModels.connectionsToUse((body.tables ?? []).flatMap((t) => (typeof t !== 'string' && 'connectionId' in t ? [t.connectionId] : [])), person);
    const { datasets, selection, queryDatasets } = await this.resolveScope(modelId, model.model, body, sources);
    assertSelectionSize(selection);
    const added = sourcesOfSelection(selection).filter((pair) => !sourceOfPair(pair, sources));
    if (added.length > 0) await this.semanticModels.assertNewSources(added.map((s) => s.connectionId), person);

    // SMS.1: the run reads the model's saved context (default) or the one given for this run,
    // in the same prompt block as the one-off instructions (context first)
    const contextMode = body.contextMode ?? 'model';
    const runContext = contextMode === 'override' ? body.context ?? '' : model.generationContext;
    await this.contextCheck?.assertFits({
      context: (contextMode === 'model' && (await this.runContext?.sourcesOfModel(modelId))) || textAsParts(runContext).map((part) => ({ ...part, id: contextMode })),
      own: body.instructions,
      vocabulary: () => runVocabulary(selection, model.model, sources),
      places: () => [...placesOf(modelVocabulary(model.model, sources), sources), ...selection],
      shape: { tables: selection.length + queryDatasets.length, includeMetrics: body.includeMetrics ?? false, isRegeneration: true },
    });
    let baseModelVersion = model.modelVersion;
    if (contextMode === 'override' && body.saveContext) {
      // `SemanticRunJobs.start` asks again; a refused run saves no context
      await this.runs.assertLlmConfigured();
      baseModelVersion = await this.generationContext.saveFromRun(modelId, body.context ?? '', userId);
    }
    const instructions = effectiveRunInstructions(runContext, body.instructions);

    const plan: RegenerationPlan = {
      kind: 'regeneration',
      scope: body.scope,
      datasets,
      // A query dataset is no table of the run's selection: it is named `(query).<dataset>`
      tables: [...selection.map(runTableName), ...queryDatasets.map(queryTableName)],
      ...(queryDatasets.length > 0 ? { queryDatasets } : {}),
      includeMetrics: body.includeMetrics ?? false,
      baseModelVersion,
      ...(contextMode === 'override' ? { contextMode } : {}),
      ...(contextMode === 'model' && instructions && body.instructions?.trim()
        ? { instructionsFrom: normalizeGenerationContext(runContext) ? instructions.length - body.instructions.trim().length : 0 }
        : {}),
    };
    // A run of query datasets only reads no table: it is on the connection of the first of them
    const first = definitionOf(model.model)!.datasets?.find((d: unknown) => isObj(d) && d.name === queryDatasets[0]);
    const querySource = sourceOfDataset(first, sources) ?? sources[0];
    const columns =
      selection.length > 0
        ? runSelectionColumns(selection)
        : { connectionId: querySource.connectionId, databaseName: querySource.databaseName ?? '', selectedSchemas: [], selectedTables: [], selection: [] };
    // No run starts once the request was answered with the 504
    const { run } = await commitWithinBudget(() => this.runs.start({
      userId,
      severalConnections: sources.length + added.length > 1,
      data: {
        semanticModelId: modelId,
        ...columns,
        selectedTables: plan.tables,
        name: model.name,
        instructions,
        plan: plan as unknown as Prisma.InputJsonValue,
      },
      auditMeta: {
        semanticModelId: modelId,
        scope: plan.scope,
        datasets: plan.datasets.length,
        tables: plan.tables.length,
        ...(queryDatasets.length > 0 ? { queryDatasets: queryDatasets.length } : {}),
        ...(added.length > 0 ? { sourcesAdded: added.map(({ connectionId, databaseName }) => ({ connectionId, databaseName })) } : {}),
        includeMetrics: plan.includeMetrics,
        baseModelVersion: plan.baseModelVersion,
        contextMode,
        contextLength: normalizeGenerationContext(runContext)?.length ?? 0,
        contextSaved: contextMode === 'override' && !!body.saveContext,
      },
    }));
    this.logger.log(
      `Regeneration run ${run.id} of model ${modelId} created by user ${userId}: scope ${plan.scope}, ${plan.tables.length} table(s)`,
    );
    return this.semanticModels.getRun(run.id, person);
  }

  /** The datasets of a scope and where its tables are; 400/409 with the offending keys. */
  private async resolveScope(
    modelId: string,
    doc: unknown,
    body: CreateRegenerationRunBody,
    sources: readonly SourceRef[],
  ): Promise<{ datasets: string[]; selection: TableReference[]; queryDatasets: string[] }> {
    const def = definitionOf(doc)!;
    const modelDatasets: Obj[] = (Array.isArray(def.datasets) ? def.datasets : []).filter(isObj);
    if (namesDatasets(body.scope)) {
      const names = [...new Set(body.datasets ?? [])];
      const unknown = names.filter((n) => !modelDatasets.some((d) => d.name === n));
      if (unknown.length > 0) {
        throw new BadRequestException({ code: 'UNKNOWN_DATASETS', message: 'These datasets are not in the model', details: { keys: unknown } });
      }
      const selection: TableReference[] = [];
      const noSource: string[] = [];
      // A query dataset is described again from the profile of its query, which the run never rewrites (#673)
      const queryDatasets: string[] = [];
      for (const n of names) {
        const dataset = modelDatasets.find((d) => d.name === n);
        if (isQueryDataset(dataset, sources)) {
          queryDatasets.push(n);
          continue;
        }
        const table = datasetTable(dataset, sources);
        const source = sourceOfDataset(dataset, sources);
        if (table && source) selection.push(tableIn(source, table.schema, table.table, table.database));
        else noSource.push(n);
      }
      if (noSource.length > 0) {
        throw new BadRequestException({
          code: 'DATASET_WITHOUT_TABLE',
          message: 'These datasets name no schema.table source, or not which connection of the model it is in',
          details: { keys: noSource },
        });
      }
      return { datasets: names, selection: normalizeSelection(selection), queryDatasets };
    }

    const asked = (body.tables ?? []).map((t) => ({ name: tableNameOf(t), at: this.locate(t, sources) }));
    if (body.scope === 'failed_tables') {
      const outstanding = await this.failedTables(modelId, doc, sources);
      if (outstanding.length === 0) {
        throw new ConflictException({ code: 'NO_FAILED_TABLES', message: 'The model has no failed table to retry' });
      }
      // A failed query dataset is still in the model: it is tried again by its name
      const failedQueries = outstanding.filter((f) => f.sourceKind === 'query' && f.dataset);
      const failed = outstanding
        .filter((f) => f.sourceKind !== 'query')
        .map((f) => ({ name: tableNameKey(f.table), at: locateFailed(f, sources) }));
      if (!body.tables) {
        const queryDatasets = failedQueries.map((f) => f.dataset!);
        return { datasets: queryDatasets, selection: normalizeSelection(failed.map((f) => f.at)), queryDatasets };
      }
      const notFailed: string[] = [];
      const queryDatasets: string[] = [];
      const selection = body.tables.flatMap((t, i) => {
        const query = failedQueries.find((f) => tableNameKey(f.table) === tableNameKey(asked[i].name));
        if (query) {
          if (!queryDatasets.includes(query.dataset!)) queryDatasets.push(query.dataset!);
          return [];
        }
        const same = failed.filter((f) => f.name === tableNameKey(asked[i].name));
        const there = same.filter((f) => sameReference(f.at, asked[i].at));
        // A plain name is of the first source; when it did not fail there, wherever a table of that name did
        const found = there.length > 0 || typeof t !== 'string' ? there : same;
        if (found.length === 0) notFailed.push(asked[i].name);
        return found.map((f) => f.at);
      });
      if (notFailed.length > 0) {
        throw new BadRequestException({ code: 'NOT_FAILED_TABLES', message: 'These tables are not failed tables of the model', details: { keys: notFailed } });
      }
      return { datasets: queryDatasets, selection: normalizeSelection(selection), queryDatasets };
    }

    // A table that only a query reads is not in the model: `TableKeys` holds the tables of table datasets
    const keys = new TableKeys(modelDatasets, sources);
    const present = new Set(modelDatasets.map((d) => keys.ofDataset(d)).filter(Boolean));
    const already = asked.filter(({ name, at }) => {
      const source = sourceOfPair({ connectionId: at.connectionId, databaseName: at.database }, sources);
      const key = source && keys.ofName(name, { sourceKey: source.key, database: at.database });
      return !!key && present.has(key);
    });
    if (already.length > 0) {
      throw new ConflictException({
        code: 'TABLES_IN_MODEL',
        message: 'These tables are already in the model',
        details: { keys: already.map((t) => t.name) },
      });
    }
    return { datasets: [], selection: normalizeSelection(asked.map((t) => t.at)), queryDatasets: [] };
  }

  /** Where a table of the request is; 400 `UNKNOWN_SOURCE` for a key the model does not have. */
  private locate(table: RegenerationTable, sources: readonly SourceRef[]): TableReference {
    if (typeof table === 'string') return tableNamed(sources[0], table);
    if ('connectionId' in table) return table;
    const source = sources.find((s) => s.key === table.sourceKey);
    if (!source) throw unknownSource(table.sourceKey);
    return tableIn(source, table.schema, table.table);
  }

  /** Tables that failed in a run of the model and are still not in it. */
  async failedTables(modelId: string, doc?: unknown, sources?: readonly SourceRef[]): Promise<OutstandingFailedTable[]> {
    if (doc === undefined || !sources) {
      const model = await this.prisma.semanticModel.findUnique({
        where: { id: modelId },
        select: { model: true, sources: MODEL_SOURCES_INCLUDE },
      });
      doc = model?.model ?? null;
      sources = toModelSources(model?.sources);
    }
    const runs = await this.prisma.semanticModelRun.findMany({
      where: runsWithFailedTables(modelId),
      orderBy: { createdAt: 'desc' },
      select: { id: true, report: true, plan: true },
      take: 50,
    });
    return outstandingFailedTables(doc, runs, sources);
  }

  /** One request of the drift route per call; 429 (details.retryAfterSeconds) over 20 per user per minute (S8). */
  readonly driftLimiter = new RateLimiter('semantic-model.drift', DRIFT_RATE_LIMIT, 60_000);

  async checkDriftRateLimit(userId: string): Promise<void> {
    const hit = await this.driftLimiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many drift checks; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * `GET /api/semantic-models/:id/drift`: the model against the live catalog.
   * Read-only discovery calls (table and column listings) on each source of the
   * model, no model call. A listing that fails is `inconclusive` with a reason
   * code, and a source that cannot be read `unavailable`, never "no drift".
   */
  async drift(modelId: string, person: PersonActor) {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw itemNotFound('semantic_model', modelId);
    if (!model.model || !definitionOf(model.model)) {
      throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    }

    const sources = sourcesToRead(model);
    await this.connections.assertMayRead(person, sources);
    const runs = await this.prisma.semanticModelRun.findMany({
      where: { semanticModelId: modelId },
      select: { selection: true, connectionId: true, databaseName: true, selectedSchemas: true },
      take: 50,
    });
    const failed = await this.failedTables(modelId, model.model, sources);
    const drift = await readModelDrift(this.discovery, model.model, sources, runs.flatMap(schemasOfRun), failed, {
      onReadFailed: (errorName, reason) => this.logger.warn(`Drift catalog read failed (${errorName}, ${reason})`),
      // A query dataset is read through its query, with zero rows, in a read-only session (#673)
      queryDatasets: {
        discovery: this.discovery,
        sources,
        statementTimeoutMs: statementTimeoutSeconds((await this.queryDatasetLimits()).testTimeoutSeconds) * 1000,
        onReadFailed: (errorName, reason) => this.logger.warn(`Drift read of a query dataset failed (${errorName}, ${reason})`),
      },
    });
    this.logger.log(`Drift of model ${modelId}: ${drift.status} ${JSON.stringify(drift.counts)}`);
    return {
      semanticModelId: modelId,
      modelVersion: model.modelVersion,
      checkedAt: new Date().toISOString(),
      ...drift,
      failedTables: failed,
    };
  }
}
