import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { MAX_RUN_CONNECTIONS } from '../sources/run-selection';
import { newModelNameSchema } from './create-run.dto';
import { MAX_IMPORT_DOCUMENT_CHARS } from '../interchange/import-document';

/**
 * `POST /api/semantic-models/:id/import` (SMQ.15, #323). The Ossie document
 * (0.1.1, or 0.3.0.dev0, which is read as 0.1.1) is checked by the structural
 * validator and the Ossie schema of its version, which answer 422 with located problems; this schema only checks the envelope.
 */
const document = z.union([z.string().min(1).max(MAX_IMPORT_DOCUMENT_CHARS), z.record(z.unknown())]);

/** The name of the file the document came from, for the change history. */
const fileName = z.string().trim().max(200).optional();

export const importModelSchema = z.object({
  /** Ossie 0.1.1 or 0.3.0.dev0 document (its `version` says which): YAML or JSON text, or a JSON object. */
  document,
  /** How to read text: `json` is strict JSON; `yaml` (default) reads YAML and JSON. */
  format: z.enum(['yaml', 'json']).optional(),
  mode: z.enum(['replace', 'merge']),
  dryRun: z.boolean().optional().default(false),
  /** A database or `source_key` of the document to the key of a source of the model. */
  sourceMap: z
    .record(z.string().min(1).max(255), z.string().min(1).max(100))
    .refine((map) => Object.keys(map).length <= 100, 'At most 100 entries')
    .optional(),
  /** The name of the file the document came from; change history shows it. A dry run ignores it. */
  fileName,
});

export class ImportModelDto extends createZodDto(importModelSchema) {}

/** `POST /api/semantic-models/:id/validate`: no document validates the stored model. */
export const validateStoredModelSchema = z.object({
  document: document.optional(),
  format: z.enum(['yaml', 'json']).optional(),
});

export class ValidateStoredModelDto extends createZodDto(validateStoredModelSchema) {}

/** A connection and one of its databases; null keeps the databases the document names. */
const sourceTarget = z.object({
  connectionId: z.string().uuid(),
  database: z.string().min(1).max(255).nullable(),
});

/** Where each database or `source_key` of the document is. A name the document does not use is ignored. */
export const newModelSourceMapSchema = z
  .record(z.string().min(1).max(255), sourceTarget)
  .refine((map) => Object.keys(map).length <= 100, 'At most 100 entries')
  .refine((map) => new Set(Object.keys(map).map((name) => name.trim().toLowerCase())).size === Object.keys(map).length, 'A name is listed twice (letter case is ignored)');

export const newModelSourceTargetSchema = sourceTarget;

/** A new model reads at most as many connections as a generation run. */
export function refineConnections(
  { sourceMap = {}, defaultSource }: { sourceMap?: z.infer<typeof newModelSourceMapSchema>; defaultSource?: z.infer<typeof sourceTarget> },
  ctx: z.RefinementCtx,
): void {
  const targets = [...Object.values(sourceMap), ...(defaultSource ? [defaultSource] : [])];
  if (new Set(targets.map((t) => t.connectionId.toLowerCase())).size > MAX_RUN_CONNECTIONS) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sourceMap'], message: `At most ${MAX_RUN_CONNECTIONS} connections` });
  }
}

/** `POST /api/semantic-models/import` (#958): a new semantic model from a document. */
export const importNewModelSchema = z
  .object({
    /** The name of the model: one no semantic model has. */
    name: newModelNameSchema,
    /** Ossie 0.1.1 or 0.3.0.dev0 document (its `version` says which): YAML or JSON text, or a JSON object. */
    document,
    /** How to read text: `json` is strict JSON; `yaml` (default) reads YAML and JSON. */
    format: z.enum(['yaml', 'json']).optional(),
    dryRun: z.boolean().optional().default(false),
    /** Where each database or `source_key` of the document is. A name the document does not use is ignored. */
    sourceMap: newModelSourceMapSchema.optional(),
    /** Where the datasets are that name neither a source key nor a database. */
    defaultSource: sourceTarget.optional(),
    /** The name of the file the document came from; change history shows it. A dry run ignores it. */
    fileName,
  })
  .superRefine(refineConnections);

export class ImportNewModelDto extends createZodDto(importNewModelSchema) {}
