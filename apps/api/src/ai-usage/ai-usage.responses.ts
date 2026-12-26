import { z } from 'zod';
import { component, dateTime } from '../openapi/response-schema';

export const TokenBudgetSchema = component(
  'TokenBudget',
  z.object({
    limit: z.number().nullable().describe('The effective daily cap: the own cap, else the default; null: no limit.'),
    source: z.enum(['user', 'default', 'none']).describe('Where the cap comes from.'),
    used: z.number().describe('Tokens counted toward the cap today (UTC).'),
    remaining: z.number().nullable().describe('Null without a limit.'),
    resetsAt: dateTime().describe('The next 12:00 AM UTC, when the count starts again.'),
    warnAtPercent: z.number(),
    state: z.enum(['none', 'ok', 'warning', 'reached']).describe('`none`: no cap applies.'),
  }),
);
