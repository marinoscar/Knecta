import { z } from 'zod';
import { component, dateTime } from '../../openapi/response-schema';
import { JOB_STATUSES, JOB_STEP_STATES } from './job-steps';

export const JobStepSchema = component(
  'JobStep',
  z.object({
    key: z.string().describe('Stable key of the step'),
    state: z.enum(JOB_STEP_STATES),
    done: z.number().nullable().describe('Items done; null until counted'),
    total: z.number().nullable().describe('Items to do; null until counted'),
    errorCode: z.string().nullable().describe('Why the step failed or was skipped; null otherwise'),
  }).describe('One step of a background job: keys, codes and counts only.'),
);

export const JobStartedBySchema = component(
  'JobStartedBy',
  z.object({
    id: z.string(),
    name: z.string(),
  }),
);

/** `JobProgressView`. A job with more fields extends its shape in a component of its own. */
export const JobProgressSchema = component(
  'JobProgress',
  z.object({
    kind: z.string().describe('What kind of run it is'),
    status: z.enum(JOB_STATUSES).describe('partial: it ended, but a step failed or did not run; stopped: it can go on'),
    percent: z.number().describe('Whole number that never goes down within a run; 100 only when completed'),
    stepIndex: z.number().describe('1-based: the running step, or the one that failed or was stopped'),
    stepCount: z.number(),
    steps: z.array(JobStepSchema).describe('In order; a step this run does not have is absent'),
    startedAt: dateTime(),
    finishedAt: dateTime().nullable(),
    updatedAt: dateTime().describe('Last progress or sign of life of the job'),
    startedBy: JobStartedBySchema.nullable().describe('Null when nobody started it, or their name is not known'),
    errorCode: z.string().nullable().describe('Why the job ended short; interrupted: its process stopped'),
    canCancel: z.boolean().describe('The state of the job allows a cancel; the caller still needs the permission of the route'),
    canRetry: z.boolean().describe('The state of the job allows another try; the caller still needs the permission of the route'),
  }).describe('The progress of a background job, the same for every kind of job.'),
);
