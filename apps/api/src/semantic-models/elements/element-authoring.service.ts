import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma, SemanticModelElement } from '@prisma/client';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { CheckedOssieDocument, prepareOssieDocument } from '../agent/osi/ossie-document';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { QUERY_REASON, datasetFromQuery, resultColumn, type QueryDatasetCheck } from '../dataset-queries/dataset-query-check';
import { DatasetQueryCheckService } from '../dataset-queries/dataset-query-check.service';
import type { DatasetQueryTestProblem, DatasetQueryTestResponse } from '../dataset-queries/dataset-query-test';
import type { CreateElementBody, DatasetFromQueryBody, ReplaceElementBody } from '../dto/elements.dto';
import { announceModelChange } from '../semantic-model-events';
import { isQueryDataset, setQuerySources } from '../sources/dataset-source';
import {
  Candidate,
  CheckedCandidate,
  candidateConflicts,
  checkCandidate,
  normalizeFragment,
  queryCheckOutdated,
  sameDatasetQuery,
  spliceCandidate,
} from './candidate-fragment';
import { chunked, runBulkTransaction } from './element-batch';
import { DocElement, ElementKind, ElementProposal, elementId, extractElements, replaceElement } from './element-document';
import { ElementReplacePlan, ReplaceDependent, droppedFieldDependents, planElementReplace, renameInFragment } from './element-replace';
import { syncElements } from './element-sync';
import type { PreparedWrite, PrepareWrite } from './prepared-write';
import { recheckedElement } from './recheck-response';
import { SemanticModelElementsService, requireModelVersion, throwStaleModelVersion } from './semantic-model-elements.service';
import { addModelSources } from '../sources/source-rows';
import { RunSource, formulaEngineOfDataset, keyRejectedDatasets } from '../sources/run-sources';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import { takeSourceChoiceOfQuery, ChosenSource, SourceChoiceService, assertKnownSource, placeDataset } from '../sources/source-choice';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

type Obj = Record<string, any>;
type Tx = Prisma.TransactionClient;
type ElementKey = Pick<DocElement, 'kind' | 'key'>;

/** An element row with its fragment. */
export type AuthoredElement = ReturnType<typeof recheckedElement> & { fragment: Obj };

export interface CreatedElement {
  modelVersion: number;
  element: AuthoredElement;
  /** Only for a dataset. */
  fields?: AuthoredElement[];
  relationships?: AuthoredElement[];
}

/** A dataset made from a query: what `POST elements` answers, with the fragment and warnings as `from-table` gives them. */
export interface CreatedQueryDataset extends CreatedElement {
  fragment: Obj;
  /** The check of the new dataset that did not pass: the dataset is stored all the same. */
  warnings: { code: string; message: string }[];
  check: QueryDatasetCheck;
}

export interface ReplacedElement {
  /** The current version on a dry run, the new one otherwise. */
  modelVersion: number;
  element: AuthoredElement;
  dependents: ReplaceDependent[];
}

/** The row of an element nobody has looked at: what a create leaves, also over a rejected element with the same key. */
const NEW_ROW = {
  origin: 'user',
  reviewStatus: 'needs_review',
  checkStatus: 'not_checked',
  reasonCode: null,
  evidence: {},
  proposal: Prisma.DbNull,
  inModel: true,
  editedByUser: false,
  decidedAt: null,
  decidedByUserId: null,
  runId: null,
} satisfies Prisma.SemanticModelElementUncheckedUpdateManyInput;

/** 422 for a candidate that would make the model invalid, with pointers into the fragment. */
function candidateInvalid(result: CheckedCandidate): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: result.code,
    message: result.code === 'OSSIE_SCHEMA_INVALID' ? 'The element does not match the Ossie schema' : 'The element is not valid in this semantic model',
    details: { problems: result.problems, documentProblems: result.documentProblems, fatalIssues: result.fatalIssues },
  });
}

/**
 * SMA.2 (#620): a person adds one element to a semantic model, or replaces one.
 *
 * Neither runs a statement on the warehouse: the rows start (or go back to)
 * `not_checked`, and the client asks for the check. Logs and audit hold ids,
 * kinds, keys and counts: never a description, a formula or another value of a
 * fragment. No agent, tool or MCP code uses this service.
 */
