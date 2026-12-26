import { z } from 'zod';
import { CHANGED_FIELDS, MODEL_ITEM_KINDS } from '../../change-history/change-types';
import { ElementSideSchema } from '../../change-history/history.responses';
import { component, openObject } from '../../openapi/response-schema';
import { AuthoredElementSchema } from '../semantic-models.responses';
import { RESTORE_REFUSALS, type RestoreRefusalCode } from './restore-refusals';

/** One reason why an older state cannot come back. */
export const RestoreRefusalSchema = component(
  'RestoreRefusal',
  z.object({
    code: z.enum(Object.keys(RESTORE_REFUSALS) as [RestoreRefusalCode, ...RestoreRefusalCode[]]),
    message: z.string(),
    details: openObject('Names only: `missing` (datasets, fields or columns), `kind` and `key` of the element that has the name, or `problems` of the model.'),
  }),
);

export const RestoreWarningSchema = component(
  'RestoreWarning',
  z.object({
    code: z.string().describe('`CHECK_FAILED`, `CHECK_NOT_RUN`, `DATASET_GONE`, or a warning of the check (`plain_aggregate`, `rows_without_match`).'),
    message: z.string(),
    details: openObject('Names, codes and counts').optional(),
  }),
);

export const RestoreChangeSchema = component(
  'RestoreChange',
  z.object({
    kind: z.enum(MODEL_ITEM_KINDS),
    key: z.string(),
    previousKey: z.string().nullable().describe('The name it has today, when the restore renames it.'),
    fields: z.array(z.enum(CHANGED_FIELDS)),
    before: ElementSideSchema.nullable().describe('As it is today. Null when the model does not have it.'),
    after: ElementSideSchema.describe('As the restore stores it, with the check that ran now.'),
  }),
);

const ontologyId = z.string();

export const RestoreImpactSchema = component(
  'RestoreImpact',
  z.object({
    check: z
      .object({
        type: z.enum(['relationship_proof', 'metric_dry_run', 'dataset_query', 'catalog']),
        status: z.enum(['passed', 'failed', 'inconclusive', 'not_checked']),
        reasonCode: z.string().nullable(),
      })
      .nullable()
      .describe('The check that ran on the older version, read-only. Null when nothing is checked: properties of the model, domains, context, a rejected element.'),
    dependents: z.array(z.object({ kind: z.string(), key: z.string(), effect: z.enum(['rewritten', 'check_reset', 'needs_edit']) })),
    verifiedQueries: z.array(z.object({ ontologyId, id: z.string(), question: z.string() })).describe('Active verified queries that use the element. A restore never changes them.'),
    concepts: z.array(z.object({ ontologyId, name: z.string(), effect: z.enum(['mapping_affected']) })).describe('Business concepts mapped to the element. A restore never changes them.'),
    ontologiesOutOfDate: z
      .array(z.object({ id: z.string(), name: z.string(), builtFromVersion: z.number().int().nullable() }))
      .describe('Ontologies on the model that need a rebuild after the restore.'),
    warnings: z.array(RestoreWarningSchema),
  }),
);

export const RestorePreviewSchema = component(
  'RestorePreview',
  z.object({
    canRestore: z.boolean(),
    refusals: z.array(RestoreRefusalSchema),
    fromVersion: z.number().int(),
    nextVersion: z.number().int().describe('The version the restore would make.'),
    changes: z.array(RestoreChangeSchema),
    impact: RestoreImpactSchema,
  }),
);

export const RestoredElementSchema = component(
  'RestoredElement',
  z.object({
    version: z.number().int().describe('The new model version.'),
    element: AuthoredElementSchema.nullable().describe('Null for the properties of the model, the domains and the context.'),
    impact: RestoreImpactSchema,
  }),
);

/** A dry run answers the preview, a restore what it did. */
export const RestoreAnswerSchema = z.union([RestorePreviewSchema, RestoredElementSchema]);
