/**
 * SMS.4 (#463) bulk synonyms, as the Datasets tab uses them:
 *
 * - `startSynonymJob`: `POST /semantic-models/:id/suggestions/synonyms`,
 *   suggestions for many fields at once (never writes), in a background job
 *   (#827) that `review/useSynonymJob.ts` follows. Default targets are every
 *   in-model field with no synonym, at most 200.
 * - `addSynonyms`: `POST /semantic-models/:id/elements/bulk` with action
 *   `add_synonyms` and `If-Match`, the chosen synonyms in one write.
 *
 * Spec: `docs/specs/SEMANTIC-MODELS.md`, "Bulk synonyms (SMS.4)".
 */
import type { JobProgressView } from '../types/jobProgress';
import { api, ApiError } from './api';
import { isTooManyRequests } from './errorCodes';
import { hasErrorStatus } from './errorCodes';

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

export const isSynonymJobLive = ({ progress }: Pick<BulkSynonymsJob, 'progress'>): boolean => progress.status === 'running' || progress.status === 'queued';

const jobsUrl = (modelId: string) => `/semantic-models/${modelId}/suggestions/synonyms`;

const nullWhenNotFound = (err: unknown): null => {
  if (hasErrorStatus(err, 404)) return null;
  throw err;
};

/** 409 `SUGGESTIONS_RUNNING` (`details.jobId`) while a job of this person on the model runs. */
export function startSynonymJob(modelId: string, body: BulkSynonymsBody): Promise<Pick<BulkSynonymsJob, 'jobId' | 'progress'>> {
  return api.post(jobsUrl(modelId), body);
}

/** One job; null once it is no longer kept (24 hours after it ended). */
export function getSynonymJob(modelId: string, jobId: string): Promise<BulkSynonymsJob | null> {
  return api.get<BulkSynonymsJob>(`${jobsUrl(modelId)}/${jobId}`).catch(nullWhenNotFound);
}

/** This person's latest job on the model, also one whose suggestions were saved; null without one. */
export function getLatestSynonymJob(modelId: string): Promise<BulkSynonymsJob | null> {
  return api.get<BulkSynonymsJob>(`${jobsUrl(modelId)}/latest`).catch(nullWhenNotFound);
}

/** The groups that were answered stay in the result. 409 `SUGGESTIONS_NOT_RUNNING` once it has ended. */
export function cancelSynonymJob(modelId: string, jobId: string): Promise<Pick<BulkSynonymsJob, 'jobId' | 'progress'>> {
  return api.post(`${jobsUrl(modelId)}/${jobId}/cancel`);
}

export function addSynonyms(modelId: string, items: AddSynonymsItem[], modelVersion: number): Promise<AddSynonymsResult> {
  return api.post<AddSynonymsResult>(
    `/semantic-models/${modelId}/elements/bulk`,
    { action: 'add_synonyms', items },
    { headers: { 'If-Match': `"${modelVersion}"` } },
  );
}

/** Seconds to wait after too many requests, or null when the error is not that. */
export function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError) || !isTooManyRequests(err)) return null;
  const n = Number((err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds);
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : 60;
}