@Injectable()
export class ElementAuthoringService {
  private readonly logger = new Logger(ElementAuthoringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly elements: SemanticModelElementsService,
    private readonly sources: SemanticModelSourcesService,
    private readonly sourceChoice: SourceChoiceService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly queryChecks?: DatasetQueryCheckService,
  ) {}

  // ---------------------------------------------------------------- create

  create(semanticModelId: string, body: CreateElementBody, expectedVersion: number | undefined, userId: string): Promise<CreatedElement> {
    return this.createElement(semanticModelId, body, expectedVersion, userId) as Promise<CreatedElement>;
  }

  /** CH.6 (#1167): the same create for a restore, which says how it is recorded; null when `prepare` says to write nothing. */
  createPrepared(semanticModelId: string, body: CreateElementBody, version: number, userId: string, prepare: PrepareWrite): Promise<CreatedElement | null> {
    return this.createElement(semanticModelId, body, version, userId, undefined, prepare);
  }

  /**
   * #670: a dataset from a query. The test of #669 runs here, on the server:
   * a result the client holds is never taken. Then the dataset is made of the
   * result's columns and checked (fields, primary key), and stored with the
   * outcome of that check: a key that is not unique does not stop the create.
   */
  async createFromQuery(
    semanticModelId: string,
    body: DatasetFromQueryBody,
    expectedVersion: number | undefined,
    userId: string,
  ): Promise<CreatedQueryDataset> {
    const version = requireModelVersion(expectedVersion);
    const queryChecks = this.queries();
    const document = await this.currentDocument(semanticModelId, version);
    const primaryKey = [...new Set(body.primaryKey ?? [])];
    if (primaryKey.length === 0) throw primaryKeyRequired();
    const draft: Obj = { name: body.name, source: body.sql };
    setQuerySources(draft, body.sourceKeys ?? []);
    assertNoConflict(document, { kind: 'dataset', fragment: draft });

    const tested = await queryChecks.test(semanticModelId, { sql: body.sql, ...(body.sourceKeys ? { sourceKeys: body.sourceKeys } : {}) }, userId);
    if (tested.status !== 'passed') throw testRefused(tested);
    const keyColumns = primaryKey.map((name) => resultColumn(tested.columns, name)?.name);
    const unknown = primaryKey.filter((_, i) => keyColumns[i] === undefined);
    if (unknown.length > 0) throw primaryKeyRequired(unknown);

    const fragment = datasetFromQuery({
      name: body.name,
      sql: body.sql,
      columns: tested.columns,
      primaryKey: keyColumns as string[],
      // The source the test ran on, or every source a query over several names (#676)
      sourceKeys:
        new Set(body.sourceKeys ?? []).size > 1
          ? [...new Set(body.sourceKeys)]
          : [tested.reads[0]?.sourceKey ?? (await queryChecks.rules(semanticModelId, draft)).sourceKeys[0]],
    }) as unknown as Obj;
    // A key that is not unique, or could not be proven in time, does not stop the create: the row says so
    const check = await queryChecks.check(semanticModelId, fragment);

    const created = (await this.createElement(semanticModelId, { kind: 'dataset', fragment }, version, userId, check)) as CreatedElement;
    return {
      ...created,
      fragment: created.element.fragment,
      warnings:
        check.status === 'passed'
          ? []
          : [
              {
                code: check.reasonCode ?? 'CHECK_FAILED',
                message: check.status === 'failed' ? 'The check of the new dataset failed' : 'The check of the new dataset could not run',
              },
            ],
      check,
    };
  }

