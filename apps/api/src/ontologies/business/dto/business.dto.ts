import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { excelImportSchema } from '../../../excel-jobs/workbook-upload';
import { VALUE_KINDS } from '../business-compose';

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
  /** What to do with the data links that fit. Default: leave_out when the file is of another semantic model. */
  dataLinks: z.enum(['use_fitting', 'leave_out']).optional(),
  /** Kept in the change history only. */
  fileName: z.string().max(200).optional(),
  /** Import a file exported before the ontology's last changes. */
  acceptOutdated: z.boolean().optional(),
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

const composeText = z.string().max(500);
const composeDescription = z.string().max(20_000).nullable().optional();

/**
 * One concept as a person writes it (#1230). Empty names, names given twice and
 * unknown concepts are answered with 422 and their place in this body.
 */
export const composeConceptSchema = z
  .object({
    displayName: composeText.describe('The name people read. The technical name is made from it.'),
    domain: composeText.nullable().optional().describe('Left out or null: no domain.'),
    description: composeDescription.describe('Left out or null: no description.'),
    synonyms: z.array(composeText).max(1000).describe('Other names of the concept.'),
    attributes: z
      .array(
        z.object({
          name: composeText.optional().describe('The technical name of an attribute the concept has. Left out: a new one.'),
          displayName: composeText,
          valueKind: z.enum(VALUE_KINDS),
          description: composeDescription,
          identifier: z.boolean().optional().describe('The concept is identified by it. Left out: it is not.'),
        }),
      )
      .max(5000)
      .describe('All attributes the form shows. One that is left out is removed.'),
    relationships: z
      .array(
        z.object({
          name: composeText.optional().describe('The technical name of a relationship the concept has. Left out: a new one.'),
          verb: composeText.describe('How the concept relates to the other one, for example "belongs to".'),
          concept: composeText.describe('The technical name of the other concept; with createIfMissing also its display name.'),
          createIfMissing: z.boolean().optional().describe('Create the other concept, by name only, when there is none.'),
          description: composeDescription,
        }),
      )
      .max(5000)
      .describe('All relationships the form shows. One that is left out is removed.'),
  })
  .strict();

export const exportBusinessQuerySchema = z.object({
  part: z.enum(['ontology', 'mapping']).default('ontology'),
  format: z.enum(['yaml', 'json']).default('yaml'),
});

export const exportConceptQuerySchema = z.object({
  format: z.enum(['yaml', 'json']).default('yaml'),
});

export const starterOntologyQuerySchema = z.object({
  format: z.enum(['yaml', 'json']).default('yaml'),
});

