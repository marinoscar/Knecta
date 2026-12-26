import { z } from 'zod';
import { JobProgressSchema } from '../common/jobs/job-progress.responses';
import { component, dateTime } from '../openapi/response-schema';

const Named = z.object({ id: z.string(), name: z.string() });

export const SampleDataSchema = component(
  'SampleData',
  z.object({
    state: z.enum(['not_installed', 'installing', 'ready', 'failed', 'removing']),
    complete: z.boolean().describe('Ready, with the ontology ready and all its verified questions. When false, an install goes on with what is missing.'),
    databaseName: z.string().describe("The database on Knecta's own PostgreSQL server that holds the sample"),
    sample: z.object({
      key: z.string(),
      title: z.string(),
      description: z.string(),
      tables: z.number(),
      datasets: z.number(),
      questions: z.number(),
      downloadBytes: z.number(),
      downloadHost: z.string(),
      sourceUrl: z.string(),
      licence: z.string(),
    }),
    embeddingsAvailable: z.boolean().describe('Without an embeddings key, an install leaves out the ontology and the questions'),
    blocker: z
      .object({
        code: z.enum(['insufficient_privilege', 'database_exists']),
        missing: z.array(z.string()).describe('What the database user of Knecta may not do'),
        adminSql: z.string().nullable().describe('What a PostgreSQL administrator runs first; null when the database or its login exists and is not of the sample'),
      })
      .nullable()
      .describe('What an install would be refused for. Read only while the sample is not installed or failed; null also when it could not be read.'),
    progress: JobProgressSchema.nullable().describe('The steps of the latest operation, of kind install or remove; null before the first one.'),
    errorCode: z.string().nullable().describe('Why the latest operation failed'),
    connection: Named.nullable(),
    semanticModel: Named.nullable(),
    ontology: Named.extend({ status: z.string() }).nullable(),
    questionsAdded: z.number().describe('How many of the verified questions the ontology has'),
    installedAt: dateTime().nullable(),
  }),
);
export type SampleDataView = z.infer<typeof SampleDataSchema>;
