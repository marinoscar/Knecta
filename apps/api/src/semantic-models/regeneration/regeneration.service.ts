import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SemanticModelsService } from '../semantic-models.service';
import { definitionOf } from '../elements/element-document';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';
import type { CreateRegenerationRunBody } from '../dto/create-regeneration-run.dto';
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
import { TableKeys, datasetsNotRead, parseDatasetSource } from '../sources/dataset-source';
import { MODEL_SOURCES_INCLUDE, toModelSources } from '../sources/source-rows';

/** Statuses of a run that is not over. */
const LIVE_RUN_STATUSES = ['pending', 'planning', 'executing'] as const;

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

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
      select: { id: true, name: true, connectionId: true, databaseName: true, model: true, modelVersion: true, generationContext: true },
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

    const { datasets, tables } = await this.resolveScope(modelId, model.model, body);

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
      tables,
      includeMetrics: body.includeMetrics ?? false,
      baseModelVersion,
    };
    const source = withFirstSource(model);
    const run = await this.prisma.semanticModelRun.create({
      data: {
        semanticModelId: modelId,
        connectionId: source.connectionId,
        databaseName: source.databaseName,
        selectedSchemas: [...new Set(tables.map((t) => t.split('.')[0]))],
        selectedTables: tables,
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

  /** Datasets and `schema.table` names of a scope; 400/409 with the offending keys. */
  private async resolveScope(modelId: string, doc: unknown, body: CreateRegenerationRunBody): Promise<{ datasets: string[]; tables: string[] }> {
    const def = definitionOf(doc)!;
    const modelDatasets: Obj[] = (Array.isArray(def.datasets) ? def.datasets : []).filter(isObj);
    if (body.scope === 'datasets') {
      const names = [...new Set(body.datasets ?? [])];
      const unknown = names.filter((n) => !modelDatasets.some((d) => d.name === n));
      if (unknown.length > 0) {
        throw new BadRequestException({ code: 'UNKNOWN_DATASETS', message: 'These datasets are not in the model', details: { keys: unknown } });
      }
      const tables: string[] = [];
      const noSource: string[] = [];
      for (const n of names) {
        const s = parseDatasetSource(modelDatasets.find((d) => d.name === n));
        if (s) tables.push(`${s.schema}.${s.table}`);
        else noSource.push(n);
      }
      if (noSource.length > 0) {
        throw new BadRequestException({ code: 'DATASET_WITHOUT_TABLE', message: 'These datasets name no schema.table source', details: { keys: noSource } });
      }
      return { datasets: names, tables: [...new Set(tables)] };
    }
    if (body.scope === 'failed_tables') {
      const outstanding = await this.failedTables(modelId, doc);
      if (outstanding.length === 0) {
        throw new ConflictException({ code: 'NO_FAILED_TABLES', message: 'The model has no failed table to retry' });
      }
      const byKey = new Map(outstanding.map((f) => [tableNameKey(f.table), f.table]));
      const asked = body.tables ? [...new Set(body.tables)] : outstanding.map((f) => f.table);
      const notFailed = asked.filter((t) => !byKey.has(tableNameKey(t)));
      if (notFailed.length > 0) {
        throw new BadRequestException({ code: 'NOT_FAILED_TABLES', message: 'These tables are not failed tables of the model', details: { keys: notFailed } });
      }
      return { datasets: [], tables: asked.map((t) => byKey.get(tableNameKey(t))!) };
    }
    const keys = new TableKeys(modelDatasets);
    const present = new Set(modelDatasets.map((d) => keys.ofDataset(d)).filter(Boolean));
    const asked = [...new Set(body.tables ?? [])];
    const already = asked.filter((t) => present.has(tableNameKey(t)));
    if (already.length > 0) {
      throw new ConflictException({ code: 'TABLES_IN_MODEL', message: 'These tables are already in the model', details: { keys: already } });
    }
    return { datasets: [], tables: asked };
  }

  /** Tables that failed in a completed run of the model and are still not in it. */
  async failedTables(modelId: string, doc?: unknown): Promise<OutstandingFailedTable[]> {
    const model = doc === undefined ? await this.prisma.semanticModel.findUnique({ where: { id: modelId }, select: { model: true } }) : { model: doc };
    const runs = await this.prisma.semanticModelRun.findMany({
      where: { semanticModelId: modelId, status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, report: true },
      take: 50,
    });
    return outstandingFailedTables(model?.model ?? null, runs);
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
    const notRead = datasetsNotRead(definitionOf(model.model)!.datasets ?? [], toModelSources(model.sources));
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

    const failed = await this.failedTables(modelId, model.model);
    const drift = computeSchemaDrift(model.model, catalog, failed.map((f) => f.table));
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
