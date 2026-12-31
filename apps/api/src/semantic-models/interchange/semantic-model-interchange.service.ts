import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { CONNECTION_ACCESS_REQUIRED, ModelConnections, assertStructureUnchanged, refusedChanges } from '../access/model-connections';
import type { StructureChange } from '../access/model-structure';
import { announceModelChange } from '../semantic-model-events';
import { computeModelStats } from '../utils/compute-model-stats';
import { ossieSpecColumns, checkOssieDocument, prepareOssieDocument, type CheckedOssieDocument, type OssieNormalization } from '../agent/osi/ossie-document';
import { MAX_SCHEMA_PROBLEMS } from '../agent/osi/ossie-schema-validator';
import { syncElements } from '../elements/element-sync';
import { chunked, runBulkTransaction } from '../elements/element-batch';
import { ELEMENT_KINDS, definitionOf, stableJson, type ElementKind } from '../elements/element-document';
import { moveRejectedChildren, renameInProposals, type ReferenceRename } from '../elements/rejected-rows';
import {
  DocumentCheck,
  DocumentDiff,
  ImportFormat,
  ImportMode,
  LocatedProblem,
  checkDocument,
  datasetSources,
  diffDocuments,
  mapImportSources,
  mergeDocuments,
  tooManyValues,
  withGivenAiContext,
  withoutDefaultAiContext,
} from './import-document';
import { LossyMapping, ReadDocument, keepStoredWording, readAsStored, relocate } from './import-ossie-03';
import { datasetTable, isQueryDataset, parseDatasetSource, sourceOfDataset, tableKey } from '../sources/dataset-source';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { analyzeDatasetQuery, type DatasetQueryRead } from '../sources/dataset-query';
import { datasetQueryDialect } from '../sources/dataset-relation';
import { checkImportQueries } from './import-queries';
import {
  SourceCheck,
  auditDocument,
  importInvalid,
  importQueriesInvalid,
  missingQueryTables,
  readRequestDocument,
  skippedSources,
  sourceWarnings,
  sourcesAt, type LookUpHooks, SourceUnanswered } from './import-checks';
import { NO_IMPACT, readImportImpact, type ImportImpact, type ImportImpactTarget } from './import-impact';
import { MODEL_SOURCES_INCLUDE, ModelSource, ModelSourceRow, sourcesToRead, toModelSources } from '../sources/source-rows';
import { yieldToEventLoop } from '../../common/utils/yield-to-event-loop';
import { orAborted } from '../catalog/catalog-listing';
import { commitWithinBudget } from '../../common/request-budget';
import { assertModelNotDeleting, lockModelUnlessDeleting } from '../deletion/model-deletion-guard';

export type { SourceCheck } from './import-checks';

/** Most distinct database and schema pairs listed by one source check. */
export const MAX_SOURCE_CHECK_SCHEMAS = 20;

export interface ImportRequest {
  document: string | Record<string, unknown>;
  format?: ImportFormat;
  mode: ImportMode;
  dryRun?: boolean;
  /** A database or source key of the document to a source key of the model. */
  sourceMap?: Record<string, string>;
  /** The file the document came from: on the version of an applied import, never logged or audited. */
  fileName?: string;
}

/** The listing, or `SourceUnanswered` after `limitMs`; without a limit as it is. */
function answerWithin<T>(listing: Promise<T>, connectionId: string, limitMs: number | undefined): Promise<T> {
  if (!limitMs) return listing;
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new SourceUnanswered(connectionId)), limitMs)));
  return Promise.race([listing, late]).finally(() => clearTimeout(timer));
}

/** The datasets that one table listing answers for. */
interface SchemaGroup {
  database: string;
  schema: string;
  items: { entry: ReturnType<typeof datasetSources>[number] & { sourceKind?: 'query' }; table: string }[];
}

export interface ImportResult {
  dryRun: boolean;
  mode: ImportMode;
  /** True when the document passed the Ossie schema and the structural checks. A dry run answers false with problems; an applied import never does (422). */
  valid: boolean;
  /** Errors that block the import (dry run only; an applied import answers 422). */
  problems: LocatedProblem[];
  /** Non-blocking: structural warnings and sources missing on the connection. */
  warnings: LocatedProblem[];
  fixedIssues: string[];
  diff: DocumentDiff['diff'] | null;
  counts: DocumentDiff['counts'] | null;
  modelChanged: boolean;
  documentChanged: boolean;
  sources: SourceCheck;
  /** Dry run only: the source of the model each dataset of the document goes to. */
  sourceMapping?: { dataset: string; sourceKey: string }[];
  normalization: OssieNormalization;
  /** The Ossie version of the document as given: `0.1.1` or `0.3.0.dev0`. */
  specVersion: string;
  /** What of a 0.3 document is left out, with pointers into it; empty for 0.1.1. */
  lossy: LossyMapping[];
  /** What the import takes from the ontologies of the model; empty when it changes nothing or cannot be applied. */
  impact: ImportImpact;
  /** The model version before (dry run) or after (applied) the import. */
  modelVersion: number;
  /** Applied only: what the element reconcile did. */
  elements?: { created: number; removed: number; renamed: number; reinstated: number; reset: number };
}

