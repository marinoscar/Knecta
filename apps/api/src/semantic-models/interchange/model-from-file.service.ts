import { Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import { type DatabaseType, Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { recordModelCreated } from '../../change-history/model-history';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import { PrismaService } from '../../prisma/prisma.service';
import { MAX_SCHEMA_PROBLEMS } from '../agent/osi/ossie-schema-validator';
import { ossieSpecColumns, type OssieNormalization } from '../agent/osi/ossie-document';
import { runBulkTransaction } from '../elements/element-batch';
import { ELEMENT_KINDS, type ElementKind, definitionOf } from '../elements/element-document';
import { syncElements } from '../elements/element-sync';
import { SemanticModelsService } from '../semantic-models.service';
import { type ModelSource, modelSourcesOf } from '../sources/source-rows';
import { computeModelStats } from '../utils/compute-model-stats';
import { type PlacedSources, type SourceChoices, placeSources, planSources, suggestedNameOf } from './file-sources';
import {
  type NewModelHooks,
  type SourceCheck,
  auditDocument,
  importInvalid,
  importQueriesInvalid,
  missingQueryTables,
  readRequestDocument,
  skippedSources,
  sourceWarnings,
  sourcesAt,
} from './import-checks';
import { type DocumentCheck, type ImportFormat, type LocatedProblem, checkDocument, diffDocuments } from './import-document';
import { type LossyMapping, type ReadDocument, relocate } from './import-ossie-03';
import { checkImportQueries } from './import-queries';
import { SemanticModelInterchangeService } from './semantic-model-interchange.service';

export interface NewModelRequest extends SourceChoices {
  name: string;
  document: string | Record<string, unknown>;
  format?: ImportFormat;
  dryRun?: boolean;
  /** The file the document came from: on the first version of the model, never logged or audited. */
  fileName?: string;
}

export interface NewModelResult {
  dryRun: boolean;
  /** A dry run answers false with `problems`; otherwise those are a 422. */
  valid: boolean;
  problems: LocatedProblem[];
  warnings: LocatedProblem[];
  fixedIssues: string[];
  /** Elements per kind; null while the document is not valid. */
  counts: Record<ElementKind, number> | null;
  sources: SourceCheck;
  modelSources: ModelSource[];
  sourceMapping: { dataset: string; sourceKey: string }[];
  /** The databases that table datasets were moved to, as the person chose. */
  databasesChanged: { from: string; to: string; datasets: number }[];
  normalization: OssieNormalization;
  specVersion: string;
  lossy: LossyMapping[];
  suggestedName: string | null;
  semanticModel: { id: string; name: string; modelVersion: number } | null;
}

/**
 * #958: a new semantic model from an Ossie document, without a generation run.
 * The checks are those of an import that replaces a model (`import-checks.ts`,
 * `SemanticModelInterchangeService`); what differs is that a person says which
 * connection and database each source of the document is (`file-sources.ts`).
 * Tables are looked up by listing; nothing runs on a warehouse and no model
 * (LLM) is called. Logs and audit meta hold ids, codes and counts only.
 */
@Injectable()
export class ModelFromFileService {
  private readonly logger = new Logger(ModelFromFileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly semanticModels: SemanticModelsService,
    private readonly interchange: SemanticModelInterchangeService,
  ) {}

  async create(request: NewModelRequest, person: PersonActor): Promise<NewModelResult> {
    await this.semanticModels.assertNameFree(request.name);
    const format = typeof request.document === 'string' ? (request.format ?? 'yaml') : 'object';
    return this.build(readRequestDocument(request), request, person, { format });
  }

  /** `create` for a document that is already read, for example from the rows of a workbook (#1263): the same checks, history and audit. */
  async createFromRead(read: ReadDocument, request: Omit<NewModelRequest, 'document' | 'format'>, person: PersonActor, hooks: NewModelHooks = {}): Promise<NewModelResult> {
    await this.semanticModels.assertNameFree(request.name);
    return this.build(read, request, person, hooks);
  }

  private async build(read: ReadDocument, request: Omit<NewModelRequest, 'document' | 'format'>, person: PersonActor, hooks: NewModelHooks): Promise<NewModelResult> {
    const result: NewModelResult = {
      dryRun: request.dryRun === true,
      valid: false,
      problems: [],
      warnings: [],
      fixedIssues: [],
      counts: null,
      sources: skippedSources(),
      modelSources: [],
      sourceMapping: [],
      databasesChanged: [],
      normalization: { versionAdded: false, knectaValuesMoved: { elements: 0, values: 0 } },
      specVersion: read.specVersion,
      lossy: read.lossy,
      suggestedName: suggestedNameOf(read.document),
      semanticModel: null,
    };
    if (!read.document) return this.refused(result, read.problems, read.schema?.truncated);

    await hooks.onStep?.('check_document');
    await yieldToEventLoop();
    const own = checkDocument(read.document);
    await yieldToEventLoop();
    result.fixedIssues = own.fixedIssues;
    result.normalization = own.checked.normalization;
    result.warnings = relocate(own.warnings, read);
    if (own.errors.length > 0) return this.refused(result, relocate(own.errors, read));

    const placed = await this.place(own.checked.document, request, person);
    own.checked.document = placed.document;
    await yieldToEventLoop();
    result.modelSources = placed.sources;
    result.sourceMapping = placed.mapping;
    result.databasesChanged = placed.databasesChanged;

    const { enabled, maxQueryLength } = await this.interchange.queryDatasetSettings();
    const queries = checkImportQueries(placed.document, { sources: placed.sources, enabled, maxQueryLength });
    if (queries.problems.length > 0) return this.refused(result, relocate(queries.problems, read));

    await hooks.onStep?.('look_up_tables');
    const rows = placed.sources.map(({ connectionName, dbType, ...source }) => ({ ...source, connection: { name: connectionName, dbType: dbType as DatabaseType } }));
    result.sources = sourcesAt(await this.interchange.checkSources({ sources: rows }, placed.document, new Set(), hooks), read);
    await yieldToEventLoop();
    result.warnings = [...result.warnings, ...sourceWarnings(result.sources)];
    const gone = missingQueryTables(result.sources);
    if (gone.length > 0) return this.refused(result, gone, false, importQueriesInvalid);

    result.valid = true;
    hooks.onDocument?.(placed.document);
    const { counts } = diffDocuments(null, placed.document);
    result.counts = Object.fromEntries(ELEMENT_KINDS.map((kind) => [kind, counts[kind].added])) as Record<ElementKind, number>;
    if (result.dryRun) return result;

    await hooks.onStep?.('save');
    hooks.signal?.throwIfAborted();
    result.semanticModel = await this.store(request.name, own, placed.sources, person.id, request.fileName, hooks.onCreated);
    await this.recordCreated(result, hooks.format, person.id);
    return result;
  }

  /** The answer of a dry run whose document cannot be used, or the 422. */
  private refused(result: NewModelResult, problems: LocatedProblem[], truncated = false, refusal = importInvalid): NewModelResult {
    result.problems = problems.slice(0, MAX_SCHEMA_PROBLEMS);
    if (result.dryRun) return result;
    this.logger.warn(`New semantic model from a file refused: ${problems.length} problem(s)`);
    throw refusal(result.specVersion, result.problems, truncated || problems.length > MAX_SCHEMA_PROBLEMS);
  }

  /** The document over the connections the request gives; 422 when a source has none, 404 or 422 for one that cannot be used. */
  private async place(document: Record<string, unknown>, request: SourceChoices, person: PersonActor): Promise<PlacedSources> {
    const plan = planSources(document, request);
    if (plan.unmapped.length > 0) {
      this.logger.warn(`New semantic model from a file refused: ${plan.unmapped.length} dataset(s) without a connection`);
      throw new UnprocessableEntityException({
        code: 'IMPORT_SOURCE_UNMAPPED',
        message: `${plan.unmapped.length} dataset(s) of the document have no connection; say which connection each source is`,
        details: { unmapped: plan.unmapped, names: plan.names, unnamed: plan.unnamed },
      });
    }
    if (plan.severalDatabases.length > 0) {
      const [{ name, databases }] = plan.severalDatabases;
      throw new UnprocessableEntityException({
        code: 'SOURCE_SEVERAL_DATABASES',
        message: `The source "${name}" of the document covers ${databases.length} databases and cannot become one; let it keep its databases`,
        details: { name, databases },
      });
    }
    const ids = [...new Set(plan.targets.map((t) => t.connectionId))];
    await this.semanticModels.assertNewSources(ids, person);
    const connections = await this.prisma.dataConnection.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, dbType: true } });
    const byId = new Map(connections.map((c) => [c.id, c]));
    const lost = ids.find((id) => !byId.has(id));
    if (lost) throw itemNotFound('connection', lost);
    return placeSources(document, plan, byId);
  }

  /** The model, its sources and its element rows: all of them or none. */
  private store(name: string, { checked }: DocumentCheck, sources: readonly ModelSource[], userId: string, fileName?: string, onCreated?: NewModelHooks['onCreated']) {
    const document = checked.document;
    const description = definitionOf(document)?.description;
    const stats = computeModelStats(document);
    return runBulkTransaction(this.prisma, async (tx) => {
      const created = await tx.semanticModel.create({
        data: {
          name,
          description: typeof description === 'string' ? description : '',
          connectionId: sources[0].connectionId,
          databaseName: sources[0].databaseName ?? '',
          sources: modelSourcesOf(sources),
          status: 'ready',
          model: document as Prisma.InputJsonValue,
          ...ossieSpecColumns(checked),
          tableCount: stats.tableCount,
          fieldCount: stats.fieldCount,
          relationshipCount: stats.relationshipCount,
          metricCount: stats.metricCount,
          createdByUserId: userId,
          ownerUserId: userId,
        },
        select: { id: true, name: true, modelVersion: true },
      });
      await syncElements(tx, created.id, null, document, { origin: 'imported' });
      await recordModelCreated(tx, created.id, { action: 'created', actorUserId: userId, fileName });
      await onCreated?.(tx, created.id);
      return created;
    });
  }

  private async recordCreated(result: NewModelResult, format: string | undefined, userId: string): Promise<void> {
    const { id } = result.semanticModel!;
    await auditDocument(this.prisma, this.logger, { actorUserId: userId, action: 'semantic_model.created_from_file', id }, {
      semanticModelId: id,
      format,
      specVersion: result.specVersion,
      lossyMappings: result.lossy.length,
      perKind: result.counts,
      connectionIds: [...new Set(result.modelSources.map((s) => s.connectionId))],
      warnings: result.warnings.length,
      sourcesMissing: result.sources.missing.length,
      sourceCheck: result.sources.status,
      databasesChanged: result.databasesChanged.length,
    });
    this.logger.log(
      `Semantic model ${id} created from a file by user ${userId}: ${result.counts!.dataset} dataset(s), ${result.modelSources.length} source(s), ` +
        `${result.sources.missing.length} source(s) missing, source check ${result.sources.status}`,
    );
  }
}
