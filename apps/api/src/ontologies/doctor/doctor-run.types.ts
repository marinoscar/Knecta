/** Types shared by the run engine, the reads and the controller of the Ontology Doctor (OD.6, #574). */

export type DoctorTrigger = 'manual' | 'schedule' | 'model_change' | 'rebuild';

export type DoctorRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

/** A run that has not ended. One per ontology (partial unique index `ontology_doctor_runs_one_live`). */
export const LIVE_RUN_STATUSES = ['queued', 'running'] as const satisfies readonly DoctorRunStatus[];

export const isLiveRun = (status: string): boolean => (LIVE_RUN_STATUSES as readonly string[]).includes(status);

/** `error_code` of a failed run, and of the step it failed in. */
export const DOCTOR_RUN_ERROR_CODES = ['timeout', 'interrupted', 'internal_error', 'model_unreadable'] as const;
export type DoctorRunErrorCode = (typeof DOCTOR_RUN_ERROR_CODES)[number];

/** In the order they run. A quick check-up has no `proving_…` or `dry_running_…` stage. */
export const DOCTOR_STAGE_NAMES = [
  'loading',
  'catalog',
  'warehouse',
  'semantic_model',
  'business_ontology',
  'verified_queries',
  'proving_relationships',
  'dry_running_metrics',
  'dry_running_verified_queries',
  'saving',
] as const;
export type DoctorStageName = (typeof DOCTOR_STAGE_NAMES)[number];

/** How many of its own items a stage has done. */
export interface DoctorProgress {
  stage: DoctorStageName;
  done: number;
  total: number;
}

/** Why a run fails: the abort reason of its time limit, and what a stage throws. A cancel and a lost claim have the errors of the job module. */
export class DoctorRunStop extends Error {
  constructor(readonly reason: DoctorRunErrorCode) {
    super(`Doctor run stopped: ${reason}`);
    this.name = 'DoctorRunStop';
  }
}
