import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const MIN_HISTORY_DAYS = 7;
export const MAX_HISTORY_DAYS = 365;
export const MAX_EXCLUDED_LOGINS = 100;

/** Body of `PUT /api/connections/:id/query-history` (#1349). */
export const updateQueryHistorySchema = z
  .object({
    enabled: z.boolean(),
    days: z.number().int().min(MIN_HISTORY_DAYS).max(MAX_HISTORY_DAYS),
    excludeLogins: z
      // eslint-disable-next-line no-control-regex
      .array(z.string().trim().min(1).max(256).regex(/^[^\u0000]*$/, 'A login holds no NUL character'))
      .max(MAX_EXCLUDED_LOGINS)
      .describe('Logins of the data source whose queries are left out, in any letter case. The login of the connection always is.'),
  })
  .strict();
export type UpdateQueryHistory = z.infer<typeof updateQueryHistorySchema>;
export class UpdateQueryHistoryDto extends createZodDto(updateQueryHistorySchema) {}
