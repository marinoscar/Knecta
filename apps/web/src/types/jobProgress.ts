// The view every long-running job returns (epic #812, section 6). The words
// for the steps and error codes live in the web, one `…Text.ts` per process.

export type JobStepState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';

export type JobStatus = 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'stopped' | 'cancelled';

export interface JobProgressStep {
  /** Stable, snake_case. */
  key: string;
  state: JobStepState;
  /** Null until counted. */
  done: number | null;
  total: number | null;
  errorCode: string | null;
}

export interface JobProgressView {
  /** For example "generate", "check_up_full" or "import". */
  kind: string;
  status: JobStatus;
  /** 0 to 100; never goes down, and is below 100 until the job ends. */
  percent: number;
  /** Of the running or failed step, counted from 1. */
  stepIndex: number;
  stepCount: number;
  steps: JobProgressStep[];
  startedAt: string;
  finishedAt: string | null;
  /** The last progress write. */
  updatedAt: string;
  startedBy: { id: string; name: string } | null;
  /** For example "interrupted". */
  errorCode: string | null;
  canCancel: boolean;
  canRetry: boolean;
}

/** It waits or works; anything else has ended, a `stopped` one until a person continues it. */
export const isJobLive = ({ status }: Pick<JobProgressView, 'status'>): boolean => status === 'queued' || status === 'running';
