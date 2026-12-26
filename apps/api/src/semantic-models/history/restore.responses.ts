import { z } from 'zod';
import { RestoreImpactSchema, RestorePreviewSchema, restoredVersion } from '../../change-history/history.responses';
import { component } from '../../openapi/response-schema';
import { AuthoredElementSchema } from '../semantic-models.responses';

/** One element of a semantic model: the first is a dry run. The shape is that of a business layer; a restored element has its row and fragment too. */
export const ModelElementRestoreSchema = component(
  'ModelElementRestore',
  z.union([
    RestorePreviewSchema,
    z.object({
      version: restoredVersion,
      element: component('RestoredModelElement', AuthoredElementSchema.extend({ lineageId: z.string() }).describe('An element row with its fragment and its lineage.'))
        .nullable()
        .describe('Null for the properties of the model, the domains and the context.'),
      impact: RestoreImpactSchema,
    }),
  ]),
);