  private async createElement(
    semanticModelId: string,
    body: CreateElementBody,
    expectedVersion: number | undefined,
    userId: string,
    /** The check a dataset from a query was given before it is stored. */
    datasetCheck?: QueryDatasetCheck,
    prepare?: PrepareWrite,
  ): Promise<CreatedElement | null> {
    const version = requireModelVersion(expectedVersion);
    if (body.kind === 'metric' && body.dataset && !prepare) {
      throw new BadRequestException({ code: 'METRIC_SCOPE_NOT_SUPPORTED', message: 'A metric belongs to the model, not to a dataset' });
    }
    const document = await this.currentDocument(semanticModelId, version);
    const modelSources = await this.sources.sourcesOf(semanticModelId);
    const candidate: Candidate = {
      sources: modelSources,
      kind: body.kind,
      fragment: normalizeFragment(body.kind, body.fragment),
      ...(body.kind === 'field' || (body.kind === 'metric' && body.dataset) ? { dataset: body.dataset! } : {}),
      ...(body.kind === 'dataset' ? { relationships: (body.relationships ?? []).map((r) => normalizeFragment('relationship', r)) } : {}),
    };
    // #673: the query of a dataset is checked against the sources the model has, so it is placed in none other.
    // The key of one of them is the query's source (`source_keys`), which the rules below read and check
    const ofQuery = candidate.kind === 'dataset' && takeSourceChoiceOfQuery(candidate.fragment, body.datasetSource, modelSources);
    // #670: the rules of a query dataset first; they fill in the sources its query reads, which place it below
    const sourceKind = await this.queryRules(semanticModelId, candidate);
    // The document with the sources the model has after this write; the stored one stays what the rows are compared with
    let base = document;
    let added: RunSource[] = [];
    if (candidate.kind === 'dataset') {
      const choice: ChosenSource | null = body.datasetSource && !ofQuery ? await this.sourceChoice.choose(modelSources, body.datasetSource) : null;
      const placed = placeDataset(document, candidate.fragment, modelSources, choice);
      base = placed.document;
      Object.assign(candidate, { fragment: placed.fragment, sources: placed.sources });
      added = choice?.added ?? [];
    }
    assertDatasetExists(base, candidate);
    assertNoConflict(base, candidate);
    const result = checkCandidate(base, candidate);
    if (!result.checked) throw candidateInvalid(result);
    const checked = result.checked;

    const before = new Set(extractElements(document).map((e) => elementId(e.kind, e.key)));
    const created = extractElements(checked.document).filter((e) => !before.has(elementId(e.kind, e.key)));
    const main = created.find((e) => e.kind === body.kind)!;
    const prepared = await prepare?.({ checked, kind: main.kind, key: main.key, dependents: [] });
    if (prepared === null) return null;

    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, prepared?.history ?? { action: 'element_added', actorUserId: userId }, async () => {
      await this.elements.storeDocument(tx, semanticModelId, version, prepared?.checked ?? checked);
      await renameRows(tx, semanticModelId, prepared);
      await addModelSources(tx, semanticModelId, added);
      if (modelSources.length === 1 && added.length > 0) await keyRejectedDatasets(tx, semanticModelId, modelSources);
      const reused = await rowsOf(tx, semanticModelId, created);
      if (body.kind === 'dataset') await deleteOrphans(tx, semanticModelId, main.key, new Set(reused.map((r) => r.id)));
      await syncElements(tx, semanticModelId, document, checked.document, { origin: 'user' });
      await resetRows(tx, semanticModelId, reused);
      if (datasetCheck) {
        await tx.semanticModelElement.updateMany({
          where: { semanticModelId, kind: 'dataset', key: main.key },
          data: {
            checkStatus: datasetCheck.status,
            reasonCode: datasetCheck.reasonCode,
            evidence: { ...datasetCheck.evidence, recheckedAt: new Date().toISOString() } as Prisma.InputJsonValue,
          },
        });
      }
      await writePreparedRows(tx, semanticModelId, prepared);
      const elementOfMain = (await rowsOf(tx, semanticModelId, [main]))[0]?.id ?? null;
      await tx.auditEvent.create({
        data: {
          actorUserId: userId,
          action: prepared?.audit.action ?? 'semantic_model.element_created',
          targetType: 'semantic_model',
          targetId: semanticModelId,
          meta: (prepared?.audit.meta(elementOfMain) ?? {
            semanticModelId,
            elementId: elementOfMain,
            kind: main.kind,
            key: main.key,
            fields: created.filter((e) => e.kind === 'field').length,
            relationships: created.filter((e) => e.kind === 'relationship').length,
            ...(added.length > 0 ? { sourcesAdded: added.map(({ connectionId, databaseName }) => ({ connectionId, databaseName })) } : {}),
            modelVersion: version + 1,
            ...sourceKind,
            ...(datasetCheck ? { checkStatus: datasetCheck.status, reasonCode: datasetCheck.reasonCode } : {}),
          }) as Prisma.InputJsonValue,
        },
      });
    }));
    announceModelChange(this.events, semanticModelId, userId);
    this.logger.log(`Model ${semanticModelId}: ${main.kind} ${main.key} created with ${created.length - 1} more element(s) (version ${version + 1})`);

    const rows = await this.authored(semanticModelId, created);
    const pick = (kind: ElementKind) => rows.filter((r) => r.kind === kind);
    return {
      modelVersion: version + 1,
      element: rows.find((r) => r.kind === main.kind && r.key === main.key)!,
      ...(body.kind === 'dataset' ? { fields: pick('field'), relationships: pick('relationship') } : {}),
    };
  }

  // --------------------------------------------------------------- replace

  replace(
    semanticModelId: string,
    id: string,
    body: ReplaceElementBody,
    expectedVersion: number | undefined,
    userId: string,
  ): Promise<ReplacedElement> {
    return this.replaceStored(semanticModelId, id, body, expectedVersion, userId) as Promise<ReplacedElement>;
  }

  /** CH.6 (#1167): the same replace for a restore, as `createPrepared`. */
  replacePrepared(semanticModelId: string, id: string, fragment: Obj, version: number, userId: string, prepare: PrepareWrite): Promise<ReplacedElement | null> {
    return this.replaceStored(semanticModelId, id, { fragment }, version, userId, prepare);
  }

  private async replaceStored(
    semanticModelId: string,
    id: string,
    body: ReplaceElementBody,
    expectedVersion: number | undefined,
    userId: string,
    prepare?: PrepareWrite,
  ): Promise<ReplacedElement | null> {
    const version = requireModelVersion(expectedVersion);
    const document = await this.currentDocument(semanticModelId, version);
    const { row, element } = await this.storedElement(semanticModelId, id, document);
    const sources = await this.sources.sourcesOf(semanticModelId);
    const databaseType = formulaEngineOfDataset(extractElements(document).find((e) => e.kind === 'dataset' && e.key === element.dataset)?.fragment, sources);
    const fragment = normalizeFragment(element.kind, body.fragment, element.fragment);
    if (element.kind === 'dataset') assertKnownSource(fragment, sources, element.fragment);
    const candidate: Candidate = { kind: element.kind, fragment, replaceKey: element.key, sources };
    const sourceKind = await this.queryRules(semanticModelId, candidate);
    const removable = sourceKind.sourceKind ? await this.fieldsLeavingResult(semanticModelId, document, element, fragment, userId) : [];
    if (removable.length > 0) candidate.removableFields = removable;
    const plan = planElementReplace(document, element.kind, element.key, fragment, databaseType);
    const removedFields = plan.removedFields.filter((f) => !removable.includes(f));
    if (removedFields.length > 0) {
      throw new UnprocessableEntityException({
        code: 'FIELDS_REMOVED',
        message: 'A field of the dataset is missing. Reject a field to remove it from the model; rename one on its own',
        details: { fields: removedFields },
      });
    }
    assertNoConflict(document, candidate);
    const result = checkCandidate(document, candidate, databaseType);
    if (!result.checked || plan.newKey === null) throw candidateInvalid(result);
    const checked = result.checked;
    if (body.dryRun) return { modelVersion: version, element: authoredElement(row, element), dependents: plan.dependents };

    const newKey = plan.newKey;
    const prepared = await prepare?.({ checked, kind: element.kind, key: newKey, dependents: plan.dependents });
    if (prepared === null) return null;
    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, prepared?.history ?? { action: 'element_edited', actorUserId: userId }, async () => {
      await this.elements.storeDocument(tx, semanticModelId, version, prepared?.checked ?? checked);
      await renameRows(tx, semanticModelId, prepared);
      await this.syncReplaced(tx, semanticModelId, { document, checked, element, plan, newKey });
      await writePreparedRows(tx, semanticModelId, prepared);
      await tx.auditEvent.create({
        data: {
          actorUserId: userId,
          action: prepared?.audit.action ?? 'semantic_model.element_replaced',
          targetType: 'semantic_model',
          targetId: semanticModelId,
          meta: (prepared?.audit.meta(row.id) ?? {
            semanticModelId,
            elementId: row.id,
            kind: element.kind,
            key: element.key,
            newKey,
            dependents: plan.dependents.length,
            modelVersion: version + 1,
            ...sourceKind,
          }) as Prisma.InputJsonValue,
        },
      });
    }));
    announceModelChange(this.events, semanticModelId, userId);
    this.logger.log(
      `Model ${semanticModelId}: ${element.kind} ${element.key} replaced${newKey === element.key ? '' : `, now ${newKey}`} ` +
        `(${plan.dependents.length} dependent(s), version ${version + 1})`,
    );
    const now = extractElements(checked.document).filter((e) => e.kind === element.kind && e.key === newKey);
    return { modelVersion: version + 1, element: (await this.authored(semanticModelId, now))[0], dependents: plan.dependents };
  }

  /** Bring the rows in line with the stored document: ids and review decisions stay with the elements they are about. */
  private async syncReplaced(
    tx: Tx,
    semanticModelId: string,
    r: { document: Obj; checked: CheckedOssieDocument; element: DocElement; plan: ElementReplacePlan; newKey: string },
  ): Promise<void> {
    const { document, checked, element, plan, newKey } = r;
    const renamedDataset = element.kind === 'dataset' && newKey !== element.key ? { from: element.key, to: newKey } : null;
    const inModel = await rowsOf(tx, semanticModelId, plan.renames.map((x) => ({ kind: x.kind, key: x.from })));
    const targetOf = new Map(plan.renames.map((x) => [elementId(x.kind, x.from), x.to]));
    const renames = inModel.map((row) => ({ elementId: row.id, newKey: targetOf.get(elementId(row.kind as ElementKind, row.key))! }));
    if (renamedDataset) await moveRejectedChildren(tx, semanticModelId, renamedDataset);
    if (plan.rename) await renameInProposals(tx, semanticModelId, plan.rename);

    const before = new Set(extractElements(document).map((e) => elementId(e.kind, e.key)));
    const renamedTo = new Set(plan.renames.map((x) => elementId(x.kind, x.to)));
    const added = extractElements(checked.document).filter((e) => {
      const at = elementId(e.kind, e.key);
      return !before.has(at) && !renamedTo.has(at);
    });
    const reused = await rowsOf(tx, semanticModelId, added);

    // Compare against the new document with only this element as it was: what
    // followed a rename elsewhere is not a person's edit of that element.
    const old = normalizedFragment(document, element);
    let previous = replaceElement(checked.document, element.kind, newKey, old);
    // Under both names: its own rows are looked up by the old one, and the
    // relationships that followed the rename find its source by the new one
    if (renamedDataset) previous = spliceCandidate(replaceElement(checked.document, 'dataset', newKey, { ...old, name: newKey }), { kind: 'dataset', fragment: old }).document;
    await syncElements(tx, semanticModelId, previous, checked.document, { origin: 'user', markEdits: true, renames });
    await resetRows(tx, semanticModelId, reused);

    // #670: the stored check of a query dataset is about its query and its key. With another
    // query or another key it proves nothing, and nothing runs here: the row waits for a check
    const outdated = element.kind === 'dataset' ? queryCheckOutdated(old, extractElements(checked.document).find((e) => e.kind === 'dataset' && e.key === newKey)?.fragment) : null;
    if (outdated) {
      await tx.semanticModelElement.updateMany({
        where: { semanticModelId, kind: 'dataset', key: newKey, inModel: true },
        data: { checkStatus: 'not_checked', reasonCode: null, evidence: { [outdated]: true } },
      });
    }

    const stale = plan.dependents.filter((d) => d.change === 'check_reset');
    for (const kind of ['relationship', 'metric'] as const) {
      for (const keys of chunked(stale.filter((d) => d.kind === kind).map((d) => d.key))) {
        await tx.semanticModelElement.updateMany({
          where: { semanticModelId, kind, key: { in: keys }, inModel: true },
          data: { checkStatus: 'not_checked', reasonCode: null, evidence: { referenceChanged: true } },
        });
      }
    }
  }

  // -------------------------------------------------------- query datasets

  private queries(): DatasetQueryCheckService {
    if (!this.queryChecks) throw new Error('DatasetQueryCheckService is not provided');
    return this.queryChecks;
  }

  /**
   * #670: a dataset whose source is a query is taken only when the read-only
   * rules pass and it has a primary key. Nothing connects here. Fills in the
   * source the query reads, and returns what the audit row says about it.
   */
  private async queryRules(semanticModelId: string, candidate: Candidate): Promise<{ sourceKind?: 'query' }> {
    if (candidate.kind !== 'dataset' || !isQueryDataset(candidate.fragment)) return {};
    const rules = await this.queries().rules(semanticModelId, candidate.fragment);
    if (!rules.ok) throw queryRefused(rules.code ?? QUERY_REASON.notReadOnly, rules.problems);
    const key = candidate.fragment.primary_key;
    if (!Array.isArray(key) || key.filter((k: unknown) => typeof k === 'string' && k.trim() !== '').length === 0) throw primaryKeyRequired();
    setQuerySources(candidate.fragment, rules.sourceKeys);
    return { sourceKind: 'query' };
  }

  /**
   * #670: a replace that changes the query of a dataset reads the columns of
   * the new result (a zero-row run) before anything is written. A field of the
   * fragment whose column is gone is 409 `QUERY_DROPS_FIELDS`; a stored field
   * the fragment leaves out may go when its column is gone too, and those are
   * returned. Columns that cannot be read: nothing is written. Only a replace
   * that runs this counts toward the limit of the query test (429
   * `RATE_LIMITED`); one that keeps the query runs nothing and is not counted.
   */
  private async fieldsLeavingResult(semanticModelId: string, document: Obj, element: DocElement, fragment: Obj, userId: string): Promise<string[]> {
    if (sameDatasetQuery(element.fragment, fragment)) return [];
    // The zero-row run is a statement on the warehouse: it counts as a query test (20 per user per minute)
    this.queries().checkRateLimit(userId);
    const changes = await this.queries().fieldChanges(semanticModelId, element.fragment, fragment);
    if (changes.status !== 'found') {
      throw changes.status === 'inconclusive' ? connectionUnavailable(changes.reasonCode) : queryRefused(changes.reasonCode, changes.problems);
    }
    if (changes.dropped.length > 0) {
      throw new ConflictException({
        code: 'QUERY_DROPS_FIELDS',
        message: 'The new query no longer returns the column of a field. Remove the field from the dataset, or point it at another column',
        details: { fields: changes.dropped, dependents: droppedFieldDependents(document, element.key, changes.dropped) },
      });
    }
    return changes.removable;
  }

  // --------------------------------------------------------------- helpers

  private async currentDocument(semanticModelId: string, version: number): Promise<Obj> {
    const model = await this.elements.ensureRows(semanticModelId);
    assertModelNotDeleting(model);
    if (model.modelVersion !== version) throwStaleModelVersion(model.modelVersion);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    return model.model as Obj;
  }

  private async storedElement(semanticModelId: string, id: string, document: Obj): Promise<{ row: SemanticModelElement; element: DocElement }> {
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id, semanticModelId } });
    if (!row) throw new NotFoundException({ code: 'ELEMENT_NOT_FOUND', message: 'The element is not in this semantic model' });
    const element = row.inModel ? extractElements(document).find((e) => e.kind === row.kind && e.key === row.key) : undefined;
    if (!element) throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The element is rejected or not in the model document' });
    return { row, element };
  }

  /** The rows of document elements, in document order. */
  private async authored(semanticModelId: string, elements: readonly DocElement[]): Promise<AuthoredElement[]> {
    const rows = new Map((await rowsOf(this.prisma, semanticModelId, elements)).map((r) => [elementId(r.kind as ElementKind, r.key), r]));
    return elements.flatMap((e) => {
      const row = rows.get(elementId(e.kind, e.key));
      return row ? [authoredElement(row, e)] : [];
    });
  }
}

