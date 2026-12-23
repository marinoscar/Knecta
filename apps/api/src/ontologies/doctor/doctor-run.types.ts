/** Types shared by the run engine, the reads and the controller of the Ontology Doctor (OD.6, #574). */

export type DoctorTrigger = 'manual' | 'schedule' | 'model_change' | 'rebuild';

export type DoctorRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

/** A run that has not ended. One per ontology (partial unique index `ontology_doctor_runs_one_live`). */
export const LIVE_RUN_STATUSES = ['queued', 'running'] as const satisfies readonly DoctorRunStatus[];

export const isLiveRun = (status: string): boolean => (LIVE_RUN_STATUSES as readonly string[]).includes(status);

/** `error_code` of a failed run. */
export type DoctorRunErrorCode = 'timeout' | 'interrupted' | 'internal_error' | 'model_unreadable';

export type DoctorStageName =
  | 'loading'
  | 'catalog'
  | 'warehouse'
  | 'semantic_model'
  | 'business_ontology'
  | 'verified_queries'
  | 'proving_relationships'
  | 'dry_running_metrics'
  | 'dry_running_verified_queries'
  | 'saving';

/** `done` of `total` stages, or of the stage's own items when it counts them (0 of 0 until it knows how many). */
export interface DoctorProgress {
  stage: DoctorStageName;
  done: number;
  total: number;
}

/** Why a run ends without a result. The abort reason of the run's signal, and what a stage throws. */
export class DoctorRunStop extends Error {
  constructor(
    /** `not_live`: another process ended the run, or its ontology was deleted; there is nothing left to write. */
    readonly reason: DoctorRunErrorCode | 'cancelled' | 'not_live',
  ) {
    super(`Doctor run stopped: ${reason}`);
    this.name = 'DoctorRunStop';
  }
}
