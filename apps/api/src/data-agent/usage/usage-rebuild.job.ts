/** The background job of a usage rebuild (QU.4, #1055): its step, its counts and its row. Ids, codes, counts and times only. */
import { Prisma } from '@prisma/client';
import { JobRecorder, type JobState } from '../../common/jobs/job-recorder';
import { JOB_STARTER_SELECT, JobSteps, toCount, type JobProgressView } from '../../common/jobs/job-steps';

/** The job type, and the `kind` of its progress view. */
export const USAGE_REBUILD = 'usage_rebuild';

/** `rebuild_failed`: not one of the records that were due could be written. */
export const USAGE_REBUILD_STEPS = new JobSteps([{ key: 'read_answers', weight: 100 }], ['rebuild_failed']);

/** `answersRead` is `recordsWritten` plus `skipped`. */
export interface UsageRebuildCounts {
  answersRead: number;
  recordsWritten: number;
  skipped: number;
}

export interface UsageRebuildState extends JobState {
  steps: ReturnType<typeof USAGE_REBUILD_STEPS.initial>;
  counts: UsageRebuildCounts;
}

export class UsageRebuildJob extends JobRecorder<UsageRebuildState> {
  /** One page is done; written with the next progress. */
  pageDone(read: number, written: number): void {
    const { counts } = this.state;
    this.state.counts = {
      answersRead: counts.answersRead + read,
      recordsWritten: counts.recordsWritten + written,
      skipped: counts.skipped + read - written,
    };
    this.advance('read_answers', this.state.counts.answersRead);
  }
}

export interface UsageRebuildProgress extends JobProgressView {
  counts: UsageRebuildCounts;
}

export interface UsageRebuildView {
  jobId: string;
  progress: UsageRebuildProgress;
}

export const newRebuildState = (): UsageRebuildState => ({
  status: 'running',
  steps: USAGE_REBUILD_STEPS.initial(),
  counts: { answersRead: 0, recordsWritten: 0, skipped: 0 },
});

const asJson = (value: unknown) => value as Prisma.InputJsonValue;

/** The columns of a rebuild's row; each write is a sign of life too. */
export const toRebuildRow = ({ status, steps, counts, finishedAt, errorCode }: UsageRebuildState) => ({
  // Never `partial` or `stopped`: a rebuild that completes has finished its one step
  status: status as 'running' | 'completed' | 'failed' | 'cancelled',
  steps: asJson(steps),
  counts: asJson(counts),
  finishedAt: finishedAt ?? null,
  errorCode: errorCode ?? null,
  heartbeatAt: new Date(),
});

export const REBUILD_VIEW_SELECT = {
  id: true,
  status: true,
  steps: true,
  counts: true,
  errorCode: true,
  cancelRequestedAt: true,
  startedAt: true,
  finishedAt: true,
  updatedAt: true,
  startedBy: JOB_STARTER_SELECT,
} satisfies Prisma.DataAgentUsageRebuildSelect;
export type RebuildViewRow = Prisma.DataAgentUsageRebuildGetPayload<{ select: typeof REBUILD_VIEW_SELECT }>;

export function toRebuildView(row: RebuildViewRow): UsageRebuildView {
  const stored = (row.counts ?? {}) as Partial<Record<keyof UsageRebuildCounts, unknown>>;
  const progress = USAGE_REBUILD_STEPS.view({ ...row, kind: USAGE_REBUILD, startedByUser: row.startedBy }, { cancel: !row.cancelRequestedAt })!;
  return {
    jobId: row.id,
    progress: {
      ...progress,
      counts: { answersRead: toCount(stored.answersRead), recordsWritten: toCount(stored.recordsWritten), skipped: toCount(stored.skipped) },
    },
  };
}
