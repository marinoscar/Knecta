// The answers people got from the Data Agent, as an administrator sees them
// (epic #971, docs/specs/ANSWERS.md). Mirrors
// apps/api/src/data-agent/answers/answers.types.ts.
import type { AnswerFeedbackReason, AnswerFeedbackReviewStatus, AnswerReview, DataChatMessage, VerifiedQueryStatus } from './index';
import type { DiagnosticsFile, DiagnosticsFilters, DiagnosticsMode, DiagnosticsOutcome, DiagnosticsRating } from './diagnostics';
import type { JobProgressView } from './jobProgress';

/** `saved`: an active verified query was saved from this answer. `matched`: the answer used one. */
export type AnswerVerified = 'saved' | 'matched';

export interface AnswerTokens {
  prompt: number;
  completion: number;
  total: number;
}

/** One answer of the list. A null number, model or provider was not recorded: it is never 0. */
export interface AnswerSummary {
  messageId: string;
  chatId: string;
  userId: string;
  /** The display name of who asked; null when the API does not know it. */
  userName?: string | null;
  createdAt: string;
  /** Null when the chat has no user message before the answer. */
  question: string | null;
  /** The question is not the first one of its chat. */
  followUp: boolean;
  mode: DiagnosticsMode;
  outcome: DiagnosticsOutcome;
  /** The message's status (`complete`, `failed`, ...). */
  status: string;
  tier: string | null;
  durationMs: number | null;
  llmCalls: number | null;
  tokens: AnswerTokens | null;
  provider: string | null;
  /** The main model of the answer. */
  model: string | null;
  /** Every distinct model the answer used, sorted. */
  models: string[];
  rating: DiagnosticsRating | null;
  /** The reason of the newest "Not right". */
  reason: AnswerFeedbackReason | null;
  reviewRequested: boolean;
  reviewOpen: boolean;
  verified: AnswerVerified | null;
  verifiedQueryId: string | null;
  /** Signal codes; a code this build does not know is shown as it is. */
  signals: string[];
}

export interface AnswersListResponse {
  items: AnswerSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Set when the history cuts the period: the first moment the list reaches back to (ANS.4). */
  historyFrom?: string | null;
}

/** One person's rating of an answer. */
export interface AnswerFeedbackEntry {
  userId: string;
  userName: string | null;
  rating: DiagnosticsRating;
  reason: AnswerFeedbackReason | null;
  comment: string | null;
  reviewRequested: boolean;
  reviewStatus: AnswerFeedbackReviewStatus;
  createdAt: string;
}

/** One answer of the chat, oldest first. */
export interface AnswerConversationItem {
  messageId: string;
  question: string | null;
  outcome: DiagnosticsOutcome;
  rating: DiagnosticsRating | null;
  current: boolean;
}

/** `already_verified`: an active verified query was saved from the answer (#1062); a disabled one does not count. */
export type CannotSaveReason = 'not_finished' | 'verification_failed' | 'cross_connection' | 'no_sql' | 'already_verified';

/** Whether the answer has a query that may become a verified one. It says nothing about the viewer's permission. */
export interface CanSaveVerified {
  allowed: boolean;
  reason: CannotSaveReason | null;
  sql: string | null;
}

/** The verified query saved from an answer. */
export interface AnswerVerifiedQuery {
  id: string;
  status: VerifiedQueryStatus;
  createdAt: string;
  createdByUserId: string | null;
  createdByUserName: string | null;
}

/** One answer, opened. */
export interface AnswerDetail {
  /** Read with administrator access (`data_agent:diagnostics` with Answers on): the conversation is whole. */
  fullAccess: boolean;
  summary: AnswerSummary;
  question: string | null;
  /** As the chat reads it; `metadata` can be null. */
  message: DataChatMessage;
  /** Newest first. */
  feedback: AnswerFeedbackEntry[];
  review: AnswerReview | null;
  /** The answers of the chat; without `fullAccess` only those with feedback or a review. */
  conversation: AnswerConversationItem[];
  verifiedQuery: AnswerVerifiedQuery | null;
  canSaveVerified: CanSaveVerified;
}

/** Counts of an ontology's answers in a period. */
export interface AnswersSummary {
  answers: number;
  rated: number;
  helpful: number;
  notRight: number;
  openReviews: number;
  cannotAnswer: number;
  /** Helpful answers that are not verified and can be saved as a verified query. */
  toVerify: number;
}

/** The filters of the list and of its spreadsheet. Dates are days of `timeZone`, `YYYY-MM-DD`, both included. */
export interface AnswersFilters extends DiagnosticsFilters {
  verified?: 'yes' | 'no';
  /** Whether the answer can be saved as a verified query; `no` keeps answers of outcome `answer` that cannot. */
  savable?: 'yes' | 'no';
  model?: string;
}

export type AnswersExportFormat = 'xlsx' | 'csv';

/** A downloaded spreadsheet; the counts come from its `X-Answers-*` headers. */
export type AnswersFile = DiagnosticsFile;

/** The figures of the Insights tab (ANS.7, #978). Mirrors apps/api/src/data-agent/answers/insights.ts: counts only, the web divides. */
export interface AnswerInsights {
  /** `to` is exclusive. */
  period: { from: string; to: string };
  /** The zone the weeks of `weekly` are cut in. */
  timeZone: string;
  /** More answers matched than are read: the figures are of the newest. */
  truncated: boolean;
  totals: {
    answers: number;
    rated: number;
    helpful: number;
    notRight: number;
    openReviews: number;
    toVerify: number;
    verifiedQueries: number;
    medianDurationMs: number | null;
    tokensPerAnswer: number | null;
    tokensTotal: number;
  };
  outcomes: Record<DiagnosticsOutcome, number>;
  weekly: InsightsWeek[];
  /** The five codes, most first; a count can be 0. */
  reasons: Array<{ reason: AnswerFeedbackReason; count: number }>;
  datasets: InsightsDataset[];
  models: InsightsModel[];
  cannotAnswer: InsightsTopic[];
}

