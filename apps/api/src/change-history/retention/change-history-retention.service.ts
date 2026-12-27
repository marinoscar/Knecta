import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { HISTORY_RETENTION_DAYS_DEFAULT, historyRetentionDaysSchema } from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';
import { isOntologyDeleting } from '../../ontologies/deletion/deletion-guard';
import { PrismaService } from '../../prisma/prisma.service';
import { isSemanticModelDeleting } from '../../semantic-models/deletion/model-deletion-guard';
import { runBulkTransaction } from '../../semantic-models/elements/element-batch';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { deleteVersions, HistoryUnreadableError, storeFullCopy } from '../change-store';
import type { HistorySubject } from '../change-types';
import { lockSubject } from '../subject-lock';
import { coverChains, expiredVersions, firstOf, type RecordedVersion } from './purge-plan';

export const HISTORY_RETENTION_LIMITS = {
  /** Most models and business layers of one run, and most versions deleted; the rest waits for the next run. */
  subjects: 200,
  versions: 50_000,
  /** Most versions deleted in one transaction, and most elements that they list: writers of the subject wait for it. */
  batchVersions: 1_000,
  batchItems: 100_000,
};

const DAY_MS = 24 * 60 * 60 * 1000;

export type ChangeHistoryRetentionStatus =
  /** The run went through the subjects (see `complete`). */
  | 'completed'
  /** `retentionDays` is 0: everything is kept. */
  | 'disabled'
  /** Another run of this process is still going. */
  | 'already_running'
  /** The setting could not be read or its stored value is invalid: nothing is deleted on a guess. */
  | 'settings_unavailable'
  /** The subjects could not be listed. */
  | 'failed';

export interface ChangeHistoryRetentionResult {
  status: ChangeHistoryRetentionStatus;
  /** `changeHistory.retentionDays` of the run; null when it could not be read. */
  retentionDays: number | null;
  /** UTC day (`YYYY-MM-DD`): versions of earlier days are deleted. Null when nothing was attempted. */
  cutoff: string | null;
  /** Versions deleted, and of how many subjects. */
  versions: number;
  semanticModels: number;
  ontologies: number;
  /** Subjects left alone because a version to keep cannot be read back. */
  unreadable: number;
  /** Subjects that ended in another error; what was committed before it counts. */
  failed: number;
  /** False when expired versions may be left: a limit was reached, or a subject was unreadable or failed. */
  complete: boolean;
}

interface Batch {
  deleted: number;
  more: boolean;
}

/**
 * Retention of change history (CH.10, #1171; docs/specs/CHANGE-HISTORY.md,
 * "Retention"): versions of a UTC day more than `changeHistory.retentionDays`
 * days ago (default 365; 0 keeps everything), but for those `expiredVersions`
 * keeps.
 *
 * A subject is worked in batches, each a transaction under the lock of its
 * writers. After every one of them each version left still rebuilds: one that
 * stood on a deleted version gets a full copy first, checked against its hash.
 *
 * Logs and the audit row hold ids, counts, codes, the period and the cut-off
 * only. The overlap guard is per process; two API instances at once are
 * harmless, because each batch looks again under the lock.
 */
@Injectable()
export class ChangeHistoryRetentionService {
  private readonly logger = new Logger(ChangeHistoryRetentionService.name);
  private running = false;
  /** Smaller in tests. */
  private readonly limits = { ...HISTORY_RETENTION_LIMITS };

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  /** One retention run. Never throws. */
  async purgeExpired(options: { now?: Date } = {}): Promise<ChangeHistoryRetentionResult> {
    const result: ChangeHistoryRetentionResult = {
      status: 'completed',
      retentionDays: null,
      cutoff: null,
      versions: 0,
      semanticModels: 0,
      ontologies: 0,
      unreadable: 0,
      failed: 0,
      complete: true,
    };
    if (this.running) {
      this.logger.warn('Change history retention skipped: the previous run is still going');
      return { ...result, status: 'already_running' };
    }
    this.running = true;
    try {
      const retentionDays = await this.readRetentionDays();
      result.retentionDays = retentionDays;
      if (retentionDays === null) return { ...result, status: 'settings_unavailable' };
      if (retentionDays === 0) {
        this.logger.log('Change history retention: retentionDays=0, everything is kept');
        return { ...result, status: 'disabled' };
      }

      const now = options.now ?? new Date();
      const cutoff = new Date(now.getTime() - retentionDays * DAY_MS).toISOString().slice(0, 10);
      result.cutoff = cutoff;
      try {
        const subjects = await this.subjectsWithExpired(cutoff);
        if (subjects.length > this.limits.subjects) result.complete = false;
        for (const subject of subjects.slice(0, this.limits.subjects)) {
          if (result.versions >= this.limits.versions) {
            result.complete = false;
            break;
          }
          await this.purgeSubject(subject, new Date(cutoff), result);
        }
      } catch (error) {
        result.status = 'failed';
        result.complete = false;
        this.logger.error(`Change history retention failed (${errorKind(error)})`);
      }

      this.logger.log(
        `Change history retention ${result.status}: retentionDays=${retentionDays} cutoff=${cutoff} versions=${result.versions} ` +
          `semanticModels=${result.semanticModels} ontologies=${result.ontologies} unreadable=${result.unreadable} failed=${result.failed} complete=${result.complete}`,
      );
      if (result.versions > 0) await this.audit(result);
      return result;
    } finally {
      this.running = false;
    }
  }

