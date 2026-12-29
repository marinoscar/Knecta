/**
 * The background job that reads one context file (SCE.3, #1337): its steps and
 * what its row holds. Counts and codes only: the name of the file and its text
 * are in the context part.
 */
import { DOCUMENT_READ_CODES, type DocumentReadCode } from '../../common/documents/document.types';
import { JobRecorder, type JobState } from '../../common/jobs/job-recorder';
import { JobSteps } from '../../common/jobs/job-steps';

/** The job type, and `kind` of the progress view. */
export const CONTEXT_FILE_JOB = 'context_file';
/** A job is deleted this long after it ended, and a file that nobody saved this long after it was uploaded. */
export const CONTEXT_FILE_KEPT_MS = 24 * 60 * 60 * 1000;

type FileCode = Lowercase<DocumentReadCode>;
export const fileCodeOf = (code: DocumentReadCode) => code.toLowerCase() as FileCode;

export const CONTEXT_FILE_STEPS = new JobSteps(
  [
    // Waits while other files are read; `done` of `total` pages of a PDF
    { key: 'read_file', weight: 90 },
    { key: 'save_text', weight: 5 },
    // SCE.4 (#1338): skipped when it could not be done; the first read of the sections makes them then
    { key: 'split_sections', weight: 5 },
  ],
  DOCUMENT_READ_CODES.map(fileCodeOf),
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

/** Whose context a file belongs to. */
export type ContextOwner = { kind: 'model'; id: string };
