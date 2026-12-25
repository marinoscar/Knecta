import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { announceModelChange } from '../semantic-model-events';
import { computeModelStats } from '../utils/compute-model-stats';
import { ossieSpecColumns, checkOssieDocument, type OssieNormalization } from '../agent/osi/ossie-document';
import { MAX_SCHEMA_PROBLEMS } from '../agent/osi/ossie-schema-validator';
import { syncElements } from '../elements/element-sync';
import { chunked, runBulkTransaction } from '../elements/element-batch';
import { ELEMENT_KINDS, definitionOf } from '../elements/element-document';
import {
  DocumentCheck,
  DocumentDiff,
  ImportDocumentError,
  ImportFormat,
  ImportMode,
  LocatedProblem,
  checkDocument,
  datasetSources,
  diffDocuments,
  mapImportSources,
  mergeDocuments,
  parseImportDocument,
  withoutDefaultAiContext,
} from './import-document';
import { LossyMapping, ReadDocument, keepStoredWording, readAsStored, readImportDocument, relocate } from './import-ossie-03';
import { datasetTable, isQueryDataset, parseDatasetSource, sourceOfDataset, tableKey } from '../sources/dataset-source';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { analyzeDatasetQuery, type DatasetQueryRead } from '../sources/dataset-query';
import { datasetQueryDialect } from '../sources/dataset-relation';
import { checkImportQueries, IMPORT_QUERY_CODES } from './import-queries';
import { MODEL_SOURCES_INCLUDE, ModelSource, ModelSourceRow, sourcesToRead, toModelSources } from '../sources/source-rows';
import { commitWithinBudget } from '../../common/request-budget';
import { assertModelNotDeleting, lockModelUnlessDeleting } from '../deletion/model-deletion-guard';

/** Most distinct database and schema pairs listed by one source check. */
export const MAX_SOURCE_CHECK_SCHEMAS = 20;

export interface ImportRequest {
  document: string | Record<string, unknown>;
  format?: ImportFormat;
  mode: ImportMode;
  dryRun?: boolean;
  /** A database or source key of the document to a source key of the model. */
  sourceMap?: Record<string, string>;
}

