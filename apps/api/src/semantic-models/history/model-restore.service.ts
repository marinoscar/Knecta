import { HttpException, HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { versionsAfter } from '../../change-history/change-reads';
import { loadState } from '../../change-history/change-store';
import type { ChangeMeta, HistoryState } from '../../change-history/change-types';
import { diffStatesYielding } from '../../change-history/diff';
import { answered } from '../../change-history/history-read.service';
import { versionViewOf, type HistoryVersionView } from '../../change-history/history-view';
import { openModelHistory, readModelState, withModelHistory, type ModelChangeMeta } from '../../change-history/model-history';
import { documentFromState } from '../../change-history/model-state';
import { resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { RateLimiter } from '../../oauth/rate-limiter';
import { countsOf, type RestoreCounts } from '../../ontologies/business/business-restore';
import { readUsersOfChange, type ElementUsers } from '../../ontologies/field-dependents';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { ModelConnections } from '../access/model-connections';
import type { ModelSide } from '../access/model-structure';
import type { CheckedOssieDocument } from '../agent/osi/ossie-document';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';
import { chunked, CREATE_CHUNK_SIZE, groupByData, runBulkTransaction } from '../elements/element-batch';
import type { ElementProposal } from '../elements/element-document';
import { SemanticModelElementsService, requireModelVersion, throwStaleModelVersion } from '../elements/semantic-model-elements.service';
import { checkChangedQueries } from '../interchange/import-queries';
import { announceModelChange } from '../semantic-model-events';
import { assertNoLiveRun } from '../semantic-model-removal';
import { MODEL_SOURCES_INCLUDE, sourcesToRead, type ModelSource } from '../sources/source-rows';
import { ontologiesOutOfDate, type OutOfDateOntology } from '../utils/ontologies-out-of-date';
import { goalOf, peopleOf, returningLineages, rowWritesOf, touchedOf, type RowWrites } from './model-restore-plan';
import { NONE_HIDDEN, visibleUsers, type HiddenImpact } from './restore-impact';
import { missingSourcesOf, refusal, refusalException, refusalOf, refusalsOfQueries, type RestoreRefusal } from './restore-refusals';

/** Restores per user per minute, dry runs included. */
const RESTORES_PER_MINUTE = 10;
/** Most undone versions that a dry run lists; `undoneTotal` counts all. */
const MAX_UNDONE = 50;

export interface ModelRestoreImpact {
  /** Nothing runs on the warehouse, and no other element changes: the counts have them all. */
  check: null;
  dependents: never[];
  verifiedQueries: ElementUsers['verifiedQueries'];
  concepts: (ElementUsers['concepts'][number] & { effect: 'not_connected' })[];
  ontologiesOutOfDate: OutOfDateOntology[];
  /** Those of ontologies the person does not reach. */
  hidden: HiddenImpact;
  warnings: { code: 'CHECK_NOT_RUN' | 'MAPPING_TARGET_MISSING'; message: string; details: Record<string, number> }[];
}

export interface ModelRestorePreview {
  canRestore: boolean;
  refusals: RestoreRefusal[];
  fromVersion: number;
  nextVersion: number;
  undone: HistoryVersionView[];
  undoneTotal: number;
  counts: RestoreCounts;
  impact: ModelRestoreImpact;
}

export interface RestoredModel {
  version: number;
  counts: RestoreCounts;
  impact: ModelRestoreImpact;
}

/** What the restore would do. `write` is null when it is refused. */
interface Plan {
  refusals: RestoreRefusal[];
  counts: RestoreCounts;
  impact: ModelRestoreImpact;
  write: { checked: CheckedOssieDocument; rows: RowWrites; lineages: ChangeMeta['lineages'] } | null;
}

/** Refused before there is anything to compare. */
const refused = (why: RestoreRefusal): Plan => ({
  refusals: [why],
  counts: {},
  impact: { check: null, dependents: [], verifiedQueries: [], concepts: [], ontologiesOutOfDate: [], hidden: NONE_HIDDEN, warnings: [] },
  write: null,
});

/** A state as the comparison of the structure reads it. */
const sideOf = (document: unknown, state: HistoryState): ModelSide => ({
  document,
  rejected: [...state.items.values()].flatMap(({ side: { row } }) => (row && !row.inModel && row.proposal ? [row.proposal as unknown as ElementProposal] : [])),
});

/** The refusal that an error stands for; one that is none is thrown on. */
function refusalFrom(error: unknown): RestoreRefusal {
  const why = refusalOf(error);
  if (!why) throw error;
  return why;
}

/**
 * CH.7 (#1168): makes a semantic model what it was after an older version
 * (docs/specs/CHANGE-HISTORY.md, "Restore of a whole subject"): its document,
 * domains and element rows, those of rejected elements too. Its generation
 * context, name, description and sources stay. The restore is one new version
 * in one transaction. Nothing runs on the warehouse: each check result comes
 * back with the content it was about.
 *
 * A person's action: only its controller uses this service. It never changes a
 * verified query, a concept or a mapping. Logs and audit hold ids, versions
 * and counts: never a name, a formula, a description or the reason.
 */
@Injectable()
export class ModelRestoreService {
  private readonly logger = new Logger(ModelRestoreService.name);
  private readonly limiter = new RateLimiter('semantic-model.restore.model', RESTORES_PER_MINUTE, 60_000);
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly elements: SemanticModelElementsService,
    private readonly systemSettings: SystemSettingsService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  async restore(
    id: string,
    from: number,
    { dryRun = false, reason }: { dryRun?: boolean; reason?: string },
    expectedVersion: number | undefined,
    person: PersonActor,
  ): Promise<ModelRestorePreview | RestoredModel> {
    const { id: userId } = person;
    await this.checkRateLimit(userId);
    const model = await this.elements.ensureRows(id);
    assertModelNotDeleting(model);
    if (!dryRun) requireModelVersion(expectedVersion);
    if (expectedVersion !== undefined && model.modelVersion !== expectedVersion) throwStaleModelVersion(model.modelVersion);
    // As the read routes do: a model without history gets its first version
    await openModelHistory(this.prisma, id);

    const { refusals, counts, impact, write } = await this.plan(id, from, model, person);
    if (dryRun) {
      const undone = await versionsAfter(this.prisma, { semanticModelId: id }, from, MAX_UNDONE);
      return {
        canRestore: write !== null,
        refusals,
        fromVersion: from,
        nextVersion: model.modelVersion + 1,
        undone: undone.rows.map((v) => versionViewOf(v, model.modelVersion)),
        undoneTotal: undone.total,
        counts,
        impact,
      };
    }
    if (!write) throw refusalException(refusals[0]);
    const meta: ModelChangeMeta = { guard: this.connections.guard(person), action: 'restored', actorUserId: userId, restoredFromVersion: from, reason: reason?.trim() || null, lineages: write.lineages };
    const version = await this.store(id, model.modelVersion, meta, write, counts);
    this.logger.log(`Model ${id}: restored to version ${from} (version ${version})`);
    return { version, counts, impact };
  }

  private async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many restores; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async plan(id: string, from: number, model: { model: unknown; modelVersion: number }, person: PersonActor): Promise<Plan> {
    let target: HistoryState;
    try {
      target = await answered(loadState(this.prisma, { semanticModelId: id }, from));
    } catch (error) {
      return refused(refusalFrom(error));
    }
    const [now, own, users, settings] = await Promise.all([
      readModelState(this.prisma, id),
      this.prisma.semanticModel.findUniqueOrThrow({ where: { id }, select: { sources: MODEL_SOURCES_INCLUDE } }),
      this.prisma.user.findMany({ where: { id: { in: peopleOf(target) } }, select: { id: true } }),
      this.systemSettings.getSettings(),
    ]);
    if (now.version !== model.modelVersion) throwStaleModelVersion(now.version);
    const sources = sourcesToRead(own);
    const goal = goalOf(target, now.state, sources, new Set(users.map((u) => u.id)));
    const diff = await diffStatesYielding(now.state, goal);
    if (diff.items.length === 0 && diff.order === null) {
      return refused(refusal('RESTORE_NOTHING_TO_CHANGE', 'The model is already as it was in that version'));
    }

    const document = documentFromState(goal);
    const { enabled, maxQueryLength } = resolveSemanticModelSettings(settings?.semanticModel).queryDatasets;
    const refusals: RestoreRefusal[] = [];
    // The end of a live run writes to the model
    await assertNoLiveRun(this.prisma, id).catch((error: unknown) => refusals.push(refusalFrom(error)));
    refusals.push(
      ...missingSourcesOf(document, sources),
      // The tables that a query reads are not looked up: that is a statement on the data source
      ...refusalsOfQueries(checkChangedQueries(document, { sources, enabled, maxQueryLength, stored: model.model }).problems),
    );
    await this.connections
      .assertMayChange(person, sources, sideOf(model.model, now.state), sideOf(document, goal))
      .catch((error: unknown) => refusals.push(refusalFrom(error)));
    let checked: CheckedOssieDocument | null = null;
    try {
      checked = this.elements.checkForStore(id, document, 'this restore');
    } catch (error) {
      refusals.push(refusalFrom(error));
    }
    return {
      refusals,
      counts: countsOf(diff),
      impact: await this.impactOf(id, from, { sources, model: model.model, after: checked?.document ?? document, touched: touchedOf(diff) }, person),
      write: checked && refusals.length === 0 ? { checked, rows: rowWritesOf(now.state, goal), lineages: returningLineages(now.state, goal) } : null,
    };
  }

  private async impactOf(
    semanticModelId: string,
    from: number,
    { sources, model, after, touched }: { sources: ModelSource[]; model: unknown; after: unknown; touched: ReturnType<typeof touchedOf> },
    person: PersonActor,
  ): Promise<ModelRestoreImpact> {
    const { access } = this.connections;
    const [users, outOfDate] = await Promise.all([
      readUsersOfChange(this.prisma, { semanticModelId, model, sources }, { after, touched }),
      ontologiesOutOfDate(this.prisma, semanticModelId, after, { person, access }),
    ]);
    const visible = await visibleUsers(access, person, users);
    const warnings: ModelRestoreImpact['warnings'] = [
      { code: 'CHECK_NOT_RUN', message: 'Nothing is checked against the data source: the check results are those of the older version', details: { fromVersion: from } },
    ];
    if (users.concepts.length > 0) {
      warnings.push({
        code: 'MAPPING_TARGET_MISSING',
        message: 'Some business concepts are mapped to data that the restored model does not have. They are not changed',
        details: { concepts: users.concepts.length },
      });
    }
    return {
      check: null,
      dependents: [],
      verifiedQueries: visible.verifiedQueries,
      concepts: visible.concepts.map((c) => ({ ...c, effect: 'not_connected' as const })),
      ontologiesOutOfDate: outOfDate.ontologies,
      hidden: { ...visible.hidden, ontologiesOutOfDate: outOfDate.hidden },
      warnings,
    };
  }

  /** The document, the element rows, the version and the audit row, or none of them. */
  private async store(id: string, version: number, meta: ModelChangeMeta, { checked, rows }: NonNullable<Plan['write']>, counts: RestoreCounts): Promise<number> {
    await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, id, meta, async () => {
      // A run can have started since the plan
      await assertNoLiveRun(tx, id);
      await this.elements.storeDocument(tx, id, version, checked);
      await this.writeRows(tx, id, rows);
      await tx.auditEvent.create({
        data: {
          actorUserId: meta.actorUserId,
          action: 'semantic_model.restored',
          targetType: 'semantic_model',
          targetId: id,
          meta: { semanticModelId: id, fromVersion: meta.restoredFromVersion, modelVersion: version + 1, counts } as Prisma.InputJsonValue,
        },
      });
    }));
    announceModelChange(this.events, id, meta.actorUserId);
    return version + 1;
  }

  private async writeRows(tx: Prisma.TransactionClient, semanticModelId: string, { deleted, renamed, updated, created }: RowWrites): Promise<void> {
    for (const ids of chunked(deleted)) await tx.semanticModelElement.deleteMany({ where: { semanticModelId, id: { in: ids } } });
    // Two elements can have swapped names, and a name is unique at every moment
    for (const rowId of renamed) await tx.semanticModelElement.updateMany({ where: { semanticModelId, id: rowId }, data: { key: `~restore~${rowId}` } });
    for (const { ids, data } of groupByData(updated)) {
      for (const some of chunked(ids)) await tx.semanticModelElement.updateMany({ where: { semanticModelId, id: { in: some } }, data });
    }
    for (const some of chunked(created, CREATE_CHUNK_SIZE)) await tx.semanticModelElement.createMany({ data: some.map((row) => ({ semanticModelId, ...row })) });
  }
}
