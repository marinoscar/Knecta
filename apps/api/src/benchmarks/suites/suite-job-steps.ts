/**
 * The steps of the background operations on a benchmark suite (#829): install,
 * reload, restore and uninstall of a suite, its generated variant, and the
 * public packs. Keys and codes are stable: the web and the CLI find their
 * words by them.
 */
import { HttpException } from '@nestjs/common';
import { JobSteps, type CommonJobCode, type JobStep } from '../../common/jobs/job-steps';
import { SuitePrivilegeError } from './suite-database';

export type SuiteJobKind =
  | 'install'
  | 'reload_data'
  | 'restore'
  | 'uninstall'
  | 'generate'
  | 'remove_generated'
  | 'pack_install'
  | 'pack_uninstall';

/** Why a step failed. */
export const SUITE_FAILURE_CODES = [
  'insufficient_privilege',
  'embeddings_unavailable',
  'embeddings_incomplete',
  'relationship_not_confirmed',
  'ontology_failed',
  'value_index_failed',
  'agent_failed',
  'checksum_mismatch',
  'download_failed',
  'pack_empty',
  /** Something else uses what was to be removed. */
  'in_use',
] as const;
/** Why a step was skipped. */
export const SUITE_SKIP_CODES = [
  'unchanged',
  'value_index_off',
  'no_gold_model',
  'already_downloaded',
  'nothing_to_delete',
  'files_kept',
] as const;
export type SuiteStepCode = (typeof SUITE_FAILURE_CODES)[number] | (typeof SUITE_SKIP_CODES)[number];
const CODES: readonly SuiteStepCode[] = [...SUITE_FAILURE_CODES, ...SUITE_SKIP_CODES];

/** `delete_generated` only when a restore was asked to remove the generated variant too. */
const INSTALL_STEPS = [
  { key: 'create_database', weight: 5 },
  { key: 'load_data', weight: 25 },
  { key: 'create_connection', weight: 5 },
  { key: 'create_model', weight: 10 },
  { key: 'build_ontology', weight: 35 },
  { key: 'index_values', weight: 20 },
] as const;

/** From what is built on top down to the data. */
const UNINSTALL_STEPS = [
  { key: 'delete_generated', weight: 30 },
  { key: 'delete_ontology', weight: 40 },
  { key: 'delete_model', weight: 10 },
  { key: 'delete_connection', weight: 5 },
  { key: 'drop_database', weight: 15 },
] as const;

const operation = <K extends string>(definitions: readonly { key: K; weight: number }[]) => new JobSteps<K, SuiteStepCode>(definitions, CODES);

export const SUITE_JOB_STEPS = {
  install: operation(INSTALL_STEPS),
  reload_data: operation(INSTALL_STEPS),
  restore: operation([...INSTALL_STEPS, { key: 'delete_generated', weight: 10 }]),
  uninstall: operation(UNINSTALL_STEPS),
  generate: operation([
    { key: 'generate_model', weight: 70 },
    { key: 'build_ontology', weight: 25 },
    { key: 'score', weight: 5 },
  ]),
  remove_generated: operation([
    { key: 'delete_ontology', weight: 80 },
    { key: 'delete_model', weight: 20 },
  ]),
  pack_install: operation([
    { key: 'download', weight: 50 },
    { key: 'verify', weight: 5 },
    { key: 'load_data', weight: 30 },
    { key: 'check_reference_sql', weight: 15 },
  ]),
  pack_uninstall: operation([
    { key: 'delete_generated', weight: 60 },
    { key: 'delete_connection', weight: 10 },
    { key: 'drop_database', weight: 25 },
    { key: 'delete_files', weight: 5 },
  ]),
} satisfies Record<SuiteJobKind, JobSteps<string, SuiteStepCode>>;

export type SuiteStepKey<T extends SuiteJobKind> = (typeof SUITE_JOB_STEPS)[T]['definitions'][number]['key'];
export type SuiteJobStep = JobStep<string, SuiteStepCode | CommonJobCode>;

/** A failure whose cause has a code. The message is for the install row, never for the job. */
export class SuiteStepError extends Error {
  constructor(
    readonly code: (typeof SUITE_FAILURE_CODES)[number],
    message: string,
  ) {
    super(message);
    this.name = 'SuiteStepError';
  }
}

const IN_USE = new Set(['SEMANTIC_MODEL_IN_USE', 'CONNECTION_IN_USE', 'RUN_IN_PROGRESS']);
const BY_NAME: Record<string, SuiteStepCode> = {
  ChecksumMismatchError: 'checksum_mismatch',
  DownloadBlockedError: 'download_failed',
};

export function suiteErrorCode(error: unknown): SuiteStepCode | CommonJobCode {
  if (error instanceof SuiteStepError) return error.code;
  if (error instanceof SuitePrivilegeError) return 'insufficient_privilege';
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'object' && IN_USE.has((body as { code?: string }).code ?? '')) return 'in_use';
  }
  return BY_NAME[(error as Error | null)?.name ?? ''] ?? 'internal';
}
