import { z } from 'zod';
import { component } from './response-schema';

export const ApiDocsStatusSchema = component(
  'ApiDocsStatus',
  z.object({
    enabled: z.boolean().describe('Whether /api/docs and the OpenAPI document are served.'),
  }),
);