export interface InsightsWeek {
  /** The Monday of the week in `AnswerInsights.timeZone`, `YYYY-MM-DD`. */
  weekStart: string;
  helpful: number;
  notRight: number;
}

export interface InsightsDataset {
  dataset: string;
  answers: number;
  rated: number;
  helpful: number;
  /** Null when it cannot be told: never 0. */
  verifiedQueries: number | null;
}

export interface InsightsModel {
  provider: string | null;
  /** Null for the answers that recorded no model. */
  model: string | null;
  /** The display name of the registered model that wrote them (MDL.9, #1395); null when it is not registered. */
  modelName?: string | null;
  answers: number;
  rated: number;
  helpful: number;
  medianDurationMs: number | null;
  tokensPerAnswer: number | null;
}

export interface InsightsTopic {
  /** A missing concept's name, or a reason code. */
  topic: string;
  kind: 'concept' | 'reason';
  questions: number;
  people: number;
}

// ─── Question usage (epic #1051). Mirrors docs/specs/QUESTION-USAGE.md, "Routes" ───

export type UsagePatternStatus = 'complete' | 'partial' | 'none';
export type UsageElementKind = 'dataset' | 'field' | 'metric' | 'concept' | 'relationship';
export type UsagePatternSort = 'answers' | 'people' | 'tokens';
export type UsageExportFormat = 'csv' | 'jsonl';

/** What an answer computed, in business terms. No filter value and no date. */
export interface UsagePattern {
  v: 1;
  metrics: string[];
  adaptedMetrics: string[];
  groupBy: string[];
  filters: Array<{ field: string; op: string }>;
  time: { field: string; grain: string | null } | null;
  datasets: string[];
  /** The declared relationships the datasets are joined through, by name; empty without a join. */
  relationships: string[];
  sqlFingerprint?: string;
}

/** Counts of the usage records of a period: the web divides. */
export interface UsageSummary {
  /** `to` is exclusive. */
  period: { from: string; to: string };
  answers: number;
  /** Answers with outcome `answer` that ran at least one statement. */
  dataAnswers: number;
  /** Of the answers with outcome `answer`; `distinct` counts different patterns. */
  patterns: { complete: number; partial: number; none: number; distinct: number };
  /** Patterns asked at least twice, and their answers. */
  repeated: { answers: number; patterns: number };
  /** Most first. An answer can have several codes. */
  gaps: Array<{ code: string; answers: number }>;
  /** Of the data answers. */
  nearVerified: { matched: number; high: number; medium: number; low: number; none: number };
  byTier: Array<{ tier: string | null; answers: number; tokensTotal: number; answersWithTokens: number; llmCalls: number; medianDurationMs: number | null }>;
  periodKinds: Array<{ kind: string | null; answers: number }>;
}

/** One group of answers that computed the same. */
export interface UsagePatternGroup {
  patternKey: string;
  pattern: UsagePattern;
  patternStatus: UsagePatternStatus;
  gaps: string[];
  label: string;
  answers: number;
  people: number;
  helpful: number;
  notRight: number;
  verified: number;
  /** Null when none of its answers recorded tokens. */
  tokensPerAnswer: number | null;
  medianDurationMs: number | null;
  sqlFingerprints: number;
  firstAskedAt: string;
  lastAskedAt: string;
  /** The latest answer that can still be opened. */
  example: { messageId: string; question: string | null } | null;
}

interface UsagePage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type UsagePatternsResponse = UsagePage<UsagePatternGroup>;

/** A used element has its counts, one row per role; one that was never used has its name only. */
export interface UsageElementItem {
  name: string;
  role?: string | null;
  answers?: number;
  people?: number;
  lastUsedAt?: string;
}

export interface UsageElementsResponse extends UsagePage<UsageElementItem> {
  /** The elements of the kind in the current model; null when it cannot be read. */
  modelTotal: number | null;
  /** How many of them an answer of the period used. */
  usedInModel: number | null;
  /** Fields whose use cannot be told (calculated, or a second one on the same column): in neither `modelTotal` nor the unused list. 0 for the other kinds. */
  untracked: number;
  /** The list of unused fields was cut. */
  truncated?: boolean;
}

/** A question worth saving as a verified query. */
export interface QuerySuggestion {
  patternKey: string;
  label: string;
  pattern: UsagePattern;
  answers: number;
  people: number;
  helpful: number;
  notRight: number;
  /** Answers with the most common query, of those whose query is known. */
  sqlAgreement: { dominant: number; total: number };
  lastAskedAt: string;
  /** The answer to open and save. */
  answer: { messageId: string; question: string | null };
  /** Codes, possibly none. */
  reasons: string[];
}

export type QuerySuggestionsResponse = UsagePage<QuerySuggestion>;

export interface DismissedSuggestion {
  patternKey: string;
  /** Null when no usage record has the key any more. */
  label: string | null;
  /** A display name; null when it is not known. */
  dismissedBy: string | null;
  dismissedAt: string;
}

export type DismissedSuggestionsResponse = UsagePage<DismissedSuggestion>;

/** The background job that records the usage of the stored answers of an ontology (QU.4, #1055). */
export interface UsageRebuild {
  jobId: string;
  /** `answersRead` is `recordsWritten` plus `skipped`. */
  progress: JobProgressView & { counts: { answersRead: number; recordsWritten: number; skipped: number } };
}