function authoredElement(row: SemanticModelElement, e: DocElement): AuthoredElement {
  return { ...recheckedElement(row, e.fragment, e.dataset ?? null), fragment: e.fragment };
}

/** 404 DATASET_NOT_FOUND when the dataset of a new field is not in the model. */
export function assertDatasetExists(document: unknown, c: Candidate): void {
  if (c.kind !== 'field' || c.replaceKey !== undefined) return;
  if (extractElements(document).some((e) => e.kind === 'dataset' && e.key === c.dataset)) return;
  throw new NotFoundException({ code: 'DATASET_NOT_FOUND', message: `The model has no dataset ${c.dataset}` });
}

/** 422 for a query the rules, the catalog or the database refuse; `details.problems` holds codes, positions and names. */
function queryRefused(code: string, problems: readonly DatasetQueryTestProblem[]): UnprocessableEntityException {
  const message =
    code === QUERY_REASON.notReadOnly
      ? 'The query is not a read-only SELECT'
      : code === QUERY_REASON.tableNotFound
        ? 'The query reads a table that is not in a source of the model'
        : 'The query does not run';
  return new UnprocessableEntityException({ code, message, details: { problems, pointer: '/source' } });
}

function primaryKeyRequired(unknown: readonly string[] = []): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: QUERY_REASON.primaryKeyRequired,
    message:
      unknown.length > 0
        ? `The primary key names a column the query does not return: ${unknown.join(', ')}`
        : 'A dataset from a query needs a primary key: a query declares none',
    details: { pointer: '/primary_key', ...(unknown.length > 0 ? { unknownColumns: [...unknown] } : {}) },
  });
}

