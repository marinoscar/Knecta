import { Prisma } from '@prisma/client';
import {
  diagnosticsScopeSql,
  HAS_ERROR_SQL,
  IS_DEEP_RESEARCH_SQL,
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

/**
 * "Not yet" of the list (#1063): an answer of outcome `answer` that is not verified. A refusal, a
 * clarification, an error and a stopped answer have nothing to verify: the list shows a dash for them.
 */
const isNotYetVerifiedSql = (verifiedMessageIds: readonly string[]): Prisma.Sql =>
  Prisma.sql`(${OUTCOME_SQL} = 'answer' AND NOT ${isVerifiedSql(verifiedMessageIds)})`;

/** One entry of `metadata.toolCalls`, in `HAS_EXECUTED_SQL`. */
const CALL = Prisma.sql`call.value`;

/**
 * `executedSqlOf` (`answers.types.ts`) is not null: some `query_database` call of the executor,
 * not a pilot, has SQL. Which call is the last does not matter for whether there is one.
 */
const HAS_EXECUTED_SQL = Prisma.sql`EXISTS (
    SELECT 1
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.metadata -> 'toolCalls') = 'array' THEN m.metadata -> 'toolCalls' ELSE '[]'::jsonb END) AS call(value)
    WHERE COALESCE(${CALL} -> 'name' = '"query_database"'::jsonb, FALSE)
      AND NOT (${isSet(Prisma.sql`${CALL} -> 'phase'`)} AND ${CALL} -> 'phase' <> '"executor"'::jsonb)
      AND NOT (COALESCE(jsonb_typeof(${CALL} -> 'result') = 'string', FALSE) AND ${CALL} ->> 'result' ~* '^Pilot\\M')
      AND COALESCE(jsonb_typeof(${CALL} #> '{args,sql}') = 'string', FALSE)
      AND ${CALL} #>> '{args,sql}' ~ '\\S'
  )`;

const VERIFICATION_REPORT = Prisma.sql`m.metadata -> 'verificationReport'`;
const REPORT_IS_OBJECT = Prisma.sql`COALESCE(jsonb_typeof(${VERIFICATION_REPORT}) = 'object', FALSE)`;
const REPORT_STATUS_IS_SET = Prisma.sql`(${REPORT_IS_OBJECT} AND ${isSet(Prisma.sql`${VERIFICATION_REPORT} -> 'status'`)})`;

/** The verification of the answer failed: a report with status `failed`, or with no status and `passed` not set. */
const VERIFICATION_FAILED_SQL = Prisma.sql`(${isSet(VERIFICATION_REPORT)} AND (CASE
    WHEN ${REPORT_STATUS_IS_SET} THEN ${VERIFICATION_REPORT} -> 'status' = '"failed"'::jsonb
    ELSE NOT (${REPORT_IS_OBJECT} AND ${isSet(Prisma.sql`${VERIFICATION_REPORT} -> 'passed'`)})
  END))`;

/**
 * The answer can be saved as a verified query (#1061): `canSaveVerified` (`answers.types.ts`) in
 * SQL, on the same metadata paths. Change them together;
 * `test/data-agent-answers.pg.integration.spec.ts` compares the two over stored answers.
 *
 * Two differences, neither of which changes an answer the agent writes:
 * - A Deep research answer is left out by name. `canSaveVerified` has no such clause: it refuses a
 *   report with `no_sql`, because a report records no `query_database` call of the executor.
 * - "Has SQL" is a non-space character here (`\S`) and `trim()` there, and the pilot test is
 *   `\M` here and `\b` there: they can differ only on unusual Unicode spaces or letters.
 */
export const IS_SAVABLE_SQL = Prisma.sql`(m.status = 'complete'
    AND NOT ${IS_DEEP_RESEARCH_SQL}
    AND NOT ${VERIFICATION_FAILED_SQL}
    AND NOT ${isSet(Prisma.sql`m.metadata -> 'crossSource'`)}
    AND ${HAS_EXECUTED_SQL})`;

/** `savable=no` of the list (#1061): an answer of outcome `answer` that cannot be saved. Other outcomes have nothing to save. */
const isNotSavableSql = Prisma.sql`(${OUTCOME_SQL} = 'answer' AND NOT ${IS_SAVABLE_SQL})`;

/** What "To verify" counts, apart from the rating (#1061): not verified yet, and savable. */
const isToVerifySql = (verifiedMessageIds: readonly string[]): Prisma.Sql =>
  Prisma.sql`${isNotYetVerifiedSql(verifiedMessageIds)} AND ${IS_SAVABLE_SQL}`;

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
    extra.push(filters.verified === 'yes' ? isVerifiedSql(verifiedMessageIds) : isNotYetVerifiedSql(verifiedMessageIds));
  }
  if (filters.savable) extra.push(filters.savable === 'yes' ? IS_SAVABLE_SQL : isNotSavableSql);
  if (filters.model) {
    // The name people see (#1393), or the one at the provider
    extra.push(Prisma.sql`(m.metadata #>> '{answerModel,name}' = ${filters.model}
      OR m.metadata #>> '{diagnostics,context,modelsByPhase,default,model}' = ${filters.model})`);
  }
  return diagnosticsScopeSql(ontologyId, filters, rating, extra);
}

