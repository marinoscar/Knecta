import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * Request wrappers of the business API (BO.4). The Ossie documents inside
 * (ontology, concept, mapping) are checked by the business validator, which
 * answers 422 with line-addressable problems; these schemas only check the
 * envelope.
 */
const document = z.union([z.string().min(1), z.record(z.unknown())]);

export const importBusinessSchema = z.object({
  mode: z.enum(['replace', 'merge']),
  dryRun: z.boolean().optional(),
  /** Ossie ontology document: JSON object, or YAML/JSON text. */
  ontology: document,
  /** Optional Ossie mapping document: JSON object, or YAML/JSON text. */
  mapping: document.optional().nullable(),
});

export const validateBusinessSchema = z
  .object({
    ontology: document.optional(),
    mapping: document.optional(),
    concept: z.record(z.unknown()).optional(),
    conceptMapping: z.record(z.unknown()).optional(),
    originalName: z.string().min(1).optional(),
  })
  .refine((v) => [v.ontology, v.mapping, v.concept, v.conceptMapping].some((x) => x !== undefined), {
    message: 'Give ontology, mapping, concept or conceptMapping',
  });

export const exportBusinessQuerySchema = z.object({
  part: z.enum(['ontology', 'mapping']).default('ontology'),
  format: z.enum(['yaml', 'json']).default('yaml'),
});

export const exportConceptQuerySchema = z.object({
  format: z.enum(['yaml', 'json']).default('yaml'),
});

export const seedBusinessSchema = z.preprocess((v) => v ?? {}, z.object({
  /**
   * `initial` (default): seed an ontology that has no business model (409 when
   * one exists). `add_missing`: add concepts only for datasets that no
   * concept maps to.
   */
  mode: z.enum(['initial', 'add_missing']).default('initial'),
}));

export class SeedBusinessDto extends createZodDto(seedBusinessSchema) {}
export class ImportBusinessDto extends createZodDto(importBusinessSchema) {}
export class ValidateBusinessDto extends createZodDto(validateBusinessSchema) {}
export class ExportBusinessQueryDto extends createZodDto(exportBusinessQuerySchema) {}
export class ExportConceptQueryDto extends createZodDto(exportConceptQuerySchema) {}