export interface ValidateResult {
  /** True when the stored model was checked and its spec columns updated. */
  stored: boolean;
  modelVersion: number;
  validatedAt: string;
  /** The schema of the document's own version. */
  ossie: { specVersion: string; valid: boolean; problems: LocatedProblem[]; truncated: boolean };
  /** What an import of a 0.3 document would leave out; empty for 0.1.1. */
  lossy: LossyMapping[];
  /** For a 0.3 document, the checks of the 0.1.1 shape it is read as. */
  knecta: {
    valid: boolean;
    problems: LocatedProblem[];
    warnings: LocatedProblem[];
    fixedIssues: string[];
    sources: SourceCheck;
  };
}

/** A workbook already laid over the stored document. */
export interface WorkbookImport {
  document: Record<string, unknown>;
  /** The stored document with the renames of the file and none of its other edits. */
  previous: Record<string, unknown>;
  /** Every element row whose key changes. */
  renames: { elementId: string; to: string }[];
  proposalRenames: ReferenceRename[];
  /** Keys after the import of the new elements, and stored keys of the removed ones. */
  added: { kind: ElementKind; key: string }[];
  removed: { kind: ElementKind; key: string }[];
  stale: { kind: ElementKind; key: string; evidence: string }[];
  mode: 'merge' | 'replace';
  dryRun: boolean;
  fileName?: string;
  /** Called before each part of the work; `save` only when not a dry run. */
  onStep?: (step: 'check_document' | 'look_up_tables' | 'save') => Promise<void>;
}

export interface WorkbookImportResult {
  /** No error: the import can be applied. */
  valid: boolean;
  /** False: the file says what the model already holds. */
  changed: boolean;
  errors: LocatedProblem[];
  warnings: LocatedProblem[];
  sources: SourceCheck;
  /** Before (dry run) or after (applied). */
  modelVersion: number;
}

/** What a background job adds to an import of a document (OSL.14). Without it, `importDocument` behaves the same. */
export interface DocumentImportHooks extends LookUpHooks {
  /** Most values of the document; else that of a request. */
  maxValues?: number;
  /** `format` of the audit entry; else that of the request. */
  format?: ImportFormat;
  /** Called before each part of the work; `save` only when something is written. */
  onStep?: (step: 'look_up_tables' | 'save') => Promise<void>;
  /** The document the import would store or stored; not called when there is none. */
  onDocument?: (document: Record<string, unknown>) => void;
}

/** The code of a warning for a problem the stored model already has. */
export const ALREADY_IN_MODEL = 'ALREADY_IN_MODEL';

/** One problem, whatever its place in the lists of the document. */
const problemIdentity = (p: LocatedProblem): string =>
  [p.source, p.code ?? '', p.element?.kind ?? '', p.element?.key ?? '', p.pointer.replace(/\d+/g, '#'), p.message.replace(/\[\d+\]/g, '')].join('|');

/**
 * The source of each dataset a workbook adds, as an import of a document says
 * it. The stored datasets are left as they are. Answers a problem per new
 * dataset that is in no source of the model.
 */
function placeAddedDatasets(
  document: Record<string, any>,
  added: WorkbookImport['added'],
  sources: ReturnType<typeof toModelSources>,
  stored: unknown,
): LocatedProblem[] {
  const names = new Set(added.filter((a) => a.kind === 'dataset').map((a) => a.key));
  if (names.size === 0) return [];
  const datasets: Record<string, any>[] = definitionOf(document)?.datasets ?? [];
  const fresh = datasets.filter((d) => names.has(d.name));
  const mapped = mapImportSources({ semantic_model: [{ datasets: fresh }] }, { sources, stored });
  for (const dataset of definitionOf(mapped.document)?.datasets ?? []) {
    datasets[datasets.findIndex((d) => d.name === dataset.name)] = dataset;
  }
  return mapped.unmapped.map(({ dataset }) => ({
    source: 'knecta' as const,
    severity: 'error' as const,
    code: 'UNKNOWN_SOURCE_KEY',
    pointer: `/semantic_model/0/datasets/${datasets.findIndex((d) => d.name === dataset)}/source`,
    message: `Dataset "${dataset}": no source of the model holds its table. Write a Source key.`,
    element: { kind: 'dataset' as const, key: dataset },
  }));
}

/** The problem of a workbook that changes more than texts of a connection the person may not use. */
const needsConnection = ({ kind, key }: StructureChange): LocatedProblem => ({
  source: 'knecta',
  severity: 'error',
  code: CONNECTION_ACCESS_REQUIRED,
  pointer: '',
  message: 'This change needs access to the connection of the model. Without it you can change texts only.',
  element: kind === 'model' ? null : { kind, key },
});

