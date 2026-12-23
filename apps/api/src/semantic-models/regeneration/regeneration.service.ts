import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SemanticModelsService } from '../semantic-models.service';
import { definitionOf } from '../elements/element-document';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';
import type { CreateRegenerationRunBody, RegenerationTable } from '../dto/create-regeneration-run.dto';
import { effectiveRunInstructions, normalizeGenerationContext } from '../context/generation-context';
import { GenerationContextService } from '../context/generation-context.service';
import {
  MergeRow,
  OutstandingFailedTable,
  RegenerationContext,
  RegenerationPlan,
  isRegenerationPlan,
  outstandingFailedTables,
  tableNameKey,
} from './regeneration-types';
import { DriftCatalog, computeSchemaDrift, modelTables } from './schema-drift';
import { CatalogReadOptions, catalogSchemas, readModelColumns, readSchemaTables } from '../catalog/catalog-listing';
import { withFirstSource } from '../sources/legacy-source';
import { SourceRef, TableKeys, datasetsNotRead, parseDatasetSource, sourceOfDataset } from '../sources/dataset-source';
import { MODEL_SOURCES_INCLUDE, toModelSources } from '../sources/source-rows';
import { runTableName, sourceOfPair } from '../sources/run-sources';
import {
  TableReference,
  assertSelectionSize,
  normalizeSelection,
  runSelectionColumns,
  selectionOfLegacyBody,
  sourcesOfSelection,
} from '../sources/run-selection';

/** Statuses of a run that is not over. */
const LIVE_RUN_STATUSES = ['pending', 'planning', 'executing'] as const;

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
 * catalog (schema drift). The run itself executes on the stream route like
 * any generation run; `persist_model` merges it into the model.
 */
@Injectable()
export class SemanticModelRegenerationService {
  private readonly logger = new Logger(SemanticModelRegenerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly semanticModels: SemanticModelsService,
    private readonly generationContext: GenerationContextService,
  ) {}

