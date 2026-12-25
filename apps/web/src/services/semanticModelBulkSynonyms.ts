/**
 * SMS.4 (#463) bulk synonyms, as the Datasets tab uses them:
 *
 * - `suggestBulkSynonyms`: `POST /semantic-models/:id/suggestions/synonyms`,
 *   suggestions for many fields at once (never writes), in a background job
 *   (#827) that it follows to its end. Default targets are every in-model
 *   field with no synonym, at most 200.
 * - `addSynonyms`: `POST /semantic-models/:id/elements/bulk` with action
 *   `add_synonyms` and `If-Match`, the chosen synonyms in one write.
 *
 * Spec: `docs/specs/SEMANTIC-MODELS.md`, "Bulk synonyms (SMS.4)".
 */
import type { JobProgressView } from '../types/jobProgress';
import { api, ApiError } from './api';
import { isTemporaryFailure } from './http';

export type SuggestionMode = 'grounded' | 'creative';

/** A suggested synonym another dataset or field already uses. */
export interface SuggestionConflict {
  kind: 'dataset' | 'field';
  name: string;
  matchedOn: 'name' | 'label' | 'synonym';
}

export interface BulkSynonymSuggestion {
  text: string;
  kind: SuggestionMode;
  reason: string;
  conflict?: SuggestionConflict;
}

export interface BulkSynonymItem {
  elementId: string;
  dataset: string;
  field: string;
  /** May be empty: the model had nothing to suggest for this field. */
  suggestions: BulkSynonymSuggestion[];
}

export type BulkSkipReason = 'not_found' | 'not_a_field' | 'not_in_model' | 'dataset_not_found' | 'llm_error' | 'llm_timeout' | 'invalid_response';

export interface BulkSkipped {
  elementId?: string;
  dataset: string;
  field?: string;
  reason: BulkSkipReason;
}

export interface BulkSynonymsBody {
  elementIds?: string[];
  datasets?: string[];
  mode?: SuggestionMode;
  /** Overrides the saved generation context for this request only; "" = none. */
  context?: string;
  countPerField?: number;
}

export interface BulkSynonymsResult {
  items: BulkSynonymItem[];
  skipped: BulkSkipped[];
  contextUsed: 'model' | 'override' | 'none';
  traceIds: (string | null)[];
  truncated: boolean;
  batches: number;
  fieldCount: number;
}

export interface AddSynonymsItem {
  elementId: string;
  synonyms: string[];
}

export interface AddSynonymsResult {
  action: 'add_synonyms';
  changed: number;
  modelVersion: number;
  keys: string[];
  counts: { dataset: number; field: number; relationship: number; metric: number; total: number };
  synonyms: { requested: number; added: number; duplicates: number; overCap: number };
  fields: { elementId: string; key: string; added: number; synonyms: string[] }[];
}

/** Most fields one bulk request covers (`MAX_BULK_SYNONYM_TARGETS`). */
export const MAX_BULK_SYNONYM_FIELDS = 200;

/** The background job of a bulk request (#827). */
export interface BulkSynonymsJob {
  jobId: string;
  mode: SuggestionMode;
  progress: JobProgressView;
  /** Null while it runs. */
  result: BulkSynonymsResult | null;
}

const JOB_POLL_MS = 2000;
const isLive = ({ progress }: Pick<BulkSynonymsJob, 'progress'>) => progress.status === 'running' || progress.status === 'queued';

/** Follows a job to its end. A poll that failed for a passing reason is repeated. */
async function jobEnded(url: string, jobId: string): Promise<BulkSynonymsJob> {
  for (;;) {
    try {
      const job = await api.get<BulkSynonymsJob>(`${url}/${jobId}`);
      if (!isLive(job)) return job;
    } catch (err) {
      if (!isTemporaryFailure(err)) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS));
  }
}

/** Starts the job and waits for its suggestions. A job of this person that still runs is stopped first. */
export async function suggestBulkSynonyms(modelId: string, body: BulkSynonymsBody): Promise<BulkSynonymsResult> {
  const url = `/semantic-models/${modelId}/suggestions/synonyms`;
  const start = () => api.post<Pick<BulkSynonymsJob, 'jobId'>>(url, body);
  const { jobId } = await start().catch(async (err) => {
    const running = err instanceof ApiError && err.code === 'SUGGESTIONS_RUNNING' ? (err.details as { jobId?: string } | undefined)?.jobId : undefined;
    if (!running) throw err;
    // It can have ended meanwhile (409)
    await api.post(`${url}/${running}/cancel`).catch(() => undefined);
    await jobEnded(url, running);
    return start();
  });
  const { progress, result } = await jobEnded(url, jobId);
  if (progress.status !== 'completed' || !result) {
    throw new ApiError('The suggestions could not be made. Nothing was changed. Try again.', 502, progress.errorCode ?? progress.status);
  }
  return result;
}

export function addSynonyms(modelId: string, items: AddSynonymsItem[], modelVersion: number): Promise<AddSynonymsResult> {
  return api.post<AddSynonymsResult>(
    `/semantic-models/${modelId}/elements/bulk`,
    { action: 'add_synonyms', items },
    { headers: { 'If-Match': `"${modelVersion}"` } },
  );
}

/** Seconds to wait after a 429, or null when the error is not one. */
export function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  const n = Number((err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds);
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : 60;
}
