// API functions of Answers (epic #971, docs/specs/ANSWERS.md, "Routes").
// All need `data_agent:diagnostics`; one answer that has feedback or a review also
// opens with `ontologies:write`.
import { getDisplayTimeZone } from '../ui/timeZone';
import { api } from './api';
import { downloadAttachment, filterParams } from './diagnostics';
import { hasErrorCode } from './errorCodes';
import type {
  AnswerDetail,
  AnswerInsights,
  AnswersExportFormat,
  AnswersFile,
  AnswersFilters,
  AnswersListResponse,
  AnswersSummary,
  DismissedSuggestionsResponse,
  QuerySuggestionsResponse,
  UsageElementKind,
  UsageElementsResponse,
  UsageExportFormat,
  UsagePatternSort,
  UsagePatternsResponse,
  UsageRebuild,
  UsageSummary,
} from '../types/answers';

const enc = encodeURIComponent;

/** The most rows one page of the list holds. */
export const ANSWERS_PAGE_SIZE_MAX = 100;

/** The most answers one spreadsheet holds. */
export const ANSWERS_EXPORT_MAX = 10_000;

function answersParams(filters: AnswersFilters): URLSearchParams {
  const params = filterParams(filters);
  if (filters.verified) params.set('verified', filters.verified);
  if (filters.savable) params.set('savable', filters.savable);
  if (filters.model) params.set('model', filters.model);
  return params;
}

/** The days of a period and the zone they are of. */
type Period = Pick<AnswersFilters, 'from' | 'to' | 'timeZone'>;

/** The period alone: the figures take no filter of the list. */
const periodQuery = ({ from, to, timeZone }: Period): URLSearchParams => filterParams({ from, to, timeZone });

const withQuery = (path: string, params: URLSearchParams): string => {
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
};

/** The answers on an ontology, newest first, each with its question. */
export function getOntologyAnswers(ontologyId: string, query: AnswersFilters & { page?: number; pageSize?: number } = {}): Promise<AnswersListResponse> {
  const params = answersParams(query);
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(Math.min(query.pageSize, ANSWERS_PAGE_SIZE_MAX)));
  return api.get<AnswersListResponse>(withQuery(`/ontologies/${enc(ontologyId)}/answers`, params));
}

/** The counts of a period. */
export function getAnswersSummary(ontologyId: string, period: Period = {}): Promise<AnswersSummary> {
  return api.get<AnswersSummary>(withQuery(`/ontologies/${enc(ontologyId)}/answers/summary`, periodQuery(period)));
}

/** Every answer in the history, of every ontology, as a spreadsheet, at most `ANSWERS_EXPORT_MAX`. */
export function exportAllAnswers(format: AnswersExportFormat): Promise<AnswersFile> {
  return downloadAttachment(`/data-agent/answers/export?format=${format}`, `answers.${format}`, {
    headerPrefix: 'X-Answers',
    notFound: 'Answers is off, so there is nothing to download.',
  });
}

/** The figures of the Insights tab, for a period. Without a first day it asks for all time, up to `to` if set, as the list does: the route's own default is 30 days. */
export function getAnswerInsights(ontologyId: string, period: Period = {}): Promise<AnswerInsights> {
  const params = periodQuery(period);
  if (!params.has('from')) params.set('allTime', 'true');
  // The zone the weeks are cut in.
  params.set('timeZone', period.timeZone ?? getDisplayTimeZone());
  return api.get<AnswerInsights>(withQuery(`/ontologies/${enc(ontologyId)}/answers/insights`, params));
}

/** One answer with its conversation, feedback and verified query. Every call is recorded in the audit log. */
export function getOntologyAnswer(ontologyId: string, messageId: string): Promise<AnswerDetail> {
  return api.get<AnswerDetail>(`/ontologies/${enc(ontologyId)}/answers/${enc(messageId)}`);
}

/** The filtered answers of an ontology as a spreadsheet, at most `ANSWERS_EXPORT_MAX`. */
export function exportOntologyAnswers(ontologyId: string, filters: AnswersFilters, format: AnswersExportFormat): Promise<AnswersFile> {
  const params = answersParams(filters);
  params.set('format', format);
  return downloadAttachment(`/ontologies/${enc(ontologyId)}/answers/export?${params}`, `answers-${ontologyId}.${format}`, {
    headerPrefix: 'X-Answers',
    notFound: 'Answers are not available here.',
  });
}

// ─── Question usage (epic #1051, docs/specs/QUESTION-USAGE.md, "Routes") ─────
// Every route answers 404 while `dataAgent.usage.enabled` or Answers is off.

type UsagePeriod = Period;

/** The most answers one usage file holds. */
export const USAGE_EXPORT_MAX = 50_000;

/** Without a first day: all time. The routes' own default is the last 30 days. */
const USAGE_START = '1970-01-01T00:00:00.000Z';

