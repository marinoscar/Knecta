import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import {
  DIAGNOSTICS_RETENTION_DAYS_DEFAULT,
  diagnosticsRetentionDaysSchema,
} from '../../common/schemas/settings.schema';

/**
 * Trace rows selected in one batch: no statement holds a long lock. The
 * messages of the rows are then purged whole, so a batch can delete the few
 * further rows of the messages at its edge.
 */
export const TRACE_RETENTION_BATCH_SIZE = 5_000;

/** Most batches of one run (1,000,000 rows); a larger backlog continues at the next run. */
export const TRACE_RETENTION_MAX_BATCHES = 200;

/** Injection token of the clock (`() => Date`); tests provide a fixed one. */
export const TRACE_RETENTION_CLOCK = 'TRACE_RETENTION_CLOCK';

const DAY_MS = 24 * 60 * 60 * 1000;

export type TraceRetentionStatus =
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

export interface TraceRetentionResult {
  status: TraceRetentionStatus;
  /** `dataAgent.diagnostics.retentionDays` of the run; null when it could not be read. */
  retentionDays: number | null;
  /** ISO time: message traces created before it are deleted. Null when nothing was attempted. */
  cutoff: string | null;
  tracesDeleted: number;
  /** Messages that lost `metadata.activity` and gained the marker in this run. */
  messagesAffected: number;
  batches: number;
  /** False when rows older than the cut-off may be left (batch limit reached, or a batch failed). */
  complete: boolean;
  durationMs: number;
}

interface ExpiredTraceRow {
  id: string;
  messageId: string;
}

/**
 * Trace retention (DIAG.5, #519; epic #514): deletes the LLM traces of Data
 * Agent answers once they are older than `dataAgent.diagnostics.retentionDays`
 * (default 90; 0 keeps everything).
 *
 * - Only `llm_traces` rows with a `message_id` are deleted. The traces of
 *   semantic model runs and suggestions (`semantic_model_run_id`,
 *   `semantic_model_id`) are never selected. Benchmark trial chats are
 *   message traces and follow the same period.
 * - The messages of the deleted rows lose `metadata.activity` and gain
 *   `metadata.diagnostics.tracesPurgedAt` (and `tracesRetentionDays`). No
 *   other metadata key changes: context, signals, checks and SQL stay, so a
 *   diagnostic bundle still builds, with `llmCalls: { purged: true }`.
 * - A message whose answer review has `keep_traces` (DIAG2.3, #545) keeps its
 *   traces and `metadata.activity` and gets no marker, for as long as a
 *   reviewer keeps it. The exclusion is in the select (kept old rows would
 *   otherwise fill every batch and stall the run), the delete and the update.
 *   A message is purged whole or not at all: the batch and the review writes
 *   (`AnswerReviewService`) take the same lock on the message row, so the
 *   delete and the update see one value of `keep_traces`, and the delete takes
 *   every expired trace of a selected message, not only the selected rows.
 *   (Rows younger than the cut-off still outlive the marker by a day.)
 * - Retention runs whatever `dataAgent.diagnostics.enabled` says: that
 *   switch is about the download routes, retention is about storage.
 * - Logs and the audit row hold counts, the cut-off and timings only: never
 *   a prompt, a response, a question or an id of a message.
 *
 * The overlap guard is per process. Two API instances running at once is
 * harmless: every statement is idempotent and the marker is written once.
 */
@Injectable()
export class TraceRetentionService {
  private readonly logger = new Logger(TraceRetentionService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    @Optional() @Inject(TRACE_RETENTION_CLOCK) private readonly clock?: () => Date,
  ) {}

