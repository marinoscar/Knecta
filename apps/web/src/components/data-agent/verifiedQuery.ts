import type { DataChatMessage } from '../../types';
import { askedQuestion } from './clarificationReply';
import { verificationStatusOf } from './verificationStatus';

/**
 * The SQL an answer ran, to prefill "Save as verified query" (DA2.15): the last
 * `query_database` call of the executor (a repaired query is recorded as its
 * own call, so the last one is the one that ran). Null when the answer ran no
 * SQL.
 */
export function executedSqlOf(message: DataChatMessage): string | null {
  const calls = message.metadata?.toolCalls ?? [];
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i];
    if (call.name !== 'query_database') continue;
    if (call.phase && call.phase !== 'executor') continue;
    if (typeof call.result === 'string' && /^Pilot\b/i.test(call.result)) continue;
    const sql = call.args?.sql;
    if (typeof sql === 'string' && sql.trim()) return sql.trim();
  }
  return null;
}

/**
 * The SQL "Save as verified query" may offer for an answer, or null. An answer
 * whose verification failed is never offered: its SQL is known to be suspect,
 * and a verified query guides later answers (#555). Neither is one that joined
 * several connections: no single statement gives its result (#649).
 *
 * `canSaveVerified` in apps/api/src/data-agent/answers/answers.types.ts is the
 * server form of this function: keep the two in step. Its `already_verified`
 * (#1062) has no form here: a chat message does not say that a verified query
 * was saved from it. The chat stops offering the save after one in the session
 * (`isVerified` of `useSaveVerifiedQuery`), and the API refuses a second with
 * 409 `ANSWER_ALREADY_VERIFIED`.
 */
export function savableSqlOf(message: DataChatMessage): string | null {
  if (message.role !== 'assistant' || message.status !== 'complete') return null;
  if (verificationStatusOf(message.metadata?.verificationReport) === 'failed') return null;
  if (message.metadata?.crossSource) return null;
  return executedSqlOf(message);
}

/**
 * The verified query behind the "Based on a verified query" chip, or null. Not
 * shown when verification failed: the green chip would read as an approval next
 * to "Verification failed" (#555).
 */
export function verifiedQueryLabelOf(message: DataChatMessage) {
  if (verificationStatusOf(message.metadata?.verificationReport) === 'failed') return null;
  return message.metadata?.verifiedQueryUsed ?? null;
}

/** The user question an assistant message answers, whole when that message was a reply to a clarification. */
export function questionFor(messages: DataChatMessage[], index: number): string {
  return askedQuestion(messages, index) ?? '';
}

/**
 * The last query that ran for an answer, to show it: also for one that cannot
 * be saved. The web form of `finalSql` in
 * apps/api/src/data-agent/feedback/answer-feedback.types.ts.
 */
export function finalSqlOf(message: DataChatMessage): string | null {
  const meta = (message.metadata ?? {}) as { evidence?: { queries?: unknown }; turnSummary?: { sql?: unknown }; stepResults?: unknown };
  const last = (values: unknown[]): string | null =>
    (values.filter((v) => typeof v === 'string' && v.trim() !== '') as string[]).pop() ?? null;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  return (
    last(list(meta.evidence?.queries).map((q) => (q as { sql?: unknown } | null)?.sql)) ??
    last(list(meta.turnSummary?.sql)) ??
    last(list(meta.stepResults).map((r) => (r as { repairedSql?: unknown } | null)?.repairedSql))
  );
}

// ─── Warnings before saving (ANS.6, #977): built in code, they never block ───

export const FOLLOW_UP_WARNING = 'This is a follow-up. Rewrite the question so it stands alone.';
export const PERIOD_WARNING = 'The question says a relative period and the query has fixed dates.';

/** Words whose meaning moves with the day the question is asked. */
const RELATIVE_WORDS = [
  'today', 'yesterday', 'tomorrow', 'tonight', 'recent', 'recently', 'latest', 'current', 'currently', 'now', 'ago', 'so far',
  'year to date', 'quarter to date', 'month to date', 'week to date', 'ytd', 'qtd', 'mtd',
];
const UNITS = 'hours?|days?|weeks?|weekends?|months?|quarters?|semesters?|years?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?';
const NUMBERS = '\\d+|two|three|four|five|six|seven|eight|nine|ten|twelve|few|couple of';
const RELATIVE_PERIOD = new RegExp(
  `\\b(?:${RELATIVE_WORDS.map((w) => w.replace(/ /g, '[\\s-]+')).join('|')}|(?:this|last|past|previous|prior|next)\\s+(?:(?:${NUMBERS})\\s+)?(?:(?:full|complete|calendar|fiscal|business|working)\\s+)?(?:${UNITS}))\\b`,
  'i',
);

/** "last month", "this year", "yesterday", "past 30 days": a period that depends on when it is asked. */
export function hasRelativePeriod(question: string): boolean {
  return RELATIVE_PERIOD.test(question);
}

/** A quoted date ('2026-11-01', '2026-11', '20261101', '11/01/2026'), with or without a time. */
const QUOTED_DATE = /'\s*(?:(?:19|20)\d{2}[-/]\d{1,2}(?:[-/]\d{1,2})?|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d{2})(?:[T\s][^']*)?'/i;
/** DATE(2026, 11, 1), MAKE_DATE(...), DATEFROMPARTS(...). */
const DATE_FROM_PARTS = /\b(?:date|make_date|make_timestamp|datefromparts|date_from_parts)\s*\(\s*(?:19|20)\d{2}\s*,/i;
/** A year compared with a number: EXTRACT(YEAR FROM d) = 2026, YEAR(d) IN (2025, 2026), order_year = 2026. */
const FIXED_YEAR = /year\b[^;'=<>]{0,80}?(?:=|<>|<=?|>=?|\bin\s*\(|\bbetween\b)\s*'?(?:19|20)\d{2}\b/i;

/** Whether a statement holds a date written out, so that it always reads the same period. Comments do not count. */
export function hasDateLiteral(sql: string): boolean {
  // A string is matched first, so that a "--" inside one does not start a comment
  const code = sql.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (part) => (part.startsWith("'") ? part : ' '));
  return QUOTED_DATE.test(code) || DATE_FROM_PARTS.test(code) || FIXED_YEAR.test(code);
}

/** What to look at before a question and its query become a verified one. */
export function verifiedQueryWarnings(pair: { question: string; sql: string; followUp?: boolean }): string[] {
  return [
    ...(pair.followUp ? [FOLLOW_UP_WARNING] : []),
    ...(hasRelativePeriod(pair.question) && hasDateLiteral(pair.sql) ? [PERIOD_WARNING] : []),
  ];
}