/** 503: a step could not run, so nothing was written. */
function connectionUnavailable(reason: string | null): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'CONNECTION_UNAVAILABLE',
    message: 'The query could not be run on the data source, so nothing was changed',
    details: { reason },
  });
}

/** The refusal of a create whose server-side test did not pass. */
function testRefused(tested: DatasetQueryTestResponse): Error {
  if (tested.status === 'inconclusive') {
    return connectionUnavailable(tested.checks.find((c) => c.outcome === 'inconclusive')?.code ?? null);
  }
  const failed = (name: string) => tested.checks.find((c) => c.name === name)?.outcome === 'failed';
  // `read_only` also fails when the read-only session of the database refused a write the rules let through
  const code = tested.status === 'blocked' || failed('read_only') ? QUERY_REASON.notReadOnly : failed('tables_exist') ? QUERY_REASON.tableNotFound : QUERY_REASON.fails;
  return queryRefused(code, tested.problems);
}

function assertNoConflict(document: unknown, c: Candidate): void {
  const conflict = candidateConflicts(document, c);
  if (conflict.key !== null) {
    throw new ConflictException({
      code: 'ELEMENT_EXISTS',
      message: `The model already has the ${c.kind} ${conflict.key}`,
      details: { kind: c.kind, key: conflict.key, pointer: '/name' },
    });
  }
  if (conflict.sourceDataset !== null) {
    throw new ConflictException({
      code: 'ELEMENT_EXISTS',
      message: `The dataset ${conflict.sourceDataset} already uses this ${isQueryDataset(c.fragment) ? 'query' : 'table'}`,
      details: { kind: 'dataset', key: conflict.sourceDataset, pointer: '/source' },
    });
  }
}

