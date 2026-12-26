import { Prisma } from '@prisma/client';
import {
  diagnosticsScopeSql,
  HAS_ERROR_SQL,
  isSet,
  NEWEST_FIRST_SQL,
  OUTCOME_SQL,
  SUMMARY_COLUMNS_SQL,
  type DiagnosticsSummaryRow,
  type RatingScope,
} from '../diagnostics/admin-diagnostics.sql';
import { SAVABLE_METADATA_KEYS } from './answers.types';
import type { AnswersFilters } from './dto/answers-query.dto';
import type { HistoryWindow } from './history-window';
import type { InsightsAnswerRow } from './insights';

/**
 * The SQL of the Answers list, summary (ANS.2, #973) and Insights (ANS.7, #978), over the scope of
 * the diagnostics list. Every value is a bound parameter. Ratings, reviews and
 * verified queries are read through Prisma and arrive as message ids: no raw
 * statement names their tables (`test/architecture/answer-feedback.spec.ts`,
 * `answer-review.spec.ts`, `verified-queries.spec.ts`).
 */

/** The answer ran the SQL of a verified query. */
const USED_VERIFIED_QUERY_SQL = isSet(Prisma.sql`m.metadata -> 'verifiedQueryUsed'`);

const isOneOf = (messageIds: readonly string[]): Prisma.Sql =>
  messageIds.length > 0 ? Prisma.sql`m.id = ANY(${[...messageIds]}::uuid[])` : Prisma.sql`FALSE`;

/** `AnswerSummary.verified` is not null. `verifiedMessageIds`: the answers with an active verified query. */
const isVerifiedSql = (verifiedMessageIds: readonly string[]): Prisma.Sql =>
  Prisma.sql`(${USED_VERIFIED_QUERY_SQL} OR ${isOneOf(verifiedMessageIds)})`;

export interface AnswersScope {
  /** Null means every ontology that is not being deleted. */
  ontologyId: string | null;
  /** The history window (ANS.4, #975); null when it leaves nothing out of the period. */
  history: HistoryWindow | null;
  filters?: AnswersFilters;
  /** Every answer of one chat. */
  chatId?: string;
  /** Only these answers. */
  messageIds?: readonly string[];
  /** `filters.rating` as message ids. */
  rating?: RatingScope;
  /** The answers with an active verified query; needed with `filters.verified`. */
  verifiedMessageIds?: readonly string[];
}

/** `FROM ... WHERE ...` of the finished answers in scope: never a benchmark chat or an answer still being written. */
export function answersScopeSql({
  ontologyId,
  history,
  filters = {},
  chatId,
  messageIds,
  rating,
  verifiedMessageIds = [],
}: AnswersScope): Prisma.Sql {
  const extra: Prisma.Sql[] = [];
  if (ontologyId === null) {
    // A deletion removes its chats step by step: half of them would be a wrong figure
    extra.push(Prisma.sql`c.ontology_id NOT IN (SELECT o.id FROM ontologies o WHERE o.status = 'deleting')`);
  }
  // Beside the period of the filters, not in place of its `from`: a kept answer still has to be in the period
  if (history) extra.push(Prisma.sql`(m.created_at >= ${history.from} OR ${isOneOf(history.keptMessageIds)})`);
  if (messageIds) extra.push(isOneOf(messageIds));
  if (chatId) extra.push(Prisma.sql`m.chat_id = ${chatId}::uuid`);
  if (filters.verified) {
    const verified = isVerifiedSql(verifiedMessageIds);
    extra.push(filters.verified === 'yes' ? verified : Prisma.sql`NOT ${verified}`);
  }
  if (filters.model) {
    extra.push(Prisma.sql`m.metadata #>> '{diagnostics,context,modelsByPhase,default,model}' = ${filters.model}`);
  }
  return diagnosticsScopeSql(ontologyId, filters, rating, extra);
}

/** One answer as the statement reads it: columns and small JSONB paths, never the whole metadata or the content. */
export interface AnswerRow extends Omit<DiagnosticsSummaryRow, 'traceCount' | 'budget'> {
  tokensUsed: unknown;
  provider: string | null;
  modelsByPhase: unknown;
  usedVerifiedQuery: boolean;
  usedVerifiedQueryId: string | null;
  /** The user message before it replied to a clarification (#1040). */
  isReply: boolean;
}

