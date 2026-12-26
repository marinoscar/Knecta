import { z } from 'zod';
import { JobProgressSchema } from '../../common/jobs/job-progress.responses';
import { component } from '../../openapi/response-schema';

export const UsageRebuildProgressSchema = component(
  'UsageRebuildProgress',
  JobProgressSchema.extend({
    counts: z.object({
      answersRead: z.number().describe('`recordsWritten` plus `skipped`'),
      recordsWritten: z.number(),
      skipped: z.number().describe('Answers whose record is up to date, that are older than usage is kept, or whose record could not be written'),
    }),
  }).describe('The progress of a usage rebuild: that of every background job, with its counts so far.'),
);

export const UsageRebuildSchema = component(
  'UsageRebuild',
  z.object({ jobId: z.string(), progress: UsageRebuildProgressSchema }).describe('A background job that records the usage of stored answers.'),
);
