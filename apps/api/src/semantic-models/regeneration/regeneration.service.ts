import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SemanticModelsService } from '../semantic-models.service';
import { definitionOf } from '../elements/element-document';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';
import { createConcurrencyLimiter } from '../agent/utils/concurrency';
import type { CreateRegenerationRunBody } from '../dto/create-regeneration-run.dto';
import { effectiveRunInstructions } from '../context/generation-context';
import { GenerationContextService } from '../context/generation-context.service';
import {
  MergeRow,
  OutstandingFailedTable,
  RegenerationContext,
  RegenerationPlan,
  isRegenerationPlan,
  outstandingFailedTables,
  schemaTableOf,
  splitSource,
} from './regeneration-types';
import { CatalogRead, DriftCatalog, computeSchemaDrift, modelTables } from './schema-drift';
import type { ColumnInfo, TableInfo } from '../../connections/drivers/driver.interface';

/** Statuses of a run that is not over. */
const LIVE_RUN_STATUSES = ['pending', 'planning', 'executing'] as const;

/** Concurrent catalog reads of a drift check. */
const DRIFT_CONCURRENCY = 4;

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
    const run = await this.prisma.semanticModelRun.create({
      data: {
        semanticModelId: modelId,
        connectionId: model.connectionId,
        databaseName: model.databaseName,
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
          contextLength: runContext?.trim().length ?? 0,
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
        const s = splitSource(modelDatasets.find((d) => d.name === n)!.source);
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
      const byKey = new Map(outstanding.map((f) => [schemaTableOf(f.table), f.table]));
      const asked = body.tables ? [...new Set(body.tables)] : outstanding.map((f) => f.table);
      const notFailed = asked.filter((t) => !byKey.has(schemaTableOf(t)));
      if (notFailed.length > 0) {
        throw new BadRequestException({ code: 'NOT_FAILED_TABLES', message: 'These tables are not failed tables of the model', details: { keys: notFailed } });
      }
      return { datasets: [], tables: asked.map((t) => byKey.get(schemaTableOf(t))!) };
    }
    const present = new Set(modelDatasets.map((d) => schemaTableOf(d.source)));
    const asked = [...new Set(body.tables ?? [])];
    const already = asked.filter((t) => present.has(schemaTableOf(t)));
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
      select: { id: true, connectionId: true, databaseName: true, model: true, modelVersion: true },
    });
    if (!model) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);
    if (!model.model || !definitionOf(model.model)) {
      throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    }

    // Schemas of the datasets, in their stored letter case, and those the model was generated from
    const schemas = new Map<string, string>();
    for (const ds of (definitionOf(model.model)!.datasets ?? []) as Obj[]) {
      const s = isObj(ds) ? splitSource(ds.source) : null;
      if (s && !schemas.has(s.schema.toLowerCase())) schemas.set(s.schema.toLowerCase(), s.schema);
    }
    const runs = await this.prisma.semanticModelRun.findMany({ where: { semanticModelId: modelId }, select: { selectedSchemas: true }, take: 50 });
    for (const r of runs) for (const s of r.selectedSchemas ?? []) if (!schemas.has(s.toLowerCase())) schemas.set(s.toLowerCase(), s);

    const limit = createConcurrencyLimiter(DRIFT_CONCURRENCY);
    const catalog: DriftCatalog = { schemas: new Map(), columns: new Map() };
    await Promise.all(
      [...schemas.entries()].map(([key, schema]) =>
        limit(async () => {
          catalog.schemas.set(key, await this.read<TableInfo>(() => this.discovery.listTables(model.connectionId, model.databaseName, schema)));
        }),
      ),
    );
    const sources = new Map<string, { schema: string; table: string }>();
    for (const ds of (definitionOf(model.model)!.datasets ?? []) as Obj[]) {
      const s = isObj(ds) ? splitSource(ds.source) : null;
      if (s) sources.set(`${s.schema}.${s.table}`.toLowerCase(), s);
    }
    await Promise.all(
      modelTables(model.model).map((t) =>
        limit(async () => {
          const s = sources.get(t.table);
          if (!s) return;
          const schemaRead = catalog.schemas.get(s.schema.toLowerCase());
          // A table the listing says is gone is reported removed; its columns are not read
          if (schemaRead?.status === 'checked' && !schemaRead.items.some((x) => `${s.schema}.${x.name}`.toLowerCase() === t.table)) return;
          catalog.columns.set(
            t.table,
            await this.read<ColumnInfo>(() => this.discovery.listColumns(model.connectionId, model.databaseName, s.schema, s.table)),
          );
        }),
      ),
    );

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

  private async read<T>(fn: () => Promise<{ data: T[] }>): Promise<CatalogRead<T>> {
    try {
      const res = await fn();
      return { status: 'checked', items: res.data ?? [] };
    } catch (err) {
      const reasonCode = /permission|denied|not authorized/i.test((err as Error)?.message ?? '') ? 'permission_denied' : 'discovery_failed';
      this.logger.warn(`Drift catalog read failed (${(err as Error)?.name ?? 'Error'}, ${reasonCode})`);
      return { status: 'inconclusive', reasonCode };
    }
  }
}