/** Elements an import brings: new to review. Returns how many rows changed. */
async function resetToImported(tx: Prisma.TransactionClient, semanticModelId: string, kind: ElementKind, keys: string[]): Promise<number> {
  let count = 0;
  for (const part of chunked(keys)) {
    const r = await tx.semanticModelElement.updateMany({
      where: { semanticModelId, kind, key: { in: part } },
      data: {
        origin: 'imported',
        reviewStatus: 'needs_review',
        checkStatus: 'not_checked',
        reasonCode: null,
        evidence: {},
        provenance: Prisma.DbNull,
        editedByUser: false,
        decidedAt: null,
        decidedByUserId: null,
        runId: null,
        inModel: true,
        proposal: Prisma.DbNull,
      },
    });
    count += r.count;
  }
  return count;
}

/**
 * SMQ.15 (#323): import an Ossie document into a semantic model (replace or
 * merge, with a dry run) and validate a model against Ossie and Knecta's own
 * checks. A 0.3.0.dev0 document (#768) is read as 0.1.1 first, the only shape
 * that is stored; everything said about it points into the text as given. Logs and audit meta hold ids, counts and codes only: never a
 * document, a description, an expression or a source.
 */
@Injectable()
export class SemanticModelInterchangeService {
  private readonly logger = new Logger(SemanticModelInterchangeService.name);
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly discovery?: DiscoveryService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly systemSettings?: SystemSettingsService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** `semanticModel.queryDatasets`: whether a query dataset may be written, and how long its query may be. */
  async queryDatasetSettings() {
    const settings = await this.systemSettings?.getSettings();
    return resolveSemanticModelSettings(settings?.semanticModel).queryDatasets;
  }