export const seedBusinessSchema = z.preprocess((v) => v ?? {}, z.object({
  /**
   * `initial` (default): seed an ontology that has no business model (409 when
   * one exists). `add_missing`: add concepts only for datasets that no
   * concept maps to; a dataset whose concept exists without a mapping gets
   * no second concept and is reported as `unmapped_concept` (#510).
   * `fill_domains` (SMQ.20): give concepts without a domain
   * the domain of their one mapped dataset; nothing else changes.
   * `map_unmapped` (#508): give entity concepts that have no mapping the
   * mapping the seed produces for them; nothing else changes.
   * `refresh_descriptions` (#1139): give seeded draft concepts whose
   * description nobody changed the current description of their dataset or
   * field; nothing else changes.
   */
  mode: z.enum(['initial', 'add_missing', 'fill_domains', 'map_unmapped', 'refresh_descriptions']).default('initial'),
  /** `refresh_descriptions` only: write nothing and answer the same counts. */
  dryRun: z.boolean().optional().describe('Only with mode refresh_descriptions: write nothing and answer the same counts.'),
  /**
   * `refresh_descriptions` only: also refresh concepts seeded before the seed
   * recorded its text, when they were never written since (version 1).
   */
  includeUnrecorded: z
    .boolean()
    .optional()
    .describe('Only with mode refresh_descriptions: also refresh concepts seeded before the seed recorded its text, when nothing has written them since (concept version 1).'),
}).superRefine((v, ctx) => {
  // Refused rather than ignored: a `dryRun` that another mode did not honour would write
  if (v.mode === 'refresh_descriptions') return;
  for (const key of ['dryRun', 'includeUnrecorded'] as const) {
    if (v[key] !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is only for mode "refresh_descriptions"` });
  }
}));

/** Loose on the domain name on purpose: the service answers 422 `DOMAIN_NAME_INVALID`. */
const domainName = z.string().max(500);

export const assignDomainSchema = z
  .object({
    /** Concept names, 1 to 500. */
    concepts: z.array(z.string().min(1).max(500)).min(1).max(500),
    /** The domain, or null to clear it. */
    domain: domainName.nullable(),
  })
  .strict();

export const renameDomainSchema = z.object({ from: domainName.min(1), to: domainName }).strict();

export const removeDomainSchema = z.object({ domain: domainName.min(1) }).strict();

/** Loose on the length on purpose: the service answers 422 `DOMAIN_DESCRIPTION_TOO_LONG`. */
const domainDescription = z.string().max(100_000);

export const addDomainSchema = z.object({ name: domainName, description: domainDescription.nullable().optional() }).strict();

export const describeDomainSchema = z.object({ domain: domainName.min(1), description: domainDescription.nullable() }).strict();

export const suggestBusinessDomainsSchema = z
  .object({
    /** `unassigned` (default): concepts without a domain. `all`: every entity concept. */
    scope: z.enum(['unassigned', 'all']).default('unassigned'),
    /** LLM provider type; the default provider when omitted. */
    llmProvider: z.string().min(1).max(100).optional(),
  })
  .strict();
export type SuggestBusinessDomainsBody = z.infer<typeof suggestBusinessDomainsSchema>;

const name = z.string().min(1).max(500);
const unique = <T>(key: (item: T) => string, message: string) => [(items: T[]) => new Set(items.map(key)).size === items.length, { message }] as const;

export const suggestMappingsSchema = z
  .object({
    /** Left out: every concept that can have data and has none. */
    concepts: z.array(name).max(100).optional().describe('Concept names, at most 100. Left out: every concept that can have data and has none. One that has a mapping is left out of the answer.'),
    choices: z
      .array(z.object({ concept: name, dataset: name }).strict())
      .max(100)
      .refine(...unique((c: { concept: string }) => c.concept, 'A concept can have one choice'))
      .optional()
      .describe('The dataset a person picked for a concept: its suggestion is for that dataset. A choice for a concept that is not on the page only counts as wanting the dataset.'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type SuggestMappingsBody = z.infer<typeof suggestMappingsSchema>;

export const applyMappingsSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            concept: name,
            dataset: name,
            fields: z
              .array(z.object({ attribute: name, field: name }).strict())
              .max(2000)
              .refine(...unique((f: { attribute: string }) => f.attribute, 'An attribute can have one field'))
              .default([]),
            relationships: z
              .array(z.object({ name, semanticRelationship: name }).strict())
              .max(500)
              .refine(...unique((r: { name: string }) => r.name, 'A relationship can be connected once'))
              .default([]),
          })
          .strict(),
      )
      .min(1)
      .max(500)
      .refine(...unique((i: { concept: string }) => i.concept, 'A concept can be connected once')),
  })
  .strict();
export type ApplyMappingsBody = z.infer<typeof applyMappingsSchema>;

export const restoreLayerSchema = z
  .object({
    dryRun: z.boolean().optional(),
    /** Kept with the new version; never logged or audited. */
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const restoreElementSchema = restoreLayerSchema.extend({
  /** Bring back the relationships of other concepts that named a deleted concept (default true). */
  includeReferences: z.boolean().optional(),
});

export class SuggestMappingsDto extends createZodDto(suggestMappingsSchema) {}
export class ApplyMappingsDto extends createZodDto(applyMappingsSchema) {}
export class RestoreBusinessLayerDto extends createZodDto(restoreLayerSchema) {}
export class RestoreBusinessElementDto extends createZodDto(restoreElementSchema) {}
export class AssignDomainDto extends createZodDto(assignDomainSchema) {}
export class RenameDomainDto extends createZodDto(renameDomainSchema) {}
export class RemoveDomainDto extends createZodDto(removeDomainSchema) {}
export class AddDomainDto extends createZodDto(addDomainSchema) {}
export class DescribeDomainDto extends createZodDto(describeDomainSchema) {}
export class SuggestBusinessDomainsDto extends createZodDto(suggestBusinessDomainsSchema) {}

export class SeedBusinessDto extends createZodDto(seedBusinessSchema) {}
export class ComposeConceptDto extends createZodDto(composeConceptSchema) {}
/** The import of a checked file of an ontology, workbook or document. */
export const ontologyFileImportSchema = excelImportSchema.extend({ dataLinks: z.enum(['use_fitting', 'leave_out']).optional() });
export class OntologyFileImportDto extends createZodDto(ontologyFileImportSchema) {}
export class ImportBusinessDto extends createZodDto(importBusinessSchema) {}
export class ValidateBusinessDto extends createZodDto(validateBusinessSchema) {}
export class ExportBusinessQueryDto extends createZodDto(exportBusinessQuerySchema) {}
export class ExportConceptQueryDto extends createZodDto(exportConceptQuerySchema) {}
export class StarterOntologyQueryDto extends createZodDto(starterOntologyQuerySchema) {}
