/**
 * The background job of the bulk synonym suggestions (#827): its steps, what
 * its row holds while it runs, and its audit entry. The result holds model
 * output: it stays in the row, never in a log line or the audit.
 */
import { TOKEN_BUDGET_EXCEEDED } from '../../ai-usage/token-budget.exception';
import { JobRecorder, type JobState } from '../../common/jobs/job-recorder';
import { JobSteps, type JobOutcome, type JobProgressView } from '../../common/jobs/job-steps';
import type { BulkSynonymsResponse, ContextUsed, SuggestionMode } from './suggestion-types';

/** `kind` of the progress view. */
export const SYNONYM_JOB_KIND = 'suggest_synonyms';

export const SYNONYM_JOB_STEPS = new JobSteps(
  [
    { key: 'read_fields', weight: 5 },
    // `done` of `total` fields; those of a batch that failed count too
    { key: 'ask_model', weight: 90 },
    { key: 'check_suggestions', weight: 5 },
  ],
  ['suggestions_failed', 'llm_timeout', 'context_exceeds_model_window', TOKEN_BUDGET_EXCEEDED],
);
export type SynonymJobCode = 'suggestions_failed' | 'llm_timeout' | 'context_exceeds_model_window' | typeof TOKEN_BUDGET_EXCEEDED | 'internal' | 'interrupted';

/** What the audit entry needs, kept in the row so that a sweep can write it too. */
export interface SynonymJobCounts {
  mode: SuggestionMode;
  contextUsed: ContextUsed;
  fieldCount: number;
  datasetCount: number;
  batches: number;
  failedBatches: number;
  /** Suggestions, and how many of them conflict. */
  count: number;
  conflicts: number;
}

export interface SynonymJobState extends JobState {
  steps: ReturnType<typeof SYNONYM_JOB_STEPS.initial>;
  counts: SynonymJobCounts;
  /** Of the batches answered so far; null until the fields are read. */
  result: BulkSynonymsResponse | null;
}

export class SynonymJob extends JobRecorder<SynonymJobState> {
  /** Written with the next step or progress. */
  record(change: { counts: Partial<SynonymJobCounts>; result: BulkSynonymsResponse }): void {
    this.state.counts = { ...this.state.counts, ...change.counts };
    this.state.result = change.result;
  }
}

/** Every batch failed: there is nothing to show. */
export class SuggestionsFailedError extends Error {
  constructor(readonly code: 'suggestions_failed' | 'llm_timeout') {
    super('Every model call of the job failed');
  }
}

/** Meta of `semantic_model.suggestions_requested`: ids, codes and counts, never a suggestion or a name. */
export function synonymJobAuditMeta(
  job: { id: string; semanticModelId: string },
  status: JobOutcome,
  { counts, result, errorCode }: Pick<SynonymJobState, 'counts' | 'result' | 'errorCode'>,
): Record<string, unknown> {
  return {
    semanticModelId: job.semanticModelId,
    jobId: job.id,
    target: 'synonyms',
    bulk: true,
    ...counts,
    outcome: status === 'completed' ? (counts.failedBatches > 0 ? 'partial' : 'ok') : errorCode === 'interrupted' ? 'interrupted' : status,
    skippedCount: result?.skipped.length ?? 0,
    truncated: result?.truncated ?? false,
    traceIds: (result?.traceIds ?? []).slice(0, 20),
    ...(errorCode ? { errorCode } : {}),
  };
}

/** `GET …/suggestions/synonyms/:jobId` and `…/latest`. */
export interface SynonymJobView {
  jobId: string;
  mode: SuggestionMode;
  progress: JobProgressView;
  result: BulkSynonymsResponse | null;
}
