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
import { Prisma, SemanticModelElement } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { computeModelStats } from '../utils/compute-model-stats';
import { checkOssieDocument, CheckedOssieDocument, ossieSpecColumns } from '../agent/osi/ossie-document';
import { BulkElementsBody, ElementQuery } from '../dto/elements.dto';
import { ModelConnections } from '../access/model-connections';
import { announceModelChange } from '../semantic-model-events';
import {
  DocElement,
  ElementDocumentError,
  ElementKind,
  ElementProposal,
  childKeys,
  definitionOf,
  extractElements,
  insertElement,
  metricContext,
  replaceElementFragment,
  referencesTo,
  removeElement,
  splitChildKey,
  summarizeFragment,
} from './element-document';
import { documentOfRows, relationshipsOfDataset, reviewPage } from './review-order';
import { namesOnlyWhere, reviewOf } from './review-score';
import { unusedElements } from './unused-elements';
import { MAX_SYNONYMS, MAX_SYNONYM_LENGTH, synonymKey } from '../agent/describe/describe-output';
import { createFirstRows, syncElements } from './element-sync';
import { bulkTimeout, chunked, groupByData, isTransactionTimeout, runBulkTransaction } from './element-batch';
import { datasetLabel } from '../agent/osi/knecta-extensions';
import { clearTimeFlagsInDocument } from '../agent/utils/time-flag-plan';
import { assertModelNotDeleting, isSemanticModelDeleting, lockModelUnlessDeleting } from '../deletion/model-deletion-guard';
import { totalPagesOf } from '../../common/utils/paging';

type ReviewStatus = 'needs_review' | 'accepted' | 'rejected';

/** SMQ.16: the regenerated version of an element in the model, held in `proposal`. */
export type RegenerationProposal = ElementProposal & {
  source: 'regeneration';
  runId?: string | null;
  /** #563: the run's check of a regenerated metric; it becomes the row's check when the version is applied. */
  check?: { checkStatus: 'passed' | 'inconclusive'; reasonCode: string | null; evidence: Record<string, unknown> };
};

/** The regenerated version on a row, when it holds one (in the model, `proposal.source` regeneration). */
export function regenerationProposalOf(row: { inModel: boolean; proposal: unknown }): RegenerationProposal | null {
  const p = row.proposal as RegenerationProposal | null;
  return row.inModel && p && typeof p === 'object' && p.source === 'regeneration' && p.fragment ? p : null;
}

/** Order of rejection: dependants leave first, so their parents are free to go. */
const REJECT_ORDER: Record<ElementKind, number> = { metric: 0, relationship: 1, field: 2, dataset: 3 };
/** Order of restoring: parents come back first. */
const ACCEPT_ORDER: Record<ElementKind, number> = { dataset: 0, field: 1, relationship: 2, metric: 3 };

/** At most this many keys go into one audit entry. */
const AUDIT_KEYS = 50;

/** #466: elements a bulk action would change, per kind. */
export interface BulkCounts {
  dataset: number;
  field: number;
  relationship: number;
  metric: number;
  total: number;
}

/** #466: elements in scope that a filtered accept leaves as they are. */
export interface BulkExcluded {
  /**
   * Checks failed or inconclusive (relationships and metrics: also not
   * checked). With `includeFailedChecks`, only metrics that do not run (#563)
   * and relationships whose proof failed (#620).
   */
  failedChecks: number;
  /** Rejected, or a field or metric that left the model with a rejected dataset. */
  rejected: number;
}

/** Rows whose state a decision changes (an accepted row in the model stays as it is). */
function changingRows<T extends { reviewStatus: string; inModel: boolean }>(rows: T[], status: ReviewStatus): T[] {
  return rows.filter((r) => r.reviewStatus !== status || (status !== 'rejected' && !r.inModel));
}

function countByKind(rows: { kind: string }[]): BulkCounts {
  const counts: BulkCounts = { dataset: 0, field: 0, relationship: 0, metric: 0, total: rows.length };
  for (const r of rows) counts[r.kind as ElementKind] += 1;
  return counts;
}

/**
 * The default rule of a filtered accept: relationships and metrics need a
 * passed check; datasets and fields have no check, so not checked is fine,
 * but a failed or inconclusive one is not.
 */
function checksAllowAccept(row: { kind: string; checkStatus: string }): boolean {
  if (row.checkStatus === 'passed') return true;
  return row.checkStatus === 'not_checked' && (row.kind === 'dataset' || row.kind === 'field');
}

/** #563: the warehouse refused this metric's formula, so it cannot go into the model. */
function metricDoesNotRun(row: { kind: string; checkStatus: string; reasonCode: string | null }): boolean {
  return row.kind === 'metric' && row.checkStatus === 'failed' && row.reasonCode === 'dry_run_failed';
}

/**
 * 409 METRIC_DOES_NOT_RUN when `status` would accept, or put back into the
 * model, a metric that does not run. Rejecting one, or reopening one that is
 * in the model, stays possible.
 */
function assertMetricsRun(changing: { kind: string; key: string; checkStatus: string; reasonCode: string | null; inModel: boolean }[], status: ReviewStatus): void {
  if (status === 'rejected') return;
  const keys = changing.filter((r) => metricDoesNotRun(r) && (status === 'accepted' || !r.inModel)).map((r) => r.key);
  if (keys.length === 0) return;
  throw new ConflictException({
    code: 'METRIC_DOES_NOT_RUN',
    message:
      keys.length === 1
        ? `The metric ${keys[0]} does not run on the data source. Check it again after fixing the formula, or leave it out.`
        : `${keys.length} metrics do not run on the data source. Check them again after fixing the formulas, or leave them out.`,
    details: { keys },
  });
}

/** #620: the proof of this relationship failed, so nobody can accept it. */
function relationshipNotProven(row: { kind: string; checkStatus: string }): boolean {
  return row.kind === 'relationship' && row.checkStatus === 'failed';
}

/**
 * 409 RELATIONSHIP_NOT_PROVEN when a relationship whose proof failed would be
 * accepted. It may be in the model and wait for review; an inconclusive one
 * can be accepted.
 */
function assertRelationshipsProven(changing: { kind: string; key: string; checkStatus: string }[], status: ReviewStatus): void {
  if (status !== 'accepted') return;
  const keys = changing.filter(relationshipNotProven).map((r) => r.key);
  if (keys.length === 0) return;
  throw new ConflictException({
    code: 'RELATIONSHIP_NOT_PROVEN',
    message:
      keys.length === 1
        ? `The check of the relationship ${keys[0]} failed on the data source. Fix its columns and check it again, or leave it out.`
        : `The checks of ${keys.length} relationships failed on the data source. Fix their columns and check them again, or leave them out.`,
    details: { keys },
  });
}

