import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import {
  SEMANTIC_MODEL_TRACE_RETENTION_DAYS_DEFAULT,
  traceRetentionDaysSchema,
} from '../../common/schemas/settings.schema';
import { errorKind } from '../../common/utils/error-kind';

/** Rows deleted per statement: none holds a long lock. */
export const SEMANTIC_MODEL_TRACE_RETENTION_BATCH_SIZE = 5_000;

/** Most batches of one run (1,000,000 rows); a larger backlog continues at the next run. */
export const SEMANTIC_MODEL_TRACE_RETENTION_MAX_BATCHES = 200;

const DAY_MS = 24 * 60 * 60 * 1000;

export type SemanticModelTraceRetentionStatus =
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

export interface SemanticModelTraceRetentionResult {
  status: SemanticModelTraceRetentionStatus;
  /** `semanticModel.traces.retentionDays` of the run; null when it could not be read. */
  retentionDays: number | null;
  /** ISO time: traces created before it are deleted. Null when nothing was attempted. */
  cutoff: string | null;
  tracesDeleted: number;
  batches: number;
  /** False when rows older than the cut-off may be left (batch limit reached, or a batch failed). */
  complete: boolean;
}

/**
 * Retention of the LLM traces of AI suggestions and drafts on a semantic model
 * (#741): `llm_traces` rows with a `semantic_model_id`, older than
 * `semanticModel.traces.retentionDays` (default 90; 0 keeps everything). They
 * hold what a person typed, the query in the editor and possibly sample
 * values, and no route reads them.
 *
 * The traces of generation runs (`semantic_model_run_id`) stay with their run:
 * `GET /api/semantic-models/runs/:runId/traces` reads them. Those of Data Agent
 * answers have their own job (`TraceRetentionService`).
 *
 * Logs and the audit row hold counts, the period and the cut-off only. The
 * overlap guard is per process; two API instances at once are harmless.
 */
@Injectable()
export class SemanticModelTraceRetentionService {
  private readonly logger = new Logger(SemanticModelTraceRetentionService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  /** One retention run. Never throws: a failure is logged and reported as `status: 'failed'`. */
  async purgeExpired(options: { now?: Date } = {}): Promise<SemanticModelTraceRetentionResult> {
    const result: SemanticModelTraceRetentionResult = {
      status: 'completed',
      retentionDays: null,
      cutoff: null,
      tracesDeleted: 0,
      batches: 0,
      complete: true,
    };
    if (this.running) {
      this.logger.warn('Semantic model trace retention skipped: the previous run is still going');
      return { ...result, status: 'already_running' };
    }
    this.running = true;
    try {
      const retentionDays = await this.readRetentionDays();
      result.retentionDays = retentionDays;
      if (retentionDays === null) return { ...result, status: 'settings_unavailable' };
      if (retentionDays === 0) {
        this.logger.log('Semantic model trace retention: retentionDays=0, everything is kept');
        return { ...result, status: 'disabled' };
      }

      const cutoff = new Date((options.now ?? new Date()).getTime() - retentionDays * DAY_MS);
      result.cutoff = cutoff.toISOString();
      try {
        for (;;) {
          if (result.batches >= SEMANTIC_MODEL_TRACE_RETENTION_MAX_BATCHES) {
            // Whether rows are left is not known, so the run is not called complete
            result.complete = false;
            break;
          }
          const deleted = await this.deleteBatch(cutoff);
          if (deleted === 0) break;
          result.batches += 1;
          result.tracesDeleted += deleted;
          if (deleted < SEMANTIC_MODEL_TRACE_RETENTION_BATCH_SIZE) break;
        }
      } catch (error) {
        result.status = 'failed';
        result.complete = false;
        this.logger.error(`Semantic model trace retention failed in batch ${result.batches + 1} (${errorKind(error)})`);
      }

      this.logger.log(
        `Semantic model trace retention ${result.status}: retentionDays=${retentionDays} cutoff=${result.cutoff} ` +
          `tracesDeleted=${result.tracesDeleted} batches=${result.batches} complete=${result.complete}`,
      );
      if (result.tracesDeleted > 0) await this.audit(result);
      return result;
    } finally {
      this.running = false;
    }
  }

  private async deleteBatch(cutoff: Date): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM llm_traces
      WHERE id IN (
        SELECT t.id
        FROM llm_traces t
        WHERE t.semantic_model_id IS NOT NULL
          AND t.created_at < ${cutoff}::timestamptz
        LIMIT ${SEMANTIC_MODEL_TRACE_RETENTION_BATCH_SIZE}::int
      )
    `;
  }

  /** The stored value, or the default when there is none. Null, which deletes nothing, when it cannot be read or is invalid. */
  private async readRetentionDays(): Promise<number | null> {
    let raw: unknown;
    try {
      raw = await this.systemSettings.getStoredSemanticModelTraceRetentionDays();
    } catch (error) {
      this.logger.warn(`Semantic model trace retention skipped: system settings could not be read (${errorKind(error)})`);
      return null;
    }
    if (raw === undefined || raw === null) return SEMANTIC_MODEL_TRACE_RETENTION_DAYS_DEFAULT;
    const parsed = traceRetentionDaysSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('Semantic model trace retention skipped: the stored semanticModel.traces.retentionDays is not valid');
      return null;
    }
    return parsed.data;
  }

  /** `semantic_model.traces_purged`, by the system (no actor). A failed write only logs. */
  private async audit(result: SemanticModelTraceRetentionResult): Promise<void> {
    const { tracesDeleted, cutoff, retentionDays, batches, complete } = result;
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: null,
          action: 'semantic_model.traces_purged',
          targetType: 'semantic_model',
          targetId: 'llm_traces',
          meta: { tracesDeleted, cutoff, retentionDays, batches, complete },
        },
      });
    } catch (error) {
      this.logger.warn(`Audit semantic_model.traces_purged not written (${errorKind(error)})`);
    }
  }
}