function usageParams(period: UsagePeriod): URLSearchParams {
  const params = periodQuery(period);
  if (!params.has('from')) params.set('from', USAGE_START);
  return params;
}

const usagePath = (ontologyId: string, route: string, params: URLSearchParams) => withQuery(`/ontologies/${enc(ontologyId)}/answers/usage/${route}`, params);

/** The counts of the Questions tab for a period; the web divides. */
export function getUsageSummary(ontologyId: string, period: UsagePeriod = {}): Promise<UsageSummary> {
  return api.get<UsageSummary>(usagePath(ontologyId, 'summary', usageParams(period)));
}

/** The questions of a period, grouped by what they computed. Each has an example question, so every call is recorded in the audit log. */
export function listUsagePatterns(ontologyId: string, query: UsagePeriod & { sort?: UsagePatternSort; page?: number; pageSize?: number } = {}): Promise<UsagePatternsResponse> {
  const params = usageParams(query);
  if (query.sort) params.set('sort', query.sort);
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  return api.get<UsagePatternsResponse>(usagePath(ontologyId, 'patterns', params));
}

/** The elements of one kind that the answers of a period used, or (`used: false`) those of the model that none used. */
export function listUsageElements(ontologyId: string, query: UsagePeriod & { kind: UsageElementKind; used?: boolean; page?: number; pageSize?: number }): Promise<UsageElementsResponse> {
  const params = usageParams(query);
  params.set('kind', query.kind);
  if (query.used === false) params.set('used', 'false');
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  return api.get<UsageElementsResponse>(usagePath(ontologyId, 'elements', params));
}

/** Where the usage records of a period are downloaded from, for `exportUsage`: the route needs the session's token. */
export function usageExportUrl(ontologyId: string, period: UsagePeriod, format: UsageExportFormat): string {
  const params = usageParams(period);
  params.set('format', format);
  return usagePath(ontologyId, 'export', params);
}

/** The usage records of a period as a file, one row per answer, at most `USAGE_EXPORT_MAX`. No question, query or value. */
export function exportUsage(ontologyId: string, period: UsagePeriod, format: UsageExportFormat): Promise<AnswersFile> {
  return downloadAttachment(usageExportUrl(ontologyId, period, format), `question-usage-${ontologyId}.${format}`, {
    headerPrefix: 'X-Usage',
    notFound: 'Question usage is not available here.',
  });
}

const suggestionsPath = (ontologyId: string) => `/ontologies/${enc(ontologyId)}/answers/suggestions`;

/** The questions worth saving as verified queries, best first, over the last 90 days (the route's default). Each has a question, so every call is recorded in the audit log. */
export function listQuerySuggestions(ontologyId: string, query: { page?: number; pageSize?: number } = {}): Promise<QuerySuggestionsResponse> {
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  return api.get<QuerySuggestionsResponse>(withQuery(suggestionsPath(ontologyId), params));
}

/** The dismissed suggestions, latest first, 20 per page. No question. */
export function listDismissedSuggestions(ontologyId: string, page = 1): Promise<DismissedSuggestionsResponse> {
  return api.get<DismissedSuggestionsResponse>(`${suggestionsPath(ontologyId)}/dismissed?page=${page}`);
}

/** Nobody gets the suggestion until it is restored. Needs `ontologies:write` too. */
export function dismissQuerySuggestion(ontologyId: string, patternKey: string): Promise<void> {
  return api.put<void>(`${suggestionsPath(ontologyId)}/${enc(patternKey)}/dismissal`);
}

/** Needs `ontologies:write` too. */
export function restoreQuerySuggestion(ontologyId: string, patternKey: string): Promise<void> {
  return api.delete<void>(`${suggestionsPath(ontologyId)}/${enc(patternKey)}/dismissal`);
}

const rebuildPath = (ontologyId: string) => `/ontologies/${enc(ontologyId)}/answers/usage/rebuild`;

/** Record the stored answers that have no up-to-date usage record, in the background. 409 `USAGE_REBUILD_RUNNING` with `details.jobId`. */
export function startUsageRebuild(ontologyId: string): Promise<UsageRebuild> {
  return api.post<UsageRebuild>(rebuildPath(ontologyId));
}

/** One rebuild, or the latest without an id; null when there is none (any more). */
export async function getUsageRebuild(ontologyId: string, jobId = 'latest'): Promise<UsageRebuild | null> {
  try {
    return await api.get<UsageRebuild>(`${rebuildPath(ontologyId)}/${enc(jobId)}`);
  } catch (err) {
    if (hasErrorCode(err, 'USAGE_REBUILD_NOT_FOUND')) return null;
    throw err;
  }
}

/** Ask a rebuild to stop; it ends after the answers it is at. 409 `USAGE_REBUILD_NOT_RUNNING` once it has ended. */
export function cancelUsageRebuild(ontologyId: string, jobId: string): Promise<UsageRebuild> {
  return api.post<UsageRebuild>(`${rebuildPath(ontologyId)}/${enc(jobId)}/cancel`);
}
