// API functions of Answers (epic #971, docs/specs/ANSWERS.md, "Routes").
// All need `data_agent:diagnostics`; one answer that has feedback or a review also
// opens with `ontologies:write`.
import { api } from './api';
import { downloadAttachment, filterParams } from './diagnostics';
import type { AnswerDetail, AnswerInsights, AnswersExportFormat, AnswersFile, AnswersFilters, AnswersListResponse, AnswersSummary } from '../types/answers';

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
export function getAnswersSummary(ontologyId: string, period: Pick<AnswersFilters, 'from' | 'to'> = {}): Promise<AnswersSummary> {
  return api.get<AnswersSummary>(withQuery(`/ontologies/${enc(ontologyId)}/answers/summary`, filterParams({ from: period.from, to: period.to })));
}

/** Every answer in the history, of every ontology, as a spreadsheet, at most `ANSWERS_EXPORT_MAX`. */
export function exportAllAnswers(format: AnswersExportFormat): Promise<AnswersFile> {
  return downloadAttachment(`/data-agent/answers/export?format=${format}`, `answers.${format}`, {
    headerPrefix: 'X-Answers',
    notFound: 'Answers is off, so there is nothing to download.',
  });
}

/** The figures of the Insights tab, for a period. Without a first day it asks for all time, up to `to` if set, as the list does: the route's own default is 30 days. */
export function getAnswerInsights(ontologyId: string, period: Pick<AnswersFilters, 'from' | 'to'> = {}): Promise<AnswerInsights> {
  const params = filterParams({ from: period.from, to: period.to });
  if (!params.has('from')) params.set('allTime', 'true');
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