  /**
   * One retention run. Never throws: a failure is logged (counts only) and
   * reported as `status: 'failed'`. Callable directly by a test or an
   * operator; `now` overrides the clock.
   */
  async purgeExpired(options: { now?: Date } = {}): Promise<TraceRetentionResult> {
    const started = Date.now();
    const result: TraceRetentionResult = {
      status: 'completed',
      retentionDays: null,
      cutoff: null,
      tracesDeleted: 0,
      messagesAffected: 0,
      batches: 0,
      complete: true,
      durationMs: 0,
    };
    const end = (status: TraceRetentionStatus): TraceRetentionResult => {
      result.status = status;
      result.durationMs = Date.now() - started;
      return result;
    };

    if (this.running) {
      this.logger.warn('Trace retention skipped: the previous run is still going');
      return end('already_running');
    }
    this.running = true;
    try {
      const retentionDays = await this.readRetentionDays();
      result.retentionDays = retentionDays;
      if (retentionDays === null) return end('settings_unavailable');
      if (retentionDays === 0) {
        this.logger.log('Trace retention: retentionDays=0, everything is kept');
        return end('disabled');
      }

      const now = options.now ?? this.clock?.() ?? new Date();
      const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
      result.cutoff = cutoff.toISOString();
      const purgedAt = now.toISOString();

      let status: TraceRetentionStatus = 'completed';
      try {
        for (;;) {
          if (result.batches >= TRACE_RETENTION_MAX_BATCHES) {
            // The batch limit: whether rows are left is not known, so the run is not called complete
            result.complete = false;
            break;
          }
          const batch = await this.purgeBatch(cutoff, purgedAt, retentionDays);
          if (batch.selected === 0) break;
          result.batches += 1;
          result.tracesDeleted += batch.deleted;
          result.messagesAffected += batch.messages;
          if (batch.selected < TRACE_RETENTION_BATCH_SIZE) break;
          if (batch.deleted === 0) {
            // A full batch that deleted nothing would be selected again for ever
            result.complete = false;
            break;
          }
        }
      } catch (error) {
        status = 'failed';
        result.complete = false;
        this.logger.error(
          `Trace retention failed in batch ${result.batches + 1} (${errorKind(error)}): ` +
            `cutoff=${result.cutoff} tracesDeleted=${result.tracesDeleted} messagesAffected=${result.messagesAffected} batches=${result.batches}`,
        );
      }

      end(status);
      this.logger.log(
        `Trace retention ${status}: retentionDays=${retentionDays} cutoff=${result.cutoff} tracesDeleted=${result.tracesDeleted} ` +
          `messagesAffected=${result.messagesAffected} batches=${result.batches} complete=${result.complete} ms=${result.durationMs}`,
      );
      if (result.tracesDeleted > 0) await this.audit(result);
      return result;
    } catch (error) {
      // Nothing above is expected to throw; a scheduled run must never take the process down
      this.logger.error(`Trace retention failed (${errorKind(error)})`);
      result.complete = false;
      return end('failed');
    } finally {
      this.running = false;
    }
  }

