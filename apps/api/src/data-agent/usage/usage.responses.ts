import { z } from 'zod';
import { component, dateTime, jsonColumn, pageOf } from '../../openapi/response-schema';
import { SUGGESTION_REASONS } from './suggestions';
import { FIELD_ROLES, METRIC_ROLES, MISSING_KINDS, PERIOD_KINDS, USAGE_GAPS } from './usage-codes';

export const UsageSummarySchema = component(
  'QuestionUsageSummary',
  z.object({
    period: z.object({ from: dateTime(), to: dateTime() }).describe('The period that was counted: `from` inclusive, `to` exclusive.'),
    answers: z.number().describe('Every record of the period, whatever its outcome.'),
    dataAnswers: z.number().describe('Records with outcome `answer` that ran at least one statement.'),
    patterns: z.object({
      complete: z.number(),
      partial: z.number(),
      none: z.number(),
      distinct: z.number().describe('Different pattern keys: the groups of the period.'),
    }).describe('Records with outcome `answer`, by pattern status.'),
    repeated: z.object({
      answers: z.number(),
      patterns: z.number(),
    }).describe('Pattern keys that occur at least twice in the period, and their answers.'),
    gaps: z.array(z.object({
      code: z.enum(USAGE_GAPS),
      answers: z.number(),
    })).describe('Why records with outcome `answer` have no complete pattern, most first. A record can have several.'),
    nearVerified: z.object({
      matched: z.number().describe('The answer used a verified query.'),
      high: z.number().describe('A score of at least 0.9.'),
      medium: z.number().describe('A score of at least `dataAgent.verifiedQueries.threshold`.'),
      low: z.number().describe('A lower score.'),
      none: z.number().describe('No verified query was close enough to be offered.'),
    }).describe('Data answers by their closest verified query; the first that fits counts.'),
    byTier: z.array(z.object({
      tier: z.string().nullable(),
      answers: z.number(),
      tokensTotal: z.number(),
      answersWithTokens: z.number().describe('Answers that recorded tokens.'),
      llmCalls: z.number(),
      medianDurationMs: z.number().nullable(),
    })).describe('Every record by routing tier, most answers first; null when none was recorded.'),
    periodKinds: z.array(z.object({
      kind: z.enum(PERIOD_KINDS).nullable(),
      answers: z.number(),
    })).describe('Every record by what its question says about time, most first; null when the question could not be read.'),
  }).describe('Counts only, no rate.'),
);

const PatternSchema = component(
  'QuestionPattern',
  z.object({
    v: z.literal(1),
    metrics: z.array(z.string()).describe('Metrics applied as defined, by name.'),
    adaptedMetrics: z.array(z.string()).describe('Metrics computed differently, as hashes.'),
    groupBy: z.array(z.string()).describe('`dataset.field`.'),
    filters: z.array(z.object({ field: z.string(), op: z.string() })).describe('Never a value.'),
    time: z.object({ field: z.string(), grain: z.string().nullable() }).nullable(),
    datasets: z.array(z.string()),
    relationships: z.array(z.string()).describe('The declared relationships the datasets are joined through, by name.'),
    sqlFingerprint: z.string().optional().describe('Partial patterns only: the statements as one hash.'),
  }).describe('What an answer computed, in business terms.'),
);

export const QuestionGroupPageSchema = component(
  'QuestionGroupPage',
  z.object(pageOf(component('QuestionGroup', z.object({
    patternKey: z.string(),
    pattern: jsonColumn(PatternSchema),
    patternStatus: z.enum(['complete', 'partial']),
    gaps: z.array(z.enum(USAGE_GAPS)).describe('Those of any answer of the group.'),
    label: z.string().describe('The pattern in words, built from names of the semantic model.'),
    answers: z.number(),
    people: z.number().describe('Different people; deleted users are not counted.'),
    helpful: z.number().describe('Answers rated `up` with no `down`.'),
    notRight: z.number().describe('Answers with any `down`.'),
    verified: z.number().describe('Answers that used a verified query.'),
    tokensPerAnswer: z.number().nullable().describe('The mean of the answers that recorded tokens.'),
    medianDurationMs: z.number().nullable(),
    sqlFingerprints: z.number().describe('Different queries in the group. The values of conditions do not count; the literals of a calculation do, such as the status in the CASE of a sum.'),
    firstAskedAt: dateTime(),
    lastAskedAt: dateTime(),
    example: z.object({
      messageId: z.string(),
      question: z.string().nullable().describe('Null when the chat has no user message before the answer.'),
    }).nullable().describe('The latest answer of the group that can still be opened; null when there is none.'),
  })))),
);