  /**
   * Subjects with an old version that nothing protects and that is not their
   * newest one; one more than a run takes. The order differs from day to day,
   * so subjects that cannot be cleaned never keep the others waiting for good.
   */
  private async subjectsWithExpired(cutoff: string): Promise<HistorySubject[]> {
    const rows = await this.prisma.$queryRaw<{ semanticModelId: string | null; ontologyId: string | null }[]>`
      SELECT v.semantic_model_id AS "semanticModelId", v.ontology_id AS "ontologyId"
      FROM change_versions v
      WHERE v.created_at < ${new Date(cutoff)}
        AND v.pinned_at IS NULL AND NOT v.built_ontology AND NOT v.before_import AND NOT v.before_restore
        AND (
          EXISTS (SELECT 1 FROM change_versions n WHERE n.semantic_model_id = v.semantic_model_id AND n.version > v.version)
          OR EXISTS (SELECT 1 FROM change_versions n WHERE n.ontology_id = v.ontology_id AND n.version > v.version)
        )
      GROUP BY v.semantic_model_id, v.ontology_id
      ORDER BY md5(coalesce(v.semantic_model_id, v.ontology_id)::text || ${cutoff}::text)
      LIMIT ${this.limits.subjects + 1}::int`;
    return rows.map(({ semanticModelId, ontologyId }) => (semanticModelId ? { semanticModelId } : { ontologyId: ontologyId! }));
  }

  /** All batches of a subject. An error ends this subject only. */
  private async purgeSubject(subject: HistorySubject, cutoff: Date, result: ChangeHistoryRetentionResult): Promise<void> {
    const name = 'semanticModelId' in subject ? `semantic model ${subject.semanticModelId}` : `ontology ${subject.ontologyId}`;
    let deleted = 0;
    try {
      for (let more = true; more; ) {
        const room = this.limits.versions - result.versions - deleted;
        if (room <= 0) {
          result.complete = false;
          break;
        }
        const batch = await runBulkTransaction(this.prisma, (tx) => this.purgeBatch(tx, subject, cutoff, room));
        deleted += batch.deleted;
        more = batch.more;
      }
    } catch (error) {
      // Gone or being deleted since it was listed: its history goes with it
      const gone = error instanceof HttpException && error.getStatus() === HttpStatus.NOT_FOUND;
      if (!gone && !isSemanticModelDeleting(error) && !isOntologyDeleting(error)) {
        result.complete = false;
        if (error instanceof HistoryUnreadableError) {
          result.unreadable += 1;
          this.logger.error(`Change history retention left ${name} as it is: HISTORY_UNREADABLE, version ${error.version} (${error.reason})`);
        } else {
          result.failed += 1;
          this.logger.error(`Change history retention failed for ${name} (${errorKind(error)})`);
        }
      }
    }
    result.versions += deleted;
    if (deleted > 0) result['semanticModelId' in subject ? 'semanticModels' : 'ontologies'] += 1;
  }

  /** Deletes the oldest expired versions, after each version that stays has its way to a full copy. */
  private async purgeBatch(tx: Prisma.TransactionClient, subject: HistorySubject, cutoff: Date, room: number): Promise<Batch> {
    await lockSubject(tx, subject);
    const rows = await tx.changeVersion.findMany({
      where: { ...subject },
      orderBy: { version: 'asc' },
      select: {
        id: true,
        version: true,
        action: true,
        createdAt: true,
        pinnedAt: true,
        builtOntology: true,
        beforeImport: true,
        beforeRestore: true,
        detailOmitted: true,
        itemCount: true,
        snapshot: { select: { versionId: true } },
      },
    });
    const versions: RecordedVersion[] = rows.map(({ snapshot, ...row }) => ({ ...row, hasCopy: snapshot !== null }));
    const expired = expiredVersions(versions, cutoff);
    if (expired.length === 0) return { deleted: 0, more: false };

    // First for all that will go, in this batch or later: when a version to keep cannot be read back, nothing is deleted
    await coverChains(versions, new Set(expired.map((v) => v.id)), async (version) => {
      await storeFullCopy(tx, subject, version);
      return true;
    });
    const batch = firstOf(expired, { versions: Math.min(room, this.limits.batchVersions), items: this.limits.batchItems });
    const ids = new Set(batch.map((v) => v.id));
    if (batch.length < expired.length) {
      // The expired ones that stay until the next batch, or run, can be read until then. One that cannot be read now is none the worse
      await coverChains(versions, ids, async (version) => {
        try {
          await storeFullCopy(tx, subject, version);
          return true;
        } catch (error) {
          if (error instanceof HistoryUnreadableError) return false;
          throw error;
        }
      });
    }
    await deleteVersions(tx, subject, [...ids]);
    return { deleted: batch.length, more: batch.length < expired.length };
  }

  /** The stored value, or the default when there is none. Null, which deletes nothing, when it cannot be read or is invalid. */
  private async readRetentionDays(): Promise<number | null> {
    let raw: unknown;
    try {
      raw = await this.systemSettings.getStoredHistoryRetentionDays();
    } catch (error) {
      this.logger.warn(`Change history retention skipped: system settings could not be read (${errorKind(error)})`);
      return null;
    }
    if (raw === undefined || raw === null) return HISTORY_RETENTION_DAYS_DEFAULT;
    const parsed = historyRetentionDaysSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('Change history retention skipped: the stored changeHistory.retentionDays is not valid');
      return null;
    }
    return parsed.data;
  }

  /** `change_history.retention_purged`, by the system (no actor). A failed write only logs. */
  private async audit({ retentionDays, cutoff, versions, semanticModels, ontologies }: ChangeHistoryRetentionResult): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: null,
          action: 'change_history.retention_purged',
          targetType: 'change_history',
          targetId: 'change_versions',
          meta: { retentionDays, cutoff, versions, semanticModels, ontologies },
        },
      });
    } catch (error) {
      this.logger.warn(`Audit change_history.retention_purged not written (${errorKind(error)})`);
    }
  }
}
