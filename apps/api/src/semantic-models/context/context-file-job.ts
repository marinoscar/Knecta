/**
 * The background job that reads one context file (SCE.3, #1337): its steps and
 * what its row holds. Counts and codes only: the name of the file and its text
 * are in the context part.
 */
import type { Prisma } from '@prisma/client';
import { DOCUMENT_READ_CODES, type DocumentReadCode } from '../../common/documents/document.types';
import { JobRecorder, type JobState } from '../../common/jobs/job-recorder';
import { JOB_STARTER_SELECT, JobSteps, type JobProgressView } from '../../common/jobs/job-steps';

/** The job type, and `kind` of the progress view. */
export const CONTEXT_FILE_JOB = 'context_file';
/** A job is deleted this long after it ended, and a file that nobody saved this long after it was uploaded. */
export const CONTEXT_FILE_KEPT_MS = 24 * 60 * 60 * 1000;

type FileCode = Lowercase<DocumentReadCode>;
export const fileCodeOf = (code: DocumentReadCode) => code.toLowerCase() as FileCode;

/** The context was filled while the file was read: it is stored, and waits for its person to save it. */
export const NO_ROOM = 'context_file_limit';

export const CONTEXT_FILE_STEPS = new JobSteps(
  [
    // Waits while other files are read; `done` of `total` pages of a PDF
    { key: 'read_file', weight: 90 },
    { key: 'save_text', weight: 5 },
    // SCE.4 (#1338): skipped when it could not be done; the first read of the sections makes them then
    { key: 'split_sections', weight: 5 },
  ],
  [...DOCUMENT_READ_CODES.map(fileCodeOf), NO_ROOM],
);

export interface ContextFileCounts {
  bytes: number;
  pages?: number | null;
  pagesWithoutText?: number | null;
  chars?: number | null;
}

export interface ContextFileJobState extends JobState {
  steps: ReturnType<typeof CONTEXT_FILE_STEPS.initial>;
  counts: ContextFileCounts;
}

export class ContextFileJob extends JobRecorder<ContextFileJobState> {
  /** Written with the next step. */
  record(counts: Partial<ContextFileCounts>): void {
    this.state.counts = { ...this.state.counts, ...counts };
  }
}

/** Whose context a file belongs to. A draft is a person's own, and unsaved as a whole: a file joins it at once (#1340). */
export type ContextOwner = { kind: 'model' | 'draft'; id: string };

export const JOB_SELECT = {
  id: true,
  status: true,
  steps: true,
  errorCode: true,
  startedAt: true,
  finishedAt: true,
  updatedAt: true,
  user: JOB_STARTER_SELECT,
} satisfies Prisma.SemanticModelContextFileJobSelect;
export type JobRow = Prisma.SemanticModelContextFileJobGetPayload<{ select: typeof JOB_SELECT }>;

/** The last job of a part. */
export const LAST_JOB = { select: JOB_SELECT, orderBy: { startedAt: 'desc' }, take: 1 } as const satisfies Prisma.SemanticModelContextPart$fileJobsArgs;

/** Removing the file is what stops its job. */
export const toProgress = (row: JobRow): JobProgressView => CONTEXT_FILE_STEPS.view({ ...row, kind: CONTEXT_FILE_JOB, startedByUser: row.user })!;

/** What a file is without a word from its job, which ended or is gone. */
export const LOST = { readStatus: 'unreadable', readCode: 'READER_STOPPED' } as const;
