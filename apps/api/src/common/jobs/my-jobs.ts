/**
 * What a job type gives for `GET /api/jobs/mine` (#830): the read of one
 * person's own jobs, next to the registration of the type (`JobType.mine`).
 */
import type { PermissionName } from '../constants/roles.constants';
import type { JobProgressView } from './job-steps';

/** Most jobs in the answer, and most a type reads for it. */
export const MY_JOBS_LIMIT = 20;
/** A job that ended stays in the answer this long. */
export const MY_JOBS_ENDED_MS = 24 * 60 * 60 * 1000;

/** What a job works on. */
export const JOB_SUBJECT_KINDS = ['ontology', 'semantic_model', 'data_import', 'benchmark_suite', 'sample_data'] as const;

export interface JobSubject {
  kind: (typeof JOB_SUBJECT_KINDS)[number];
  /** Null while it does not exist yet, or when it was deleted. */
  id: string | null;
  /** Null when the row does not tell it any more. */
  name: string | null;
}

/** One job of a type, as its read gives it. */
export interface MyJobRow {
  /** `type` of this job in the answer, where one job type lists several (the Excel jobs). */
  type?: string;
  /** Unique within its type: the id of its row, or of the ontology for a table with one row per ontology. */
  id: string;
  subject: JobSubject;
  /** Null for a row from before the type kept its steps: it is left out. May have more fields: only those of the view are sent. */
  progress: JobProgressView | null;
  /** Path in the web app of the page that shows the job. */
  href: string;
}

export interface MyJob extends MyJobRow {
  /** The name of the job type, or the one its read gives. */
  type: string;
  progress: JobProgressView;
}

export interface MyJobsQuery {
  userId: string;
  /** Jobs that ended before this are not wanted. */
  since: Date;
  take: number;
}

export interface MyJobsReader {
  /** `type` in the answer, when the name of the job type is not one for a client. */
  type?: string;
  /** The caller needs it to read what the job works on; without it the type is not read. */
  permission: PermissionName;
  /**
   * The jobs this person started that run, or ended since: one bounded query,
   * live ones first (`LIVE_FIRST`), so that `take` never leaves one out.
   * Selects columns by name: no result, plan text or question.
   */
  listMine(query: MyJobsQuery): Promise<MyJobRow[]>;
}

/** `orderBy` of the column that holds the end of a job. */
export const LIVE_FIRST = { sort: 'desc', nulls: 'first' } as const;
