/**
 * Answer feedback (DA4.18, #351): shapes and pure helpers.
 *
 * A user rates an assistant message (`up` or `down`, with a reason, an
 * optional comment and "Ask for a review"); reviewers with
 * `ontologies:write` see the ontology's queue. Feedback is a signal only:
 * nothing here creates or changes a verified query, a concept or a setting.
 *
 * The comment, the question, the SQL and the evidence are user or warehouse
 * text: never logged or audited. Audit meta holds ids, the rating and
 * counts only (`answerCompletedAuditMeta`, `feedbackAuditMeta`).
 *
 * The web types mirror these in apps/web/src/types/index.ts.
 */

import type { AnswerReviewView } from './answer-review.types';
import type { CanSaveVerified } from '../answers/answers.types';

export const ANSWER_FEEDBACK_RATINGS = ['up', 'down'] as const;
export type AnswerFeedbackRating = (typeof ANSWER_FEEDBACK_RATINGS)[number];

export const ANSWER_FEEDBACK_REASONS = [
  'wrong_number',
  'wrong_data',
  'misunderstood',
  'incomplete',
  'other',
] as const;
export type AnswerFeedbackReason = (typeof ANSWER_FEEDBACK_REASONS)[number];

export const ANSWER_FEEDBACK_REVIEW_STATUSES = ['none', 'open', 'resolved', 'dismissed'] as const;
export type AnswerFeedbackReviewStatus = (typeof ANSWER_FEEDBACK_REVIEW_STATUSES)[number];

export const ANSWER_FEEDBACK_COMMENT_MAX = 1000;

/** How an assistant message ended. */
export type AnswerOutcome = 'answer' | 'clarification' | 'cannot_answer' | 'error' | 'stopped';

/** The user's own feedback on a message, as `message.feedback` of GET /api/data-agent/chats/:id. */
export interface MessageAnswerFeedback {
  rating: AnswerFeedbackRating;
  reason: AnswerFeedbackReason | null;
  comment: string | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
  updatedAt: Date;
}

/** Response of PUT .../feedback. */
export interface AnswerFeedbackView extends MessageAnswerFeedback {
  id: string;
  messageId: string;
  chatId: string;
  ontologyId: string;
  createdAt: Date;
}

/** A short summary of the evidence receipt for the review queue, built in code. */
export interface AnswerEvidenceSummary {
  datasets: string[];
  concepts: string[];
  metrics: string[];
  queryCount: number;
  rowCount: number | null;
  timeWindow: string | null;
  grain: string | null;
  verification: string | null;
  /** Names of evidence checks whose outcome was not ok or not applicable. */
  findings: string[];
}

export interface AnswerFeedbackQueueItem {
  id: string;
  chatId: string;
  messageId: string;
  ontologyId: string;
  rating: AnswerFeedbackRating;
  reason: AnswerFeedbackReason | null;
  comment: string | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
  question: string | null;
  /** The last query that ran, to show it. */
  sql: string | null;
  /** Whether "Save as verified query" may be offered, and the SQL to save (#1017). */
  canSaveVerified: CanSaveVerified;
  evidenceSummary: AnswerEvidenceSummary | null;
  outcome: AnswerOutcome;
  user: { id: string; displayName: string | null } | null;
  resolvedBy: { id: string; displayName: string | null } | null;
  resolvedAt: Date | null;
  /** The reviewers' diagnosis of the answer (DIAG2.3); null when there is none. */
  review: AnswerReviewView | null;
  /** Retention already deleted the answer's traces: keeping them now has nothing to keep. */
  tracesPurged: boolean;
  messageCreatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

type Meta = Record<string, any>;

function asMeta(metadata: unknown): Meta {
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Meta) : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The outcome of a finished assistant message, from its status and metadata. */
export function answerOutcome(status: string, metadata: unknown): AnswerOutcome {
  if (status === 'failed') return 'error';
  if (status === 'cancelled') return 'stopped';
  if (status === 'clarification_needed') return 'clarification';
  const meta = asMeta(metadata);
  if (meta.cannotAnswer) return 'cannot_answer';
  if (meta.error) return 'error';
  return 'answer';
}

/** The final SQL that ran: the last evidence query, else the last executed SQL of the turn summary. */
export function finalSql(metadata: unknown): string | null {
  const meta = asMeta(metadata);
  const queries = Array.isArray(meta.evidence?.queries) ? meta.evidence.queries : [];
  for (let i = queries.length - 1; i >= 0; i--) {
    if (typeof queries[i]?.sql === 'string' && queries[i].sql.trim()) return queries[i].sql;
  }
  const summarySql = strings(meta.turnSummary?.sql).filter((s) => s.trim());
  if (summarySql.length) return summarySql[summarySql.length - 1];
  const steps = Array.isArray(meta.stepResults) ? meta.stepResults : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    if (typeof steps[i]?.repairedSql === 'string' && steps[i].repairedSql.trim()) return steps[i].repairedSql;
  }
  return null;
}

