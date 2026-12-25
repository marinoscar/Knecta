import { z } from 'zod';
import { DiagnosticBundleSchema, ReplyShapeSchema } from './bundle.types';
import { component, dateTime } from '../../openapi/response-schema';

export const DiagnosticsSummarySchema = component(
  'DiagnosticsSummary',
  z.object({
    messageId: z.string(),
    chatId: z.string(),
    userId: z.string().describe('The owner of the chat.'),
    createdAt: dateTime(),
    mode: z.enum(['deep_research', 'standard']),
    outcome: z.enum(['error', 'answer', 'clarification', 'cannot_answer']),
    status: z.string(),
    tier: z.string().nullable(),
    durationMs: z.number().nullable(),
    llmCalls: z.number().nullable(),
    costUsd: z.number().nullable().describe('Known only for Deep research answers, whose budget records it; null otherwise (the list prices no trace).'),
    rating: z.enum(['up', 'down']).nullable().describe('`down` when any feedback on the answer is down, else `up` when any is up, else null.'),
    reviewRequested: z.boolean(),
    signals: z.array(z.enum(['cannot_answer', 'repair_used', 'fallback_taken', 'stream_fallback', 'llm_retry', 'llm_timeout', 'degenerate_output', 'slow_call', 'result_truncated', 'guard_fired', 'check_inconclusive', 'clarification_asked', 'budget_exhausted', 'submit_rejected'])).describe('The distinct signal codes of the answer, in the stored order.'),
  }).describe('One answer in the administrator list. Ids, times, codes and numbers only: never a question, SQL, a prompt, an answer, a comment or any other free text.'),
);

export const DiagnosticsSummaryPageSchema = component(
  'DiagnosticsSummaryPage',
  z.object({
    items: z.array(DiagnosticsSummarySchema),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    totalPages: z.number(),
  }),
);

/** It contains itself, so it needs a name. */
component('ReplyShape', ReplyShapeSchema);

/** The bundle the export routes send: the schema that `buildBundle` is typed by. */
export const DiagnosticBundleComponent = component(
  'DiagnosticBundle',
  DiagnosticBundleSchema.describe('Everything recorded about one answer. With level=shareable, texts that can hold data are { redacted: true, reason }.'),
);
