import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { MAX_IMPORT_DOCUMENT_CHARS } from '../interchange/import-document';

/**
 * `POST /api/semantic-models/:id/import` (SMQ.15, #323). The Ossie document
 * (0.1.1, or 0.3.0.dev0, which is read as 0.1.1) is checked by the structural
 * validator and the Ossie schema of its version, which answer 422 with located problems; this schema only checks the envelope.
 */
const document = z.union([z.string().min(1).max(MAX_IMPORT_DOCUMENT_CHARS), z.record(z.unknown())]);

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
});

export class ImportModelDto extends createZodDto(importModelSchema) {}

/** `POST /api/semantic-models/:id/validate`: no document validates the stored model. */
export const validateStoredModelSchema = z.object({
  document: document.optional(),
  format: z.enum(['yaml', 'json']).optional(),
});

export class ValidateStoredModelDto extends createZodDto(validateStoredModelSchema) {}
