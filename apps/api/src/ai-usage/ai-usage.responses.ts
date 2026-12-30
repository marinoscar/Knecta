import { z } from 'zod';
import { component, dateTime, pageOf } from '../openapi/response-schema';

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

const totals = {
  calls: z.number(),
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  outputTokens: z.number(),
  reasoningTokens: z.number(),
  embeddingTokens: z.number(),
  totalTokens: z.number().describe('The sum of the five token types, which never overlap.'),
};
const UsageTotalsSchema = component('AiUsageTotals', z.object(totals));

const modelNames = {
  displayName: z
    .string()
    .nullable()
    .describe('The name of the registered model. Null when none fits the recorded provider type and name, or several do, and for embeddings.'),
  providerName: z.string().nullable().describe('The name of its provider. Null with `displayName`.'),
};

const figures = {
  from: z.string().describe('First UTC day, YYYY-MM-DD.'),
  to: z.string().describe('Last UTC day, included.'),
  historyStartsOn: z.string().nullable().describe('The day of the oldest recorded usage, when `from` is before it; else `null`'),
  totals: UsageTotalsSchema,
  previousTotalTokens: z.number().describe('The tokens of the period of the same length right before `from`, with the same filters.'),
  byDay: z.array(z.object({ date: z.string(), ...totals })).describe('Every day of the period, days without usage included.'),
  byFeature: z
    .array(z.object({ feature: z.string(), calls: z.number(), totalTokens: z.number(), countsTowardCap: z.boolean() }))
    .describe('Most tokens first.'),
  byModel: z
    .array(
      z.object({
        provider: z.string().describe('The provider type, as recorded.'),
        model: z.string().describe('The name at the provider, as recorded.'),
        kind: z.enum(['chat', 'embedding']),
        calls: z.number(),
        totalTokens: z.number(),
        ...modelNames,
      }),
    )
    .describe('Most tokens first.'),
};

export const UsageSummarySchema = component(
  'AiUsageSummary',
  z.object({
    ...figures,
    activeUsers: z.number().describe('People with at least one call that matches the filters.'),
    totalUsers: z.number().describe('Active accounts.'),
    capsToday: z.object({ reached: z.number(), warning: z.number() }).describe('People by their budget today. No filter narrows it.'),
    person: z
      .object({
        userId: z.string(),
        email: z.string(),
        displayName: z.string().nullable(),
        budget: TokenBudgetSchema,
        daysAtCap: z.number().describe('Days of the period at or above the cap of today; 0 without a cap.'),
      })
      .nullable()
      .describe('Set only with `userId`.'),
  }),
);

export const MyUsageSchema = component('MyAiUsage', z.object({ ...figures, budget: TokenBudgetSchema }));

export const UsageUsersPageSchema = component(
  'AiUsageUsersPage',
  z.object(
    pageOf(
      z.object({
        userId: z.string().nullable().describe('Null for the calls without a person: one last item.'),
        email: z.string().nullable(),
        displayName: z.string().nullable(),
        ...totals,
        today: z
          .object({ used: z.number(), limit: z.number().nullable(), state: z.enum(['none', 'ok', 'warning', 'reached']) })
          .describe('The daily token budget now, as in the budget of the user.'),
      }),
    ),
  ),
);

const { totalTokens, calls, ...types } = totals;
const exportTokens = { ...types, totalTokens };
const exportNames = { modelDisplayName: modelNames.displayName, providerName: modelNames.providerName.describe('The name of its provider. Null with `modelDisplayName`.') };
const exportEmail = z.string().nullable().describe('Null for the calls without a person.');

export const AiUsageExportSchema = component(
  'AiUsageExport',
  z.object({
    from: z.string(),
    to: z.string(),
    detail: z.enum(['daily', 'daily_feature_model', 'calls']),
    generatedAt: dateTime(),
    filters: z.object({ userId: z.string().nullable(), feature: z.string().nullable(), model: z.string().nullable() }),
    truncated: z.boolean().describe('More calls matched than the file holds.'),
    rows: z
      .array(
        z.union([
          z.object({ date: z.string(), userEmail: exportEmail, calls, ...exportTokens }),
          z.object({ date: z.string(), userEmail: exportEmail, feature: z.string(), provider: z.string(), model: z.string(), calls, ...exportTokens, ...exportNames }),
          z.object({
            occurredAt: dateTime(),
            userEmail: exportEmail,
            feature: z.string(),
            kind: z.enum(['chat', 'embedding']),
            provider: z.string(),
            model: z.string(),
            ...exportTokens,
            countsTowardCap: z.boolean(),
            estimated: z.boolean(),
            ...exportNames,
          }),
        ]),
      )
      .describe('One form for each `detail`: `daily`, `daily_feature_model` and `calls`.'),
  }),
);