/** The stored element as a save would normalize it, so a repaired letter case or a moved Knecta value is not an edit. */
function normalizedFragment(document: Obj, element: DocElement): Obj {
  const copy = JSON.parse(JSON.stringify(document));
  validateAndFixModel(copy);
  return extractElements(prepareOssieDocument(copy).document).find((e) => e.kind === element.kind && e.key === element.key)?.fragment ?? element.fragment;
}

async function rowsOf(db: Pick<Tx, 'semanticModelElement'>, semanticModelId: string, elements: readonly ElementKey[]): Promise<SemanticModelElement[]> {
  const out: SemanticModelElement[] = [];
  for (const kind of new Set(elements.map((e) => e.kind))) {
    for (const keys of chunked(elements.filter((e) => e.kind === kind).map((e) => e.key))) {
      out.push(...(await db.semanticModelElement.findMany({ where: { semanticModelId, kind, key: { in: keys } } })));
    }
  }
  return out;
}

/** Rows of rejected elements whose key a new element takes: nothing of the old one stays. */
async function resetRows(tx: Tx, semanticModelId: string, rows: readonly SemanticModelElement[]): Promise<void> {
  for (const ids of chunked(rows.map((r) => r.id))) {
    await tx.semanticModelElement.updateMany({ where: { semanticModelId, id: { in: ids } }, data: NEW_ROW });
  }
}

