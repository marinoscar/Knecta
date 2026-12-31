import type { AccessLevel } from '../access/access-items';
import { isAdministrator, type PersonActor } from '../access/access-actor';
import { itemNotFound } from '../access/access-items';
import { AccessService } from '../access/access.service';
import { definitionOf } from './elements/element-document';
import { parseDatasetSource, tableKey } from './sources/dataset-source';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  UnprocessableEntityException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, type RunStatus } from '@prisma/client';
import { ModelConnections } from './access/model-connections';
import { assertRunAccess, runNotFound, runWhere } from './access/run-access';
import { withModelHistory } from '../change-history/model-history';
import { PrismaService } from '../prisma/prisma.service';
import { ModelQueryDto } from './dto/model-query.dto';
import { UpdateModelDto } from './dto/update-model.dto';
import { CreateRunDto } from './dto/create-run.dto';
import { numberFormatIssues, validateAndFixModel, type ValidationResult } from './agent/validation/structural-validator';
import { summarizeStoredReport } from './agent/report/run-report';
import { endLiveRun } from './agent/run-cancellation';
import { SemanticRunJobs } from './runs/semantic-run-jobs.service';
import { runProgressView, shownFailure } from './runs/run-steps';
import { JOB_STARTER_SELECT } from '../common/jobs/job-steps';
import { announceModelChange } from './semantic-model-events';
import { assertModelNotDeleting, lockModelUnlessDeleting } from './deletion/model-deletion-guard';
import { MODEL_DELETION_SELECT, toModelDeletionView } from './deletion/model-deletion-steps';
import { SemanticModelDeletionService } from './deletion/semantic-model-deletion.service';
import { semanticModelExportFileName } from './export-file-name';
import { computeModelStats } from './utils/compute-model-stats';
import { ontologiesOutOfDate, type OutOfDateOntology } from './utils/ontologies-out-of-date';
import { toYaml } from './agent/osi/yaml-serializer';
import { syncElements } from './elements/element-sync';
import { runBulkTransaction } from './elements/element-batch';
import { checkOssieDocument, CheckedOssieDocument, ossieSpecColumns } from './agent/osi/ossie-document';
import {
  OSSIE_03_IS_DEVELOPMENT_VERSION,
  Ossie03ExportError,
  type Ossie03ExportFinding,
  exportToOssie03,
  validateOssie03Document,
} from './agent/osi/ossie-03';
import type { OssieSchemaProblem } from './agent/osi/ossie-schema-validator';
import type { ExportModelQuery } from './dto/export-model-query.dto';
import { outstandingFailedTables, runsWithFailedTables } from './regeneration/regeneration-types';
import { joinContextParts, readableParts, textAsParts } from './context/context-parts';
import { fileView } from './context/context-file-facts';
import { addRunParts, RunContextService } from './context/run-context.service';
import { ContextSectionsService } from './context/sections/context-sections.service';
import { DraftChangedError, ModelDraftsService, type DraftForRun } from './model-drafts/model-drafts.service';
import { RunContextCheckService } from './context/run-context-check.service';
import { selectionVocabulary } from './context/sections/section-vocabulary';
import { countParts, countRunParts, runContextSummary } from './context/run-context-summary';
import { sourceNotDiscoverable, assertCanListTables } from '../connections/source-discoverable';
import { generationPlan, plannedContext, plannedDescription } from './sources/generation-plan';
import { MODEL_SOURCES_INCLUDE, modelsOnConnection, toModelSources, type ModelSourceRow } from './sources/source-rows';
import { checkChangedQueries, IMPORT_QUERY_CODES } from './interchange/import-queries';
import { resolveSemanticModelSettings } from '../common/schemas/settings.schema';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { DiscoveryService } from '../discovery/discovery.service';
import { describeRunSources } from './sources/run-source-views';
import {
  assertSelectionSize,
  LegacySelection,
  normalizeSelection,
  runSelectionColumns,
  selectionOfLegacyBody,
  selectionOfRun,
  sourcesOfSelection,
  StoredRun,
} from './sources/run-selection';
import { removeEndedRun } from './runs/remove-ended-run';
import { withReachableReportOntologies } from './runs/report-ontologies';
import { commitWithinBudget } from '../common/request-budget';
import { errorKind } from '../common/utils/error-kind';
import { totalPagesOf } from '../common/utils/paging';

/** Who started a run is part of its progress. */
const RUN_INCLUDE = { createdByUser: JOB_STARTER_SELECT } as const;

/** Every column of a run but its context parts: they can be megabytes, and no list shows them. */
const RUN_LIST_SELECT = {
  ...Object.fromEntries(
    Object.values(Prisma.SemanticModelRunScalarFieldEnum)
      .filter((column) => column !== 'contextParts')
      .map((column) => [column, true]),
  ),
  ...RUN_INCLUDE,
} as Prisma.SemanticModelRunSelect;

/** A run as the lists read it: what its sources and the size of its context are told from. */
type ListedRun = StoredRun & { id: string; semanticModelId: string | null; instructions: string | null; plan: unknown };

/** What `mapModel` reads besides the columns of the model. */
const MODEL_INCLUDE = {
  connection: { select: { name: true, dbType: true } },
  sources: MODEL_SOURCES_INCLUDE,
  deletion: MODEL_DELETION_SELECT,
};