/** Whether every dataset `source` names a table or view on the model's connection. */
export interface SourceCheck {
  /** `checked`: every source was looked up; `inconclusive`: some could not be; `skipped`: no lookup ran. */
  status: 'checked' | 'inconclusive' | 'skipped';
  checked: number;
  /** For a query dataset (`sourceKind: 'query'`) `source` is a table its query reads, never the query. */
  missing: { dataset: string; source: string; pointer: string; sourceKind?: 'query' }[];
  unchecked: {
    dataset: string;
    source: string;
    pointer: string;
    reason: 'unparsed_source' | 'source_unknown' | 'listing_failed' | 'limit' | 'query_not_read';
    sourceKind?: 'query';
  }[];
  reason?: 'discovery_unavailable' | 'no_datasets';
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

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly discovery?: DiscoveryService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly systemSettings?: SystemSettingsService,
  ) {}

  /** `semanticModel.queryDatasets`: whether a query dataset may be written, and how long its query may be. */
  private async queryDatasetSettings() {
    const settings = await this.systemSettings?.getSettings();
    return resolveSemanticModelSettings(settings?.semanticModel).queryDatasets;
  }

  async importDocument(id: string, request: ImportRequest, expectedVersion: number | undefined, userId: string): Promise<ImportResult> {
    const dryRun = request.dryRun === true;
    if (!dryRun && expectedVersion === undefined) {
      throw new HttpException(
        { code: 'IF_MATCH_REQUIRED', message: 'If-Match with the model version is required to import a document' },
        HttpStatus.PRECONDITION_REQUIRED,
      );
    }
    const existing = await this.prisma.semanticModel.findUnique({ where: { id }, include: { sources: MODEL_SOURCES_INCLUDE } });
    if (!existing) throw new NotFoundException(`Semantic model with ID ${id} not found`);
    assertModelNotDeleting(existing);
    if (expectedVersion !== undefined && expectedVersion !== existing.modelVersion) throw this.stale(existing.modelVersion);

    const read = this.read(request);
    const { specVersion, lossy } = read;
    if (!read.document) return this.unread(id, request, read, existing.modelVersion);

    // The imported document on its own: the schema always, the structure in replace mode
    const own = checkDocument(read.document);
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
      throw new UnprocessableEntityException({
        code: 'IMPORT_INVALID',
        message: `The document is not a valid Ossie ${specVersion} semantic model: ${problems.length} problem(s)`,
        details: { specVersion, problems, truncated },
      });
    }

    if (problems.length === 0 && mapped && mapped.unmapped.length > 0) {
      this.logger.warn(`Semantic model ${id} import refused (${request.mode}): ${mapped.unmapped.length} dataset(s) in no source of the model`);
      throw new UnprocessableEntityException({
        code: 'IMPORT_SOURCE_UNMAPPED',
        message: `${mapped.unmapped.length} dataset(s) of the document are in no source of the model; map their database or source key with sourceMap`,
        details: { unmapped: mapped.unmapped },
      });
    }

    let next = final && problems.length === 0 ? final.checked.document : null;
    let sources = next ? await this.checkSources(existing, next) : this.skippedSources();
    // In a merge the sources are those of the result
    if (request.mode === 'replace') sources = this.sourcesAt(sources, read);
    // A table a query reads that the catalog does not list: the query cannot run, so the import is refused
    const gone = sources.missing.filter((m) => m.sourceKind === 'query');
    if (gone.length > 0) {
      problems = gone.slice(0, MAX_SCHEMA_PROBLEMS).map((m) => ({
        source: 'knecta' as const,
        severity: 'error' as const,
        code: IMPORT_QUERY_CODES.tableNotFound,
        pointer: m.pointer,
        message: `Dataset "${m.dataset}": its query reads ${m.source}, which is not a table or view on the connection`,
        element: { kind: 'dataset' as const, key: m.dataset },
        ...(request.mode === 'merge' ? { document: 'result' as const } : {}),
      }));
      if (!dryRun) {
        this.logger.warn(`Semantic model ${id} import refused (${request.mode}): ${problems.length} table(s) of a query not found`);
        throw new UnprocessableEntityException({
          code: 'IMPORT_INVALID',
          message: `The document has ${problems.length} dataset query problem(s)`,
          details: { specVersion, problems, truncated: gone.length > MAX_SCHEMA_PROBLEMS },
        });
      }
      next = null;
    }
    const delta = next ? diffDocuments(existing.model, next) : null;
    const warnings = [
      ...(final?.warnings ?? own.warnings),
      ...this.sourceWarnings(sources).map((w) => (request.mode === 'merge' ? { ...w, document: 'result' as const } : w)),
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
      modelVersion: existing.modelVersion,
    };
    if (dryRun || !next || !delta) return result;

    if (delta.documentChanged) {
      const stats = computeModelStats(next as any);
      const newVersion = existing.modelVersion + 1;
      const elements = await runBulkTransaction(this.prisma, async (tx) => {
        await lockModelUnlessDeleting(tx, id);
        const bumped = await tx.semanticModel.updateMany({
          where: { id, modelVersion: existing.modelVersion },
          data: {
            model: next as Prisma.InputJsonValue,
            modelVersion: newVersion,
            ...ossieSpecColumns(final!.checked),
            tableCount: stats.tableCount,
            fieldCount: stats.fieldCount,
            relationshipCount: stats.relationshipCount,
            metricCount: stats.metricCount,
          },
        });
        if (bumped.count === 0) throw this.stale();
        // A model with no rows yet first gets rows for what it held before the import
        if (existing.model && (await tx.semanticModelElement.count({ where: { semanticModelId: id } })) === 0) {
          await syncElements(tx, id, null, existing.model, { origin: 'imported' });
        }
        const sync = await syncElements(tx, id, existing.model, next, { origin: 'imported' });
        // Added and changed elements are new to review: origin imported, needs review, not checked
        let reset = 0;
        for (const kind of ELEMENT_KINDS) {
          const keys = [...delta.diff[kind].added, ...delta.diff[kind].changed];
          if (keys.length === 0) continue;
          for (const part of chunked(keys)) {
            const r = await tx.semanticModelElement.updateMany({
              where: { semanticModelId: id, kind, key: { in: part } },
              data: {
                origin: 'imported',
                reviewStatus: 'needs_review',
                checkStatus: 'not_checked',
                reasonCode: null,
                evidence: {},
                editedByUser: false,
                decidedAt: null,
                decidedByUserId: null,
                runId: null,
                inModel: true,
                proposal: Prisma.DbNull,
              },
            });
            reset += r.count;
          }
        }
        return { ...sync.counts, reset };
      });
      announceModelChange(this.events, id, userId);
      result.modelVersion = newVersion;
      result.elements = {
        created: elements.created,
        removed: elements.removed,
        renamed: elements.renamed,
        reinstated: elements.reinstated,
        reset: elements.reset,
      };
    }

    await this.audit(userId, 'semantic_model.imported', id, {
      semanticModelId: id,
      mode: request.mode,
      format: typeof request.document === 'string' ? (request.format ?? 'yaml') : 'object',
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

  /** The document of a request, read in the shape of either version; 422 when it cannot be. */
  private read(body: { document?: string | Record<string, unknown>; format?: ImportFormat }): ReadDocument {
    try {
      return readImportDocument(parseImportDocument(body.document, body.format));
    } catch (err) {
      if (err instanceof ImportDocumentError) {
        throw new UnprocessableEntityException({ code: err.code, message: err.message, details: { problems: err.problems } });
      }
      throw err;
    }
  }

  /** A 0.3 document that fails its schema, or says what 0.1.1 cannot: 422, or the answer of a dry run. */
  private unread(id: string, request: ImportRequest, { specVersion, schema, problems: all, lossy }: ReadDocument, modelVersion: number): ImportResult {
    const problems = all.slice(0, MAX_SCHEMA_PROBLEMS).map((p) => (request.mode === 'merge' ? { ...p, document: 'imported' as const } : p));
    if (request.dryRun !== true) {
      this.logger.warn(`Semantic model ${id} import refused (${request.mode}): ${problems.length} problem(s)`);
      throw new UnprocessableEntityException({
        code: 'IMPORT_INVALID',
        message: `The document is not a valid Ossie ${specVersion} semantic model: ${problems.length} problem(s)`,
        details: { specVersion, problems, truncated: schema?.truncated === true || all.length > problems.length },
      });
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
      sources: this.skippedSources(),
      normalization: { versionAdded: false, knectaValuesMoved: { elements: 0, values: 0 } },
      specVersion,
      lossy,
      modelVersion,
    };
  }

  /** The source check with its pointers in the document as given. */
  private sourcesAt(check: SourceCheck, { pointerOf }: ReadDocument): SourceCheck {
    const at = <T extends { pointer: string }>(entry: T): T => ({ ...entry, pointer: pointerOf(entry.pointer) });
    return { ...check, missing: check.missing.map(at), unchecked: check.unchecked.map(at) };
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
  ): Promise<ValidateResult> {
    const existing = await this.prisma.semanticModel.findUnique({ where: { id }, include: { sources: MODEL_SOURCES_INCLUDE } });
    if (!existing) throw new NotFoundException(`Semantic model with ID ${id} not found`);
    const stored = body.document === undefined;
    if (stored) assertModelNotDeleting(existing);
    let read: ReadDocument;
    if (stored) {
      if (!existing.model || typeof existing.model !== 'object' || Array.isArray(existing.model)) {
        throw new UnprocessableEntityException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document to validate' });
      }
      read = readAsStored(existing.model as Record<string, any>);
    } else {
      read = this.read(body);
    }
    const check = read.document && checkDocument(read.document);
    const sources = check?.structuralValid
      ? this.sourcesAt(await this.checkSources(existing, check.checked.document), read)
      : this.skippedSources();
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
        warnings: [...relocate(check?.warnings ?? [], read), ...this.sourceWarnings(sources)],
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
   * check `inconclusive`, never passed.
   */
  async checkSources(model: { sources: ModelSourceRow[] }, doc: unknown): Promise<SourceCheck> {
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
    const checks = await Promise.all([...groups].map(([source, bySchema]) => this.checkSource(source.connectionId, [...bySchema.values()])));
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
  private async checkSource(connectionId: string, groups: readonly SchemaGroup[]): Promise<Pick<SourceCheck, 'checked' | 'missing' | 'unchecked'>> {
    const out: Pick<SourceCheck, 'checked' | 'missing' | 'unchecked'> = { checked: 0, missing: [], unchecked: [] };
    for (const [i, group] of groups.entries()) {
      if (i >= MAX_SOURCE_CHECK_SCHEMAS) {
        for (const item of group.items) out.unchecked.push({ ...item.entry, reason: 'limit' });
        continue;
      }
      try {
        const res = await this.discovery!.listTables(connectionId, group.database, group.schema);
        const names = new Set((res.data ?? []).map((t) => t.name.toLowerCase()));
        for (const item of group.items) {
          out.checked += 1;
          if (!names.has(item.table.toLowerCase())) out.missing.push(item.entry);
        }
      } catch (err) {
        this.logger.warn(`Source check: listing a schema of connection ${connectionId} failed (${(err as Error)?.name ?? 'error'})`);
        for (const item of group.items) out.unchecked.push({ ...item.entry, reason: 'listing_failed' });
      }
    }
    return out;
  }

  private skippedSources(): SourceCheck {
    return { status: 'skipped', checked: 0, missing: [], unchecked: [] };
  }

  private sourceWarnings(sources: SourceCheck): LocatedProblem[] {
    const out: LocatedProblem[] = sources.missing.map((m) => ({
      source: 'knecta' as const,
      severity: 'warning' as const,
      code: m.sourceKind === 'query' ? IMPORT_QUERY_CODES.tableNotFound : 'SOURCE_NOT_FOUND',
      pointer: m.pointer,
      message:
        m.sourceKind === 'query'
          ? `Dataset "${m.dataset}": its query reads ${m.source}, which is not a table or view on the connection`
          : `Dataset "${m.dataset}": its source is not a table or view on the connection`,
      element: { kind: 'dataset' as const, key: m.dataset },
    }));
    if (sources.status === 'inconclusive') {
      out.push({
        source: 'knecta',
        severity: 'warning',
        code: 'SOURCE_CHECK_INCONCLUSIVE',
        pointer: '',
        message: `${sources.unchecked.length} dataset source(s) could not be checked on the connection`,
        element: null,
      });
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

  /** Audit meta holds ids, codes and counts only: never a document, a description, an expression or a source. */
  private async audit(actorUserId: string, action: string, id: string, meta: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId, action, targetType: 'semantic_model', targetId: id, meta: meta as Prisma.InputJsonValue },
      });
    } catch (error) {
      this.logger.warn(`Audit ${action} for semantic model ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