function verificationStatus(meta: Meta): string | null {
  const report = meta.verificationReport;
  if (!report || typeof report !== 'object') return null;
  if (typeof report.status === 'string') return report.status;
  if (typeof report.passed === 'boolean') return report.passed ? 'passed' : 'failed';
  return null;
}

/**
 * Summary of the message's evidence receipt (DA4.4) for the review queue;
 * from the data lineage and turn summary on older messages. Null when the
 * message has no data evidence at all.
 */
export function evidenceSummary(metadata: unknown): AnswerEvidenceSummary | null {
  const meta = asMeta(metadata);
  const ev = meta.evidence && typeof meta.evidence === 'object' ? (meta.evidence as Meta) : null;
  const verification = verificationStatus(meta);
  if (ev) {
    const queries = Array.isArray(ev.queries) ? ev.queries : [];
    const last = queries[queries.length - 1];
    return {
      datasets: strings(ev.datasets),
      concepts: (Array.isArray(ev.concepts) ? ev.concepts : [])
        .map((c: any) => c?.name)
        .filter((n: unknown): n is string => typeof n === 'string'),
      metrics: (Array.isArray(ev.metrics) ? ev.metrics : [])
        .map((m: any) => m?.name)
        .filter((n: unknown): n is string => typeof n === 'string'),
      queryCount: queries.length,
      rowCount: typeof last?.rowCount === 'number' ? last.rowCount : null,
      timeWindow: typeof ev.timeWindow === 'string' ? ev.timeWindow : null,
      grain: typeof ev.grain === 'string' ? ev.grain : null,
      verification,
      findings: (Array.isArray(ev.checks) ? ev.checks : [])
        .filter((c: any) => c && !['ok', 'passed', 'not_applicable'].includes(c.outcome) && typeof c.name === 'string')
        .map((c: any) => c.name as string),
    };
  }
  const lineage = meta.dataLineage && typeof meta.dataLineage === 'object' ? (meta.dataLineage as Meta) : null;
  const summary = meta.turnSummary && typeof meta.turnSummary === 'object' ? (meta.turnSummary as Meta) : null;
  if (!lineage && !summary) return null;
  return {
    datasets: strings(lineage?.datasets ?? summary?.datasets),
    concepts: [],
    metrics: strings(summary?.metrics),
    queryCount: strings(summary?.sql).length,
    rowCount:
      typeof lineage?.rowCount === 'number'
        ? lineage.rowCount
        : typeof summary?.resultShape?.rowCount === 'number'
          ? summary.resultShape.rowCount
          : null,
    timeWindow: typeof summary?.timeWindow === 'string' ? summary.timeWindow : null,
    grain: typeof (lineage?.grain ?? summary?.grain) === 'string' ? (lineage?.grain ?? summary?.grain) : null,
    verification,
    findings: [],
  };
}

/**
 * Meta of the `data_agent.answer_completed` audit event: ids, the mode, the
 * outcome, the routing tier, the LLM call count and the duration. Never the
 * question, the answer, SQL or a value.
 */
export function answerCompletedAuditMeta(input: {
  chatId: string;
  messageId: string;
  ontologyId: string;
  status: string;
  metadata: unknown;
}): {
  chatId: string;
  messageId: string;
  ontologyId: string;
  mode: string;
  outcome: AnswerOutcome;
  tier: string | null;
  llmCalls: number | null;
  durationMs: number | null;
} {
  const meta = asMeta(input.metadata);
  return {
    chatId: input.chatId,
    messageId: input.messageId,
    ontologyId: input.ontologyId,
    mode: meta.mode === 'deep_research' ? 'deep_research' : 'standard',
    outcome: answerOutcome(input.status, input.metadata),
    tier: typeof meta.routing?.tier === 'string' ? meta.routing.tier : null,
    llmCalls: typeof meta.llmCallCount === 'number' ? meta.llmCallCount : null,
    durationMs: typeof meta.durationMs === 'number' ? meta.durationMs : null,
  };
}