/** Newest first. Without `page`, every answer in scope. */
export function answersListSql(scope: Prisma.Sql, page?: { take: number; skip: number }): Prisma.Sql {
  return Prisma.sql`SELECT
      ${SUMMARY_COLUMNS_SQL},
      m.metadata -> 'tokensUsed' AS "tokensUsed",
      m.metadata #>> '{diagnostics,context,provider}' AS "provider",
      m.metadata #> '{diagnostics,context,modelsByPhase}' AS "modelsByPhase",
      ${USED_VERIFIED_QUERY_SQL} AS "usedVerifiedQuery",
      m.metadata #>> '{verifiedQueryUsed,id}' AS "usedVerifiedQueryId",
      COALESCE(m.metadata #> '{resolvedQuestion,isReply}' = 'true'::jsonb, FALSE) AS "isReply"
    ${scope}
    ${NEWEST_FIRST_SQL}
    ${page ? Prisma.sql`LIMIT ${page.take} OFFSET ${page.skip}` : Prisma.empty}`;
}

/** The counts that need the database; the rest of `AnswersSummary` follows from them. */
export interface AnswersCountRow {
  answers: number;
  helpful: number;
  notRight: number;
  openReviews: number;
  cannotAnswer: number;
  toVerify: number;
}

/** `toVerify` counts what the list shows for `outcome=answer&rating=up&verified=no`: the same conditions. */
export function answersSummarySql(
  scope: Prisma.Sql,
  ids: { up: readonly string[]; down: readonly string[]; openReview: readonly string[]; verified: readonly string[] },
): Prisma.Sql {
  return Prisma.sql`SELECT
      count(*)::int AS "answers",
      (count(*) FILTER (WHERE ${isOneOf(ids.up)}))::int AS "helpful",
      (count(*) FILTER (WHERE ${isOneOf(ids.down)}))::int AS "notRight",
      (count(*) FILTER (WHERE ${isOneOf(ids.openReview)}))::int AS "openReviews",
      (count(*) FILTER (WHERE ${OUTCOME_SQL} = 'cannot_answer'))::int AS "cannotAnswer",
      (count(*) FILTER (WHERE ${OUTCOME_SQL} = 'answer' AND ${isOneOf(ids.up)} AND NOT ${isVerifiedSql(ids.verified)}))::int AS "toVerify"
    ${scope}`;
}

/** One answer as Insights reads it; its ratings and saved verified queries come from Prisma. */
export interface InsightsSqlRow extends Omit<InsightsAnswerRow, 'verified' | 'ratings'> {
  messageId: string;
  usedVerifiedQuery: boolean;
}

/** The newest `take` answers in scope. JSON values keep their type (`->`, never `->>`): `buildInsights` checks them. */
export function answersInsightsSql(scope: Prisma.Sql, take: number): Prisma.Sql {
  return Prisma.sql`SELECT
      m.id AS "messageId",
      c.owner_id AS "userId",
      m.created_at AS "createdAt",
      m.status AS "status",
      ${HAS_ERROR_SQL} AS "hasError",
      m.metadata -> 'cannotAnswer' AS "cannotAnswer",
      m.metadata #> '{evidence,datasets}' AS "evidenceDatasets",
      m.metadata #> '{diagnostics,context,provider}' AS "provider",
      m.metadata #> '{diagnostics,context,modelsByPhase,default,model}' AS "model",
      m.metadata -> 'durationMs' AS "durationMs",
      m.metadata #> '{tokensUsed,total}' AS "tokensTotal",
      ${USED_VERIFIED_QUERY_SQL} AS "usedVerifiedQuery"
    ${scope}
    ${NEWEST_FIRST_SQL}
    LIMIT ${take}`;
}

/**
 * What `canSaveVerified` needs of these answers: `id`, `status` and a
 * `metadata` with its keys only (QU.6, #1057). The SQL in it is for that check
 * and goes nowhere.
 */
export function answersToSaveSql(messageIds: readonly string[]): Prisma.Sql {
  const parts = SAVABLE_METADATA_KEYS.map((key) => Prisma.sql`${key}::text, m.metadata -> ${key}::text`);
  return Prisma.sql`SELECT m.id AS "id", m.status AS "status", jsonb_build_object(${Prisma.join(parts)}) AS "metadata"
    FROM data_chat_messages m WHERE ${isOneOf(messageIds)}`;
}
