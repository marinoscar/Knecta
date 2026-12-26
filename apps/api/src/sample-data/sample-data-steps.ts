/**
 * The steps of the sample data jobs (#1007). Keys and codes are stable: the
 * web finds its words by them.
 */
import { HttpException } from '@nestjs/common';
import { TOKEN_BUDGET_EXCEEDED, TokenBudgetExceededException } from '../ai-usage/token-budget.exception';
import { JobSteps, type CommonJobCode, type JobStep } from '../common/jobs/job-steps';
import { LoginCanWriteError, ManagedDatabasePrivilegeError } from '../common/managed-database/managed-database';
import { ChecksumMismatchError, DownloadBlockedError, FileTooLargeError } from '../common/managed-database/verified-download';
import { SampleRowsError } from './adventure-works/rows';
import { DatabaseExistsError } from './sample-database';

export type SampleJobKind = 'install' | 'remove';

/** Why a step failed. */
export const SAMPLE_FAILURE_CODES = [
  'download_failed',
  'checksum_mismatch',
  'row_count_mismatch',
  'insufficient_privilege',
  'database_exists',
  'login_can_write',
  'model_name_taken',
  'model_refused',
  'embeddings_incomplete',
  'ontology_failed',
  'questions_refused',
  /** Something else uses what was to be removed. */
  'in_use',
  /** The person who started the install reached their daily cap (#1043); another install goes on from here. */
  TOKEN_BUDGET_EXCEEDED,
] as const;
/** Why a step was skipped. */
export const SAMPLE_SKIP_CODES = ['unchanged', 'embeddings_unavailable', 'nothing_to_delete'] as const;
export type SampleFailureCode = (typeof SAMPLE_FAILURE_CODES)[number];
export type SampleStepCode = SampleFailureCode | (typeof SAMPLE_SKIP_CODES)[number];
export type SampleJobStep = JobStep<string, SampleStepCode | CommonJobCode>;

const operation = <K extends string>(definitions: readonly { key: K; weight: number }[]) =>
  new JobSteps<K, SampleStepCode>(definitions, [...SAMPLE_FAILURE_CODES, ...SAMPLE_SKIP_CODES]);

export const SAMPLE_JOB_STEPS = {
  install: operation([
    { key: 'download', weight: 15 },
    { key: 'verify', weight: 5 },
    { key: 'create_database', weight: 5 },
    { key: 'load_data', weight: 20 },
    { key: 'create_connection', weight: 5 },
    { key: 'create_model', weight: 5 },
    { key: 'build_ontology', weight: 30 },
    { key: 'add_questions', weight: 15 },
  ]),
  // From what is built on top down to the data
  remove: operation([
    { key: 'delete_ontology', weight: 60 },
    { key: 'delete_model', weight: 20 },
    { key: 'delete_connection', weight: 5 },
    { key: 'drop_database', weight: 15 },
  ]),
} satisfies Record<SampleJobKind, JobSteps<string, SampleStepCode>>;

export const stepsOf = (kind: string): JobSteps<string, SampleStepCode> => SAMPLE_JOB_STEPS[kind === 'remove' ? 'remove' : 'install'];

/** A failure whose cause has a code. */
export class SampleStepError extends Error {
  constructor(readonly code: SampleFailureCode) {
    super(code);
    this.name = 'SampleStepError';
  }
}

/** The `code` of the body of an HTTP error; undefined for any other. */
export function bodyCode(error: unknown): string | undefined {
  const body = error instanceof HttpException ? error.getResponse() : null;
  return typeof body === 'object' ? (body as { code?: string } | null)?.code : undefined;
}

const IN_USE = new Set(['SEMANTIC_MODEL_IN_USE', 'CONNECTION_IN_USE', 'RUN_IN_PROGRESS']);

export function sampleErrorCode(error: unknown): SampleStepCode | CommonJobCode {
  if (error instanceof SampleStepError) return error.code;
  if (error instanceof TokenBudgetExceededException) return TOKEN_BUDGET_EXCEEDED;
  if (error instanceof DownloadBlockedError) return 'download_failed';
  if (error instanceof ChecksumMismatchError || error instanceof FileTooLargeError) return 'checksum_mismatch';
  if (error instanceof SampleRowsError) return 'row_count_mismatch';
  if (error instanceof ManagedDatabasePrivilegeError) return 'insufficient_privilege';
  if (error instanceof DatabaseExistsError) return 'database_exists';
  if (error instanceof LoginCanWriteError) return 'login_can_write';
  return IN_USE.has(bodyCode(error) ?? '') ? 'in_use' : 'internal';
}
