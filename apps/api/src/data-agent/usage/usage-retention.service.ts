import { Injectable, Logger } from '@nestjs/common';
import { ago } from '../../common/jobs/job-timing';
import { usageRetentionDaysSchema } from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { deleteAnswerUsageBefore } from './answer-usage.store';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Records deleted per statement, each with its elements. */
export const USAGE_RETENTION_BATCH_SIZE = 1_000;
/** Most batches of one run; a larger backlog continues at the next one. */
export const USAGE_RETENTION_MAX_BATCHES = 500;
/** A rebuild is deleted this long after it ended. */
export const USAGE_REBUILD_KEPT_MS = 30 * DAY_MS;

export interface UsageRetentionResult {
  status:
    | 'completed'
    /** `retentionDays` is 0: every record is kept. */
    | 'disabled'
    /** Another run of this process is still going. */
    | 'already_running'
    /** The setting could not be read or is invalid: no record is deleted on a guess. */
    | 'settings_unavailable'
    /** A batch failed; those before it are committed and counted. */
    | 'failed';
  deleted: number;
  rebuildsDeleted: number;
}

/**
 * Retention of question usage (QU.4, #1055): the records of answers older than
 * `dataAgent.usage.retentionDays`, and the rebuilds that ended more than 30
 * days ago. It runs whatever `dataAgent.usage.enabled` says. Logs and the
 * audit row hold counts and the cut-off only. Two API processes at once are
 * harmless.
 */
@Injectable()
export class UsageRetentionService {
  private readonly logger = new Logger(UsageRetentionService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  /** Never throws: a failure is logged and reported. */
  async purgeExpired(): Promise<UsageRetentionResult> {
    if (this.running) return { status: 'already_running', deleted: 0, rebuildsDeleted: 0 };
    this.running = true;
    try {
      const rebuildsDeleted = await this.purgeRebuilds();
      return { ...(await this.purgeRecords()), rebuildsDeleted };
    } finally {
      this.running = false;
    }
  }

  private async purgeRecords(): Promise<Pick<UsageRetentionResult, 'status' | 'deleted'>> {
    const retentionDays = await this.readRetentionDays();
    if (retentionDays === null) return { status: 'settings_unavailable', deleted: 0 };
    if (retentionDays === 0) return { status: 'disabled', deleted: 0 };

    const cutoff = ago(retentionDays * DAY_MS);
    let status: UsageRetentionResult['status'] = 'completed';
    let deleted = 0;
    try {
      for (let batch = 0; batch < USAGE_RETENTION_MAX_BATCHES; batch++) {
        const count = await deleteAnswerUsageBefore(this.prisma, cutoff, USAGE_RETENTION_BATCH_SIZE);
        deleted += count;
        if (count < USAGE_RETENTION_BATCH_SIZE) break;
      }
    } catch (error) {
      status = 'failed';
      this.logger.error(`Usage retention failed (${errorKind(error)})`);
    }
    this.logger.log(`Usage retention ${status}: retentionDays=${retentionDays} cutoff=${cutoff.toISOString()} deleted=${deleted}`);
    if (deleted > 0) await this.audit(cutoff, deleted);
    return { status, deleted };
  }

  private async purgeRebuilds(): Promise<number> {
    try {
      const { count } = await this.prisma.dataAgentUsageRebuild.deleteMany({
        where: { status: { not: 'running' }, finishedAt: { lt: ago(USAGE_REBUILD_KEPT_MS) } },
      });
      return count;
    } catch (error) {
      this.logger.error(`Could not delete the old usage rebuilds (${errorKind(error)})`);
      return 0;
    }
  }

  /** 0 when nothing is stored; null, which deletes nothing, when it cannot be read or is invalid. */
  private async readRetentionDays(): Promise<number | null> {
    try {
      const parsed = usageRetentionDaysSchema.safeParse((await this.systemSettings.getStoredUsageRetentionDays()) ?? 0);
      if (parsed.success) return parsed.data;
      this.logger.warn('Usage retention skipped: the stored dataAgent.usage.retentionDays is not valid');
    } catch (error) {
      this.logger.warn(`Usage retention skipped: system settings could not be read (${errorKind(error)})`);
    }
    return null;
  }

  /** `data_agent.usage_purged`, by the system (no actor). A failed write only logs. */
  private async audit(cutoff: Date, deleted: number): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: null,
          action: 'data_agent.usage_purged',
          targetType: 'data_agent_usage',
          targetId: 'data_agent_answer_usage',
          meta: { cutoff: cutoff.toISOString(), deleted },
        },
      });
    } catch (error) {
      this.logger.warn(`Audit data_agent.usage_purged not written (${errorKind(error)})`);
    }
  }
}