async function renameRows(tx: Tx, semanticModelId: string, prepared: PreparedWrite | undefined): Promise<void> {
  for (const { id, key } of prepared?.renameRows ?? []) {
    await tx.semanticModelElement.updateMany({ where: { semanticModelId, id, inModel: false }, data: { key } });
  }
}

async function writePreparedRows(tx: Tx, semanticModelId: string, prepared: PreparedWrite | undefined): Promise<void> {
  for (const { kind, key, data } of prepared?.rows ?? []) {
    await tx.semanticModelElement.updateMany({ where: { semanticModelId, kind, key }, data });
  }
}

/** Rows of fields and metrics that left the model with a dataset of this name, or were rejected in it. */
async function childrenOutOfModel(tx: Tx, semanticModelId: string, dataset: string): Promise<SemanticModelElement[]> {
  const rows = await tx.semanticModelElement.findMany({
    where: {
      semanticModelId,
      inModel: false,
      OR: [
        { kind: 'field', key: { startsWith: `${dataset}.` } },
        { kind: 'metric', key: { startsWith: `${dataset}::` } },
      ],
    },
  });
  if (rows.length === 0) return [];
  // A dataset name can hold a dot: a child of `sales.eu` is not one of `sales`
  const longer = await tx.semanticModelElement.findMany({ where: { semanticModelId, kind: 'dataset', key: { startsWith: `${dataset}.` } } });
  return rows.filter((r) => r.kind !== 'field' || !longer.some((d) => r.key.startsWith(`${d.key}.`)));
}