export const UsageElementPageSchema = component(
  'QuestionUsageElementPage',
  z.object({
    ...pageOf(z.object({
      name: z.string().describe('`dataset.field` for a field.'),
      role: z.enum([...FIELD_ROLES, ...METRIC_ROLES]).optional().describe('How a field or a metric was used.'),
      answers: z.number().optional(),
      people: z.number().optional(),
      lastUsedAt: dateTime().optional(),
    }).describe('With `used=false`, the name alone.')),
    modelTotal: z.number().nullable().describe('Elements of the kind in the current model, without those of `untracked`; null when it cannot be read.'),
    usedInModel: z.number().nullable().describe('How many of them an answer of the period used.'),
    untracked: z.number().describe('Fields of the current model whose use is not recorded: calculated ones, and a second field on the same column. They are in no list of unused fields. 0 for the other kinds.'),
    truncated: z.boolean().describe('The list of unused fields was cut.'),
  }),
);

export const DataGapPageSchema = component(
  'DataGapPage',
  z.object({
    ...pageOf(component('DataGap', z.object({
      kind: z.enum(MISSING_KINDS),
      name: z.string().describe('The concept, or `Concept.attribute` and `Concept.relationship` as the business model names them.'),
      concept: z.string().describe('The concept it belongs to; for a concept, itself.'),
      displayName: z.string().describe('"Supplier", "Supplier · Risk level" or "Supplier is rated by Risk assessment".'),
      conceptDisplayName: z.string(),
      domain: z.string().nullable().describe('The domain of the concept.'),
      questions: z.number().nullable().describe('Questions of the period that needed it, 0 when nobody asked; null when they are not recorded.'),
      people: z.number().nullable().describe('Different people who asked them; deleted users are not counted.'),
      lastAskedAt: dateTime().nullable(),
    }))),
    summary: z.object({
      withoutData: z.number(),
      allItems: z.number().describe('Every concept, attribute and relationship that can have data; calculated ones cannot.'),
      questions: z.number().nullable().describe('Questions that needed at least one item without data, each once.'),
      people: z.number().nullable(),
      olderAnswersNotCounted: z.boolean().describe('True while the period has an answer whose record is from before gaps were recorded: what it missed is in no count until the usage records are rebuilt.'),
    }).describe('Of the whole ontology and period, whatever `domain` and `kind`.'),
    domains: z.array(z.string()).describe('Values for `domain`: those that have an item without data, `Unassigned` last.'),
    countsRecorded: z.boolean(),
    countsReason: z.enum(['usage_off', 'nothing_recorded']).nullable().describe('Why the counts are null; null when they are recorded.'),
    from: dateTime(),
    to: dateTime(),
  }),
);

export const QuerySuggestionPageSchema = component(
  'QuerySuggestionPage',
  z.object(pageOf(component('QuerySuggestion', z.object({
    patternKey: z.string(),
    label: z.string().describe('The pattern in words, built from names of the semantic model.'),
    pattern: jsonColumn(PatternSchema),
    answers: z.number(),
    people: z.number().describe('Different people; deleted users are not counted.'),
    helpful: z.number().describe('Answers rated `up` with no `down`.'),
    notRight: z.number().describe('Answers with any `down`.'),
    sqlAgreement: z.object({
      dominant: z.number().describe('Answers with the most common query. The values of conditions do not count; the literals of a calculation do.'),
      total: z.number().describe('Answers whose query is known.'),
    }),
    lastAskedAt: dateTime(),
    answer: z.object({
      messageId: z.string(),
      question: z.string().nullable().describe('Null when the chat has no user message before the answer.'),
    }).describe('The answer to open and save: the latest helpful one with the most common query that can be saved, else the latest that can.'),
    reasons: z.array(z.enum(SUGGESTION_REASONS)),
  })))),
);

export const DismissedSuggestionPageSchema = component(
  'DismissedQuerySuggestionPage',
  z.object(pageOf(z.object({
    patternKey: z.string(),
    label: z.string().nullable().describe('Null when no usage record has the key any more.'),
    dismissedBy: z.string().nullable().describe('A display name, never an email; null when it has none or the user was deleted.'),
    dismissedAt: dateTime(),
  }))),
);
