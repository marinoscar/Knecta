import { Prisma } from '@prisma/client';
import type { GroupSort } from './dto/usage-query.dto';
import { MISSING_ROLE, type ElementKind, type PatternStatus, type PeriodKind, type UsageGap } from './usage-codes';

/**
 * The SQL of the Questions API (QU.5, #1056), over the two usage tables only.
 * Every value is a bound parameter. Ratings, reviews, messages and verified
 * queries are read through Prisma and joined in code by message id.
 */

/** The records of one ontology and period: `from` inclusive, `to` exclusive. */
export interface UsageScope {
  ontologyId: string;
  from: Date;
  to: Date;
}

const inScope = ({ ontologyId, from, to }: UsageScope): Prisma.Sql =>
  Prisma.sql`u.ontology_id = ${ontologyId}::uuid AND u.answered_at >= ${from} AND u.answered_at < ${to}`;

const IS_ANSWER = Prisma.sql`u.outcome = 'answer'`;
const IS_DATA_ANSWER = Prisma.sql`u.outcome = 'answer' AND u.statement_count >= 1`;
/** Null without values. */
const MEDIAN_DURATION = Prisma.sql`round(percentile_cont(0.5) WITHIN GROUP (ORDER BY u.duration_ms))::int`;

// ─── Summary ───

export interface UsageCountsRow {
  answers: number;
  dataAnswers: number;
  complete: number;
  partial: number;
  none: number;
  matched: number;
  high: number;
  medium: number;
  low: number;
  noScore: number;
}

/** A verified query scored at least this is nearly the question. */
export const NEAR_VERIFIED_HIGH = 0.9;

export function usageCountsSql(scope: UsageScope, threshold: number): Prisma.Sql {
  const near = Prisma.sql`CASE
      WHEN u.verified_query_id IS NOT NULL THEN 'matched'
      WHEN u.nearest_verified_score >= ${NEAR_VERIFIED_HIGH}::float8 THEN 'high'
      WHEN u.nearest_verified_score >= ${threshold}::float8 THEN 'medium'
      WHEN u.nearest_verified_score IS NOT NULL THEN 'low'
      ELSE 'none' END`;
  return Prisma.sql`SELECT
      count(*)::int AS "answers",
      (count(*) FILTER (WHERE r.data_answer))::int AS "dataAnswers",
      (count(*) FILTER (WHERE r.answer AND r.pattern_status = 'complete'))::int AS "complete",
      (count(*) FILTER (WHERE r.answer AND r.pattern_status = 'partial'))::int AS "partial",
      (count(*) FILTER (WHERE r.answer AND r.pattern_status = 'none'))::int AS "none",
      (count(*) FILTER (WHERE r.data_answer AND r.near = 'matched'))::int AS "matched",
      (count(*) FILTER (WHERE r.data_answer AND r.near = 'high'))::int AS "high",
      (count(*) FILTER (WHERE r.data_answer AND r.near = 'medium'))::int AS "medium",
      (count(*) FILTER (WHERE r.data_answer AND r.near = 'low'))::int AS "low",
      (count(*) FILTER (WHERE r.data_answer AND r.near = 'none'))::int AS "noScore"
    FROM (
      SELECT ${IS_ANSWER} AS answer, ${IS_DATA_ANSWER} AS data_answer, u.pattern_status, ${near} AS near
      FROM data_agent_answer_usage u WHERE ${inScope(scope)}
    ) r`;
}

/** Different keys, and those that occur at least twice with their answers. */
export function repeatedSql(scope: UsageScope): Prisma.Sql {
  return Prisma.sql`SELECT
      count(*)::int AS "distinct",
      (count(*) FILTER (WHERE g.n >= 2))::int AS "patterns",
      COALESCE(sum(g.n) FILTER (WHERE g.n >= 2), 0)::int AS "answers"
    FROM (
      SELECT count(*) AS n FROM data_agent_answer_usage u
      WHERE ${inScope(scope)} AND u.pattern_key IS NOT NULL GROUP BY u.pattern_key
    ) g`;
}

