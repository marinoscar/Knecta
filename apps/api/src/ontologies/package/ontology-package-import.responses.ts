import { z } from 'zod';
import { JobProgressSchema } from '../../common/jobs/job-progress.responses';
import { component, dateTime } from '../../openapi/response-schema';

const Link = z.object({ concept: z.string(), column: z.string(), value: z.string(), reason: z.string() });
const Links = z.object({ total: z.number(), fit: z.number(), notFitting: z.array(Link) });
const Problem = z.object({
  document: z.enum(['semantic_model', 'ontology', 'mapping']),
  severity: z.enum(['error', 'warning']),
  code: z.string().nullable(),
  message: z.string(),
  path: z.string(),
});
const SourceTarget = z.object({ connectionId: z.string().uuid(), database: z.string().nullable() });

export const PackageImportSchema = component(
  'PackageImport',
  z.object({
    packageId: z.string().uuid(),
    fileName: z.string().nullable(),
    hasFile: z.boolean().describe('False once the file is not kept any more: after an import, or a day without use'),
    phase: z.enum(['read', 'check', 'import']),
    status: z.enum(['running', 'completed', 'failed', 'cancelled', 'stopped']),
    errorCode: z.string().nullable(),
    progress: JobProgressSchema.describe('The steps of the job of `phase`, of kind ontology_package_read, _check or _import'),
    manifest: z
      .object({
        exportedAt: z.string(),
        ontology: z.object({ name: z.string(), layerVersion: z.number(), concepts: z.number() }),
        semanticModel: z
          .object({
            name: z.string(),
            tables: z.number(),
            sources: z.array(
              z.object({ key: z.string(), connectionName: z.string(), dbType: z.string(), databaseName: z.string().nullable(), tables: z.number() }),
            ),
          })
          .nullable(),
        notIncluded: z.array(z.string()),
      })
      .nullable()
      .describe('What the file says it holds; null until it is read'),
    sourceNames: z
      .array(
        z.object({
          name: z.string().describe('A key of `sourceMap`'),
          databases: z.array(z.string()),
          tables: z.number(),
          connectionName: z.string().nullable(),
          dbType: z.string().nullable(),
        }),
      )
      .describe('Each needs a connection'),
    problems: z.array(Problem).describe('Why the file cannot be imported'),
    links: Links.nullable().describe('The data links of the file, against its own semantic model'),
    choices: z
      .object({ ontologyName: z.string(), modelName: z.string().nullable(), sourceMap: z.record(z.string(), SourceTarget) })
      .nullable(),
    check: z
      .object({
        passed: z.boolean(),
        checkedAt: dateTime().nullable(),
        sources: z.array(
          z.object({
            sourceKey: z.string(),
            connectionId: z.string(),
            connectionName: z.string(),
            status: z.enum(['checked', 'could_not_be_checked']),
            code: z.string().nullable(),
            tables: z.number(),
            found: z.number(),
            missing: z.array(z.object({ dataset: z.string(), source: z.string() })),
            unchecked: z.array(z.object({ dataset: z.string(), reason: z.string() })),
          }),
        ),
        problems: z.array(Problem),
        warnings: z.array(z.string()),
        links: Links,
      })
      .nullable()
      .describe('The latest check'),
    linksLeftOut: z.array(Link).describe('Data links the import left out'),
    semanticModelId: z.string().uuid().nullable(),
    ontologyId: z.string().uuid().nullable(),
    canContinue: z.boolean(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  }),
);
export type PackageImportView = z.infer<typeof PackageImportSchema>;