/** `If-Match` value: `3`, `"3"` or `W/"3"`. Undefined when absent; 400 when unreadable. */
export function parseModelVersion(header: string | undefined): number | undefined {
  if (header === undefined || header === '') return undefined;
  const m = /^\s*(?:W\/)?"?(\d+)"?\s*$/.exec(header);
  if (!m) {
    throw new HttpException(
      { code: 'INVALID_IF_MATCH', message: 'If-Match must be the model version, for example "3"' },
      HttpStatus.BAD_REQUEST,
    );
  }
  return Number(m[1]);
}

/** 428 when a write that needs `If-Match` came without one. */
export function requireModelVersion(expected: number | undefined): number {
  if (expected === undefined) {
    throw new HttpException(
      { code: 'PRECONDITION_REQUIRED', message: 'If-Match with the model version is required' },
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
  return expected;
}

/** 409 MODEL_VERSION_STALE (with the current version when known). */
export function throwStaleModelVersion(current?: number): never {
  throw new ConflictException({
    code: 'MODEL_VERSION_STALE',
    message: 'The semantic model changed since you loaded it; reload and try again',
    ...(current !== undefined ? { details: { modelVersion: current } } : {}),
  });
}

interface Conflict {
  key: string;
  kind: ElementKind;
  reason: 'referenced' | 'parent_missing' | 'exists';
  keys: string[];
}

/**
 * #533: one row's change. `data` holds what many rows share, so rows with the
 * same `data` are written in one statement; `proposal` is the fragment only
 * this row keeps (a rejected element's).
 */
interface RowChange {
  id: string;
  data: Prisma.SemanticModelElementUncheckedUpdateManyInput;
  proposal?: Prisma.InputJsonValue;
}

/** Ends well before the proxy gives up: any reader of the elements may be the first (#828). */
const FIRST_ROWS_TX_OPTIONS = { maxWait: 10_000, timeout: 40_000 };
const ROWS_MODEL_SELECT = { id: true, status: true, model: true, modelVersion: true } as const;

/**
 * SMQ.5: review state of the datasets, fields, relationships and metrics of a
 * semantic model. The Ossie document stays the source of truth for content;
 * a rejected element leaves the document and keeps its fragment in
 * `proposal`, so accepting it puts it back where it was.
 */
@Injectable()
export class SemanticModelElementsService {
  private readonly logger = new Logger(SemanticModelElementsService.name);
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  // ---------------------------------------------------------------- reads

  /**
   * Rows for a model that has none yet (a model saved before the table
   * existed, or by a path that writes no rows): reconcile once from the
   * document. Origin `generated` when a generation run produced the model,
   * `imported` otherwise.
   */
  async ensureRows(semanticModelId: string): Promise<{ id: string; status: string; model: unknown; modelVersion: number }> {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: ROWS_MODEL_SELECT,
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    // Of a model that is being deleted, the rows that are left are listed and none comes back
    if (!model.model || model.status === 'deleting') return model;
    const count = await this.prisma.semanticModelElement.count({ where: { semanticModelId } });
    if (count > 0) return model;
    const first = await this.prisma
      .$transaction(async (tx) => {
        await lockModelUnlessDeleting(tx, semanticModelId);
        // Read again: another first reader, or a write of the model, may have come before
        const current = (await tx.semanticModel.findUnique({ where: { id: semanticModelId }, select: ROWS_MODEL_SELECT }))!;
        return { current, created: await createFirstRows(tx, semanticModelId) };
      }, FIRST_ROWS_TX_OPTIONS)
      .catch((error: unknown) => {
        // Its deletion began meanwhile: a read still answers, and a write is refused by its own lock
        if (isSemanticModelDeleting(error)) return { current: { ...model, status: 'deleting' }, created: 0 };
        throw isTransactionTimeout(error) ? bulkTimeout() : error;
      });
    if (first.created > 0) this.logger.log(`Model ${semanticModelId}: ${first.created} element rows created from the document`);
    return first.current;
  }

  async list(semanticModelId: string, query: ElementQuery) {
    const { doc, modelVersion } = await this.listStart(semanticModelId, query);
    const where = this.listWhere(semanticModelId, doc, query);
    const [rows, total] = await Promise.all([
      query.sort === 'review' ? this.rowsByReview(where, query) : this.rowsByName(where, query),
      this.prisma.semanticModelElement.count({ where }),
    ]);
    const model = await documentOfRows(this.prisma, semanticModelId, rows);
    const byKey = new Map(extractElements(model).map((e) => [`${e.kind}:${e.key}`, e]));
    const reviewCounts = await this.datasetReviewCounts(semanticModelId, rows);
    const unused = await unusedElements(this.prisma, semanticModelId, model, rows, (r) => byKey.get(`${r.kind}:${r.key}`)?.fragment ?? null);
    return {
      items: rows.map((r) => {
        const el = byKey.get(`${r.kind}:${r.key}`);
        const proposal = r.proposal as unknown as ElementProposal | null;
        const fragment = el?.fragment ?? proposal?.fragment ?? null;
        return {
          id: r.id,
          kind: r.kind,
          key: r.key,
          name: el?.name ?? (fragment && typeof fragment.name === 'string' ? fragment.name : r.key),
          dataset: el?.dataset ?? proposal?.dataset ?? (r.kind === 'dataset' ? r.key : null),
          summary: summarizeFragment(r.kind as ElementKind, fragment),
          origin: r.origin,
          reviewStatus: r.reviewStatus,
          checkStatus: r.checkStatus,
          reasonCode: r.reasonCode,
          evidence: r.evidence,
          provenance: r.provenance,
          review: reviewOf(r, unused.has(r.id)),
          inModel: r.inModel,
          editedByUser: r.editedByUser,
          decidedByUserId: r.decidedByUserId,
          decidedAt: r.decidedAt,
          runId: r.runId,
          updatedAt: r.updatedAt,
          // SMQ.16: a regeneration's version of an accepted or edited element, to compare and apply
          regeneratedProposal: regenerationProposalOf(r)
            ? { runId: (proposal as RegenerationProposal).runId ?? null, summary: summarizeFragment(r.kind as ElementKind, proposal!.fragment) }
            : null,
          // SMQ.12: a dataset's own review state plus its fields', for the dataset list chip
          ...(r.kind === 'dataset' ? { reviewCounts: reviewCounts.get(r.key) } : {}),
        };
      }),
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: totalPagesOf(total, query.pageSize),
      modelVersion,
    };
  }

  private listWhere(semanticModelId: string, doc: unknown, query: ElementQuery): Prisma.SemanticModelElementWhereInput {
    const where = this.whereFor(semanticModelId, doc, query.kind, query);
    return query.source === 'names_only' ? { AND: [where, namesOnlyWhere()] } : where;
  }

  /**
   * What a filter looks up in the document, and the version, read before the
   * rows: a write in between makes the version stale, never the rows. Only a
   * search needs the whole document, which takes a second for a large model.
   */
  private async listStart(semanticModelId: string, query: ElementQuery): Promise<{ doc: unknown; modelVersion: number }> {
    if (!query.q) {
      const [model, first] = await Promise.all([
        this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { modelVersion: true } }),
        this.prisma.semanticModelElement.findFirst({ where: { semanticModelId }, select: { id: true } }),
      ]);
      if (model && first) return { doc: query.dataset ? await relationshipsOfDataset(this.prisma, semanticModelId, query.dataset) : null, modelVersion: model.modelVersion };
    }
    const { model: doc, modelVersion } = await this.ensureRows(semanticModelId);
    return { doc, modelVersion };
  }

  private rowsByName(where: Prisma.SemanticModelElementWhereInput, query: ElementQuery) {
    return this.prisma.semanticModelElement.findMany({
      where,
      orderBy: [{ kind: 'asc' }, { key: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
  }

  /** #1350: what to review first. A row that was deleted in between is left out. */
  private async rowsByReview(where: Prisma.SemanticModelElementWhereInput, query: ElementQuery) {
    const ids = await reviewPage(this.prisma, where, query);
    const byId = new Map((await this.prisma.semanticModelElement.findMany({ where: { id: { in: ids } } })).map((r) => [r.id, r]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  async summary(semanticModelId: string) {
    const model = await this.ensureRows(semanticModelId);
    const groups = await this.prisma.semanticModelElement.groupBy({
      by: ['kind', 'reviewStatus', 'checkStatus'],
      where: { semanticModelId },
      _count: { _all: true },
    });
    const emptyKind = () => ({
      total: 0,
      needs_review: 0,
      accepted: 0,
      rejected: 0,
      checks: { passed: 0, failed: 0, inconclusive: 0, not_checked: 0 },
    });
    const byKind: Record<ElementKind, ReturnType<typeof emptyKind>> = {
      dataset: emptyKind(),
      field: emptyKind(),
      relationship: emptyKind(),
      metric: emptyKind(),
    };
    const totals = emptyKind();
    for (const g of groups) {
      const n = g._count._all;
      for (const bucket of [byKind[g.kind as ElementKind], totals]) {
        bucket.total += n;
        bucket[g.reviewStatus as ReviewStatus] += n;
        bucket.checks[g.checkStatus as keyof typeof bucket.checks] += n;
      }
    }
    return { modelVersion: model.modelVersion, ...totals, byKind };
  }

  // --------------------------------------------------------------- writes

  /** `PATCH /elements/:elementId`. */
  async review(
    semanticModelId: string,
    elementId: string,
    reviewStatus: ReviewStatus,
    expectedVersion: number | undefined,
    userId: string,
  ) {
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId } });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${semanticModelId}`);
    const result = await this.decide(semanticModelId, [row], reviewStatus, expectedVersion, userId, 'single');
    const updated = await this.prisma.semanticModelElement.findUnique({ where: { id: elementId } });
    return { ...result, element: updated };
  }

  /** `GET /elements/:elementId`: one element with its whole fragment and any regenerated version (SMQ.16). */
  async get(semanticModelId: string, elementId: string) {
    const model = await this.ensureRows(semanticModelId);
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId } });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${semanticModelId}`);
    const el = extractElements(model.model).find((e) => e.kind === row.kind && e.key === row.key);
    const unused = await unusedElements(this.prisma, semanticModelId, model.model, [row], () => el?.fragment ?? null);
    const regenerated = regenerationProposalOf(row);
    const proposal = row.proposal as unknown as ElementProposal | null;
    return {
      id: row.id,
      kind: row.kind,
      key: row.key,
      origin: row.origin,
      reviewStatus: row.reviewStatus,
      checkStatus: row.checkStatus,
      reasonCode: row.reasonCode,
      evidence: row.evidence,
      provenance: row.provenance,
      review: reviewOf(row, unused.has(row.id)),
      inModel: row.inModel,
      editedByUser: row.editedByUser,
      decidedByUserId: row.decidedByUserId,
      decidedAt: row.decidedAt,
      runId: row.runId,
      updatedAt: row.updatedAt,
      // The element as it is in the model, or the fragment of a rejected proposal
      fragment: el?.fragment ?? (row.inModel ? null : proposal?.fragment ?? null),
      regeneratedProposal: regenerated ? { runId: regenerated.runId ?? null, fragment: regenerated.fragment } : null,
      modelVersion: model.modelVersion,
    };
  }

  /**
   * `POST /elements/:elementId/proposal` (SMQ.16): apply the regenerated
   * version of an accepted or edited element (it replaces the element, which
   * becomes accepted by this person), or dismiss it (the element stays as it
   * is). Needs `If-Match`; 409 NO_PROPOSAL when the row holds none, and 409
   * RELATIONSHIP_NOT_PROVEN for a version with the same join as the one whose
   * proof failed (#620). Another join is not checked yet. Applying one that
   * changes more than texts needs the connection.
   */
  async resolveProposal(
    semanticModelId: string,
    elementId: string,
    action: 'apply' | 'dismiss',
    expectedVersion: number | undefined,
    person: PersonActor,
  ) {
    const { id: userId } = person;
    const version = this.requireVersion(expectedVersion);
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId } });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${semanticModelId}`);
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, status: true, model: true, modelVersion: true },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    this.checkVersion(model.modelVersion, version);
    const proposal = regenerationProposalOf(row);
    if (!proposal) {
      throw new ConflictException({ code: 'NO_PROPOSAL', message: 'The element has no regenerated version to apply or dismiss' });
    }
    const evidence = (row.evidence && typeof row.evidence === 'object' && !Array.isArray(row.evidence) ? row.evidence : {}) as Record<string, unknown>;
    // #563: only metrics that passed or were inconclusive become a regenerated
    // version. The row takes that check; an older version without one is not checked.
    let check: { checkStatus: 'passed' | 'inconclusive' | 'not_checked'; reasonCode: string | null; evidence: Record<string, unknown> } | null =
      action === 'apply' && row.kind === 'metric'
        ? (proposal.check ?? { checkStatus: 'not_checked', reasonCode: null, evidence: {} })
        : null;
    let stored: unknown = null;
    let checked: CheckedOssieDocument | undefined;
    if (action === 'apply') {
      let doc: unknown;
      try {
        doc = replaceElementFragment(model.model, row.kind as ElementKind, row.key, proposal.fragment);
      } catch (e) {
        if (e instanceof ElementDocumentError) {
          throw new ConflictException({ code: 'ELEMENT_CONFLICT', message: e.message, details: { conflicts: [{ key: row.key, kind: row.kind, reason: e.reason, keys: e.keys }] } });
        }
        throw e;
      }
      checked = this.checkForStore(semanticModelId, doc, 'applying the regenerated version');
      stored = checked.document;
      if (row.kind === 'relationship') {
        // #620: the row's check is about the join it has now. The signature is
        // the join without the cardinality, which no proof depends on.
        const joinIn = (d: unknown) => extractElements(d).find((e) => e.kind === 'relationship' && e.key === row.key)?.signature;
        if (joinIn(model.model) === joinIn(stored)) assertRelationshipsProven([row], 'accepted');
        else check = { checkStatus: 'not_checked', reasonCode: null, evidence: {} };
      }
    }
    const newVersion = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: action === 'apply' ? 'proposal_applied' : 'proposal_dismissed', actorUserId: userId, guard: this.connections.guard(person) }, async () => {
      const bumped = await tx.semanticModel.updateMany({
        where: { id: semanticModelId, modelVersion: version },
        data: {
          modelVersion: { increment: 1 },
          ...(checked
            ? { model: stored as Prisma.InputJsonValue, ...computeModelStats(stored as Record<string, unknown>), ...ossieSpecColumns(checked) }
            : {}),
        },
      });
      if (bumped.count === 0) this.stale();
      await tx.semanticModelElement.update({
        where: { id: row.id },
        data: {
          proposal: Prisma.DbNull,
          evidence: { ...(check ? check.evidence : evidence), regeneration: { status: action === 'apply' ? 'proposal_applied' : 'proposal_dismissed', runId: proposal.runId ?? null } } as Prisma.InputJsonValue,
          ...(check ? { checkStatus: check.checkStatus, reasonCode: check.reasonCode } : {}),
          ...(action === 'apply'
            ? {
                reviewStatus: 'accepted' as const,
                editedByUser: false,
                origin: 'generated' as const,
                // #1348: it was of the version that this one replaces
                provenance: Prisma.DbNull,
                decidedAt: new Date(),
                decidedByUser: { connect: { id: userId } },
              }
            : {}),
        },
      });
      if (checked) await syncElements(tx, semanticModelId, model.model, stored, { origin: 'user' });
      return version + 1;
    }));
    announceModelChange(this.events, semanticModelId, userId);
    await this.audit(userId, semanticModelId, {
      action: action === 'apply' ? 'apply_proposal' : 'dismiss_proposal',
      count: 1,
      elementIds: [row.id],
      keys: [row.key],
      runId: proposal.runId ?? null,
      documentChanged: action === 'apply',
      modelVersion: newVersion,
    });
    this.logger.log(`Model ${semanticModelId}: regenerated version of ${row.kind} ${row.key} ${action === 'apply' ? 'applied' : 'dismissed'} (version ${newVersion})`);
    const element = await this.prisma.semanticModelElement.findUnique({ where: { id: row.id } });
    return { action, modelVersion: newVersion, element };
  }

  /**
   * `POST /elements/bulk`. #466: `filter.kind` and `filter.reviewStatus` take
   * several values, `includeFailedChecks` widens a filtered accept, and
   * `dryRun` returns the counts that would be applied without writing.
   */
  async bulk(semanticModelId: string, body: BulkElementsBody, expectedVersion: number | undefined, person: PersonActor) {
    const { id: userId } = person;
    const model = await this.ensureRows(semanticModelId);
    if (body.action === 'add_synonyms') {
      return this.addSynonyms(semanticModelId, body.items ?? [], expectedVersion, person);
    }
    if (body.action === 'delete_rejected') {
      return this.deleteRejected(semanticModelId, body, expectedVersion, userId);
    }
    const status: ReviewStatus = body.action === 'accept' ? 'accepted' : 'rejected';
    const { rows, excluded } = await this.bulkTargets(semanticModelId, model.model, body);
    const changing = changingRows(rows, status);
    const counts = countByKind(changing);
    if (body.dryRun) {
      // No write, so no If-Match needed; a stale one still answers 409
      if (expectedVersion !== undefined) this.checkVersion(model.modelVersion, expectedVersion);
      // Nor are there counts for a request that would be refused (#563)
      assertMetricsRun(changing, status);
      assertRelationshipsProven(changing, status);
      return { dryRun: true as const, modelVersion: model.modelVersion, counts, excluded };
    }
    const result = await this.decide(semanticModelId, rows, status, expectedVersion, userId, 'bulk', {
      counts,
      excluded,
      includeFailedChecks: body.includeFailedChecks === true,
    });
    return { dryRun: false as const, ...result, counts, excluded };
  }

  /**
   * The rows a bulk accept or reject applies to. With ids: those rows (of the
   * kinds given). With a filter, an accept takes rows still to review
   * (`reviewStatus`, default `needs_review`) and never a rejected one, nor a
   * field or metric that left the model with a rejected dataset; without
   * `includeFailedChecks` it takes only rows with no failed or inconclusive
   * check (relationships and metrics: passed; datasets and fields, which
   * have no check: passed or not checked). A metric that does not run on the
   * warehouse is left out either way (#563), and so is a relationship whose
   * proof failed (#620).
   */
  private async bulkTargets(
    semanticModelId: string,
    doc: unknown,
    body: BulkElementsBody,
  ): Promise<{ rows: SemanticModelElement[]; excluded: BulkExcluded }> {
    const excluded: BulkExcluded = { failedChecks: 0, rejected: 0 };
    const { kind: filterKind, reviewStatus, status, ...rest } = body.filter ?? {};
    const kinds = (body.kind ?? filterKind) as ElementKind[] | undefined;
    if (body.ids) {
      const where: Prisma.SemanticModelElementWhereInput = {
        semanticModelId,
        id: { in: body.ids },
        ...(kinds ? { kind: { in: kinds } } : {}),
      };
      return { rows: await this.prisma.semanticModelElement.findMany({ where }), excluded };
    }
    const statuses = (reviewStatus ?? (status ? [status] : undefined)) as ReviewStatus[] | undefined;
    if (body.action === 'reject') {
      const where = this.whereFor(semanticModelId, doc, kinds, { ...rest, statuses });
      return { rows: await this.prisma.semanticModelElement.findMany({ where }), excluded };
    }
    const wanted = new Set<ReviewStatus>((statuses ?? ['needs_review']).filter((s) => s !== 'rejected'));
    const scope = await this.prisma.semanticModelElement.findMany({
      where: this.whereFor(semanticModelId, doc, kinds, rest),
    });
    const rows: SemanticModelElement[] = [];
    for (const r of scope) {
      if (r.reviewStatus === 'rejected') {
        excluded.rejected += 1;
        continue;
      }
      if (!wanted.has(r.reviewStatus as ReviewStatus)) continue;
      const proposal = r.proposal as unknown as ElementProposal | null;
      if (!r.inModel && !proposal?.fragment) {
        // Left the model with its rejected dataset: it stays out with it
        excluded.rejected += 1;
        continue;
      }
      if (metricDoesNotRun(r) || relationshipNotProven(r) || (!body.includeFailedChecks && !checksAllowAccept(r))) {
        excluded.failedChecks += 1;
        continue;
      }
      rows.push(r);
    }
    return { rows, excluded };
  }

  /**
   * Apply one review status to rows: reject removes in-model elements from
   * the document and keeps their fragment; accept (or back to needs_review)
   * puts a rejected proposal back. All or nothing: any conflict refuses the
   * whole request with the keys involved.
   */
  private async decide(
    semanticModelId: string,
    targets: SemanticModelElement[],
    status: ReviewStatus,
    expectedVersion: number | undefined,
    userId: string,
    mode: 'single' | 'bulk',
    auditExtra: Record<string, unknown> = {},
  ) {
    const version = this.requireVersion(expectedVersion);
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, status: true, model: true, modelVersion: true },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    this.checkVersion(model.modelVersion, version);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });

    const changing = changingRows(targets, status);
    if (changing.length === 0) {
      return { changed: 0, modelVersion: model.modelVersion, keys: [] as string[] };
    }
    assertMetricsRun(changing, status);
    assertRelationshipsProven(changing, status);

    const before = model.model;
    let doc: unknown = model.model;
    const changes: RowChange[] = [];
    const conflicts: Conflict[] = [];
    const decided = { decidedAt: new Date(), decidedByUserId: userId };
    const allRows =
      status === 'rejected'
        ? await this.prisma.semanticModelElement.findMany({
            where: { semanticModelId, inModel: true },
            select: { id: true, kind: true, key: true },
          })
        : [];
    const rowIdByKey = new Map(allRows.map((r) => [`${r.kind}:${r.key}`, r.id]));

    if (status === 'rejected') {
      const batchDatasets = new Set(changing.filter((r) => r.kind === 'dataset').map((r) => r.key));
      const changingIds = new Set(changing.map((r) => r.id));
      const ordered = [...changing].sort((a, b) => REJECT_ORDER[a.kind as ElementKind] - REJECT_ORDER[b.kind as ElementKind]);
      for (const row of ordered) {
        const kind = row.kind as ElementKind;
        if (!row.inModel) {
          changes.push({ id: row.id, data: { reviewStatus: 'rejected', ...decided } });
          continue;
        }
        // A field's dataset key reference is no conflict when the dataset leaves too
        const refs = referencesTo(doc, kind, row.key).filter((k) => !(kind === 'field' && batchDatasets.has(k)));
        if (refs.length > 0) {
          conflicts.push({ key: row.key, kind, reason: 'referenced', keys: refs });
          continue;
        }
        try {
          const children = kind === 'dataset' ? childKeys(doc, row.key) : [];
          const removed = removeElement(doc, kind, row.key);
          doc = removed.document;
          changes.push({
            id: row.id,
            data: { reviewStatus: 'rejected', inModel: false, ...decided },
            proposal: removed.proposal as unknown as Prisma.InputJsonValue,
          });
          // Fields and metrics of a rejected dataset leave with it; their rows stay, out of the model
          for (const c of children) {
            const id = rowIdByKey.get(`${c.kind}:${c.key}`);
            if (id && !changingIds.has(id)) changes.push({ id, data: { inModel: false } });
          }
        } catch (e) {
          this.collectDocumentError(e, row, conflicts);
        }
      }
    } else {
      const ordered = [...changing].sort((a, b) => ACCEPT_ORDER[a.kind as ElementKind] - ACCEPT_ORDER[b.kind as ElementKind]);
      for (const row of ordered) {
        const kind = row.kind as ElementKind;
        if (row.inModel) {
          changes.push({ id: row.id, data: { reviewStatus: status, ...decided } });
          continue;
        }
        const proposal = row.proposal as unknown as ElementProposal | null;
        if (!proposal || !proposal.fragment) {
          // A field or metric of a rejected dataset: the dataset comes back first
          const dataset = row.key.includes('::') ? row.key.split('::')[0] : row.key.split('.')[0];
          conflicts.push({ key: row.key, kind, reason: 'parent_missing', keys: [dataset] });
          continue;
        }
        try {
          doc = insertElement(doc, proposal);
          changes.push({
            id: row.id,
            data: { reviewStatus: status, inModel: true, proposal: Prisma.DbNull, ...decided },
          });
        } catch (e) {
          this.collectDocumentError(e, row, conflicts);
        }
      }
    }

    if (conflicts.length > 0) {
      const referenced = conflicts.every((c) => c.reason === 'referenced');
      throw new ConflictException({
        code: referenced ? 'ELEMENT_REFERENCED' : 'ELEMENT_CONFLICT',
        message: referenced
          ? 'Other elements of the model use this element; change or reject them first'
          : 'The element cannot be restored while the elements it needs are not in the model',
        details: { conflicts },
      });
    }

    const docChanged = doc !== before;
    let stored: unknown = doc;
    let checked: CheckedOssieDocument | undefined;
    if (docChanged) {
      checked = this.checkForStore(semanticModelId, doc, 'this change');
      stored = checked.document;
    }

    const newVersion = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: mode === 'single' ? 'element_reviewed' : 'bulk_reviewed', actorUserId: userId, guard: 'review' }, async () => {
      const bumped = await tx.semanticModel.updateMany({
        where: { id: semanticModelId, modelVersion: version },
        data: {
          modelVersion: { increment: 1 },
          ...(docChanged
            ? {
                model: stored as Prisma.InputJsonValue,
                ...computeModelStats(stored as Record<string, unknown>),
                ...(checked ? ossieSpecColumns(checked) : {}),
              }
            : {}),
        },
      });
      if (bumped.count === 0) this.stale();
      // #533: rows that take the same data are one statement, however many they are
      for (const group of groupByData(changes)) {
        for (const ids of chunked(group.ids)) {
          await tx.semanticModelElement.updateMany({ where: { semanticModelId, id: { in: ids } }, data: group.data });
        }
      }
      // The fragment a rejected element keeps is its own: one write per row
      for (const c of changes) {
        if (c.proposal === undefined) continue;
        await tx.semanticModelElement.update({ where: { id: c.id }, data: { proposal: c.proposal } });
      }
      if (docChanged) {
        await syncElements(tx, semanticModelId, before, stored, { origin: 'user' });
      }
      return version + 1;
    }));
    announceModelChange(this.events, semanticModelId, userId);

    const keys = changing.map((r) => r.key);
    await this.audit(userId, semanticModelId, {
      action: mode === 'single' ? 'review' : status === 'accepted' ? 'bulk_accept' : status === 'rejected' ? 'bulk_reject' : 'bulk_needs_review',
      reviewStatus: status,
      count: changing.length,
      elementIds: changing.slice(0, AUDIT_KEYS).map((r) => r.id),
      keys: keys.slice(0, AUDIT_KEYS),
      documentChanged: docChanged,
      modelVersion: newVersion,
      ...auditExtra,
    });
    this.logger.log(`Model ${semanticModelId}: ${changing.length} element(s) set to ${status} (version ${newVersion})`);
    return { changed: changing.length, modelVersion: newVersion, keys };
  }

  /**
   * Delete rejected proposals (and the fields and metrics that left the model
   * with a rejected dataset). The document is not touched: a rejected element
   * is already out of it.
   */
  private async deleteRejected(
    semanticModelId: string,
    body: BulkElementsBody,
    expectedVersion: number | undefined,
    userId: string,
  ) {
    const version = this.requireVersion(expectedVersion);
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { status: true, modelVersion: true },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    this.checkVersion(model.modelVersion, version);

    const kinds = body.kind ?? body.filter?.kind;
    const rejected = await this.prisma.semanticModelElement.findMany({
      where: {
        semanticModelId,
        reviewStatus: 'rejected',
        inModel: false,
        ...(kinds ? { kind: { in: kinds } } : {}),
        ...(body.ids ? { id: { in: body.ids } } : {}),
      },
      select: { id: true, kind: true, key: true },
    });
    const datasets = rejected.filter((r) => r.kind === 'dataset').map((r) => r.key);
    const orphans = datasets.length
      ? await this.prisma.semanticModelElement.findMany({
          where: {
            semanticModelId,
            inModel: false,
            reviewStatus: { not: 'rejected' },
            OR: datasets.flatMap((d) => [{ key: { startsWith: `${d}.` } }, { key: { startsWith: `${d}::` } }]),
          },
          select: { id: true, kind: true, key: true },
        })
      : [];
    const ids = [...rejected, ...orphans].map((r) => r.id);
    if (ids.length === 0) return { deleted: 0, modelVersion: model.modelVersion, keys: [] as string[] };

    const newVersion = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: 'rejected_deleted', actorUserId: userId, guard: 'review' }, async () => {
      const bumped = await tx.semanticModel.updateMany({
        where: { id: semanticModelId, modelVersion: version },
        data: { modelVersion: { increment: 1 } },
      });
      if (bumped.count === 0) this.stale();
      // inModel false again in the filter: never a row of an element in the document
      for (const part of chunked(ids)) {
        await tx.semanticModelElement.deleteMany({ where: { semanticModelId, id: { in: part }, inModel: false } });
      }
      return version + 1;
    }));
    announceModelChange(this.events, semanticModelId, userId);
    const keys = rejected.map((r) => r.key);
    await this.audit(userId, semanticModelId, {
      action: 'delete_rejected',
      count: ids.length,
      rejectedCount: rejected.length,
      elementIds: ids.slice(0, AUDIT_KEYS),
      keys: keys.slice(0, AUDIT_KEYS),
      documentChanged: false,
      modelVersion: newVersion,
    });
    this.logger.log(`Model ${semanticModelId}: ${ids.length} rejected element row(s) deleted`);
    return { deleted: ids.length, modelVersion: newVersion, keys };
  }

  /**
   * `POST /elements/bulk` action `add_synonyms` (SMS.4, #463): append
   * synonyms to field elements in one write, all or nothing. Each synonym is
   * trimmed and dropped when it equals (by `synonymKey`) an existing synonym,
   * the raw field name or an earlier one of the request; a field keeps at
   * most `MAX_SYNONYMS`. Every changed field is marked edited by a person, as
   * an edit through PATCH marks it; its review status does not change. The
   * document passes the same structural and Ossie checks as any write, and
   * the model version rises once. 404 for an unknown element, 400 for one
   * that is not a field, 409 for a rejected one or one not in the model.
   */
  private async addSynonyms(
    semanticModelId: string,
    items: Array<{ elementId: string; synonyms: string[] }>,
    expectedVersion: number | undefined,
    person: PersonActor,
  ) {
    const { id: userId } = person;
    const version = this.requireVersion(expectedVersion);
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, status: true, model: true, modelVersion: true },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    this.checkVersion(model.modelVersion, version);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });

    // One entry per element, in request order (a repeated id adds its synonyms after the first)
    const wanted = new Map<string, string[]>();
    for (const it of items) wanted.set(it.elementId, [...(wanted.get(it.elementId) ?? []), ...it.synonyms]);
    const ids = [...wanted.keys()];
    const rows = await this.prisma.semanticModelElement.findMany({
      where: { semanticModelId, id: { in: ids } },
      select: { id: true, kind: true, key: true, inModel: true, reviewStatus: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new NotFoundException({
        code: 'ELEMENT_NOT_FOUND',
        message: 'Some elements are not in this semantic model',
        details: { elementIds: unknown.slice(0, AUDIT_KEYS) },
      });
    }
    const notFields = rows.filter((r) => r.kind !== 'field');
    if (notFields.length > 0) {
      throw new HttpException(
        { code: 'NOT_A_FIELD', message: 'Synonyms can be added to fields only', details: { elementIds: notFields.slice(0, AUDIT_KEYS).map((r) => r.id) } },
        HttpStatus.BAD_REQUEST,
      );
    }

    const before = model.model;
    const doc = JSON.parse(JSON.stringify(before));
    const def = definitionOf(doc);
    const fieldOf = (key: string): Record<string, any> | undefined => {
      const { dataset, name } = splitChildKey('field', key);
      const ds = (Array.isArray(def?.datasets) ? def!.datasets : []).find((d: any) => d && typeof d === 'object' && d.name === dataset);
      return Array.isArray(ds?.fields) ? ds.fields.find((f: any) => f && typeof f === 'object' && f.name === name) : undefined;
    };
    const outOfModel = rows.filter((r) => !r.inModel || r.reviewStatus === 'rejected' || !fieldOf(r.key));
    if (outOfModel.length > 0) {
      throw new ConflictException({
        code: 'ELEMENT_NOT_IN_MODEL',
        message: 'Some fields are rejected or not in the model document',
        details: { elementIds: outOfModel.slice(0, AUDIT_KEYS).map((r) => r.id), keys: outOfModel.slice(0, AUDIT_KEYS).map((r) => r.key) },
      });
    }

    const tally = { requested: 0, added: 0, duplicates: 0, overCap: 0 };
    const changed: Array<{ id: string; key: string; added: number; synonyms: string[] }> = [];
    for (const id of ids) {
      const row = byId.get(id)!;
      const field = fieldOf(row.key)!;
      const ctx = field.ai_context;
      const current: string[] =
        ctx && typeof ctx === 'object' && !Array.isArray(ctx) && Array.isArray(ctx.synonyms)
          ? ctx.synonyms.filter((x: unknown): x is string => typeof x === 'string')
          : [];
      const seen = new Set([synonymKey(field.name), ...current.map(synonymKey)]);
      const next = [...current];
      let added = 0;
      for (const raw of wanted.get(id)!) {
        tally.requested += 1;
        const text = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_SYNONYM_LENGTH);
        const k = synonymKey(text);
        if (!k || seen.has(k)) {
          tally.duplicates += 1;
          continue;
        }
        if (next.length >= MAX_SYNONYMS) {
          tally.overCap += 1;
          continue;
        }
        seen.add(k);
        next.push(text);
        added += 1;
      }
      if (added === 0) continue;
      tally.added += added;
      field.ai_context =
        ctx && typeof ctx === 'object' && !Array.isArray(ctx)
          ? { ...ctx, synonyms: next }
          : typeof ctx === 'string' && ctx.trim() !== ''
            ? { instructions: ctx, synonyms: next }
            : { synonyms: next };
      changed.push({ id, key: row.key, added, synonyms: next });
    }

    const counts: BulkCounts = { dataset: 0, field: changed.length, relationship: 0, metric: 0, total: changed.length };
    if (changed.length === 0) {
      return { action: 'add_synonyms' as const, changed: 0, modelVersion: model.modelVersion, keys: [] as string[], counts, synonyms: tally, fields: [] };
    }

    const checked = this.checkForStore(semanticModelId, doc, 'adding synonyms');
    const stored = checked.document;
    const changedIds = changed.map((c) => c.id);
    const newVersion = await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: 'synonyms_added', actorUserId: userId, guard: this.connections.guard(person) }, async () => {
      await this.storeDocument(tx, semanticModelId, version, checked);
      // As a PATCH edit: rows follow the document and changed elements read edited
      await syncElements(tx, semanticModelId, before, stored, { origin: 'user', markEdits: true });
      for (const part of chunked(changedIds)) {
        await tx.semanticModelElement.updateMany({ where: { semanticModelId, id: { in: part } }, data: { editedByUser: true } });
      }
      return version + 1;
    }));
    announceModelChange(this.events, semanticModelId, userId);

    const keys = changed.map((c) => c.key);
    await this.audit(userId, semanticModelId, {
      action: 'add_synonyms',
      count: changed.length,
      elementIds: changedIds.slice(0, AUDIT_KEYS),
      keys: keys.slice(0, AUDIT_KEYS),
      requested: tally.requested,
      added: tally.added,
      duplicates: tally.duplicates,
      overCap: tally.overCap,
      documentChanged: true,
      modelVersion: newVersion,
    });
    this.logger.log(
      `Model ${semanticModelId}: ${tally.added} synonym(s) added to ${changed.length} field(s), ${tally.duplicates} duplicate(s) and ` +
        `${tally.overCap} over the cap dropped (version ${newVersion})`,
    );
    return {
      action: 'add_synonyms' as const,
      changed: changed.length,
      modelVersion: newVersion,
      keys,
      counts,
      synonyms: tally,
      fields: changed.map((c) => ({ elementId: c.id, key: c.key, added: c.added, synonyms: c.synonyms })),
    };
  }

  /**
   * #561: remove a wrong `dimension.is_time` from the given fields
   * (`dataset.field`) in one write. Called only by the maintenance command
   * (`TimeFlagFixService`), which decides the fields; there is no route.
   *
   * The same path as any document write: structural and Ossie checks, the
   * version check in the update itself, stats and spec columns, element rows
   * in step. Unlike a person's edit it does not mark the fields edited: that
   * mark would protect them from the next regeneration. Review status and
   * decision do not change. Writes nothing when no field holds the flag.
   * The audit entry (no actor) holds ids and counts only.
   */
  async clearTimeFlags(
    semanticModelId: string,
    keys: readonly string[],
    expectedVersion: number,
    counts: { kept: number; left: number },
  ): Promise<{ cleared: number; modelVersion: number }> {
    const model = await this.ensureRows(semanticModelId);
    assertModelNotDeleting(model);
    this.checkVersion(model.modelVersion, expectedVersion);
    const { document, cleared } = clearTimeFlagsInDocument(model.model, keys);
    if (cleared.length === 0) return { cleared: 0, modelVersion: model.modelVersion };

    const checked = this.checkForStore(semanticModelId, document, 'clearing time flags');
    const newVersion = expectedVersion + 1;
    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: 'maintenance', actorUserId: null, guard: 'system' }, async () => {
      await this.storeDocument(tx, semanticModelId, expectedVersion, checked);
      await syncElements(tx, semanticModelId, model.model, checked.document, { origin: 'imported' });
      const rows = await tx.semanticModelElement.findMany({
        where: { semanticModelId, kind: 'field', key: { in: cleared.slice(0, AUDIT_KEYS) } },
        select: { id: true },
      });
      await tx.auditEvent.create({
        data: {
          actorUserId: null,
          action: 'semantic_model.time_flags_cleared',
          targetType: 'semantic_model',
          targetId: semanticModelId,
          meta: {
            semanticModelId,
            elementIds: rows.map((r) => r.id),
            cleared: cleared.length,
            kept: counts.kept,
            left: counts.left,
            modelVersion: newVersion,
          } as Prisma.InputJsonValue,
        },
      });
    }));
    announceModelChange(this.events, semanticModelId, null);
    this.logger.log(`Model ${semanticModelId}: ${cleared.length} time flag(s) cleared (version ${newVersion})`);
    return { cleared: cleared.length, modelVersion: newVersion };
  }

  // -------------------------------------------------------------- helpers

  /**
   * Store a checked document: version bump, stats and spec columns. First in
   * its transaction, so that it holds the model before a row is written. The
   * version check and the write are one statement; 409 when it matches no row.
   */
  async storeDocument(tx: Prisma.TransactionClient, semanticModelId: string, version: number, checked: CheckedOssieDocument) {
    await lockModelUnlessDeleting(tx, semanticModelId);
    const bumped = await tx.semanticModel.updateMany({
      where: { id: semanticModelId, modelVersion: version },
      data: {
        modelVersion: { increment: 1 },
        model: checked.document as Prisma.InputJsonValue,
        ...computeModelStats(checked.document as Record<string, unknown>),
        ...ossieSpecColumns(checked),
      },
    });
    if (bumped.count === 0) this.stale();
  }

  /**
   * The structural checks and the Ossie schema check a document passes before
   * it is stored (422 MODEL_INVALID or OSSIE_SCHEMA_INVALID); returns the
   * normalized copy to store.
   */
  checkForStore(semanticModelId: string, doc: unknown, what: string): CheckedOssieDocument {
    const copy = JSON.parse(JSON.stringify(doc));
    const validation = validateAndFixModel(copy);
    if (!validation.isValid) {
      throw new UnprocessableEntityException({
        code: 'MODEL_INVALID',
        message: `The semantic model would not be valid after ${what}`,
        details: {
          problems: validation.fatalProblems.map((p) => ({ ...p, code: 'structural' })),
          fatalIssues: validation.fatalIssues,
        },
      });
    }
    // The document must also stay valid against the Ossie schema (SMQ.4):
    // normalize, validate, and store the normalized copy with its spec columns
    const checked = checkOssieDocument(copy);
    if (!checked.schema.valid) {
      this.logger.warn(`Model ${semanticModelId}: change refused, ${checked.schema.problems.length} Ossie schema problem(s)`);
      throw new UnprocessableEntityException({
        code: 'OSSIE_SCHEMA_INVALID',
        message: `The semantic model would not match the Ossie ${checked.schema.specVersion} schema after ${what}`,
        details: {
          specVersion: checked.schema.specVersion,
          problems: checked.schema.problems,
          truncated: checked.schema.truncated,
        },
      });
    }
    return checked;
  }

  /**
   * SMQ.12: review counts of each dataset on a page, the dataset row and its
   * field rows together (one query for the page, never the whole model).
   */
  private async datasetReviewCounts(semanticModelId: string, rows: SemanticModelElement[]) {
    const datasets = rows.filter((r) => r.kind === 'dataset');
    const out = new Map<string, { total: number; needs_review: number; accepted: number; rejected: number }>();
    if (datasets.length === 0) return out;
    for (const d of datasets) {
      out.set(d.key, { total: 1, needs_review: 0, accepted: 0, rejected: 0 });
      out.get(d.key)![d.reviewStatus as ReviewStatus] += 1;
    }
    const fields = await this.prisma.semanticModelElement.findMany({
      where: { semanticModelId, kind: 'field', OR: datasets.map((d) => ({ key: { startsWith: `${d.key}.` } })) },
      select: { key: true, reviewStatus: true },
    });
    for (const f of fields) {
      const counts = out.get(f.key.slice(0, f.key.indexOf('.')));
      if (!counts) continue;
      counts.total += 1;
      counts[f.reviewStatus as ReviewStatus] += 1;
    }
    return out;
  }

  /**
   * SMQ.12: datasets and fields whose name, display name, description or
   * synonyms contain the search text. A field that matches also finds its
   * dataset, so the dataset list answers "search over datasets and fields".
   */
  private contentMatches(elements: DocElement[], q: string): { datasets: string[]; fields: string[] } {
    const datasets = new Set<string>();
    const fields: string[] = [];
    for (const e of elements) {
      if (e.kind !== 'dataset' && e.kind !== 'field') continue;
      const f = e.fragment as Record<string, any>;
      const ctx = f.ai_context && typeof f.ai_context === 'object' ? f.ai_context : null;
      const label = e.kind === 'dataset' ? datasetLabel(f) : f.label;
      const texts = [
        e.name,
        typeof label === 'string' ? label : '',
        typeof f.description === 'string' ? f.description : '',
        ...(Array.isArray(ctx?.synonyms) ? ctx.synonyms.filter((s: unknown) => typeof s === 'string') : []),
      ];
      if (!texts.some((t) => t.toLowerCase().includes(q))) continue;
      if (e.kind === 'field') fields.push(e.key);
      if (e.dataset) datasets.add(e.dataset);
    }
    return { datasets: [...datasets], fields };
  }

  private whereFor(
    semanticModelId: string,
    doc: unknown,
    kind: ElementKind | ElementKind[] | undefined,
    filter: {
      status?: ReviewStatus;
      statuses?: ReviewStatus[];
      check?: string | string[];
      origin?: string[];
      q?: string;
      dataset?: string;
    },
  ): Prisma.SemanticModelElementWhereInput {
    const and: Prisma.SemanticModelElementWhereInput[] = [{ semanticModelId }];
    const kinds = kind === undefined ? undefined : Array.isArray(kind) ? kind : [kind];
    const hasKind = (k: ElementKind) => !kinds || kinds.includes(k);
    if (kinds) and.push(kinds.length === 1 ? { kind: kinds[0] } : { kind: { in: kinds } });
    if (filter.status) and.push({ reviewStatus: filter.status });
    if (filter.statuses) and.push({ reviewStatus: { in: filter.statuses } });
    if (filter.check) {
      const checks = Array.isArray(filter.check) ? filter.check : [filter.check];
      and.push(checks.length === 1 ? { checkStatus: checks[0] as any } : { checkStatus: { in: checks as any } });
    }
    if (filter.origin) and.push({ origin: { in: filter.origin as any } });
    if (filter.q) {
      // The key, or (SMQ.11) the question a metric in the document answers
      const q = filter.q.toLowerCase();
      const elements = extractElements(doc);
      const byQuestion = elements
        .filter((e) => e.kind === 'metric' && hasKind('metric'))
        .filter((e) => metricContext(e.fragment).question?.toLowerCase().includes(q))
        .map((e) => e.key);
      // SMQ.13: a relationship by the datasets and columns it joins
      const byJoin = elements
        .filter((e) => e.kind === 'relationship' && hasKind('relationship'))
        .filter((e) =>
          [e.fragment.from, e.fragment.to, ...(Array.isArray(e.fragment.from_columns) ? e.fragment.from_columns : []), ...(Array.isArray(e.fragment.to_columns) ? e.fragment.to_columns : [])]
            .some((v) => typeof v === 'string' && v.toLowerCase().includes(q)),
        )
        .map((e) => e.key);
      const content = this.contentMatches(elements, q);
      and.push({
        OR: [
          { key: { contains: filter.q, mode: 'insensitive' } },
          ...(byQuestion.length > 0 ? [{ kind: 'metric' as const, key: { in: byQuestion } }] : []),
          ...(byJoin.length > 0 ? [{ kind: 'relationship' as const, key: { in: byJoin } }] : []),
          ...(content.datasets.length > 0 ? [{ kind: 'dataset' as const, key: { in: content.datasets } }] : []),
          ...(content.fields.length > 0 ? [{ kind: 'field' as const, key: { in: content.fields } }] : []),
        ],
      });
    }
    if (filter.dataset) {
      const d = filter.dataset;
      const relationshipNames = extractElements(doc)
        .filter((e) => e.kind === 'relationship' && (e.fragment.from === d || e.fragment.to === d))
        .map((e) => e.key);
      and.push({
        OR: [
          { kind: 'dataset', key: d },
          { kind: 'field', key: { startsWith: `${d}.` } },
          { kind: 'metric', key: { startsWith: `${d}::` } },
          { kind: 'relationship', key: { in: relationshipNames } },
          { kind: 'relationship', inModel: false, proposal: { path: ['fragment', 'from'], equals: d } },
          { kind: 'relationship', inModel: false, proposal: { path: ['fragment', 'to'], equals: d } },
        ],
      });
    }
    return { AND: and };
  }

  private collectDocumentError(e: unknown, row: SemanticModelElement, conflicts: Conflict[]) {
    if (e instanceof ElementDocumentError) {
      conflicts.push({
        key: row.key,
        kind: row.kind as ElementKind,
        reason: e.reason === 'parent_missing' || e.reason === 'exists' ? e.reason : 'referenced',
        keys: e.keys,
      });
      return;
    }
    throw e;
  }

  private requireVersion(expected: number | undefined): number {
    return requireModelVersion(expected);
  }

  private checkVersion(current: number, expected: number) {
    if (current !== expected) this.stale(current);
  }

  private stale(current?: number): never {
    throwStaleModelVersion(current);
  }

  private async audit(userId: string, semanticModelId: string, meta: Record<string, unknown>) {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.element_reviewed',
        targetType: 'semantic_model',
        targetId: semanticModelId,
        meta: { semanticModelId, ...meta } as Prisma.InputJsonValue,
      },
    });
  }
}