export function gapsSql(scope: UsageScope): Prisma.Sql {
  return Prisma.sql`SELECT g.code AS "code", count(*)::int AS "answers"
    FROM data_agent_answer_usage u CROSS JOIN LATERAL unnest(u.pattern_gaps) AS g(code)
    WHERE ${inScope(scope)} AND ${IS_ANSWER}
    GROUP BY g.code ORDER BY 2 DESC, 1`;
}

export interface TierRow {
  tier: string | null;
  answers: number;
  tokensTotal: number;
  answersWithTokens: number;
  llmCalls: number;
  medianDurationMs: number | null;
}

export function byTierSql(scope: UsageScope): Prisma.Sql {
  return Prisma.sql`SELECT
      u.tier AS "tier",
      count(*)::int AS "answers",
      COALESCE(sum(u.tokens_total), 0)::float8 AS "tokensTotal",
      count(u.tokens_total)::int AS "answersWithTokens",
      COALESCE(sum(u.llm_calls), 0)::float8 AS "llmCalls",
      ${MEDIAN_DURATION} AS "medianDurationMs"
    FROM data_agent_answer_usage u WHERE ${inScope(scope)}
    GROUP BY u.tier ORDER BY 2 DESC, 1`;
}

export function periodKindsSql(scope: UsageScope): Prisma.Sql {
  return Prisma.sql`SELECT u.period_kind AS "kind", count(*)::int AS "answers"
    FROM data_agent_answer_usage u WHERE ${inScope(scope)}
    GROUP BY u.period_kind ORDER BY 2 DESC, 1`;
}

// ─── Groups ───

const inGroup = (scope: UsageScope, status?: PatternStatus): Prisma.Sql =>
  Prisma.sql`${inScope(scope)} AND u.pattern_key IS NOT NULL ${status ? Prisma.sql`AND u.pattern_status = ${status}` : Prisma.empty}`;

export function groupCountSql(scope: UsageScope, status?: PatternStatus): Prisma.Sql {
  return Prisma.sql`SELECT count(DISTINCT u.pattern_key)::int AS "total" FROM data_agent_answer_usage u WHERE ${inGroup(scope, status)}`;
}

export interface GroupRow {
  patternKey: string;
  pattern: unknown;
  patternStatus: Exclude<PatternStatus, 'none'>;
  gaps: UsageGap[] | null;
  answers: number;
  people: number;
  verified: number;
  tokensPerAnswer: number | null;
  medianDurationMs: number | null;
  sqlFingerprints: number;
  firstAskedAt: Date;
  lastAskedAt: Date;
}

/** Ties go to more answers, then the latest, then the key. `tokens` is the total of the group. */
const GROUP_ORDER: Record<GroupSort, Prisma.Sql> = {
  answers: Prisma.sql`"answers" DESC, "lastAskedAt" DESC, "patternKey"`,
  people: Prisma.sql`"people" DESC, "answers" DESC, "lastAskedAt" DESC, "patternKey"`,
  tokens: Prisma.sql`"tokens" DESC, "answers" DESC, "lastAskedAt" DESC, "patternKey"`,
};

/** One page of groups. The pattern (equal in a group) and the gaps are read for the page only. */
export function groupsPageSql(scope: UsageScope, q: { status?: PatternStatus; sort: GroupSort; take: number; skip: number }): Prisma.Sql {
  return Prisma.sql`SELECT g.*, one.pattern AS "pattern", gaps.codes AS "gaps"
    FROM (
      SELECT
        u.pattern_key AS "patternKey",
        min(u.pattern_status) AS "patternStatus",
        count(*)::int AS "answers",
        count(DISTINCT u.user_id)::int AS "people",
        count(u.verified_query_id)::int AS "verified",
        COALESCE(sum(u.tokens_total), 0)::float8 AS "tokens",
        round(avg(u.tokens_total))::float8 AS "tokensPerAnswer",
        ${MEDIAN_DURATION} AS "medianDurationMs",
        count(DISTINCT u.sql_fingerprint)::int AS "sqlFingerprints",
        min(u.answered_at) AS "firstAskedAt",
        max(u.answered_at) AS "lastAskedAt"
      FROM data_agent_answer_usage u WHERE ${inGroup(scope, q.status)}
      GROUP BY u.pattern_key
      ORDER BY ${GROUP_ORDER[q.sort]}
      LIMIT ${q.take} OFFSET ${q.skip}
    ) g
    CROSS JOIN LATERAL (
      SELECT u.pattern FROM data_agent_answer_usage u WHERE ${inScope(scope)} AND u.pattern_key = g."patternKey" LIMIT 1
    ) one
    CROSS JOIN LATERAL (
      SELECT array_agg(DISTINCT c.code) AS codes
      FROM data_agent_answer_usage u CROSS JOIN LATERAL unnest(u.pattern_gaps) AS c(code)
      WHERE ${inScope(scope)} AND u.pattern_key = g."patternKey"
    ) gaps
    ORDER BY ${GROUP_ORDER[q.sort]}`;
}

