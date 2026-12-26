import { Injectable, Logger } from '@nestjs/common';
import { AI_USAGE_RETENTION_DAYS_DEFAULT, traceRetentionDaysSchema } from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';

/** Rows deleted per statement: none holds a long lock. */
export const AI_USAGE_RETENTION_BATCH_SIZE = 5_000;

/** Most batches of one run (1,000,000 rows); a larger backlog continues at the next run. */
export const AI_USAGE_RETENTION_MAX_BATCHES = 200;

const DAY_MS = 24 * 60 * 60 * 1000;

export type AiUsageRetentionStatus =
  /** The run went through its batches (see `complete` for whether a backlog is left). */
  | 'completed'
  /** `retentionDays` is 0: everything is kept. */
  | 'disabled'
  /** Another run of this process is still going. */
  | 'already_running'
  /** The setting could not be read or its stored value is invalid: nothing is deleted on a guess. */
  | 'settings_unavailable'
  /** A batch failed; the batches before it are committed and counted. */
  | 'failed';

export interface AiUsageRetentionResult {
  status: AiUsageRetentionStatus;
  /** `aiUsage.retentionDays` of the run; null when it could not be read. */
  retentionDays: number | null;
  /** UTC day (`YYYY-MM-DD`): rows of earlier days are deleted. Null when nothing was attempted. */
  cutoff: string | null;
  deleted: number;
  batches: number;
  /** False when expired rows may be left (batch limit reached, or a batch failed). */
  complete: boolean;
}

/**
 * Retention of the AI usage ledger (#994): `ai_usage_events` rows of a UTC day
 * more than `aiUsage.retentionDays` days ago (default 365; 0 keeps everything).
 * A row of the current UTC day is never deleted, so a run never changes what a
 * person has used of today's budget.
 *
 * Logs and the audit row hold counts, the period and the cut-off only. The
 * overlap guard is per process; two API instances at once are harmless.
 */
@Injectable()
export class AiUsageRetentionService {
  private readonly logger = new Logger(AiUsageRetentionService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  /** One retention run. Never throws: a failure is logged and reported as `status: 'failed'`. */
  async purgeExpired(options: { now?: Date } = {}): Promise<AiUsageRetentionResult> {
    const result: AiUsageRetentionResult = {
      status: 'completed',
      retentionDays: null,
      cutoff: null,
      deleted: 0,
      batches: 0,
      complete: true,
    };
    if (this.running) {
      this.logger.warn('AI usage retention skipped: the previous run is still going');
      return { ...result, status: 'already_running' };
    }
    this.running = true;
    try {
      const retentionDays = await this.readRetentionDays();
      result.retentionDays = retentionDays;
      if (retentionDays === null) return { ...result, status: 'settings_unavailable' };
      if (retentionDays === 0) {
        this.logger.log('AI usage retention: retentionDays=0, everything is kept');
        return { ...result, status: 'disabled' };
      }

      const now = options.now ?? new Date();
      const cutoff = new Date(now.getTime() - retentionDays * DAY_MS).toISOString().slice(0, 10);
      result.cutoff = cutoff;
      try {
        for (;;) {
          if (result.batches >= AI_USAGE_RETENTION_MAX_BATCHES) {
            // Whether rows are left is not known, so the run is not called complete
            result.complete = false;
            break;
          }
          const deleted = await this.deleteBatch(cutoff);
          if (deleted === 0) break;
          result.batches += 1;
          result.deleted += deleted;
          if (deleted < AI_USAGE_RETENTION_BATCH_SIZE) break;
        }
      } catch (error) {
        result.status = 'failed';
        result.complete = false;
        this.logger.error(`AI usage retention failed in batch ${result.batches + 1} (${errorKind(error)})`);
      }

      this.logger.log(
        `AI usage retention ${result.status}: retentionDays=${retentionDays} cutoff=${cutoff} ` +
          `deleted=${result.deleted} batches=${result.batches} complete=${result.complete}`,
      );
      if (result.deleted > 0) await this.audit(cutoff, result.deleted);
      return result;
    } finally {
      this.running = false;
    }
  }

  /** The second condition is the database's own clock: a wrong cut-off still never reaches today's rows. */
  private async deleteBatch(cutoff: string): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM ai_usage_events
      WHERE id IN (
        SELECT e.id
        FROM ai_usage_events e
        WHERE e.usage_date < ${cutoff}::date
          AND e.usage_date < (now() AT TIME ZONE 'UTC')::date
        LIMIT ${AI_USAGE_RETENTION_BATCH_SIZE}::int
      )
    `;
  }

  /** The stored value, or the default when there is none. Null, which deletes nothing, when it cannot be read or is invalid. */
  private async readRetentionDays(): Promise<number | null> {
    let raw: unknown;
    try {
      raw = await this.systemSettings.getStoredAiUsageRetentionDays();
    } catch (error) {
      this.logger.warn(`AI usage retention skipped: system settings could not be read (${errorKind(error)})`);
      return null;
    }
    if (raw === undefined || raw === null) return AI_USAGE_RETENTION_DAYS_DEFAULT;
    const parsed = traceRetentionDaysSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('AI usage retention skipped: the stored aiUsage.retentionDays is not valid');
      return null;
    }
    return parsed.data;
  }

  /** `ai_usage.purged`, by the system (no actor). A failed write only logs. */
  private async audit(cutoff: string, deleted: number): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: null,
          action: 'ai_usage.purged',
          targetType: 'ai_usage',
          targetId: 'ai_usage_events',
          meta: { cutoff, deleted },
        },
      });
    } catch (error) {
      this.logger.warn(`Audit ai_usage.purged not written (${errorKind(error)})`);
    }
  }
}