/** Children of an earlier dataset of the same name that nothing can restore: they have no fragment of their own. */
async function deleteOrphans(tx: Tx, semanticModelId: string, dataset: string, kept: ReadonlySet<string>): Promise<void> {
  const rows = await childrenOutOfModel(tx, semanticModelId, dataset);
  await deleteRows(tx, semanticModelId, rows.filter((r) => !kept.has(r.id) && !(r.proposal as unknown as ElementProposal | null)?.fragment));
}

async function deleteRows(tx: Tx, semanticModelId: string, rows: readonly SemanticModelElement[]): Promise<void> {
  for (const ids of chunked(rows.map((r) => r.id))) {
    await tx.semanticModelElement.deleteMany({ where: { semanticModelId, id: { in: ids } } });
  }
}

/** A renamed dataset keeps its rejected fields and metrics; those of an earlier dataset with the new name go. */
async function moveRejectedChildren(tx: Tx, semanticModelId: string, rename: { from: string; to: string }): Promise<void> {
  await deleteRows(tx, semanticModelId, await childrenOutOfModel(tx, semanticModelId, rename.to));
  for (const row of await childrenOutOfModel(tx, semanticModelId, rename.from)) {
    const key = rename.to + row.key.slice(rename.from.length);
    const proposal = row.proposal as unknown as ElementProposal | null;
    await tx.semanticModelElement.update({
      where: { id: row.id },
      data: { key, ...(proposal ? { proposal: { ...proposal, key, dataset: rename.to } as unknown as Prisma.InputJsonValue } : {}) },
    });
  }
}

/** Rejected relationships and waiting versions name datasets and fields too; accepting one later has to find them. */
async function renameInProposals(tx: Tx, semanticModelId: string, rename: NonNullable<ElementReplacePlan['rename']>): Promise<void> {
  const rows = await tx.semanticModelElement.findMany({ where: { semanticModelId, kind: { in: ['relationship', 'dataset'] } } });
  for (const row of rows) {
    const proposal = row.proposal as unknown as ElementProposal | null;
    if (!proposal?.fragment || (row.kind === 'dataset' && row.key !== rename.dataset.from)) continue;
    const fragment = JSON.parse(JSON.stringify(proposal.fragment)) as Obj;
    if (!renameInFragment(row.kind as 'relationship' | 'dataset', fragment, rename)) continue;
    await tx.semanticModelElement.update({ where: { id: row.id }, data: { proposal: { ...proposal, fragment } as unknown as Prisma.InputJsonValue } });
  }
}