  /** `POST /api/semantic-models/:id/runs`: a pending run bound to the model. */
  async createRun(modelId: string, body: CreateRegenerationRunBody, userId: string, expectedVersion?: number) {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: {
        id: true,
        name: true,
        connectionId: true,
        databaseName: true,
        model: true,
        modelVersion: true,
        generationContext: true,
        sources: MODEL_SOURCES_INCLUDE,
      },
    });
    if (!model) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);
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
    const live = await this.prisma.semanticModelRun.findFirst({
      where: { semanticModelId: modelId, status: { in: [...LIVE_RUN_STATUSES] } },
      select: { id: true },
    });
    if (live) {
      throw new ConflictException({
        code: 'RUN_IN_PROGRESS',
        message: 'A run of this semantic model is already pending or running',
        details: { runId: live.id },
      });
    }

    const { connectionId, databaseName } = withFirstSource(model);
    const stored = toModelSources(model.sources);
    // A model stored without a source row reads its legacy pair; the run adds the row
    const sources: SourceRef[] = stored.length > 0 ? stored : [{ key: '', connectionId, databaseName }];
    const { datasets, selection } = await this.resolveScope(modelId, model.model, body, sources);
    assertSelectionSize(selection);
    const added = sourcesOfSelection(selection).filter((pair) => !sourceOfPair(pair, sources));
    if (added.length > 0) await this.semanticModels.assertNewSources(added.map((s) => s.connectionId));

    // SMS.1: the run reads the model's saved context (default) or the one given for this run,
    // in the same prompt block as the one-off instructions (context first)
    const contextMode = body.contextMode ?? 'model';
    const runContext = contextMode === 'override' ? body.context ?? '' : model.generationContext;
    let baseModelVersion = model.modelVersion;
    if (contextMode === 'override' && body.saveContext) {
      baseModelVersion = await this.generationContext.saveFromRun(modelId, body.context ?? '', userId);
    }
    const instructions = effectiveRunInstructions(runContext, body.instructions);

    const plan: RegenerationPlan = {
      kind: 'regeneration',
      scope: body.scope,
      datasets,
      tables: selection.map(runTableName),
      includeMetrics: body.includeMetrics ?? false,
      baseModelVersion,
    };
    const run = await this.prisma.semanticModelRun.create({
      data: {
        semanticModelId: modelId,
        ...runSelectionColumns(selection),
        name: model.name,
        instructions,
        status: 'pending',
        plan: plan as unknown as Prisma.InputJsonValue,
        createdByUserId: userId,
      },
    });
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_models:run:create',
        targetType: 'semantic_model_run',
        targetId: run.id,
        meta: {
          semanticModelId: modelId,
          scope: plan.scope,
          datasets: plan.datasets.length,
          tables: plan.tables.length,
          ...(added.length > 0 ? { sourcesAdded: added.map(({ connectionId, databaseName }) => ({ connectionId, databaseName })) } : {}),
          includeMetrics: plan.includeMetrics,
          baseModelVersion: plan.baseModelVersion,
          contextMode,
          contextLength: normalizeGenerationContext(runContext)?.length ?? 0,
          contextSaved: contextMode === 'override' && !!body.saveContext,
        },
      },
    });
    this.logger.log(
      `Regeneration run ${run.id} of model ${modelId} created by user ${userId}: scope ${plan.scope}, ${plan.tables.length} table(s)`,
    );
    return this.semanticModels.getRun(run.id);
  }

  /** The datasets of a scope and where its tables are; 400/409 with the offending keys. */
  private async resolveScope(
    modelId: string,
    doc: unknown,
    body: CreateRegenerationRunBody,
    sources: readonly SourceRef[],
  ): Promise<{ datasets: string[]; selection: TableReference[] }> {
    const def = definitionOf(doc)!;
    const modelDatasets: Obj[] = (Array.isArray(def.datasets) ? def.datasets : []).filter(isObj);
    if (body.scope === 'datasets') {
      const names = [...new Set(body.datasets ?? [])];
      const unknown = names.filter((n) => !modelDatasets.some((d) => d.name === n));
      if (unknown.length > 0) {
        throw new BadRequestException({ code: 'UNKNOWN_DATASETS', message: 'These datasets are not in the model', details: { keys: unknown } });
      }
      const selection: TableReference[] = [];
      const noSource: string[] = [];
      for (const n of names) {
        const dataset = modelDatasets.find((d) => d.name === n);
        const table = parseDatasetSource(dataset, sources);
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
      return { datasets: names, selection: normalizeSelection(selection) };
    }

    const asked = (body.tables ?? []).map((t) => ({ name: tableNameOf(t), at: this.locate(t, sources) }));
    if (body.scope === 'failed_tables') {
      const outstanding = await this.failedTables(modelId, doc, sources);
      if (outstanding.length === 0) {
        throw new ConflictException({ code: 'NO_FAILED_TABLES', message: 'The model has no failed table to retry' });
      }
      const failed = outstanding.map((f) => ({ name: tableNameKey(f.table), at: locateFailed(f, sources) }));
      if (!body.tables) return { datasets: [], selection: normalizeSelection(failed.map((f) => f.at)) };
      const notFailed: string[] = [];
      const selection = body.tables.flatMap((t, i) => {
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
      return { datasets: [], selection: normalizeSelection(selection) };
    }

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
    return { datasets: [], selection: normalizeSelection(asked.map((t) => t.at)) };
  }

  /** Where a table of the request is; 400 `UNKNOWN_SOURCE` for a key the model does not have. */
  private locate(table: RegenerationTable, sources: readonly SourceRef[]): TableReference {
    if (typeof table === 'string') return tableNamed(sources[0], table);
    if ('connectionId' in table) return table;
    const source = sources.find((s) => s.key === table.sourceKey);
    if (!source) {
      throw new BadRequestException({ code: 'UNKNOWN_SOURCE', message: 'The model has no such source', details: { keys: [table.sourceKey] } });
    }
    return tableIn(source, table.schema, table.table);
  }

  /** Tables that failed in a completed run of the model and are still not in it. */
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
      where: { semanticModelId: modelId, status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, report: true },
      take: 50,
    });
    return outstandingFailedTables(doc, runs, sources);
  }

  /**
   * The graph context of a run: null for an ordinary generation run. A
   * regeneration run whose model is gone is refused (409 MODEL_NOT_FOUND).
   */
  async loadContext(run: { id: string; semanticModelId: string | null; plan: unknown }): Promise<RegenerationContext | null> {
    if (!isRegenerationPlan(run.plan)) return null;
    const model = run.semanticModelId
      ? await this.prisma.semanticModel.findUnique({ where: { id: run.semanticModelId }, select: { id: true, model: true } })
      : null;
    if (!model || !model.model) {
      throw { status: 409, code: 'MODEL_NOT_FOUND', message: 'The semantic model of this run no longer exists or has no document' };
    }
    const rows = await this.prisma.semanticModelElement.findMany({
      where: { semanticModelId: model.id },
      select: { id: true, kind: true, key: true, origin: true, reviewStatus: true, editedByUser: true, inModel: true },
    });
    return {
      ...run.plan,
      semanticModelId: model.id,
      // SMQ.19: the domains stay on the base, so the merged document keeps them
      base: inlineKnectaDocument(model.model, { keepDisplayOnly: true }) as Record<string, unknown>,
      baseRows: rows as unknown as MergeRow[],
    };
  }

  /**
   * `GET /api/semantic-models/:id/drift`: the model against the live catalog.
   * Read-only discovery calls (table and column listings), no model call. A
   * listing that fails is `inconclusive` with a reason code, never "no drift".
   */
  async drift(modelId: string) {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, connectionId: true, databaseName: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);
    if (!model.model || !definitionOf(model.model)) {
      throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    }

    const source = withFirstSource(model);
    const runs = await this.prisma.semanticModelRun.findMany({ where: { semanticModelId: modelId }, select: { selectedSchemas: true }, take: 50 });
    const sources = toModelSources(model.sources);
    const notRead = datasetsNotRead(definitionOf(model.model)!.datasets ?? [], sources);
    const schemas = catalogSchemas(model.model, runs.flatMap((r) => r.selectedSchemas ?? []), notRead);
    const options: CatalogReadOptions = {
      onReadFailed: (errorName, reason) => this.logger.warn(`Drift catalog read failed (${errorName}, ${reason})`),
    };
    const schemaReads = await readSchemaTables(this.discovery, source, schemas, options);
    const catalog: DriftCatalog = {
      schemas: schemaReads,
      columns: await readModelColumns(this.discovery, source, model.model, schemaReads, options, notRead),
      notRead,
    };

    const failed = await this.failedTables(modelId, model.model, sources);
    // The drift is that of the first source (#647)
    const failedHere = failed.filter((f) => !f.sourceKey || f.sourceKey === sources[0].key);
    const drift = computeSchemaDrift(model.model, catalog, failedHere.map((f) => f.table));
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
