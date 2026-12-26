/**
 * SMQ.19 domains API of a semantic model, as the Domains tab uses it
 * (SMQ.21): read the domains and the domain of each dataset, replace them in
 * one validated write, and ask the AI for a suggestion (which writes nothing).
 *
 * `PUT /domains` takes the whole wanted domain list: a domain of the model
 * that the body does not list is removed. Assignments are partial: a dataset
 * that is not listed keeps its domain. It sends `If-Match` with the model
 * version the screen loaded; the API answers 409 `MODEL_VERSION_STALE` when it
 * is no longer current.
 */
import { api, ApiError } from './api';
import { isTooManyRequests } from './errorCodes';
import { isStaleVersion, STALE_VERSION_MESSAGE } from './semanticModelElements';
import { contextSizeMessage } from './semanticModelSuggestions';

export type DomainOrigin = 'schema' | 'ai' | 'user';
export type DomainStatus = 'suggested' | 'accepted' | 'edited';

/** The API's limits (`domain-document.ts`). */
export const MAX_DOMAIN_NAME = 60;
export const MAX_DOMAIN_DESCRIPTION = 300;
/** Longest reason an assignment may carry. */
export const MAX_ASSIGNMENT_REASON = 200;

export interface ModelDomain {
  name: string;
  description: string;
  origin: DomainOrigin;
  status: DomainStatus;
  datasetCount: number;
}

export interface DomainDataset {
  name: string;
  label: string | null;
  schema: string | null;
  /** First sentence of the dataset's description. */
  description: string;
  domain: string | null;
  /** Why the AI placed it here; null when a person did or nobody said. */
  reason: string | null;
}

export interface DomainsView {
  modelVersion: number;
  domains: ModelDomain[];
  unassignedCount: number;
  datasets: DomainDataset[];
}

/** One domain of a `PUT /domains` body. */
export interface DomainInput {
  name: string;
  /** Omitted: the description stays as it is. */
  description?: string;
  /** Only `accepted` has an effect: it accepts an unchanged suggested domain. */
  status?: DomainStatus;
  /** The name the domain had, when this call renames it. */
  previousName?: string;
  /**
   * Only on a domain the model does not have yet, and only `ai`: a suggested
   * domain the person applied is stored with origin `ai`, status `accepted`.
   */
  origin?: 'ai';
}

export interface DomainAssignmentInput {
  dataset: string;
  domain: string | null;
  /** Why the dataset is in this domain (a suggestion's reason); at most 200 characters. */
  reason?: string;
}

export interface PutDomainsBody {
  domains: DomainInput[];
  assignments: DomainAssignmentInput[];
}

/** `report` of a suggestion (and `report.domains` of a generation run): counts and reason codes only. */
export interface DomainsReport {
  answer: 'suggested' | 'schema_only' | 'skipped' | 'failed';
  suggested: number;
  fromSchema: number;
  fromAi: number;
  unassignedDatasets: number;
  droppedNames: number;
  /** Why the schema domains were used instead of the model's answer. */
  fallback?: 'llm_error' | 'invalid_response';
  /** Why the step did not run. */
  skippedReason?: string;
}

export interface SuggestedDomain extends ModelDomain {
  /** True when the model already has a domain of this name (it is returned as that domain). */
  existing: boolean;
}

export interface SuggestedDataset extends DomainDataset {
  /** The domain the dataset has in the stored model. */
  currentDomain: string | null;
}

export interface DomainSuggestion {
  modelVersion: number;
  domains: SuggestedDomain[];
  unassignedCount: number;
  datasets: SuggestedDataset[];
  assignments: { dataset: string; domain: string | null; reason: string | null }[];
  report: DomainsReport;
  usage: { promptTokens: number; completionTokens: number };
}

export function getDomains(modelId: string): Promise<DomainsView> {
  return api.get<DomainsView>(`/semantic-models/${modelId}/domains`);
}

export function putDomains(modelId: string, body: PutDomainsBody, modelVersion: number): Promise<DomainsView> {
  return api.put<DomainsView>(`/semantic-models/${modelId}/domains`, body, { headers: { 'If-Match': `"${modelVersion}"` } });
}

/** Asks the AI for domains. Spends tokens and saves nothing. */
export function suggestDomains(modelId: string): Promise<DomainSuggestion> {
  return api.post<DomainSuggestion>(`/semantic-models/${modelId}/domains/suggest`, {});
}

export { isStaleVersion, STALE_VERSION_MESSAGE };

/** True when no AI provider can be used for the suggestion (409 `LLM_NOT_CONFIGURED`). */
export function isLlmNotConfigured(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === 'LLM_NOT_CONFIGURED';
}

/** True when the person asked for too many suggestions in a minute (429). */
export function isRateLimited(err: unknown): boolean {
  return err instanceof ApiError && err.status === 429;
}

/** Words for a failed domain write: the stale-version sentence, the problems of a 422, or the API's message. */
export function domainWriteErrorMessage(err: unknown): string {
  if (isStaleVersion(err)) return STALE_VERSION_MESSAGE;
  if (err instanceof ApiError && err.status === 422) {
    const problems = (err.details as { problems?: { message?: string }[] } | undefined)?.problems ?? [];
    const messages = problems.map((p) => p.message).filter((m): m is string => typeof m === 'string' && m !== '');
    if (messages.length > 0) return `${messages.join('. ')}.`;
  }
  return err instanceof Error ? err.message : 'The change failed';
}

/** Words for a failed suggestion that is not `LLM_NOT_CONFIGURED`. */
export function suggestErrorMessage(err: unknown): string {
  if (err instanceof ApiError && isTooManyRequests(err)) {
    const seconds = (err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
    return typeof seconds === 'number' && seconds > 0
      ? `You asked for suggestions too many times. Try again in ${Math.ceil(seconds)} seconds.`
      : 'You asked for suggestions too many times. Try again in a minute.';
  }
  return contextSizeMessage(err) ?? (err instanceof Error ? err.message : 'The suggestion failed');
}
