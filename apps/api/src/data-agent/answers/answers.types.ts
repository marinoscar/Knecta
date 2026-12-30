import type { Prisma } from '@prisma/client';
import { deriveMode, deriveOutcome, type DiagnosticMode, type DiagnosticOutcome } from '../diagnostics/outcome';
import { finite, signalCodesOf, tierOf } from '../diagnostics/admin-diagnostics.service';
import type { DiagnosticSignalCode } from '../diagnostics/types';
import type { AnswerQuestion } from '../answer-question';
import type { AnswerFeedbackRating, AnswerFeedbackReason, AnswerFeedbackReviewStatus } from '../feedback/answer-feedback.types';
import type { AnswerReviewView } from '../feedback/answer-review.types';
import type { AnswerVerifiedQuery } from '../../ontologies/verified-queries/verified-query-answers.service';
import type { AnswerRow } from './answers.sql';

/**
 * Answers (ANS.2, #973; docs/specs/ANSWERS.md): shapes and pure helpers.
 *
 * Unlike the diagnostics list, an answer here carries its question. The
 * question, a comment, SQL and the answer are never logged or audited. A value
 * that was not recorded is null, never 0. There is no cost.
 */

export interface AnswerTokens {
  prompt: number;
  completion: number;
  total: number;
}

export interface AnswerSummary {
  messageId: string;
  chatId: string;
  /** The owner of the chat. */
  userId: string;
  /** Their display name, never an email; null when there is none. */
  userName: string | null;
  createdAt: Date;
  /** As the chat prefills it: a reply to a clarification comes with the question it completes. Null when the chat has no user message before the answer. */
  question: string | null;
  /** The question is not the first of its chat. */
  followUp: boolean;
  mode: DiagnosticMode;
  outcome: DiagnosticOutcome;
  status: string;
  tier: string | null;
  durationMs: number | null;
  llmCalls: number | null;
  tokens: AnswerTokens | null;
  provider: string | null;
  /** The display name of the model the answer ran on, as it was then (#1388); null for an older answer. */
  modelName: string | null;
  /** The name at the provider of the run's default model. */
  model: string | null;
  /** Every model the run used, sorted. */
  models: string[];
  /** `down` when any feedback is down, else `up` when any is up. */
  rating: AnswerFeedbackRating | null;
  /** The reason of the newest `down` feedback. */
  reason: AnswerFeedbackReason | null;
  reviewRequested: boolean;
  reviewOpen: boolean;
  /** `saved`: an active verified query was saved from the answer; `matched`: the answer used one. */
  verified: 'saved' | 'matched' | null;
  verifiedQueryId: string | null;
  signals: DiagnosticSignalCode[];
}

export interface AnswerSummaryPage {
  items: AnswerSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** The history cutoff when it cuts the period (ANS.4, #975); null when nothing is left out. */
  historyFrom: Date | null;
}

/** Counts of answers, never of ratings. */
export interface AnswersSummary {
  answers: number;
  rated: number;
  helpful: number;
  notRight: number;
  openReviews: number;
  cannotAnswer: number;
  /** Helpful answers that are not verified yet and can be saved as a verified query (#1061). */
  toVerify: number;
}

export interface AnswerFeedbackEntry {
  userId: string;
  userName: string | null;
  rating: AnswerFeedbackRating;
  reason: AnswerFeedbackReason | null;
  comment: string | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
  createdAt: Date;
}

export interface AnswerConversationItem {
  messageId: string;
  question: string | null;
  outcome: DiagnosticOutcome;
  rating: AnswerFeedbackRating | null;
  /** The answer that was opened. */
  current: boolean;
}

export type CannotSaveReason = 'already_verified' | 'not_finished' | 'verification_failed' | 'cross_connection' | 'no_sql';

export interface CanSaveVerified {
  allowed: boolean;
  reason: CannotSaveReason | null;
  sql: string | null;
}

export interface AnswerDetail {
  /** Read with administrator access: the conversation is whole and `message.metadata` is as stored (#1040). */
  fullAccess: boolean;
  summary: AnswerSummary;
  question: string | null;
  /** As in GET /api/data-agent/chats/:id; `metadata` has no `diagnostics` or `activity` for a reviewer of another person's answer. */
  message: {
    id: string;
    chatId: string;
    role: string;
    content: string;
    metadata: unknown;
    status: string;
    createdAt: Date;
  };
  /** Newest first. */
  feedback: AnswerFeedbackEntry[];
  review: AnswerReviewView | null;
  conversation: AnswerConversationItem[];
  verifiedQuery: (AnswerVerifiedQuery & { createdByUserName: string | null }) | null;
  canSaveVerified: CanSaveVerified;
}

type Meta = Record<string, any>;

const asMeta = (value: unknown): Meta => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Meta) : {});
const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** Metadata without the technical record of the run (`diagnostics`, `activity`), which needs `data_agent:diagnostics`. */
export function withoutRunRecord(metadata: Prisma.JsonValue): Prisma.JsonValue {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return metadata;
  const { diagnostics: _diagnostics, activity: _activity, ...rest } = metadata;
  return rest;
}

/** What to show for a person. A name that is an email address is not shown. */
export function personName(user: { displayName: string | null; providerDisplayName: string | null } | null | undefined): string | null {
  const name = user?.displayName || user?.providerDisplayName || null;
  return name && !name.includes('@') ? name : null;
}

/**
 * `metadata.tokensUsed`. The agent stores a total of 0 when the provider
 * reported no usage, so 0 means not recorded.
 */