  /**
   * Without `use` on a connection the model reads, a document that changes only
   * texts of it is imported, and any other is 403 `CONNECTION_ACCESS_REQUIRED`,
   * dry runs too, before anything is asked of a connection.
   */
  async importDocument(
    id: string,
    request: ImportRequest,
    expectedVersion: number | undefined,
    person: PersonActor,
    hooks: DocumentImportHooks = {},
  ): Promise<ImportResult> {
    const { id: userId } = person;
    const dryRun = request.dryRun === true;
    if (!dryRun && expectedVersion === undefined) {
      throw new HttpException(
        { code: 'IF_MATCH_REQUIRED', message: 'If-Match with the model version is required to import a document' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const existing = await this.prisma.semanticModel.findUnique({ where: { id }, include: { sources: MODEL_SOURCES_INCLUDE } });
    if (!existing) throw itemNotFound('semantic_model', id);
    assertModelNotDeleting(existing);
    if (expectedVersion !== undefined && expectedVersion !== existing.modelVersion) throw this.stale(existing.modelVersion);

    const read = readRequestDocument(request, hooks.maxValues);
    const { specVersion, lossy } = read;
    if (!read.document) return this.unread(id, request, read, existing.modelVersion);
    // A large document: requests that wait are answered between the parts of the work (#1536)
    await yieldToEventLoop();

    // The imported document on its own: the schema always, the structure in replace mode
    const own = checkDocument(read.document);
    await yieldToEventLoop();
    own.errors = relocate(own.errors, read);
    own.warnings = relocate(own.warnings, read);
    const ownBlocking = own.errors.filter((p) => request.mode === 'replace' || p.source === 'ossie');
    // Which source of the model each dataset goes to; the keys of the document are replaced by the model's
    const modelSources = toModelSources(existing.sources);
    const mapped =
      modelSources.length > 0 && ownBlocking.length === 0
        ? mapImportSources(own.checked.document as Record<string, any>, { sources: modelSources, sourceMap: request.sourceMap, stored: existing.model })
        : null;
    if (mapped) own.checked.document = mapped.document;
    if (read.schema && ownBlocking.length === 0) {
      own.checked.document = keepStoredWording(own.checked.document, existing.model, modelSources) as Record<string, unknown>;
    }
    // A dataset whose source is a query: the rules of a dataset query and a primary key, in code. Nothing runs (#673)
    if (mapped) {
      const limits = await this.queryDatasetSettings();
      ownBlocking.push(
        ...relocate(
          checkImportQueries(own.checked.document, {
            sources: modelSources,
            enabled: limits.enabled,
            maxQueryLength: limits.maxQueryLength,
            stored: existing.model,
          }).problems,
          read,
        ),
      );
    }
    let final: DocumentCheck | null = null;
    let problems: LocatedProblem[];
    if (request.mode === 'merge') {
      ownBlocking.forEach((p) => (p.document = 'imported'));
      if (ownBlocking.length === 0) {
        const base = existing.model ? checkOssieDocument(existing.model).document : null;
        await yieldToEventLoop();
        final = checkDocument(mergeDocuments(base, withoutDefaultAiContext(own.checked.document, read.document)));
        final.errors.forEach((p) => (p.document = 'result'));
        final.warnings.forEach((p) => (p.document = 'result'));
      }
      problems = [...ownBlocking, ...(final?.errors ?? [])];
    } else {
      final = own;
      problems = ownBlocking;
    }
    const truncated = problems.length > MAX_SCHEMA_PROBLEMS;
    problems = problems.slice(0, MAX_SCHEMA_PROBLEMS);

    if (problems.length > 0 && !dryRun) {
      this.logger.warn(`Semantic model ${id} import refused (${request.mode}): ${problems.length} problem(s)`);
      throw importInvalid(specVersion, problems, truncated);
    }

    if (problems.length === 0 && mapped && mapped.unmapped.length > 0) {
      this.logger.warn(`Semantic model ${id} import refused (${request.mode}): ${mapped.unmapped.length} dataset(s) in no source of the model`);
      throw new UnprocessableEntityException({
        code: 'IMPORT_SOURCE_UNMAPPED',
        message: `${mapped.unmapped.length} dataset(s) of the document are in no source of the model; map their database or source key with sourceMap`,
        details: { unmapped: mapped.unmapped },
      });
    }

    await yieldToEventLoop();
    let next = final && problems.length === 0 ? final.checked.document : null;
    const missing = next ? await this.connections.missingOf(person, modelSources) : new Set<string>();
    if (next) assertStructureUnchanged({ document: existing.model, rejected: [] }, { document: next, rejected: [] }, modelSources, missing);
    await hooks.onStep?.('look_up_tables');
    let sources = next ? await this.checkSources(existing, next, missing, hooks) : skippedSources();
    await yieldToEventLoop();
    // In a merge the sources are those of the result
    if (request.mode === 'replace') sources = sourcesAt(sources, read);
    // A table a query reads that the catalog does not list: the query cannot run, so the import is refused
    const gone = missingQueryTables(sources);
    if (gone.length > 0) {
      problems = gone.slice(0, MAX_SCHEMA_PROBLEMS).map((p) => (request.mode === 'merge' ? { ...p, document: 'result' as const } : p));
      if (!dryRun) {
        this.logger.warn(`Semantic model ${id} import refused (${request.mode}): ${problems.length} table(s) of a query not found`);
        throw importQueriesInvalid(specVersion, problems, gone.length > MAX_SCHEMA_PROBLEMS);
      }
      next = null;
    }
    const delta = next ? diffDocuments(existing.model, next) : null;
    if (next) hooks.onDocument?.(next as Record<string, unknown>);
    await yieldToEventLoop();
    const warnings = [
      ...(final?.warnings ?? own.warnings),
      ...sourceWarnings(sources).map((w) => (request.mode === 'merge' ? { ...w, document: 'result' as const } : w)),
    ];

    const result: ImportResult = {
      dryRun,
      mode: request.mode,
      valid: problems.length === 0,
      problems,
      warnings,
      fixedIssues: (final ?? own).fixedIssues,
      diff: delta?.diff ?? null,
      counts: delta?.counts ?? null,
      modelChanged: delta?.modelChanged ?? false,
      documentChanged: delta?.documentChanged ?? false,
      sources,
      ...(dryRun && mapped && problems.length === 0 ? { sourceMapping: mapped.mapping } : {}),
      normalization: (final ?? own).checked.normalization,
      specVersion,
      lossy,
      // Before the write, and by the same read on a dry run: both answers are the same
      impact: next && delta?.documentChanged
        ? await this.impactOfImport(person, { semanticModelId: id, sources: sourcesToRead(existing), before: existing.model, after: next })
        : NO_IMPACT,
      modelVersion: existing.modelVersion,
    };
    if (dryRun || !next || !delta) return result;

    if (delta.documentChanged) {
      // The last moment a job can be stopped
      await hooks.onStep?.('save');
      hooks.signal?.throwIfAborted();
      const meta = { id, existing, next, checked: final!.checked, person, fileName: request.fileName };
      const { modelVersion, elements } = await this.writeImport(meta);
      result.modelVersion = modelVersion;
      result.elements = {
        created: elements.created,
        removed: elements.removed,
        renamed: elements.renamed,
        reinstated: elements.reinstated,
        reset: elements.reset,
      };
    }

    await auditDocument(this.prisma, this.logger, { actorUserId: userId, action: 'semantic_model.imported', id }, {
      semanticModelId: id,
      mode: request.mode,
      format: hooks.format ?? (typeof request.document === 'string' ? (request.format ?? 'yaml') : 'object'),
      specVersion,
      lossyMappings: lossy.length,
      documentChanged: delta.documentChanged,
      added: delta.counts.total.added,
      changed: delta.counts.total.changed,
      removed: delta.counts.total.removed,
      perKind: Object.fromEntries(ELEMENT_KINDS.map((k) => [k, delta.counts[k]])),
      warnings: warnings.length,
      sourcesMissing: sources.missing.length,
      sourceCheck: sources.status,
      modelVersion: result.modelVersion,
    });
    this.logger.log(
      `Semantic model ${id} imported (${request.mode}) by user ${userId}: +${delta.counts.total.added} ~${delta.counts.total.changed} -${delta.counts.total.removed}, ` +
        `${sources.missing.length} source(s) missing, source check ${sources.status}`,
    );
    return result;
  }

  /**
   * The one write of an import: the document, its version and the element
   * rows, in one transaction recorded as `imported`.
   */
  private async writeImport(w: {
    id: string;
    existing: { modelVersion: number; model: unknown };
    next: unknown;
    checked: CheckedOssieDocument;
    person: PersonActor;
    fileName?: string;
    /** Of a workbook, whose rows are synced as the edits of a person. */
    workbook?: { previous: unknown; input: WorkbookImport };
  }) {
    const { id, existing, next, checked, person, fileName, workbook } = w;
    const newVersion = existing.modelVersion + 1;
    const stats = computeModelStats(next as any);
    const meta = { action: 'imported', actorUserId: person.id, fileName, guard: this.connections.guard(person) } as const;
    const elements = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, id, meta, async () => {
      const bumped = await tx.semanticModel.updateMany({
        where: { id, modelVersion: existing.modelVersion },
        data: {
          model: next as Prisma.InputJsonValue,
          modelVersion: newVersion,
          ...ossieSpecColumns(checked),
          tableCount: stats.tableCount,
          fieldCount: stats.fieldCount,
          relationshipCount: stats.relationshipCount,
          metricCount: stats.metricCount,
        },
      });
      if (bumped.count === 0) throw this.stale();
      if (workbook) await this.syncWorkbookRows(tx, id, existing.model, workbook.previous, next, workbook.input);
      return workbook ? { created: 0, removed: 0, renamed: 0, reinstated: 0, reset: 0 } : this.syncImportRows(tx, id, existing.model, next);
    }));
    announceModelChange(this.events, id, person.id);
    return { modelVersion: newVersion, elements };
  }

  /** The element rows of a document import: added and changed elements are new to review. */
  private async syncImportRows(
    tx: Prisma.TransactionClient,
    id: string,
    stored: unknown,
    next: unknown,
  ) {
    const delta = diffDocuments(stored, next as Record<string, unknown>);
    const sync = await syncElements(tx, id, stored, next, { origin: 'imported' });
    // Origin imported, needs review, not checked
    let reset = 0;
    for (const kind of ELEMENT_KINDS) {
      reset += await resetToImported(tx, id, kind, [...delta.diff[kind].added, ...delta.diff[kind].changed]);
    }
    return { ...sync.counts, reset };
  }

  /**
   * XL.5 (#1262): apply a document a workbook was laid over
   * (`excel/model-overlay.ts`). It is complete, so it replaces the stored one,
   * with the checks of an import. One difference, on purpose: a workbook is a
   * person editing, so rows are synced with the renames and `markEdits`, and
   * changed elements are not reset to "needs review"; only new ones are.
   *
   * Only what the file brought is refused: a problem the stored model already
   * has is a warning. A file that changes nothing is valid and writes nothing.
   * A dry run answers problems; an applied import answers 422 for them. A change
   * that needs a connection the person may not use is such a problem.
   */
  async importWorkbookDocument(id: string, input: WorkbookImport, expectedVersion: number, person: PersonActor): Promise<WorkbookImportResult> {
    const { id: userId } = person;
    const existing = await this.prisma.semanticModel.findUnique({ where: { id }, include: { sources: MODEL_SOURCES_INCLUDE } });
    if (!existing) throw itemNotFound('semantic_model', id);
    assertModelNotDeleting(existing);
    if (expectedVersion !== existing.modelVersion) throw this.stale(existing.modelVersion);
    await input.onStep?.('check_document');

    const changed = stableJson(input.document) !== stableJson(existing.model ?? null);
    const modelSources = toModelSources(existing.sources);
    const given = prepareOssieDocument(input.document).document as Record<string, any>;
    if (tooManyValues(given)) {
      throw new UnprocessableEntityException({ code: 'IMPORT_TOO_LARGE', message: 'The document has too many values' });
    }
    const previous = prepareOssieDocument(input.previous).document as Record<string, any>;
    const errors: LocatedProblem[] = [];
    const warnings: LocatedProblem[] = [];
    let next: Record<string, any> = given;
    let checked: CheckedOssieDocument | null = null;
    if (changed) {
      const unmapped = modelSources.length > 0 ? placeAddedDatasets(given, input.added, modelSources, existing.model) : [];
      errors.push(...unmapped);
      const limits = await this.queryDatasetSettings();
      const problemsOf = (document: Record<string, any>) => {
        const check = checkDocument(document);
        const queries = checkImportQueries(document, {
          sources: modelSources,
          enabled: limits.enabled,
          maxQueryLength: limits.maxQueryLength,
          stored: previous,
        });
        return { check, problems: [...check.errors, ...queries.problems] };
      };
      const own = problemsOf(given);
      const known = new Set(problemsOf(previous).problems.map(problemIdentity));
      for (const p of own.problems) {
        if (known.has(problemIdentity(p))) warnings.push({ ...p, severity: 'warning', code: ALREADY_IN_MODEL });
        else errors.push(p);
      }
      next = withGivenAiContext(own.check.checked.document as Record<string, any>, given);
      checked = checkOssieDocument(next);
    }

    const missing = await this.connections.missingOf(person, modelSources);
    const refused = refusedChanges({ document: existing.model, rejected: [] }, { document: next, rejected: [] }, modelSources, missing);
    errors.push(...refused.map(({ change }) => needsConnection(change)));

    await input.onStep?.('look_up_tables');
    // A file with a change the person may not make is not looked up at all
    const sources = refused.length > 0 ? skippedSources() : await this.checkSources(existing, next, missing);
    const gone = changed ? missingQueryTables(sources) : [];
    errors.push(...gone);
    warnings.push(...sourceWarnings(sources).filter((w) => !gone.some((g) => g.pointer === w.pointer)));

    const result: WorkbookImportResult = { valid: errors.length === 0, changed, errors, warnings, sources, modelVersion: existing.modelVersion };
    if (input.dryRun) return result;
    if (errors.length > 0) {
      this.logger.warn(`Semantic model ${id} workbook import refused: ${errors.length} problem(s)`);
      throw importInvalid('0.1.1', errors.slice(0, MAX_SCHEMA_PROBLEMS), errors.length > MAX_SCHEMA_PROBLEMS);
    }

    await input.onStep?.('save');
    const delta = diffDocuments(existing.model, next);
    if (changed) {
      const meta = { id, existing, next, checked: checked!, person, fileName: input.fileName };
      result.modelVersion = (await this.writeImport({ ...meta, workbook: { previous, input } })).modelVersion;
    }

    await auditDocument(this.prisma, this.logger, { actorUserId: userId, action: 'semantic_model.imported', id }, {
      semanticModelId: id,
      mode: input.mode,
      format: 'xlsx',
      specVersion: '0.1.1',
      documentChanged: changed,
      added: delta.counts.total.added,
      changed: delta.counts.total.changed,
      removed: delta.counts.total.removed,
      renamed: input.renames.length,
      perKind: Object.fromEntries(ELEMENT_KINDS.map((k) => [k, delta.counts[k]])),
      warnings: warnings.length,
      sourcesMissing: sources.missing.length,
      sourceCheck: sources.status,
      modelVersion: result.modelVersion,
    });
    this.logger.log(
      `Semantic model ${id} imported from a workbook (${input.mode}) by user ${userId}: +${delta.counts.total.added} ~${delta.counts.total.changed} -${delta.counts.total.removed}, ` +
        `${input.renames.length} renamed, source check ${sources.status}`,
    );
    return result;
  }

  /** The element rows of a workbook import: ids, reviews and history stay with their elements. */
  private async syncWorkbookRows(
    tx: Prisma.TransactionClient,
    id: string,
    stored: unknown,
    previous: unknown,
    next: unknown,
    input: WorkbookImport,
  ): Promise<void> {
    // First, so that a rename can take the key of a removed element
    for (const kind of ELEMENT_KINDS) {
      const keys = input.removed.filter((r) => r.kind === kind).map((r) => r.key);
      for (const part of chunked(keys)) {
        await tx.semanticModelElement.deleteMany({ where: { semanticModelId: id, kind, key: { in: part }, inModel: true } });
      }
    }
    // Rejected elements and waiting versions name datasets and fields too
    for (const rename of input.proposalRenames) {
      if (rename.dataset.from !== rename.dataset.to) await moveRejectedChildren(tx, id, rename.dataset);
      await renameInProposals(tx, id, rename);
    }
    // The renames alone, so that what follows a rename is not taken for an edit
    let before = stored;
    if (input.renames.length > 0) {
      const renames = input.renames.map((r) => ({ elementId: r.elementId, newKey: r.to }));
      await syncElements(tx, id, stored, previous, { origin: 'imported', renames });
      for (const ids of chunked(input.renames.map((r) => r.elementId))) {
        await tx.semanticModelElement.updateMany({ where: { semanticModelId: id, id: { in: ids } }, data: { editedByUser: true } });
      }
      before = previous;
    }
    await syncElements(tx, id, before, next, { origin: 'imported', markEdits: true });
    for (const kind of ELEMENT_KINDS) {
      await resetToImported(tx, id, kind, input.added.filter((a) => a.kind === kind).map((a) => a.key));
    }
    for (const { kind, key, evidence } of input.stale) {
      await tx.semanticModelElement.updateMany({
        where: { semanticModelId: id, kind, key, inModel: true },
        data: { checkStatus: 'not_checked', reasonCode: null, evidence: { [evidence]: true } },
      });
    }
  }

  /** A 0.3 document that fails its schema, or says what 0.1.1 cannot: 422, or the answer of a dry run. */
  private unread(id: string, request: ImportRequest, { specVersion, schema, problems: all, lossy }: ReadDocument, modelVersion: number): ImportResult {
    const problems = all.slice(0, MAX_SCHEMA_PROBLEMS).map((p) => (request.mode === 'merge' ? { ...p, document: 'imported' as const } : p));
    if (request.dryRun !== true) {
      this.logger.warn(`Semantic model ${id} import refused (${request.mode}): ${problems.length} problem(s)`);
      throw importInvalid(specVersion, problems, schema?.truncated === true || all.length > problems.length);
    }
    return {
      dryRun: true,
      mode: request.mode,
      valid: false,
      problems,
      warnings: [],
      fixedIssues: [],
      diff: null,
      counts: null,
      modelChanged: false,
      documentChanged: false,
      sources: skippedSources(),
      normalization: { versionAdded: false, knectaValuesMoved: { elements: 0, values: 0 } },
      specVersion,
      lossy,
      impact: NO_IMPACT,
      modelVersion,
    };
  }

  /** What an import takes from the ontologies of the model, as the person may see it (OSL.9, #1512). */
  impactOfImport(person: PersonActor, target: ImportImpactTarget): Promise<ImportImpact> {
    return readImportImpact(this.prisma, this.connections.access, person, target);
  }

  /**
   * Validate against Ossie and Knecta's checks. Without a document, the stored
   * model is checked and its spec columns are updated (the model version is
   * unchanged). With a document (YAML or JSON text, or an object), that
   * document is checked and nothing is stored. A 0.3 document is checked
   * against the 0.3 schema, then by Knecta in the 0.1.1 shape it is read as.
   */
  async validate(
    id: string,
    body: { document?: string | Record<string, unknown>; format?: ImportFormat },
    person: PersonActor,
  ): Promise<ValidateResult> {
    const existing = await this.prisma.semanticModel.findUnique({ where: { id }, include: { sources: MODEL_SOURCES_INCLUDE } });
    if (!existing) throw itemNotFound('semantic_model', id);
    const stored = body.document === undefined;
    if (stored) assertModelNotDeleting(existing);
    let read: ReadDocument;
    if (stored) {
      if (!existing.model || typeof existing.model !== 'object' || Array.isArray(existing.model)) {
        throw new UnprocessableEntityException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document to validate' });
      }
      read = readAsStored(existing.model as Record<string, any>);
    } else {
      read = readRequestDocument(body);
    }
    const check = read.document && checkDocument(read.document);
    const missing = await this.connections.missingOf(person, toModelSources(existing.sources));
    const sources = check?.structuralValid
      ? sourcesAt(await this.checkSources(existing, check.checked.document, missing), read)
      : skippedSources();
    const at = new Date();
    if (stored) {
      await commitWithinBudget(() => this.prisma.$transaction(async (tx) => {
        await lockModelUnlessDeleting(tx, id);
        await tx.semanticModel.update({ where: { id }, data: ossieSpecColumns(check!.checked, at) });
      }));
    }
    const found = [...read.problems, ...relocate(check?.errors ?? [], read)];
    const ossie = found.filter((p) => p.source === 'ossie');
    const knecta = found.filter((p) => p.source === 'knecta');
    const schema = read.schema ?? check!.checked.schema;
    this.logger.log(
      `Semantic model ${id} validated (${stored ? 'stored' : 'given'} document): ${ossie.length} schema problem(s), ` +
        `${knecta.length} structural error(s), ${sources.missing.length} source(s) missing, source check ${sources.status}`,
    );
    return {
      stored,
      modelVersion: existing.modelVersion,
      validatedAt: at.toISOString(),
      ossie: { specVersion: schema.specVersion, valid: schema.valid, problems: ossie, truncated: schema.truncated },
      lossy: read.lossy,
      knecta: {
        valid: check?.structuralValid === true,
        problems: knecta,
        warnings: [...relocate(check?.warnings ?? [], read), ...sourceWarnings(sources)],
        fixedIssues: check?.fixedIssues ?? [],
        sources,
      },
    };
  }

  /**
   * Look up every dataset source on its own connection: one table listing per
   * database and schema (catalog metadata only, read-only), at most
   * MAX_SOURCE_CHECK_SCHEMAS for each source of the model, sources in
   * parallel. A lookup that cannot run leaves its datasets unchecked and the
   * check `inconclusive`, never passed. Nothing is asked of the `missing`
   * sources, whose connection the person may not use.
   */
  async checkSources(
    model: { sources: ModelSourceRow[] },
    doc: unknown,
    missing: ReadonlySet<string> = new Set(),
    hooks: LookUpHooks = {},
  ): Promise<SourceCheck> {
    const all = datasetSources(doc);
    const out: SourceCheck = { status: 'checked', checked: 0, missing: [], unchecked: [] };
    if (all.length === 0) return { ...out, status: 'skipped', reason: 'no_datasets' };
    if (!this.discovery) return { ...out, status: 'skipped', reason: 'discovery_unavailable' };
    const sources = sourcesToRead(model);
    const datasets = new Map<unknown, unknown>((definitionOf(doc)?.datasets ?? []).map((d: { name?: unknown }) => [d?.name, d]));

    const groups = new Map<ModelSource, Map<string, SchemaGroup>>(sources.map((s) => [s, new Map()]));
    for (const entry of all) {
      const dataset = datasets.get(entry.dataset) ?? entry;
      if (isQueryDataset(dataset, sources)) {
        // The tables its query reads are looked up, by listing only: the query is never run
        const reads = this.queryReads(dataset, sources);
        const at = { dataset: entry.dataset, pointer: entry.pointer, sourceKind: 'query' as const };
        if (!reads) {
          out.unchecked.push({ ...at, source: '', reason: 'query_not_read' });
          continue;
        }
        for (const { source: readOn, read } of reads) {
          const database = read.database ?? readOn.databaseName ?? '';
          const bySchema = groups.get(readOn)!;
          const k = `${database.toLowerCase()}\u0000${read.schema.toLowerCase()}`;
          if (!bySchema.has(k)) bySchema.set(k, { database, schema: read.schema, items: [] });
          bySchema.get(k)!.items.push({ entry: { ...at, source: tableKey(read) }, table: read.table });
        }
        continue;
      }
      const source = sourceOfDataset(dataset, sources);
      const parsed = datasetTable(dataset, sources);
      if (!parsed || !source) {
        out.unchecked.push({ ...entry, reason: parsed ? 'source_unknown' : 'unparsed_source' });
        continue;
      }
      const database = parsed.database ?? '';
      const bySchema = groups.get(source)!;
      const k = `${database.toLowerCase()}\u0000${parsed.schema.toLowerCase()}`;
      if (!bySchema.has(k)) bySchema.set(k, { database, schema: parsed.schema, items: [] });
      bySchema.get(k)!.items.push({ entry, table: parsed.table });
    }
    const total = [...groups.values()].reduce((sum, bySchema) => sum + [...bySchema.values()].reduce((n, g) => n + g.items.length, 0), 0);
    let done = 0;
    hooks.onTables?.(done, total);
    const listed = (count: number) => hooks.onTables?.((done += count), total);
    const checks = await Promise.all(
      [...groups].map(([source, bySchema]) => this.checkSource(source, [...bySchema.values()], missing.has(source.key), hooks, listed)),
    );
    for (const check of checks) {
      out.checked += check.checked;
      out.missing.push(...check.missing);
      out.unchecked.push(...check.unchecked);
    }
    if (out.unchecked.length > 0) out.status = 'inconclusive';
    return out;
  }

  /**
   * The tables the query of a query dataset reads, by the rules alone; null
   * when the query does not pass them or no one source reads it.
   */
  private queryReads(dataset: unknown, sources: readonly ModelSource[]): { source: ModelSource; read: DatasetQueryRead }[] | null {
    const sql = (dataset as { source?: unknown } | null)?.source;
    if (typeof sql !== 'string') return null;
    const parsed = parseDatasetSource(dataset, sources);
    if (parsed.kind === 'query' && parsed.sourceKeys.length > 1) {
      // #676: each table of a query over several sources is looked up on its own source
      const named = parsed.sourceKeys.map((key) => sources.find((s) => s.key === key));
      if (named.some((s) => !s || !datasetQueryDialect(s.dbType))) return null;
      const analysis = analyzeDatasetQuery(sql, 'duckdb', { maxQueryLength: Number.MAX_SAFE_INTEGER, sources, sourceKeys: parsed.sourceKeys, crossSource: true });
      if (!analysis.ok) return null;
      return analysis.reads.map((read) => ({ source: sources.find((s) => s.key === read.sourceKey)!, read }));
    }
    const source = sourceOfDataset(dataset, sources);
    const dialect = datasetQueryDialect(source?.dbType);
    if (!source || !dialect) return null;
    const analysis = analyzeDatasetQuery(sql, dialect, { maxQueryLength: Number.MAX_SAFE_INTEGER, sources, sourceKeys: [source.key] });
    return analysis.ok ? analysis.reads.map((read) => ({ source, read })) : null;
  }

  /** The tables of one source, one schema after the other. */
  private async checkSource(
    { connectionId }: ModelSource,
    groups: readonly SchemaGroup[],
    refused: boolean,
    hooks: LookUpHooks,
    listed: (count: number) => void,
  ): Promise<Pick<SourceCheck, 'checked' | 'missing' | 'unchecked'>> {
    const out: Pick<SourceCheck, 'checked' | 'missing' | 'unchecked'> = { checked: 0, missing: [], unchecked: [] };
    for (const [i, group] of groups.entries()) {
      if (refused) {
        for (const item of group.items) out.unchecked.push({ ...item.entry, reason: 'connection_access_required' });
        listed(group.items.length);
        continue;
      }
      if (i >= MAX_SOURCE_CHECK_SCHEMAS) {
        for (const item of group.items) out.unchecked.push({ ...item.entry, reason: 'limit' });
        listed(group.items.length);
        continue;
      }
      try {
        hooks.signal?.throwIfAborted();
        const listing = answerWithin(this.discovery!.listTables(connectionId, group.database, group.schema), connectionId, hooks.listingLimitMs);
        const res = await orAborted(listing, hooks.signal);
        const names = new Set((res.data ?? []).map((t) => t.name.toLowerCase()));
        for (const item of group.items) {
          out.checked += 1;
          if (!names.has(item.table.toLowerCase())) out.missing.push(item.entry);
        }
      } catch (err) {
        // Stopped, or a connection that does not answer: the job ends, nothing is left unchecked
        hooks.signal?.throwIfAborted();
        if (err instanceof SourceUnanswered) throw err;
        this.logger.warn(`Source check: listing a schema of connection ${connectionId} failed (${(err as Error)?.name ?? 'error'})`);
        for (const item of group.items) out.unchecked.push({ ...item.entry, reason: 'listing_failed' });
      }
      listed(group.items.length);
    }
    return out;
  }

  private stale(modelVersion?: number) {
    return new ConflictException({
      code: 'MODEL_VERSION_STALE',
      message: 'The semantic model changed since you loaded it; reload and try again',
      ...(modelVersion !== undefined ? { details: { modelVersion } } : {}),
    });
  }
}