/** One answer as the statement reads it: columns and small JSONB paths, never the whole metadata or the content. */
export interface AnswerRow extends Omit<DiagnosticsSummaryRow, 'traceCount' | 'budget'> {
  tokensUsed: unknown;
  provider: string | null;
  modelsByPhase: unknown;
  modelName: string | null;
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
      m.metadata #>> '{answerModel,name}' AS "modelName",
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

/** `toVerify` counts what the list shows for `outcome=answer&rating=up&verified=no&savable=yes`: the same conditions. */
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
      (count(*) FILTER (WHERE ${isOneOf(ids.up)} AND ${isToVerifySql(ids.verified)}))::int AS "toVerify"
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
      m.metadata #> '{answerModel,name}' AS "modelName",
      m.metadata -> 'durationMs' AS "durationMs",
      m.metadata #> '{tokensUsed,total}' AS "tokensTotal",
      ${USED_VERIFIED_QUERY_SQL} AS "usedVerifiedQuery",
      ${IS_SAVABLE_SQL} AS "savable"
    ${scope}
    ${NEWEST_FIRST_SQL}
    LIMIT ${take}`;
}

/**
 * What `canSaveVerified` needs of these answers: `id`, `status` and a
 * `metadata` with its keys only (QU.6, #1057). The SQL in it is for that check
 * and goes nowhere.
 *
 * And what `foundNoData` needs (QU.13, #1095): `periodOverlap` of the answer,
 * and of the last step that has a result its row count, its period overlap and,
 * for a result of one row, that row. Nothing else of a result is read.
 */
export function answersToSaveSql(messageIds: readonly string[]): Prisma.Sql {
  const parts = SAVABLE_METADATA_KEYS.map((key) => Prisma.sql`${key}::text, m.metadata -> ${key}::text`);
  return Prisma.sql`SELECT m.id AS "id", m.status AS "status", jsonb_build_object(${Prisma.join(parts)}) AS "metadata",
      m.metadata #>> '{periodCoverage,overlap}' AS "periodOverlap",
      (SELECT jsonb_build_object(
          'rowCount', s.step #> '{sqlResult,rowCount}',
          'periodOverlap', s.step #> '{periodCoverage,overlap}',
          'rows', CASE WHEN s.step #>> '{sqlResult,rowCount}' = '1' THEN s.step #> '{sqlResult,rows}' END)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(m.metadata -> 'stepResults') = 'array' THEN m.metadata -> 'stepResults' ELSE '[]'::jsonb END)
          WITH ORDINALITY AS s(step, position)
        WHERE jsonb_typeof(s.step -> 'sqlResult') = 'object'
        ORDER BY s.position DESC LIMIT 1) AS "result"
    FROM data_chat_messages m WHERE ${isOneOf(messageIds)}`;
}