function tokensOf(stored: unknown): AnswerTokens | null {
  const used = asMeta(stored);
  const prompt = finite(used.prompt);
  const completion = finite(used.completion);
  if (prompt === null || completion === null) return null;
  const total = finite(used.total) ?? prompt + completion;
  return total === 0 ? null : { prompt, completion, total };
}

function modelsOf(modelsByPhase: unknown): { model: string | null; models: string[] } {
  const phases = asMeta(modelsByPhase);
  const models = Object.values(phases).flatMap((phase) => nonEmpty(asMeta(phase).model) ?? []);
  return { model: nonEmpty(asMeta(phases.default).model), models: [...new Set(models)].sort() };
}

export interface FeedbackFacts {
  rating: AnswerFeedbackRating;
  reason: AnswerFeedbackReason | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
}

/** The feedback of one answer, newest first, as the summary shows it. */
export function summariseFeedback(feedback: readonly FeedbackFacts[]): Pick<AnswerSummary, 'rating' | 'reason' | 'reviewRequested' | 'reviewOpen'> {
  const down = feedback.find((f) => f.rating === 'down');
  return {
    rating: down ? 'down' : feedback.length > 0 ? 'up' : null,
    reason: down?.reason ?? null,
    reviewRequested: feedback.some((f) => f.reviewRequested),
    reviewOpen: feedback.some((f) => f.reviewStatus === 'open'),
  };
}

export function toAnswerSummary(
  row: AnswerRow,
  found: {
    question?: AnswerQuestion;
    userName: string | null;
    feedback: readonly FeedbackFacts[];
    verifiedQuery?: AnswerVerifiedQuery;
  },
): AnswerSummary {
  const saved = found.verifiedQuery?.status === 'active' ? found.verifiedQuery : null;
  return {
    messageId: row.messageId,
    chatId: row.chatId,
    userId: row.userId,
    userName: found.userName,
    createdAt: row.createdAt,
    question: found.question?.question ?? null,
    followUp: found.question?.followUp === true,
    mode: deriveMode({ mode: row.deepResearch ? 'deep_research' : undefined }),
    outcome: deriveOutcome(row.status, { cannotAnswer: row.hasCannotAnswer === true, error: row.hasError === true }),
    status: row.status,
    tier: tierOf(row.tier),
    durationMs: finite(row.durationMs),
    llmCalls: finite(row.llmCallCount),
    tokens: tokensOf(row.tokensUsed),
    provider: nonEmpty(row.provider),
    modelName: nonEmpty(row.modelName),
    ...modelsOf(row.modelsByPhase),
    ...summariseFeedback(found.feedback),
    verified: saved ? 'saved' : row.usedVerifiedQuery === true ? 'matched' : null,
    verifiedQueryId: saved ? saved.id : row.usedVerifiedQuery === true ? nonEmpty(row.usedVerifiedQueryId) : null,
    signals: signalCodesOf(row.signals),
  };
}

/** The last `query_database` call of the executor: a repaired query is its own call, so the last one ran. */
function executedSqlOf(meta: Meta): string | null {
  const calls: unknown[] = Array.isArray(meta.toolCalls) ? meta.toolCalls : [];
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = asMeta(calls[i]);
    if (call.name !== 'query_database') continue;
    if (call.phase && call.phase !== 'executor') continue;
    if (typeof call.result === 'string' && /^Pilot\b/i.test(call.result)) continue;
    const sql = asMeta(call.args).sql;
    if (typeof sql === 'string' && sql.trim()) return sql.trim();
  }
  return null;
}

/** Every key of the metadata that `canSaveVerified` reads, for a caller that does not read the whole of it (`answersToSaveSql`). */
export const SAVABLE_METADATA_KEYS = ['verificationReport', 'crossSource', 'toolCalls'] as const;

/**
 * Whether "Save as verified query" may be offered for an answer, and its SQL.
 *
 * The server form of `savableSqlOf` in
 * apps/web/src/components/data-agent/verifiedQuery.ts, which the chat uses:
 * keep the two in step. It says why not; it does not say whether the caller
 * may save (`ontologies:write`), and saving checks the SQL again.
 *
 * `alreadyVerified`: an active verified query was saved from this answer
 * (ANS.16, #1062). It comes first, as the save is refused whatever the answer
 * holds. A disabled one, or an answer that only used a verified query, does not count.
 * `savableSqlOf` has no form of it: the chat does not know what was saved.
 *
 * `IS_SAVABLE_SQL` (`answers.sql.ts`) is this rule in SQL, for "To verify" and
 * the `savable` filter (#1061): change the two together. It has no `alreadyVerified`:
 * "To verify" leaves out a verified answer by its own condition.
 */
export function canSaveVerified(message: { status: string; metadata: unknown }, alreadyVerified = false): CanSaveVerified {
  const no = (reason: CannotSaveReason): CanSaveVerified => ({ allowed: false, reason, sql: null });
  if (alreadyVerified) return no('already_verified');
  const meta = asMeta(message.metadata);
  if (message.status !== 'complete') return no('not_finished');
  const report = meta.verificationReport ? asMeta(meta.verificationReport) : null;
  if (report && (report.status || (report.passed ? 'passed' : 'failed')) === 'failed') return no('verification_failed');
  if (meta.crossSource) return no('cross_connection');
  const sql = executedSqlOf(meta);
  return sql === null ? no('no_sql') : { allowed: true, reason: null, sql };
}
