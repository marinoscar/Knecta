import { Prisma } from '@prisma/client';
import type { AdminDiagnosticsFilters } from './dto/admin-diagnostics-query.dto';

/**
 * The SQL of the administrator diagnostics list and export (DIAG.4, #518).
 *
 * Every value reaches the statement as a bound parameter (`Prisma.sql`
 * tagged templates only; nothing is concatenated). The fragments without a
 * parameter are constants of this file.
 *
 * The outcome and mode expressions mirror `deriveOutcome` and `deriveMode`
 * (`outcome.ts`); change them together.
 */

/** JavaScript truthiness of a JSONB value: absent, `null`, `false`, `0` and `""` are not set. */
export const isSet = (value: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`(COALESCE(${value}, 'null'::jsonb) NOT IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb))`;

export const HAS_CANNOT_ANSWER_SQL = isSet(Prisma.sql`m.metadata -> 'cannotAnswer'`);
export const HAS_ERROR_SQL = isSet(Prisma.sql`m.metadata -> 'error'`);

/** `deriveOutcome` in SQL. */
export const OUTCOME_SQL = Prisma.sql`(CASE
    WHEN m.status = 'failed' THEN 'error'
    WHEN m.status = 'cancelled' THEN 'stopped'
    WHEN m.status = 'clarification_needed' THEN 'clarification'
    WHEN ${HAS_CANNOT_ANSWER_SQL} THEN 'cannot_answer'
    WHEN ${HAS_ERROR_SQL} THEN 'error'
    ELSE 'answer'
  END)`;

/** `deriveMode` in SQL: true for Deep research. */
export const IS_DEEP_RESEARCH_SQL = Prisma.sql`(COALESCE(m.metadata ->> 'mode' = 'deep_research', false) OR COALESCE(jsonb_typeof(m.metadata -> 'research') = 'object', false))`;

/**
 * The rating filter as message ids. The feedback table is read through Prisma
 * by the caller, never in raw SQL (`test/architecture/answer-feedback.spec.ts`
 * allows no raw statement on it), and reaches the statement as one bound
 * `uuid[]` parameter.
 */
export interface RatingScope {
  /** Only these messages (`rating=up|down`). */
  include?: readonly string[];
  /** None of these messages (`rating=none`: every message that has feedback). */
  exclude?: readonly string[];
}

/**
 * `FROM ... WHERE ...` of the finished assistant messages of the ontology's
 * chats that match the filters. Benchmark trial chats are always excluded and
 * a message still being generated is never listed.
 *
 * `ontologyId` null means every ontology. `extra` holds further conditions on
 * `m` (the message) and `c` (its chat), for the Answers list (ANS.2, #973).
 */
export function diagnosticsScopeSql(
  ontologyId: string | null,
  filters: Omit<AdminDiagnosticsFilters, 'rating'>,
  rating: RatingScope = {},
  extra: readonly Prisma.Sql[] = [],
): Prisma.Sql {
  const conditions: Prisma.Sql[] = [
    ...(ontologyId === null ? [] : [Prisma.sql`c.ontology_id = ${ontologyId}::uuid`]),
    Prisma.sql`c.benchmark_id IS NULL`,
    Prisma.sql`m.role = 'assistant'`,
    Prisma.sql`m.status <> 'generating'`,
  ];
  if (filters.from) conditions.push(Prisma.sql`m.created_at >= ${filters.from}`);
  if (filters.to) conditions.push(Prisma.sql`m.created_at < ${filters.to}`);
  if (filters.userId) conditions.push(Prisma.sql`c.owner_id = ${filters.userId}::uuid`);
  if (filters.outcome) conditions.push(Prisma.sql`${OUTCOME_SQL} = ${filters.outcome}`);
  if (filters.mode) {
    conditions.push(filters.mode === 'deep_research' ? IS_DEEP_RESEARCH_SQL : Prisma.sql`NOT ${IS_DEEP_RESEARCH_SQL}`);
  }
  if (rating.include) {
    conditions.push(rating.include.length > 0 ? Prisma.sql`m.id = ANY(${[...rating.include]}::uuid[])` : Prisma.sql`FALSE`);
  }
  if (rating.exclude && rating.exclude.length > 0) {
    conditions.push(Prisma.sql`m.id <> ALL(${[...rating.exclude]}::uuid[])`);
  }
  if (filters.signal) {
    // Containment: some element of `metadata.diagnostics.signals` has this code
    conditions.push(
      Prisma.sql`COALESCE(m.metadata #> '{diagnostics,signals}' @> ${JSON.stringify([{ code: filters.signal }])}::jsonb, false)`,
    );
  }
  conditions.push(...extra);
  return Prisma.sql`FROM data_chat_messages m
    JOIN data_chats c ON c.id = m.chat_id
    WHERE ${Prisma.join(conditions, ' AND ')}`;
}

/** Newest first; the id breaks ties so that pages do not overlap. */
export const NEWEST_FIRST_SQL = Prisma.sql`ORDER BY m.created_at DESC, m.id DESC`;

/** One row of the list: columns and small JSONB paths only, never the whole metadata, content or a trace. */
export interface DiagnosticsSummaryRow {
  messageId: string;
  chatId: string;
  userId: string;
  createdAt: Date;
  status: string;
  deepResearch: boolean;
  hasCannotAnswer: boolean;
  hasError: boolean;
  tier: string | null;
  durationMs: unknown;
  llmCallCount: unknown;
  traceCount: number;
  budget: unknown;
  signals: unknown;
}

/** The columns the diagnostics list and the Answers list share. */
export const SUMMARY_COLUMNS_SQL = Prisma.sql`m.id AS "messageId",
      m.chat_id AS "chatId",
      c.owner_id AS "userId",
      m.created_at AS "createdAt",
      m.status AS "status",
      ${IS_DEEP_RESEARCH_SQL} AS "deepResearch",
      ${HAS_CANNOT_ANSWER_SQL} AS "hasCannotAnswer",
      ${HAS_ERROR_SQL} AS "hasError",
      m.metadata #>> '{routing,tier}' AS "tier",
      m.metadata -> 'durationMs' AS "durationMs",
      m.metadata -> 'llmCallCount' AS "llmCallCount",
      m.metadata #> '{diagnostics,signals}' AS "signals"`;

export function diagnosticsListSql(scope: Prisma.Sql, take: number, skip: number): Prisma.Sql {
  return Prisma.sql`SELECT
      ${SUMMARY_COLUMNS_SQL},
      (SELECT count(*)::int FROM llm_traces t WHERE t.message_id = m.id) AS "traceCount",
      m.metadata #> '{research,budget}' AS "budget"
    ${scope}
    ${NEWEST_FIRST_SQL}
    LIMIT ${take} OFFSET ${skip}`;
}

export function diagnosticsCountSql(scope: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`SELECT count(*)::int AS "total" ${scope}`;
}

export function diagnosticsIdsSql(scope: Prisma.Sql, take: number): Prisma.Sql {
  return Prisma.sql`SELECT m.id AS "id" ${scope} ${NEWEST_FIRST_SQL} LIMIT ${take}`;
}