/** One answer of a group. */
export interface GroupMemberRow {
  patternKey: string;
  messageId: string;
  userId: string | null;
  answeredAt: Date;
  sqlFingerprint: string | null;
  /** The verified query the answer used. */
  verifiedQueryId: string | null;
  /** What period its question names. */
  periodKind: PeriodKind | null;
}

/** The answers of every group of the period, or of these groups, newest first. */
export function groupMembersSql(scope: UsageScope, patternKeys?: readonly string[]): Prisma.Sql {
  return Prisma.sql`SELECT
      u.pattern_key AS "patternKey", u.message_id AS "messageId", u.user_id AS "userId",
      u.answered_at AS "answeredAt", u.sql_fingerprint AS "sqlFingerprint", u.verified_query_id AS "verifiedQueryId",
      u.period_kind AS "periodKind"
    FROM data_agent_answer_usage u
    WHERE ${inGroup(scope)} ${patternKeys ? Prisma.sql`AND u.pattern_key = ANY(${[...patternKeys]}::text[])` : Prisma.empty}
    ORDER BY u.answered_at DESC, u.id DESC`;
}

/** The pattern of each key, whatever the period. A key no record has is left out. */
export function patternsOfKeysSql(ontologyId: string, patternKeys: readonly string[]): Prisma.Sql {
  return Prisma.sql`SELECT k.key AS "patternKey", one.pattern AS "pattern"
    FROM unnest(${[...patternKeys]}::text[]) AS k(key)
    CROSS JOIN LATERAL (
      SELECT u.pattern FROM data_agent_answer_usage u WHERE u.ontology_id = ${ontologyId}::uuid AND u.pattern_key = k.key LIMIT 1
    ) one`;
}

// ─── Elements ───

/** What the answers used: never what they missed. */
const elementsInScope = (kind: ElementKind, { ontologyId, from, to }: UsageScope): Prisma.Sql =>
  Prisma.sql`e.ontology_id = ${ontologyId}::uuid AND e.kind = ${kind} AND e.answered_at >= ${from} AND e.answered_at < ${to} AND e.role <> ${MISSING_ROLE}`;

/** Every name and role an answer of the period used. */
export function usedNamesSql(kind: ElementKind, scope: UsageScope): Prisma.Sql {
  return Prisma.sql`SELECT DISTINCT e.name AS "name", e.role AS "role"
    FROM data_agent_answer_usage_elements e WHERE ${elementsInScope(kind, scope)}`;
}

export interface UsedElementRow {
  name: string;
  role: string;
  answers: number;
  people: number;
  lastUsedAt: Date;
}

/** One row per name and role, most answers first. An answer has a name and role at most once. */
export function usedElementsSql(kind: ElementKind, scope: UsageScope, page: { take: number; skip: number }): Prisma.Sql {
  return Prisma.sql`SELECT
      e.name AS "name", e.role AS "role", count(*)::int AS "answers",
      count(DISTINCT u.user_id)::int AS "people", max(e.answered_at) AS "lastUsedAt"
    FROM data_agent_answer_usage_elements e JOIN data_agent_answer_usage u ON u.id = e.usage_id
    WHERE ${elementsInScope(kind, scope)}
    GROUP BY e.name, e.role
    ORDER BY 3 DESC, 5 DESC, 1, 2
    LIMIT ${page.take} OFFSET ${page.skip}`;
}