/** One semantic model export (`GET /api/semantic-models/:id/export`). */
export interface SemanticModelExport {
  /** The model's name (not a file name). */
  name: string;
  body: string;
  contentType: string;
  fileName: string;
  /** The Ossie version of the document: `0.1.1` or `0.3.0.dev0`. */
  specVersion: string;
  /** True when the target is an unreleased development version of Ossie (0.3.0.dev0). */
  developmentVersion: boolean;
  schemaValid: boolean;
  problems: OssieSchemaProblem[];
  /** 0.3 only: mappings that could not carry information portably (reason codes, never values). */
  findings: Ossie03ExportFinding[];
  /**
   * What the document cannot carry portably: the lossy mappings of the 0.3
   * adapter, plus, in both versions, each dataset whose query reads several
   * sources (#676).
   */
  lossyMappings: number;
  /**
   * #676: the datasets whose `source` is a query over several sources of the
   * model. The query is kept as it is, but it names Knecta's sources and runs
   * in DuckDB: no other reader of the document can run it.
   */
  crossSourceQueryDatasets: string[];
}

@Injectable()
export class SemanticModelsService {
  private readonly logger = new Logger(SemanticModelsService.name);
  private readonly deletions: SemanticModelDeletionService;
  private readonly runContext: RunContextService;
  private readonly sections: ContextSectionsService;
  private readonly access: AccessService;
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly systemSettings?: SystemSettingsService,
    @Optional() private readonly discovery?: DiscoveryService,
    @Optional() private readonly runs?: SemanticRunJobs,
    @Optional() deletions?: SemanticModelDeletionService,
    @Optional() private readonly drafts?: ModelDraftsService,
    @Optional() runContext?: RunContextService,
    @Optional() sections?: ContextSectionsService,
    @Optional() access?: AccessService,
    @Optional() private readonly contextCheck?: RunContextCheckService,
    @Optional() connections?: ModelConnections,
  ) {
    this.access = access ?? new AccessService(prisma);
    this.connections = connections ?? new ModelConnections(prisma, this.access);
    this.sections = sections ?? new ContextSectionsService(prisma);
    this.runContext = runContext ?? new RunContextService(prisma);
    this.deletions = deletions ?? new SemanticModelDeletionService(prisma);
  }

  /**
   * S5: a dataset from a query that a `model` body adds or changes is taken
   * only as an import takes one (`interchange/import-queries.ts`): the
   * read-only rules, a primary key, the length limit, the switch, and the
   * tables it reads looked up by listing. Nothing runs. A query dataset sent
   * back as it is stored is not judged. Refused with 422 and the import's
   * problem codes; problems name the dataset and a rule, never the query.
   */
  private async assertQueryDatasetsWritable(existing: { id: string; model: unknown; sources: ModelSourceRow[] }, document: unknown): Promise<void> {
    const sources = toModelSources(existing.sources);
    const settings = await this.systemSettings?.getSettings();
    const limits = resolveSemanticModelSettings(settings?.semanticModel).queryDatasets;
    const { problems, queries } = checkChangedQueries(document, { sources, enabled: limits.enabled, maxQueryLength: limits.maxQueryLength, stored: existing.model });

    if (problems.length === 0 && this.discovery) {
      // The tables each new or changed query reads, one listing per schema of its source
      const listed = new Map<string, Promise<Set<string> | null>>();
      const tablesOf = (connectionId: string, database: string, schema: string) => {
        const key = JSON.stringify([connectionId, database.toLowerCase(), schema.toLowerCase()]);
        if (!listed.has(key)) {
          listed.set(
            key,
            this.discovery!.listTables(connectionId, database, schema).then(
              (res) => new Set((res.data ?? []).map((t) => t.name.toLowerCase())),
              // A listing that cannot be made says nothing about the table: as in an import, it does not block
              () => null,
            ),
          );
        }
        return listed.get(key)!;
      };
      for (const query of queries) {
        for (const read of query.reads) {
          const source = sources.find((s) => s.key === read.sourceKey) ?? query.source;
          const names = await tablesOf(source.connectionId, read.database ?? source.databaseName ?? '', read.schema);
          if (names && !names.has(read.table.toLowerCase())) {
            problems.push({
              source: 'knecta',
              severity: 'error',
              code: IMPORT_QUERY_CODES.tableNotFound,
              pointer: query.pointer,
              message: `Dataset "${query.dataset}": its query reads ${tableKey(read)}, which is not a table or view on the connection`,
              element: { kind: 'dataset', key: query.dataset },
            });
          }
        }
      }
    }
    if (problems.length === 0) return;
    this.logger.warn(`Semantic model ${existing.id} update refused: ${problems.length} dataset query problem(s)`);
    throw new UnprocessableEntityException({
      code: problems[0].code,
      message: `The model has ${problems.length} dataset query problem(s)`,
      details: { problems: problems.slice(0, 100), truncated: problems.length > 100 },
    });
  }

  /**
   * The semantic models the person reaches, with pagination and filtering
   */
  async list(query: ModelQueryDto, person: PersonActor) {
    const { page, pageSize, search, status, connectionId, sortBy, sortOrder } = query;
    const skip = (page - 1) * pageSize;

    // Build where clause
    const where: Prisma.SemanticModelWhereInput = { AND: [this.access.where(person, 'semantic_model'), ...(connectionId ? [modelsOnConnection(connectionId)] : [])] };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (status) {
      where.status = status;
    }

    // Execute query
    const [items, total] = await Promise.all([
      this.prisma.semanticModel.findMany({
        where,
        skip,
        take: pageSize,
        orderBy: { [sortBy]: sortOrder },
        include: MODEL_INCLUDE,
      }),
      this.prisma.semanticModel.count({ where }),
    ]);

    return {
      items: items.map((model) => this.mapModel(model)),
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
    };
  }

  /**
   * Get semantic model by ID
   */
  async getById(id: string) {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id },
      include: MODEL_INCLUDE,
    });

    // The deletion is read after the row and leaves with it: `deleting` without one is gone (#928)
    if (!model || (model.status === 'deleting' && !model.deletion)) {
      throw itemNotFound('semantic_model', id);
    }

    // SMQ.2: outcome and failed tables of the newest run of this model
    const latestRun = await this.prisma.semanticModelRun.findFirst({
      where: { semanticModelId: id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, report: true },
    });
    const lastRun = latestRun
      ? { id: latestRun.id, ...summarizeStoredReport(latestRun.report) }
      : null;

    // SMQ.16: tables that failed in any run and are still not in the model
    const runs = await this.prisma.semanticModelRun.findMany({
      where: runsWithFailedTables(id),
      orderBy: { createdAt: 'desc' },
      select: { id: true, report: true },
      take: 50,
    });
    const failedTables = outstandingFailedTables(model.model, runs, toModelSources(model.sources));

    return { ...this.mapModel(model), lastRun, failedTables };
  }

  /** `getById` as a person reads it: whether they may use its connections, and with `edit` which not. */
  async getForPerson(id: string, person: PersonActor) {
    const model = await this.access.withAccess(person, 'semantic_model', await this.getById(id));
    return { ...model, access: { ...model.access, ...(await this.connections.describeModel(person, id, model.sources)) } };
  }

  /**
   * Update a semantic model
   */
  async update(id: string, dto: UpdateModelDto, person: PersonActor, expectedVersion?: number) {
    const { id: userId } = person;
    // Verify model exists
    const existing = await this.prisma.semanticModel.findUnique({
      where: { id },
      include: { sources: MODEL_SOURCES_INCLUDE },
    });

    if (!existing) {
      throw itemNotFound('semantic_model', id);
    }
    assertModelNotDeleting(existing);
    if (expectedVersion !== undefined && expectedVersion !== existing.modelVersion) {
      throw new ConflictException({
        code: 'MODEL_VERSION_STALE',
        message: 'The semantic model changed since you loaded it; reload and try again',
        details: { modelVersion: existing.modelVersion },
      });
    }

    // Build update data
    const data: any = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.description !== undefined) data.description = dto.description;

    let validationResult: ValidationResult | undefined;
    let checked: CheckedOssieDocument | undefined;

    if (dto.model !== undefined) {
      // Deep clone for mutation (validator mutates in-place)
      const modelCopy = JSON.parse(JSON.stringify(dto.model));
      validationResult = validateAndFixModel(modelCopy);

      if (!validationResult.isValid) {
        // NF.4: a broken number format is answered as the other write routes answer it,
        // with a problem that points at the element
        const badFormat = numberFormatIssues((modelCopy as any)?.semantic_model?.[0]).length > 0;
        throw new UnprocessableEntityException({
          ...(badFormat ? { code: 'MODEL_INVALID' } : {}),
          message: 'Semantic model validation failed',
          details: {
            ...(badFormat ? { problems: validationResult.fatalProblems.map((p) => ({ ...p, code: 'structural' })) } : {}),
            fatalIssues: validationResult.fatalIssues,
            warnings: validationResult.warnings,
          },
        });
      }

      // Ossie conformance (SMQ.4): normalize, then the vendored official schema
      checked = checkOssieDocument(modelCopy);
      if (!checked.schema.valid) {
        this.logger.warn(
          `Semantic model ${id} update refused: ${checked.schema.problems.length} Ossie schema problem(s)`,
        );
        throw new UnprocessableEntityException({
          code: 'OSSIE_SCHEMA_INVALID',
          message: `The model does not match the Ossie ${checked.schema.specVersion} schema`,
          details: {
            specVersion: checked.schema.specVersion,
            problems: checked.schema.problems,
            truncated: checked.schema.truncated,
            fatalIssues: [],
            warnings: validationResult.warnings,
          },
        });
      }

      // Before the listing below. The write is judged again, by what is stored then
      const sources = toModelSources(existing.sources);
      await this.connections.assertMayChange(person, sources, { document: existing.model, rejected: [] }, { document: checked.document, rejected: [] });

      // S5: a new or changed dataset from a query, by the checks of an import; nothing runs
      await this.assertQueryDatasetsWritable({ id, model: existing.model, sources: (existing.sources ?? []) as ModelSourceRow[] }, checked.document);

      // Use the auto-fixed, normalized model
      data.model = checked.document;
      Object.assign(data, ossieSpecColumns(checked));

      // Recompute stats
      const stats = computeModelStats(checked.document);
      data.tableCount = stats.tableCount;
      data.fieldCount = stats.fieldCount;
      data.relationshipCount = stats.relationshipCount;
      data.metricCount = stats.metricCount;
    }

    // Update model; a new document reconciles the element rows (SMQ.5):
    // new elements get rows (origin user), removed ones lose theirs, renames
    // keep their row, and changed elements are marked edited by a person
    const include = MODEL_INCLUDE;
    const model =
      data.model === undefined
        ? await commitWithinBudget(() => this.prisma.$transaction(async (tx) => {
            await lockModelUnlessDeleting(tx, id);
            return tx.semanticModel.update({ where: { id }, data, include });
          }))
        : await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, id, { action: 'model_edited', actorUserId: userId, guard: this.connections.guard(person) }, async () => {
            if (expectedVersion !== undefined) {
              const bumped = await tx.semanticModel.updateMany({
                where: { id, modelVersion: existing.modelVersion },
                data: { modelVersion: { increment: 1 } },
              });
              if (bumped.count === 0) {
                throw new ConflictException({
                  code: 'MODEL_VERSION_STALE',
                  message: 'The semantic model changed since you loaded it; reload and try again',
                });
              }
            }
            // Without If-Match another save may have come since `existing` was read: the edit is of what is stored now
            const previous = expectedVersion === undefined ? await tx.semanticModel.findUnique({ where: { id }, select: { model: true } }) : existing;
            const updated = await tx.semanticModel.update({
              where: { id },
              data: expectedVersion === undefined ? { ...data, modelVersion: { increment: 1 } } : data,
              include,
            });
            await syncElements(tx, id, previous!.model, data.model, { origin: 'user', markEdits: true });
            return updated;
          }));
    if (data.model !== undefined) announceModelChange(this.events, id, userId);

    // Create audit event
    await this.createAuditEvent(
      userId,
      'semantic_models:update',
      'semantic_model',
      model.id,
      { name: model.name, modelUpdated: dto.model !== undefined },
    );

    this.logger.log(`Semantic model ${model.name} updated by user ${userId}`);

    const result = this.mapModel(model);

    // Include validation feedback if model was updated
    if (validationResult) {
      const outOfDate = await this.outOfDateAfterSave(id, model.model, person);
      return {
        ...result,
        ...(outOfDate && { ontologiesOutOfDate: outOfDate.ontologies, ontologiesOutOfDateHidden: outOfDate.hidden }),
        validation: {
          fixedIssues: validationResult.fixedIssues,
          warnings: validationResult.warnings,
          normalization: checked?.normalization,
        },
      };
    }

    return result;
  }

  /**
   * The ontologies that a saved document leaves out of date. The model is
   * committed by now: a failed read gives null, never an error that would say
   * the save failed, nor an empty list that would say no ontology needs a rebuild.
   */
  private async outOfDateAfterSave(id: string, document: unknown, person: PersonActor): Promise<{ ontologies: OutOfDateOntology[]; hidden: number } | null> {
    try {
      return await ontologiesOutOfDate(this.prisma, id, document, { person, access: this.access });
    } catch (error) {
      this.logger.warn(`Semantic model ${id} saved, but its out-of-date ontologies could not be read (${error instanceof Error ? error.name : 'unknown'})`);
      return null;
    }
  }

  /**
   * Validate a semantic model structure
   */
  async validateModel(model: Record<string, unknown>) {
    const modelCopy = JSON.parse(JSON.stringify(model));
    const result = validateAndFixModel(modelCopy);
    // The schema runs on the structurally fixed and normalized copy, the same
    // document a save would store.
    const checked = checkOssieDocument(modelCopy);
    return {
      isValid: result.isValid && checked.schema.valid,
      fatalIssues: result.fatalIssues,
      fixedIssues: result.fixedIssues,
      warnings: result.warnings,
      specVersion: checked.schema.specVersion,
      specValid: checked.schema.valid,
      problems: checked.schema.problems,
      truncated: checked.schema.truncated,
      normalization: checked.normalization,
    };
  }

  /**
   * Takes a semantic model out of use and deletes it in the background. Answers
   * with the model in `deleting` and its `deletion`; it is gone (404) when that ends.
   */
  async delete(id: string, person: PersonActor) {
    return this.deletions.removeSemanticModel(id, { person, access: this.access }, () => this.getById(id));
  }

  /** Goes on with a deletion that stopped, at its first step that is not done. */
  async continueDeletion(id: string, userId: string) {
    return this.deletions.continue(id, userId, () => this.getById(id));
  }

  /**
   * The editor's YAML read (`GET /:id/yaml`): delegates to the export code
   * (stored Ossie 0.1.1 shape, YAML) and answers JSON. Not refused when the
   * document does not conform: the web editor loads a model through it to
   * fix it. Not audited: it is the editor's read, not a download.
   */
  async exportYaml(id: string) {
    const out = await this.exportDocument(id, { format: 'yaml', spec: '0.1.1' });
    return {
      yaml: out.body,
      name: out.name,
      specVersion: out.specVersion,
      specValid: out.schemaValid,
      problems: out.problems,
    };
  }

  /**
   * Export a semantic model as YAML or JSON, in the stored Ossie 0.1.1 shape
   * or the Ossie 0.3.0.dev0 development shape (SMQ.17). Not refused when the
   * document does not pass the target schema: the result says so. Logs ids,
   * the spec, counts and the validity only. With a user id (the download
   * route) the export is audited as `semantic_model.exported` (ids, format,
   * spec, counts; never the document).
   */
  async exportDocument(id: string, query: ExportModelQuery, userId?: string): Promise<SemanticModelExport> {
    const model = await this.getById(id);
    if (!model.model) {
      throw new BadRequestException('Semantic model has no data to export');
    }

    let document: unknown;
    let specVersion: string;
    let schemaValid: boolean;
    let problems: OssieSchemaProblem[];
    let findings: Ossie03ExportFinding[] = [];
    let developmentVersion = false;

    if (query.spec === '0.3') {
      let exported;
      try {
        exported = exportToOssie03(model.model, model.sources);
      } catch (err) {
        if (err instanceof Ossie03ExportError) throw new BadRequestException(err.message);
        throw err;
      }
      const schema = validateOssie03Document(exported.document);
      document = exported.document;
      specVersion = schema.specVersion;
      schemaValid = schema.valid;
      problems = schema.problems;
      findings = exported.findings;
      developmentVersion = OSSIE_03_IS_DEVELOPMENT_VERSION;
      this.logger.log(
        `Semantic model ${id} exported as Ossie ${specVersion}: ${exported.summary.lossy} lossy mapping(s), ` +
          `${exported.summary.expressions.nonportable} non-portable expression(s), schema ${schemaValid ? 'valid' : `invalid (${problems.length} problem(s))`}`,
      );
    } else {
      const checked = checkOssieDocument(model.model);
      document = checked.document;
      specVersion = checked.schema.specVersion;
      schemaValid = checked.schema.valid;
      problems = checked.schema.problems;
    }
    if (!schemaValid) {
      this.logger.warn(`Semantic model ${id} exported with ${problems.length} Ossie ${specVersion} schema problem(s)`);
    }

    // #676: a query over several sources stays in `source` as written; it is listed as lossy in both versions
    const exportedDatasets: unknown[] = definitionOf(model.model)?.datasets ?? [];
    const crossSourceQueryDatasets = exportedDatasets
      .filter((d) => {
        const parsed = parseDatasetSource(d, []);
        return parsed.kind === 'query' && parsed.sourceKeys.length > 1;
      })
      .map((d) => String((d as { name?: unknown }).name ?? ''));
    const lossyMappings = findings.filter((f) => f.lossy).length + crossSourceQueryDatasets.length;

    const json = query.format === 'json';
    const body = json ? `${JSON.stringify(document, null, 2)}\n` : toYaml(document as any);
    if (userId) {
      await this.createAuditEvent(userId, 'semantic_model.exported', 'semantic_model', id, {
        semanticModelId: id,
        format: query.format,
        spec: query.spec,
        specVersion,
        schemaValid,
        problems: problems.length,
        datasets: model.tableCount ?? null,
        fields: model.fieldCount ?? null,
        relationships: model.relationshipCount ?? null,
        metrics: model.metricCount ?? null,
        lossyMappings,
        ...(crossSourceQueryDatasets.length > 0 ? { crossSourceQueryDatasets: crossSourceQueryDatasets.length } : {}),
      });
    }
    return {
      name: model.name,
      body,
      contentType: json ? 'application/json; charset=utf-8' : 'application/yaml; charset=utf-8',
      fileName: semanticModelExportFileName(model.name, query.spec, query.format),
      specVersion,
      developmentVersion,
      schemaValid,
      problems,
      findings,
      lossyMappings,
      crossSourceQueryDatasets,
    };
  }

  /**
   * List runs for a semantic model
   */
  async listRuns(modelId: string, person: PersonActor) {
    // Verify model exists
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
    });

    if (!model) {
      throw itemNotFound('semantic_model', modelId);
    }

    // Get runs
    const runs = await this.prisma.semanticModelRun.findMany({
      where: {
        semanticModelId: modelId,
      },
      orderBy: {
        createdAt: 'desc',
      },
      select: RUN_LIST_SELECT,
    });

    return this.mapListedRuns(runs, person);
  }

  /** Creates and starts a run (`startRun`); the answer does not wait for its end. */
  async createRun(dto: CreateRunDto, person: PersonActor) {
    return dto.draftId ? this.startFromDraft(dto.draftId, person) : (await this.startRun(dto, person)).run;
  }

  /**
   * #1340: name, description, tables and context come from the draft, which is
   * gone once the run exists. A run that is refused leaves it as it was. One
   * that changes while its run is checked is checked again.
   */
  private async startFromDraft(draftId: string, person: PersonActor) {
    if (!this.drafts) throw new Error('ModelDraftsService is not available');
    for (let attempt = 1; attempt <= 3; attempt++) {
      const draft = await this.drafts.forRun(draftId, person.id);
      const { name, description, selection } = draft;
      try {
        return (await this.startRun({ name, description, selection }, person, { draft })).run;
      } catch (error) {
        if (!(error instanceof DraftChangedError)) throw error;
      }
    }
    throw new ConflictException({ code: 'DRAFT_CHANGED', message: 'The draft is being changed; try again' });
  }

  /**
   * Create and start a new semantic model run from a `selection` of tables, or from the
   * older body with one connection and database. `done` is its end, for a caller
   * inside Knecta that waits for it. `trustedConnections` is for
   * callers inside Knecta that made the connection themselves (a benchmark
   * suite): it need not have been tested by a person. `allowTakenName` lets such
   * a caller build a new model next to the one of the same name it will replace.
   * `person` needs every connection of the selection; the run then works on it
   * as checked here.
   */
  async startRun(dto: CreateRunDto, person: PersonActor, options: { trustedConnections?: boolean; allowTakenName?: boolean; partOfJob?: boolean; draft?: DraftForRun } = {}) {
    const userId = person.id;
    // The DTO holds exactly one of the two forms
    const selection = normalizeSelection(dto.selection ?? selectionOfLegacyBody(dto as LegacySelection));
    assertSelectionSize(selection);
    const connectionIds = [...new Set(selection.map((t) => t.connectionId))];

    // The DTO requires a name without `draftId`
    const name = dto.name!;

    const connections = await this.connectionsToUse(connectionIds, person);

    // Knecta makes the connection of a data import itself and never tests it: the import wrote its files
    let importConnectionId: string | null = null;

    // If dataImportId is provided, verify the import exists and is ready
    if (dto.dataImportId) {
      const dataImport = await this.prisma.dataImport.findUnique({
        where: { id: dto.dataImportId, ...(isAdministrator(person) ? {} : { createdByUserId: userId }) },
      });
      if (!dataImport) {
        throw new NotFoundException(`Data import '${dto.dataImportId}' not found`);
      }
      if (dataImport.status !== 'ready') {
        throw new BadRequestException(
          `Data import '${dto.dataImportId}' is in status '${dataImport.status}', expected 'ready'`,
        );
      }
      if (!dataImport.connectionId || !connectionIds.includes(dataImport.connectionId)) {
        throw new BadRequestException(
          'Connection ID does not match the data import connection',
        );
      }
      importConnectionId = dataImport.connectionId;
    }

    // A draft holds connections only: the import is told from the one it made
    const dataImportId = dto.dataImportId ?? (options.draft ? await this.importOf(connectionIds) : null);

    await this.assertDiscoverable(connections, (id) => !!options.trustedConnections || id === importConnectionId);

    if (!options.allowTakenName) await this.assertNameFree(name);

    // SMC.7: contextParts, context or instructions, the last two as one text
    const { draft } = options;
    const contextParts = draft || dto.contextParts ? readableParts((draft?.parts ?? dto.contextParts)!) : textAsParts(dto.context ?? dto.instructions);

    // Create run
    const sources = sourcesOfSelection(selection);
    const plan = generationPlan(dto.description, draft?.parts.length || contextParts.length ? countParts(contextParts) : undefined);
    const instructions = joinContextParts(contextParts);
    await this.contextCheck?.assertFits({
      context: draft?.parts ?? contextParts.map((part, i) => ({ ...part, id: String(i) })),
      vocabulary: () => selectionVocabulary(selection),
      places: () => selection,
      shape: { tables: selection.length, includeMetrics: true, isRegeneration: false },
    });
    const { run, done } = await this.runJobs().start({
      userId,
      severalConnections: sources.length > 1,
      allowSecond: options.allowTakenName,
      partOfJob: options.partOfJob,
      data: {
        ...runSelectionColumns(selection),
        name,
        // The joined text is what the agent reads; the parts of the run become the model's when it is saved
        instructions,
        ...(plan ? { plan } : {}),
        ...(draft && Object.keys(draft.queryHistory).length > 0 ? { queryHistory: draft.queryHistory } : {}),
      },
      // A file that could not be read goes with the others: the run shows it
      attach: async (tx, runId) => {
        await (draft ? draft.handOver(tx, runId) : addRunParts(tx, runId, contextParts, userId));
        // The parts of a draft keep their sections
        await this.sections.splitPending(tx, { runId });
      },
      auditMeta: {
        ...sources[0],
        ...(sources.length > 1 ? { sources: sources.map((source) => ({ ...source })) } : {}),
        contextParts: contextParts.length,
        contextLength: instructions?.length ?? 0,
        ...(dataImportId ? { dataImportId } : {}),
      },
    });

    this.logger.log(`Semantic model run ${run.id} created by user ${userId}`);

    return { run: (await this.shownRuns([run], person))[0], done };
  }

  private runJobs(): SemanticRunJobs {
    if (!this.runs) throw new Error('SemanticRunJobs is not available');
    return this.runs;
  }

  /**
   * The connections a request names (#1378): every way to name one comes here,
   * directly or through `assertNewSources` and `SourceChoiceService`. The person
   * needs `use` on each; 404 for the first they do not reach, as for an unknown
   * id. Read from PostgreSQL each time. Call it before anything else that the
   * answer to the connection could show in.
   */
  async connectionsToUse(ids: readonly string[], person: PersonActor) {
    const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
    if (wanted.length === 0) return [];
    const found = await this.prisma.dataConnection.findMany({
      where: { AND: [{ id: { in: wanted } }, this.access.where(person, 'connection')] },
      select: { id: true, dbType: true, lastTestResult: true },
    });
    const byId = new Map(found.map((connection) => [connection.id, connection]));
    return wanted.map((id) => {
      const connection = byId.get(id);
      if (!connection) throw itemNotFound('connection', id);
      return connection;
    });
  }

  /** 422 `SOURCE_NOT_DISCOVERABLE` for a connection that cannot list its tables, or was never tested successfully. */
  private async assertDiscoverable(
    connections: Awaited<ReturnType<SemanticModelsService['connectionsToUse']>>,
    isTrusted: (connectionId: string) => boolean = () => false,
  ): Promise<void> {
    for (const connection of connections) {
      assertCanListTables(connection);
      const trusted = connection.lastTestResult === true || isTrusted(connection.id) || (await this.isImportConnection(connection.id));
      if (!trusted) throw sourceNotDiscoverable(connection.id, 'not_tested');
    }
  }

  /** What a run on these connections needs, for a model that gets a new source (#644): the checks of `createRun`. */
  async assertNewSources(connectionIds: readonly string[], person: PersonActor): Promise<void> {
    await this.assertDiscoverable(await this.connectionsToUse(connectionIds, person));
  }

  /**
   * #643: a new model needs a name no model has, compared trimmed and without
   * case. Not a database constraint: renames and existing duplicates stay.
   * The name of a model that is being deleted is free.
   */
  async assertNameFree(name: string): Promise<void> {
    // Compared here, not with an insensitive match: that is an ILIKE, which has
    // wildcards and, in a database with the C locale, does not match Ñ with ñ.
    const key = (value: string) => value.trim().toLowerCase();
    const wanted = key(name);
    const models = await this.prisma.semanticModel.findMany({ where: { status: { not: 'deleting' } }, select: { name: true } });
    if (models.some((model) => key(model.name) === wanted)) {
      throw new ConflictException({
        code: 'SEMANTIC_MODEL_NAME_TAKEN',
        message: 'A semantic model already has this name; choose another one',
      });
    }
  }

  /** The data import that made one of the connections; null when there is none or more than one. */
  private async importOf(connectionIds: string[]): Promise<string | null> {
    const imports = await this.prisma.dataImport.findMany({ where: { connectionId: { in: connectionIds } }, select: { id: true }, take: 2 });
    return imports.length === 1 ? imports[0].id : null;
  }

  /** Whether a data import made the connection. */
  private async isImportConnection(connectionId: string): Promise<boolean> {
    const dataImport = await this.prisma.dataImport.findFirst({ where: { connectionId }, select: { id: true } });
    return !!dataImport;
  }

  /** 404 unless the person has the level on the model of the run, or started a run without one. */
  async assertRunAccess(runId: string, person: PersonActor, level: AccessLevel): Promise<void> {
    await assertRunAccess(this.access, person, runId, await this.prisma.semanticModelRun.findUnique({ where: { id: runId }, select: { id: true, semanticModelId: true, createdByUserId: true } }), level);
  }

  /**
   * Get a semantic model run by ID. Whoever answers a person calls
   * `assertRunAccess` first and says who reads; without a `person`, for work of
   * Knecta, the report names no ontology.
   */
  async getRun(runId: string, person: PersonActor | null = null) {
    const run = await this.prisma.semanticModelRun.findUnique({
      where: { id: runId },
      include: RUN_INCLUDE,
    });

    if (!run) throw runNotFound(runId);

    return (await this.shownRuns([run], person))[0];
  }

  /**
   * A run with its context as parts (null when it stored none), so a retried
   * run gets its files back as files. The parts can be megabytes: only the
   * read of one run answers them. Never log them.
   */
  async getRunWithContext(runId: string, person: PersonActor) {
    const run = await assertRunAccess(this.access, person, runId, await this.prisma.semanticModelRun.findUnique({ where: { id: runId }, include: RUN_INCLUDE }), 'use');
    const contextParts = await this.runContext.storedPartsOf(run);
    const [sources] = await describeRunSources(this.prisma, [run], (connections) => this.connections.usable(person, connections));
    const [shown] = await this.shownRuns([run], person);
    return {
      ...shown,
      sources,
      contextSummary: runContextSummary(run.instructions, plannedContext(run.plan) ?? (contextParts && countParts(readableParts(contextParts)))),
      contextParts: contextParts && contextParts.map(({ id, kind, title, text, ...columns }) => ({ id, kind, title, text, ...fileView(columns) })),
    };
  }

  /**
   * The LLM traces of one generation run in call order (SMQ.3, #311).
   * Traces hold prompts with warehouse samples: never log them.
   */
  async getRunTraces(runId: string, person: PersonActor) {
    await this.assertRunAccess(runId, person, 'edit');
    return this.prisma.llmTrace.findMany({
      where: { semanticModelRunId: runId },
      orderBy: { callIndex: 'asc' },
    });
  }

  /**
   * Cancel a semantic model run that has not ended; 409 `RUN_ENDED` for one
   * that has, which stays as it is. The process that runs it stops at once when
   * it is this one, and otherwise with its next write or sign of life.
   */
  async cancelRun(runId: string, person: PersonActor) {
    const { id: userId } = person;
    const run = await assertRunAccess(this.access, person, runId, await this.prisma.semanticModelRun.findUnique({ where: { id: runId } }), 'edit');

    const cancelled = await endLiveRun(this.prisma, runId, { status: 'cancelled', completedAt: new Date() });
    if (!cancelled) {
      throw new ConflictException({ code: 'RUN_ENDED', message: 'The run has already ended; it cannot be cancelled any more' });
    }
    this.runs?.cancel(runId);

    // Create audit event
    await this.createAuditEvent(
      userId,
      'semantic_models:run:cancel',
      'semantic_model_run',
      runId,
      { status: run.status },
    );

    this.logger.log(`Semantic model run ${runId} cancelled by user ${userId}`);

    return this.getRun(runId, person);
  }

  /**
   * List the runs of the models the person reaches, and their own without a model (paginated)
   */
  async listAllRuns(
    opts: { page?: number; pageSize?: number; status?: RunStatus },
    person: PersonActor,
  ) {
    const { page = 1, pageSize = 20, status } = opts;
    const skip = (page - 1) * pageSize;
    const where: Prisma.SemanticModelRunWhereInput = { AND: [runWhere(this.access, person)], ...(status ? { status } : {}) };

    const [runs, total] = await Promise.all([
      this.prisma.semanticModelRun.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
        select: {
          ...RUN_LIST_SELECT,
          semanticModel: { select: { id: true, name: true } },
        },
      }),
      this.prisma.semanticModelRun.count({ where }),
    ]);

    const mapped = await this.mapListedRuns(runs, person);
    const items = mapped.map((run, i) => ({ ...run, semanticModel: runs[i].semanticModel }));
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: totalPagesOf(total, pageSize),
      /** @deprecated `items` */
      runs: items,
    };
  }

  /**
   * Delete a semantic model run (only failed or cancelled)
   */
  async deleteRun(runId: string, person: PersonActor) {
    const { id: userId } = person;
    await assertRunAccess(this.access, person, runId, await this.prisma.semanticModelRun.findUnique({ where: { id: runId } }), 'edit');
    const status = await removeEndedRun(this.prisma, runId);

    // Create audit event
    await this.createAuditEvent(
      userId,
      'semantic_models:run:delete',
      'semantic_model_run',
      runId,
      { status },
    );

    this.logger.log(`Semantic model run ${runId} deleted by user ${userId}`);
  }

  /**
   * Map Prisma semantic model to API response
   */
  private mapModel(model: any) {
    return {
      id: model.id,
      name: model.name,
      description: model.description,
      connectionId: model.connectionId,
      connection: model.connection
        ? { name: model.connection.name, dbType: model.connection.dbType }
        : null,
      databaseName: model.databaseName,
      sources: toModelSources(model.sources),
      status: model.status,
      // Null unless the status is `deleting`
      deletion: toModelDeletionView(model.deletion),
      model: model.model,
      modelVersion: model.modelVersion,
      tableCount: model.tableCount,
      fieldCount: model.fieldCount,
      relationshipCount: model.relationshipCount,
      metricCount: model.metricCount,
      // Ossie schema result of the stored document (SMQ.4); null before the first validation
      specVersion: model.specVersion ?? null,
      specValid: model.specValid ?? null,
      specProblems: model.specProblems ?? null,
      specValidatedAt: model.specValidatedAt ?? null,
      // SMS.1: only whether a generation context is set; the text is read through GET /:id/context
      hasGenerationContext: typeof model.generationContext === 'string' && model.generationContext.length > 0,
      createdByUserId: model.createdByUserId,
      createdAt: model.createdAt,
      updatedAt: model.updatedAt,
    };
  }

  /** Runs as a person reads them. The only way from a row to an answer: `mapRun` leaves the report as it is given. */
  private async shownRuns(runs: readonly any[], person: PersonActor | null) {
    const seen = await withReachableReportOntologies(this.access, person, runs, (error) =>
      this.logger.warn(`Access to the ontologies of a run report was not read (${errorKind(error)}); none is named`),
    );
    return seen.map((run) => this.mapRun(run));
  }

  /**
   * Map Prisma semantic model run to API response; call `shownRuns`
   */
  private mapRun(run: any) {
    // #821: also of the runs from before it
    const progress = runProgressView(run);
    const { errorMessage, report } = shownFailure(run, progress.errorCode);
    return {
      id: run.id,
      semanticModelId: run.semanticModelId,
      connectionId: run.connectionId,
      databaseName: run.databaseName,
      selectedSchemas: run.selectedSchemas,
      selectedTables: run.selectedTables,
      selection: selectionOfRun(run),
      name: run.name,
      description: plannedDescription(run.plan),
      instructions: run.instructions,
      status: run.status,
      plan: run.plan,
      progress,
      errorMessage,
      promptTokens: run.promptTokens ?? null,
      completionTokens: run.completionTokens ?? null,
      totalTokens: run.totalTokens ?? null,
      llmCalls: run.llmCalls ?? null,
      cachedTokens: run.cachedTokens ?? null,
      llmProvider: run.llmProvider ?? null,
      llmModel: run.llmModel ?? null,
      report,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      createdByUserId: run.createdByUserId,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    };
  }

  /** The runs of a list, with their sources and the size of their context. The queries do not grow with the list. */
  private async mapListedRuns(runs: readonly ListedRun[], person: PersonActor) {
    const [shown, sources, parts] = await Promise.all([
      this.shownRuns(runs, person),
      describeRunSources(this.prisma, runs, (connections) => this.connections.usable(person, connections)),
      countRunParts(this.prisma, runs),
    ]);
    return runs.map((run, i) => ({
      ...shown[i],
      sources: sources[i],
      contextSummary: runContextSummary(run.instructions, plannedContext(run.plan) ?? parts.get(run.id) ?? null),
    }));
  }

  /**
   * Create audit event
   */
  private async createAuditEvent(
    actorUserId: string,
    action: string,
    targetType: string,
    targetId: string,
    meta: Record<string, unknown>,
  ) {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId,
        action,
        targetType,
        targetId,
        meta: meta as any,
      },
    });
  }
}