  /**
   * One batch: the ids of at most `TRACE_RETENTION_BATCH_SIZE` expired
   * message traces, then, in one transaction, the lock of their messages, the
   * delete of every expired trace of those messages and the metadata update.
   */
  private async purgeBatch(
    cutoff: Date,
    purgedAt: string,
    retentionDays: number,
  ): Promise<{ selected: number; deleted: number; messages: number }> {
    const rows = await this.prisma.$queryRaw<ExpiredTraceRow[]>`
      SELECT t.id, t.message_id AS "messageId"
      FROM llm_traces t
      WHERE t.message_id IS NOT NULL
        AND t.created_at < ${cutoff}::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM data_agent_answer_reviews r WHERE r.message_id = t.message_id AND r.keep_traces
        )
      ORDER BY t.created_at ASC
      LIMIT ${TRACE_RETENTION_BATCH_SIZE}::int
    `;
    if (rows.length === 0) return { selected: 0, deleted: 0, messages: 0 };

    const messageIds = [...new Set(rows.map((r) => r.messageId))];

    const [, deleted, messages] = await this.prisma.$transaction([
      // Same lock as a review write: a review saved now waits for the batch, one saved before it is
      // seen by the two statements below. In id order, so two instances cannot deadlock.
      this.prisma.$executeRaw`
        SELECT id FROM data_chat_messages
        WHERE id = ANY(${messageIds}::uuid[])
        ORDER BY id
        FOR NO KEY UPDATE
      `,
      // The conditions of the select are repeated: a message may have been kept since
      this.prisma.$executeRaw`
        DELETE FROM llm_traces t
        WHERE t.message_id = ANY(${messageIds}::uuid[])
          AND t.created_at < ${cutoff}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM data_agent_answer_reviews r WHERE r.message_id = t.message_id AND r.keep_traces
          )
      `,
      // `- 'activity'` removes one key and `jsonb_set` writes one key: every other key of the
      // metadata is carried over by the database, never rewritten from Node. A message that
      // already has the marker (its rows spanned the cut-off of an earlier run) is left alone, and
      // metadata that is not an object is not touched.
      this.prisma.$executeRaw`
        UPDATE data_chat_messages AS m
        SET metadata = jsonb_set(
          COALESCE(NULLIF(metadata, 'null'::jsonb), '{}'::jsonb) - 'activity',
          '{diagnostics}',
          (CASE
             WHEN jsonb_typeof(metadata -> 'diagnostics') = 'object' THEN metadata -> 'diagnostics'
             ELSE '{}'::jsonb
           END)
            || jsonb_build_object('tracesPurgedAt', ${purgedAt}::text, 'tracesRetentionDays', ${retentionDays}::int),
          true
        )
        WHERE m.id = ANY(${messageIds}::uuid[])
          AND m.created_at < ${cutoff}::timestamptz
          AND (metadata IS NULL OR jsonb_typeof(metadata) IN ('object', 'null'))
          AND NOT COALESCE(jsonb_typeof(metadata -> 'diagnostics' -> 'tracesPurgedAt') = 'string', false)
          AND NOT EXISTS (
            SELECT 1 FROM data_agent_answer_reviews r WHERE r.message_id = m.id AND r.keep_traces
          )
      `,
    ]);
    return { selected: rows.length, deleted: Number(deleted) || 0, messages: Number(messages) || 0 };
  }

  /**
   * `dataAgent.diagnostics.retentionDays`: the default when the key is not
   * stored, null when the settings cannot be read or the stored value is
   * invalid. Null deletes nothing: a deployment that keeps everything (0)
   * must not lose traces because a read failed.
   */
  private async readRetentionDays(): Promise<number | null> {
    let raw: unknown;
    try {
      // The stored value, not the resolved one: resolving replaces an invalid block with 90
      raw = await this.systemSettings.getStoredRetentionDays();
    } catch (error) {
      this.logger.warn(`Trace retention skipped: system settings could not be read (${errorKind(error)})`);
      return null;
    }
    if (raw === undefined || raw === null) return DIAGNOSTICS_RETENTION_DAYS_DEFAULT;
    const parsed = diagnosticsRetentionDaysSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn('Trace retention skipped: the stored dataAgent.diagnostics.retentionDays is not valid');
      return null;
    }
    return parsed.data;
  }

  /** `data_agent.traces_purged`, by the system (no actor): counts and the cut-off only. A failed write only logs. */
  private async audit(result: TraceRetentionResult): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: null,
          action: 'data_agent.traces_purged',
          targetType: 'data_agent',
          targetId: 'llm_traces',
          meta: {
            tracesDeleted: result.tracesDeleted,
            messagesAffected: result.messagesAffected,
            cutoff: result.cutoff,
            retentionDays: result.retentionDays,
            batches: result.batches,
            complete: result.complete,
          },
        },
      });
    } catch (error) {
      this.logger.warn(`Audit data_agent.traces_purged not written (${errorKind(error)})`);
    }
  }
}

/** The class and code of an error. Its message is not logged: a database error can quote a statement. */
function errorKind(error: unknown): string {
  if (!error || typeof error !== 'object') return 'unknown error';
  const name = (error as { name?: unknown }).name;
  const code = (error as { code?: unknown }).code;
  return `${typeof name === 'string' && name ? name : 'Error'}${typeof code === 'string' && code ? ` ${code}` : ''}`;
}
