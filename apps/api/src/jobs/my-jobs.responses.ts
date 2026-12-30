import { z } from 'zod';
import { JobProgressSchema } from '../common/jobs/job-progress.responses';
import { JOB_SUBJECT_KINDS } from '../common/jobs/my-jobs';
import { component } from '../openapi/response-schema';

export const JobSubjectSchema = component(
  'JobSubject',
  z.object({
    kind: z.enum(JOB_SUBJECT_KINDS),
    id: z.string().nullable().describe('Null while it does not exist yet (a model being generated), or when it was deleted'),
    name: z.string().nullable().describe('Null when it is not known any more, or when the caller no longer has access to the item'),
  }).describe('What a job works on.'),
);

export const MyJobSchema = component(
  'MyJob',
  z.object({
    type: z.string().describe('Stable name of the job type, for example `ontology_build` or `semantic_model_run`'),
    id: z.string().describe('Unique within the type'),
    subject: JobSubjectSchema,
    progress: JobProgressSchema,
    href: z.string().describe('Path in the web app of the page that shows the job'),
  }),
);

export const MyJobsSchema = component(
  'MyJobs',
  z.object({
    items: z.array(MyJobSchema).describe('Newest first by start, at most 20; jobs that run are never the ones left out for older ones that ended.'),
    unavailable: z.array(z.string()).describe('Job types that could not be read this time: their jobs are missing from `items`.'),
  }),
);
