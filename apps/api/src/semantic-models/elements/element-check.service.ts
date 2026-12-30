import { ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import type { ColumnInfo } from '../../connections/drivers/driver.interface';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { RateLimiter } from '../../oauth/rate-limiter';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { checkMetric } from '../agent/metrics/metric-checks';
import { isCrossSourceProof, proveBetween } from '../agent/relationships/cross-source/prove-between';
import { ModelConnections } from '../access/model-connections';
import { CatalogTarget, isTableMissing, listedSource, readSchemaTables, readTableColumns } from '../catalog/catalog-listing';
import { QUERY_REASON, resultColumn } from '../dataset-queries/dataset-query-check';
import { DatasetColumnsService } from './dataset-columns.service';
import { DatasetQueryCheckService } from '../dataset-queries/dataset-query-check.service';
import type { CheckElementBody } from '../dto/elements.dto';
import { datasetTable, isQueryDataset, setQuerySources } from '../sources/dataset-source';
import { RunSource, connectionOfDataset, formulaEngineOfDataset } from '../sources/run-sources';
import { ChosenSource, SourceChoice, takeSourceChoiceOfQuery, SourceChoiceService, assertKnownSource, namesConnection, placeDataset, readQueryIn } from '../sources/source-choice';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../sources/source-rows';
import { Candidate, ElementProblem, candidateKey, checkCandidate, normalizeFragment, sameDatasetQuery } from './candidate-fragment';
import { assertDatasetExists } from './element-authoring.service';
import { DocElement, extractElements, splitChildKey } from './element-document';
import { metricProposalFromFragment, otherFormulas, rowAfterMetricCheck } from './metric-recheck';
import { metricSource } from './metric-source';
import { documentDatasets, proposalFromFragment, rowAfterProof } from './relationship-recheck';
import { throwStaleModelVersion } from './semantic-model-elements.service';
import { sourceColumnOf } from './source-columns';
import { statementTimeoutSeconds } from '../../common/request-budget';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

type Obj = Record<string, any>;

/** Checks per user per minute: each may run statements on the warehouse. */
const CHECKS_PER_MINUTE = 30;

export interface CandidateCheck {
  status: 'passed' | 'failed' | 'inconclusive' | 'not_checked';
  reasonCode: string | null;
  /** Names, types, counts and codes: never a value. */
  evidence: Obj;
}

export interface CandidateWarning {
  code: 'plain_aggregate' | 'rows_without_match';
  message: string;
  count?: number;
}

export interface ElementCheckResult {
  valid: boolean;
  problems: ElementProblem[];
  documentProblems: ElementProblem[];
  warnings: CandidateWarning[];
  check: CandidateCheck | null;
}

export interface CheckTarget {
  id: string;
  modelVersion: number;
  sources: readonly RunSource[];
}

type CatalogTable =
  | { status: 'found'; columns: ColumnInfo[]; at: CatalogTarget; table: { schema: string; table: string } }
  | { status: 'missing' | 'inconclusive'; reasonCode: string };

/**
 * SMA.2 (#620): check an element before it is saved. The element is put into a
 * copy of the model; when that is a valid model, the check of its kind runs:
 * the live catalog for a dataset or a field, the relationship proof, or the
 * metric checks with their dry run. The proof and the dry run are the ones
 * generation and "Check again" use, read-only. Nothing is stored but the audit
 * row, which holds ids, the kind and the outcome.
 */
@Injectable()
export class ElementCheckService {
  private readonly logger = new Logger(ElementCheckService.name);
  private readonly limiter = new RateLimiter('semantic-model.element-check', CHECKS_PER_MINUTE, 60_000);
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly systemSettings: SystemSettingsService,
    private readonly sourceChoice: SourceChoiceService,
    @Optional() private readonly queryChecks?: DatasetQueryCheckService,
    @Optional() private columns?: DatasetColumnsService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** The reader of a dataset's columns (#673): the one of the module, else one of its own. */
  private datasetColumns(): DatasetColumnsService {
    return (this.columns ??= new DatasetColumnsService(this.prisma, this.discovery, this.queryChecks));
  }

  async check(semanticModelId: string, body: CheckElementBody, expectedVersion: number | undefined, person: PersonActor): Promise<ElementCheckResult> {
    await this.checkRateLimit(person.id);
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, status: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    if (expectedVersion !== undefined && model.modelVersion !== expectedVersion) throwStaleModelVersion(model.modelVersion);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    const modelSources = sourcesToRead(model);

    const stored = body.elementId ? await this.storedElement(semanticModelId, body, model.model) : null;
    const candidate: Candidate = {
      kind: body.kind,
      fragment: normalizeFragment(body.kind, body.fragment, stored?.element.fragment),
      ...(stored ? { replaceKey: stored.element.key } : body.kind === 'field' ? { dataset: body.dataset! } : {}),
      ...(body.datasetFragment ? { datasetFragment: normalizeFragment('dataset', body.datasetFragment) } : {}),
    };
    let base: unknown = model.model;
    let sources: readonly RunSource[] = modelSources;
    if (stored && candidate.kind === 'dataset') assertKnownSource(candidate.fragment, sources, stored.element.fragment);
    const started = Date.now();
    const isQuery = candidate.kind === 'dataset' && isQueryDataset(candidate.fragment, modelSources);
    // The dataset that is not stored yet: the candidate, or one side of a relationship
    const unstored = candidate.kind === 'dataset' ? candidate.fragment : candidate.datasetFragment;
    // #1325: a query may be checked on a connection the model does not have yet, with the sources it would then have
    const queryScope = namesConnection(body) && isQueryDataset(unstored, modelSources) ? await this.queryScope(unstored!, modelSources, body.datasetSource!, person) : null;
    // #673: the key of a source the model has is the query's `source_keys`
    const queryChoice = queryScope !== null || takeSourceChoiceOfQuery(unstored, body.datasetSource, modelSources);
    // Before the tables of a query are looked up; a connection the request names was asked for with it
    if (isQuery && !queryScope) await this.connections.assertMayReadDatasets(person, modelSources, [candidate.fragment, ...(stored ? [stored.element.fragment] : [])]);
    // #670: the rules of a query come first, and a query they refuse opens no connection. They
    // also say which source the query reads, so they come before the dataset is placed in one
    const refused = isQuery ? await this.queryRules(semanticModelId, candidate, stored?.element.fragment, queryScope) : null;
    // The query of one side of a relationship: one that breaks a rule, or does not tell its database, is not proven
    const notProven = !isQuery && queryScope ? await this.queries().rules(semanticModelId, unstored!, queryScope) : null;
    const unsaved = candidate.kind === 'dataset' ? (stored ? undefined : candidate.fragment) : candidate.datasetFragment;
    // A refused query is answered with its problems and runs nothing: it needs no place
    if (unsaved && !refused) {
      const choice = body.datasetSource && !queryChoice ? await this.sourceChoice.choose(modelSources, body.datasetSource, person) : queryScope;
      const placed = placeDataset(base, unsaved, modelSources, choice);
      ({ document: base, sources } = placed);
      candidate[candidate.kind === 'dataset' ? 'fragment' : 'datasetFragment'] = placed.fragment;
    }
    candidate.sources = sources;
    if (!isQuery) await this.assertMayCheck(person, sources, base, candidate, stored?.element.dataset);
    const target: CheckTarget = { id: model.id, modelVersion: model.modelVersion, sources };
    assertDatasetExists(base, candidate);

    const result = checkCandidate(base, candidate, this.engineOf(base, stored?.element, sources));
    const warnings: CandidateWarning[] = [];
    let check: CandidateCheck | null = refused?.check ?? null;
    if (refused) {
      result.valid = false;
      result.checked = null;
      result.problems = [...refused.problems, ...result.problems];
    }
    if (result.checked && body.run) {
      const document = result.checked.document;
      const key = candidateKey(candidate, base);
      const element = extractElements(document).find((e) => e.kind === body.kind && e.key === key)!;
      const unproven = notProven ? (notProven.code ?? notProven.open) : null;
      check = unproven
        ? { status: 'inconclusive', reasonCode: unproven, evidence: { dataset: unstored!.name } }
        : await this.run(target, document, element, candidate, stored?.origin ?? 'user', warnings, queryScope);
    }
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: person.id,
        action: 'semantic_model.candidate_checked',
        targetType: 'semantic_model',
        targetId: semanticModelId,
        meta: {
          semanticModelId,
          elementId: body.elementId ?? null,
          kind: body.kind,
          valid: result.valid,
          checkStatus: check?.status ?? null,
          reasonCode: check?.reasonCode ?? null,
          ...(isQuery ? { sourceKind: 'query' } : {}),
        } as Prisma.InputJsonValue,
      },
    });
    this.logger.log(
      `Model ${semanticModelId}: ${body.kind} candidate ${result.valid ? (check?.status ?? 'valid, not run') : `invalid (${result.problems.length + result.documentProblems.length} problems)`}` +
        `${check?.reasonCode ? ` ${check.reasonCode}` : ''} (${Date.now() - started} ms)`,
    );
    return { valid: result.valid, problems: result.problems, documentProblems: result.documentProblems, warnings, check };
  }

  /**
   * CH.6 (#1167): the check of one element of a document that is about to be
   * stored, for a restore. Read-only; it stores and audits nothing, and the
   * restore counts its own requests.
   */
  async checkPlanned(
    target: CheckTarget,
    document: Obj,
    element: Pick<DocElement, 'kind' | 'key'>,
    origin: string,
  ): Promise<{ check: CandidateCheck; warnings: CandidateWarning[] }> {
    const planned = extractElements(document).find((e) => e.kind === element.kind && e.key === element.key)!;
    const warnings: CandidateWarning[] = [];
    const check = await this.run(target, document, planned, { kind: planned.kind, fragment: planned.fragment }, origin, warnings);
    return { check, warnings };
  }

  /** 403 unless the person may use every connection the element reads. */
  private async assertMayCheck(person: PersonActor, sources: readonly RunSource[], document: unknown, { kind, fragment, dataset, datasetFragment }: Candidate, storedIn?: string): Promise<void> {
    if (kind === 'dataset') return this.connections.assertMayReadDatasets(person, sources, [fragment]);
    const beside = datasetFragment ? { semantic_model: [{ datasets: [...documentDatasets(document), datasetFragment] }] } : document;
    return this.connections.assertMayReadElement(person, sources, beside, { kind, key: String(fragment.name), dataset: storedIn ?? dataset, fragment });
  }

  /** The engine a replaced dataset or field is on: its formulas are rewritten in that dialect. */
  private engineOf(document: unknown, stored: DocElement | undefined, sources: readonly RunSource[]): string | null {
    return formulaEngineOfDataset(documentDatasets(document).find((d) => d.name === stored?.dataset), sources);
  }

  private async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many checks; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async storedElement(semanticModelId: string, body: CheckElementBody, document: unknown): Promise<{ element: DocElement; origin: string }> {
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: body.elementId!, semanticModelId, kind: body.kind } });
    if (!row) throw new NotFoundException({ code: 'ELEMENT_NOT_FOUND', message: `The semantic model has no such ${body.kind}` });
    const element = row.inModel ? extractElements(document).find((e) => e.kind === row.kind && e.key === row.key) : undefined;
    if (!element) throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The element is rejected or not in the model document' });
    return { element, origin: row.origin };
  }

  /** The source a query that is not stored is checked in; 403 `QUERY_DATASETS_DISABLED` before a connection is looked up. */
  private async queryScope(dataset: Obj, modelSources: readonly RunSource[], choice: SourceChoice, person: PersonActor): Promise<ChosenSource> {
    await this.queries().assertEnabled();
    const scope = await this.sourceChoice.choose(modelSources, choice, person);
    readQueryIn(dataset, scope);
    return scope;
  }

  private queries(): DatasetQueryCheckService {
    if (!this.queryChecks) throw new Error('DatasetQueryCheckService is not provided');
    return this.queryChecks;
  }

  /**
   * #670: what stops a query dataset before anything runs: the read-only rules
   * and the missing primary key. Null when neither does; the candidate then
   * names the source its query reads, and the fields it may lose to a new query.
   */
  private async queryRules(
    semanticModelId: string,
    candidate: Candidate,
    stored: Obj | undefined,
    scope: ChosenSource | null,
  ): Promise<{ problems: ElementProblem[]; check: CandidateCheck } | null> {
    const rules = await this.queries().rules(semanticModelId, candidate.fragment, scope);
    if (!rules.ok) {
      const code = rules.code ?? QUERY_REASON.notReadOnly;
      const { problems } = rules;
      return {
        problems: [
          {
            pointer: '/source',
            message: code === QUERY_REASON.notReadOnly ? 'the query is not a read-only SELECT' : 'the query reads a table that is not in a source of the model',
            code: 'query',
          },
        ],
        check: { status: 'failed', reasonCode: code, evidence: { problems } },
      };
    }
    const key = candidate.fragment.primary_key;
    if (!Array.isArray(key) || key.filter((k: unknown) => typeof k === 'string' && k.trim() !== '').length === 0) {
      return {
        problems: [{ pointer: '/primary_key', message: 'a dataset from a query needs a primary key', code: 'query' }],
        check: { status: 'failed', reasonCode: QUERY_REASON.primaryKeyRequired, evidence: {} },
      };
    }
    setQuerySources(candidate.fragment, rules.sourceKeys);
    // A stored field the fragment leaves out may go when the new query no longer returns its column
    const fields = new Set((Array.isArray(candidate.fragment.fields) ? candidate.fragment.fields : []).map((f: Obj) => f?.name));
    const left = stored && (Array.isArray(stored.fields) ? stored.fields : []).some((f: Obj) => !fields.has(f?.name));
    if (stored && left && !sameDatasetQuery(stored, candidate.fragment)) {
      const changes = await this.queries().fieldChanges(semanticModelId, stored, candidate.fragment);
      if (changes.status === 'found') candidate.removableFields = changes.removable;
    }
    return null;
  }

  private run(
    target: CheckTarget,
    document: Obj,
    element: DocElement,
    candidate: Candidate,
    origin: string,
    warnings: CandidateWarning[],
    queryScope: ChosenSource | null = null,
  ): Promise<CandidateCheck> {
    switch (element.kind) {
      case 'dataset':
        return this.checkDataset(target, element.fragment, queryScope);
      case 'field':
        return this.checkField(target, document, element);
      case 'relationship':
        return this.checkRelationship(target, document, element, candidate, origin, warnings);
      default:
        return this.checkMetric(target, document, element, warnings);
    }
  }

  // ------------------------------------------------------ dataset and field

  private async checkDataset(target: CheckTarget, dataset: Obj, queryScope: ChosenSource | null): Promise<CandidateCheck> {
    // #670: a query dataset is checked against its query, never looked up in the catalog
    if (isQueryDataset(dataset, target.sources)) return this.queries().check(target.id, dataset, queryScope);
    const table = await this.catalogTable(target, dataset);
    if (table.status !== 'found') return tableProblem(table);
    const live = new Set(table.columns.map((c) => c.name.toLowerCase()));
    const columns = (dataset.fields as Obj[]).map(sourceColumnOf);
    const missingColumns = [...new Set(columns.filter((c): c is string => c !== null && !live.has(c.toLowerCase())))];
    const evidence = { fields: columns.length, computedFields: columns.filter((c) => c === null).length, tableColumns: live.size };
    if (missingColumns.length === 0) return { status: 'passed', reasonCode: null, evidence };
    const gone = await this.notHidden(target.id, table, missingColumns);
    if (gone.length === 0) return { status: 'inconclusive', reasonCode: 'permission_denied', evidence: {} };
    return { status: 'failed', reasonCode: 'COLUMN_NOT_FOUND', evidence: { ...evidence, missingColumns: gone } };
  }

  private async checkField(target: CheckTarget, document: Obj, field: DocElement): Promise<CandidateCheck> {
    const column = sourceColumnOf(field.fragment);
    // An expression has no column to look for, and nothing here runs it
    if (column === null) return { status: 'not_checked', reasonCode: 'computed_field', evidence: { computed: true } };
    const dataset = documentDatasets(document).find((d) => d.name === field.dataset);
    if (isQueryDataset(dataset, target.sources)) return this.checkQueryField(target, dataset as Obj, column);
    const table = await this.catalogTable(target, dataset);
    if (table.status !== 'found') return tableProblem(table);
    const live = table.columns.find((c) => c.name === column) ?? table.columns.find((c) => c.name.toLowerCase() === column.toLowerCase());
    if (live) return { status: 'passed', reasonCode: null, evidence: { column: live.name, dataType: live.dataType } };
    if ((await this.notHidden(target.id, table, [column])).length === 0) return { status: 'inconclusive', reasonCode: 'permission_denied', evidence: {} };
    return { status: 'failed', reasonCode: 'COLUMN_NOT_FOUND', evidence: { missingColumns: [column] } };
  }

  /** #670: the column of a field of a query dataset is a column of the query's result (a zero-row run). */
  private async checkQueryField(target: CheckTarget, dataset: Obj, column: string): Promise<CandidateCheck> {
    // (#673) remembered per model version: checking the fields of one dataset reads its columns once
    const result = await this.datasetColumns().queryColumns(target, dataset, undefined, column);
    if (result.status !== 'found') return { status: result.status, reasonCode: result.reasonCode, evidence: { dataset: dataset.name } };
    const live = resultColumn(result.columns, column);
    return live
      ? { status: 'passed', reasonCode: null, evidence: { column: live.name, dataType: live.dataType } }
      : { status: 'failed', reasonCode: QUERY_REASON.columnMissing, evidence: { missingColumns: [column] } };
  }

  /** #1135: those of the columns that are not there, rather than there and not granted to this login. */
  private async notHidden(semanticModelId: string, found: Extract<CatalogTable, { status: 'found' }>, columns: string[]): Promise<string[]> {
    try {
      const rows = await this.discovery.listTableAccess(found.at.connectionId, found.at.databaseName, [found.table]);
      const row = rows?.find((r) => r.table === found.table.table && r.schema === found.table.schema) ?? rows?.[0];
      const hidden = new Set(row?.unreadableColumns.map((c) => c.toLowerCase()));
      return columns.filter((c) => !hidden.has(c.toLowerCase()));
    } catch (error) {
      this.logger.warn(`Table access could not be read for model ${semanticModelId} (${(error as Error)?.name ?? 'Error'})`);
      return columns;
    }
  }

  /** The table behind a dataset, and its columns. Whatever cannot be told is `inconclusive`. */
  private async catalogTable(target: CheckTarget, dataset: unknown): Promise<CatalogTable> {
    const table = datasetTable(dataset, target.sources);
    if (!table) return { status: 'inconclusive', reasonCode: 'no_table' };
    const own = connectionOfDataset(dataset, target.sources);
    if (!own) return { status: 'inconclusive', reasonCode: 'source_unknown' };
    const at = { connectionId: own.connectionId, databaseName: own.database };
    if (!(await this.discovery.supportsCatalog(at.connectionId))) return { status: 'inconclusive', reasonCode: 'unsupported_engine' };
    const options = {
      onReadFailed: (errorName: string, reason: string) => this.logger.warn(`Catalog read failed for model ${target.id} (${errorName}, ${reason})`),
    };
    const schemas = await readSchemaTables(this.discovery, at, new Map([[table.schema.toLowerCase(), table.schema]]), options);
    const listed = schemas.get(table.schema.toLowerCase())!;
    if (listed.status !== 'checked') return { status: 'inconclusive', reasonCode: listed.reasonCode };
    if (isTableMissing(schemas, table)) return this.missingTable(target.id, at, table);
    const names = listedSource(schemas, table);
    const read = await readTableColumns(this.discovery, at, names, options);
    if (read.status !== 'checked') return { status: 'inconclusive', reasonCode: read.reasonCode };
    // A table always has columns: an empty listing means this login may not see them
    if (read.items.length === 0) return { status: 'inconclusive', reasonCode: 'permission_denied' };
    return { status: 'found', columns: read.items, at, table: names };
  }

  /** A table that is not listed may exist and be hidden from this login, where the engine can tell. */
  private async missingTable(semanticModelId: string, at: CatalogTarget, table: { schema: string; table: string }): Promise<CatalogTable> {
    try {
      const access = await this.discovery.listTableAccess(at.connectionId, at.databaseName, [table]);
      if (access && access.length > 0) return { status: 'inconclusive', reasonCode: 'permission_denied' };
      return { status: 'missing', reasonCode: 'SOURCE_NOT_FOUND' };
    } catch (error) {
      this.logger.warn(`Table access could not be read for model ${semanticModelId} (${(error as Error)?.name ?? 'Error'})`);
      return { status: 'inconclusive', reasonCode: 'discovery_failed' };
    }
  }

  // ----------------------------------------------------------- relationship

  private async checkRelationship(
    target: CheckTarget,
    document: Obj,
    relationship: DocElement,
    candidate: Candidate,
    origin: string,
    warnings: CandidateWarning[],
  ): Promise<CandidateCheck> {
    const datasets = documentDatasets(document);
    // #673: a query dataset at either end is proved over its query (`proveBetween`), and has no
    // table to look up in the catalog
    if (candidate.datasetFragment && !isQueryDataset(candidate.datasetFragment, target.sources)) {
      const table = await this.catalogTable(target, candidate.datasetFragment);
      if (table.status !== 'found') return { status: 'inconclusive', reasonCode: table.reasonCode, evidence: { dataset: candidate.datasetFragment.name } };
    }
    const { crossSource } = resolveSemanticModelSettings((await this.systemSettings.getSettings())?.semanticModel);
    const proof = await proveBetween(
      proposalFromFragment(relationship.key, origin, relationship.fragment, datasets),
      target.sources,
      { datasets, profiles: [], sampleKeys: crossSource.sampleKeys },
      this.discovery,
    );
    const { checkStatus, reasonCode, evidence } = withoutTime(rowAfterProof(proof, new Date()));
    // Between two connections the unit is a sampled key, not a row
    const [unmatched, unit] = isCrossSourceProof(proof)
      ? [(proof.evidence.sampledKeys ?? 0) - (proof.evidence.matchedKeys ?? 0), 'sampled keys']
      : [proof.evidence.orphanRows ?? 0, 'rows'];
    if (checkStatus === 'passed' && unmatched > 0) {
      warnings.push({ code: 'rows_without_match', message: `${unmatched.toLocaleString('en-US')} ${unit} without a match`, count: unmatched });
    }
    return { status: checkStatus, reasonCode, evidence };
  }

  // ----------------------------------------------------------------- metric

  private async checkMetric(target: CheckTarget, document: Obj, metric: DocElement, warnings: CandidateWarning[]): Promise<CandidateCheck> {
    const systemSettings = await this.systemSettings.getSettings();
    const settings = resolveSemanticModelSettings(systemSettings?.semanticModel);
    const { dryRun } = settings.metrics;
    const engineOptions = { statementTimeoutMs: statementTimeoutSeconds(settings.queryDatasets.testTimeoutSeconds) * 1000 };
    const { dataset, name } = splitChildKey('metric', metric.key);
    const source = metricSource(this.discovery, document, { name, fragment: metric.fragment, dataset: dataset || undefined }, target.sources, engineOptions);
    const outcome = await checkMetric(
      metricProposalFromFragment(name, metric.fragment, source.databaseType),
      source.context,
      {
        dryRunEnabled: dryRun.enabled,
        dryRun: source.dryRun,
        dryRunInEngine: source.dryRunInEngine,
        denyPatterns: resolveDataAgentSettings(systemSettings?.dataAgent).valueIndex.denyPatterns,
        plainAggregate: 'warn',
      },
      otherFormulas(document, metric.key, source.databaseType),
    );
    if (outcome.evidence.warnings?.includes('plain_aggregate')) {
      warnings.push({ code: 'plain_aggregate', message: 'This is a plain aggregate of one column. Knecta can answer it without a metric' });
    }
    const { checkStatus, reasonCode, evidence } = withoutTime(
      rowAfterMetricCheck({ checkStatus: 'not_checked', reasonCode: null, evidence: {} }, outcome, new Date()),
    );
    return { status: checkStatus, reasonCode, evidence };
  }
}

function tableProblem(table: Exclude<CatalogTable, { status: 'found' }>): CandidateCheck {
  return { status: table.status === 'missing' ? 'failed' : 'inconclusive', reasonCode: table.reasonCode, evidence: {} };
}

/** The evidence of a stored check without `recheckedAt`: nothing is stored here. */
function withoutTime<T extends { evidence: Obj }>(row: T): T {
  const { recheckedAt: _at, ...evidence } = row.evidence;
  return { ...row, evidence };
}
