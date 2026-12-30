import { z } from 'zod';
import { component } from '../../openapi/response-schema';

export const AccessSubjectSchema = component(
  'AccessSubject',
  z.object({
    kind: z.enum(['user', 'group']),
    id: z.string(),
    name: z.string().describe('The email for a person without a name.'),
    detail: z.union([z.string(), z.number()]).describe('The email of a person; the number of members of a group.'),
  }),
);
