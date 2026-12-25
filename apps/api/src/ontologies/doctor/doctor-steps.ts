/** The steps of a check-up and the view of them (#824): the job module's, stored in `ontology_doctor_runs.progress` as `{ steps }`. */
import type { Prisma } from '@prisma/client';
import { JOB_STARTER_SELECT, JobSteps, type CommonJobCode, type JobProgressView, type JobStep, type JobStepDefinition } from '../../common/jobs/job-steps';
import { DOCTOR_RUN_ERROR_CODES, DOCTOR_STAGE_NAMES, type DoctorRunErrorCode, type DoctorRunStatus, type DoctorStageName, type DoctorTrigger } from './doctor-run.types';
import type { DoctorTier } from './doctor.types';

/** Their part of the time, relative to each other: the catalog in a quick check-up, the warehouse in a full one. */
const WEIGHTS: Readonly<Record<DoctorStageName, number>> = {
  loading: 3,
  catalog: 15,
  warehouse: 3,
  semantic_model: 3,
  business_ontology: 4,
  verified_queries: 3,
  proving_relationships: 35,
  dry_running_metrics: 15,
  dry_running_verified_queries: 15,
  saving: 4,
};

export type DoctorStep = JobStep<DoctorStageName, DoctorRunErrorCode | CommonJobCode>;

export const DOCTOR_STEPS = new JobSteps(
  DOCTOR_STAGE_NAMES.map((key): JobStepDefinition<DoctorStageName> => ({ key, weight: WEIGHTS[key] })),
  DOCTOR_RUN_ERROR_CODES,
);

export const DOCTOR_JOB_KINDS = ['check_up_quick', 'check_up_full'] as const;
const kindOf = (tier: DoctorTier): (typeof DOCTOR_JOB_KINDS)[number] => (tier === 'full' ? 'check_up_full' : 'check_up_quick');

export const storedProgress = (steps: readonly DoctorStep[]) => ({ steps }) as unknown as Prisma.InputJsonObject;

/** Null for a run recorded before runs kept their steps (#824): its row holds nothing, or one flat stage. */
export function storedSteps(progress: Prisma.JsonValue): DoctorStep[] | null {
  const steps = (progress as { steps?: unknown } | null)?.steps;
  return Array.isArray(steps) ? DOCTOR_STEPS.parse(steps) : null;
}

/** The person who started the run, in a Prisma `include`. */
export const PROGRESS_STARTER = { startedByUser: JOB_STARTER_SELECT } as const;

interface ProgressRow {
  tier: DoctorTier;
  trigger: DoctorTrigger;
  status: DoctorRunStatus;
  progress: Prisma.JsonValue;
  errorCode: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  heartbeatAt: Date | null;
  startedByUser: { id: string; displayName: string | null; providerDisplayName: string | null } | null;
}

/** The view every job has; null without stored steps. A failed check-up is not tried again: a new one is started. */
export function doctorProgressView(run: ProgressRow): JobProgressView | null {
  const steps = storedSteps(run.progress);
  if (!steps) return null;
  const { createdAt, startedAt, finishedAt, heartbeatAt } = run;
  const written = [createdAt, startedAt, finishedAt, heartbeatAt].map((at) => at?.getTime() ?? 0);
  return DOCTOR_STEPS.view(
    {
      kind: kindOf(run.tier),
      status: run.status,
      steps,
      errorCode: run.errorCode,
      startedAt: startedAt ?? createdAt,
      finishedAt,
      updatedAt: new Date(Math.max(...written)),
      // Who made the change that triggered a check-up did not start it
      startedByUser: run.trigger === 'manual' ? run.startedByUser : null,
    },
    { cancel: true },
  );
}
