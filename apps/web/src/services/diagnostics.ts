// API functions of the Data Agent diagnostics (epic #514).
//
// The owner's downloads (DIAG.3, #517) are documented in docs/API.md,
// "Diagnostics downloads". The administrator's routes (DIAG.4, #518) follow
// the contract of that issue: every path, query name, header name and response
// shape of them is in this file, so a change there is a change here only.
//
// The downloads are attachments, not the `{ data }` envelope: `downloadAttachment` reads
// the raw response with the web token (refreshed once on a 401).
import { dayRangeInstants, getDisplayTimeZone, toValidDate } from '../ui/timeZone';
import { api } from './api';
import { errorFromResponse, fetchWithSession, readBody } from './http';
import type {
  DiagnosticsFile,
  DiagnosticsFilters,
  DiagnosticsFormat,
  DiagnosticsLevel,
} from '../types/diagnostics';

const enc = encodeURIComponent;

/** The permission the administrator's routes enforce (#518). */
export const DIAGNOSTICS_PERMISSION = 'data_agent:diagnostics';

/** The most answers one export holds (#518). */
export const DIAGNOSTICS_EXPORT_MAX = 500;

/** What differs between the diagnostics downloads and those of Answers (`services/answers.ts`). */
export interface DownloadOptions {
  /** The start of the `-Truncated`, `-Count` and `-Total` header names. */
  headerPrefix?: string;
  /** What a 404 says. */
  notFound?: string;
}

/**
 * A 429 of a diagnostics download, with the seconds of its `Retry-After`.
 * Its own class (not an `ApiError`), with the same `status` and `code` fields.
 */
export class DiagnosticsRateLimitError extends Error {
  readonly status = 429;
  readonly code = 'TOO_MANY_REQUESTS';
  constructor(public retryAfterSeconds: number | null) {
    super(
      retryAfterSeconds !== null
        ? `Too many downloads. Try again in ${retryAfterSeconds} ${retryAfterSeconds === 1 ? 'second' : 'seconds'}.`
        : 'Too many downloads. Try again in a minute.',
    );
    this.name = 'DiagnosticsRateLimitError';
  }
}

/** The filename of a `Content-Disposition: attachment; filename="…"` header. */
function filenameOf(disposition: string | null, fallback: string): string {
  const match = disposition?.match(/filename="?([^";]+)"?/i);
  return match?.[1] ?? fallback;
}

/** The seconds of a `Retry-After` header, or null when absent or not a number. */
function retryAfterOf(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

/**
 * One attachment. `api.getRaw` cannot be used: it reads a failed response's
 * body and drops its headers, and the 429 message needs `Retry-After`.
 */
export async function downloadAttachment(
  endpoint: string,
  fallbackName: string,
  { headerPrefix = 'X-Diagnostics', notFound = 'Diagnostics are not available here.' }: DownloadOptions = {},
): Promise<DiagnosticsFile> {
  const response = await fetchWithSession(api, endpoint, { method: 'GET' });
  if (response.status === 429) throw new DiagnosticsRateLimitError(retryAfterOf(response.headers.get('Retry-After')));
  if (!response.ok) {
    const error = await errorFromResponse(response, 'Download failed');
    // 404: the switch is off, or the answer or chat is unknown, not the caller's or a benchmark trial's.
    if (response.status === 404) error.message = notFound;
    throw error;
  }
  const numberOf = (name: string) => {
    const value = response.headers.get(name);
    return value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  return {
    blob: await readBody(() => response.blob()),
    filename: filenameOf(response.headers.get('Content-Disposition'), fallbackName),
    truncated: response.headers.get(`${headerPrefix}-Truncated`) === 'true',
    count: numberOf(`${headerPrefix}-Count`),
    total: numberOf(`${headerPrefix}-Total`),
  };
}

export function filterParams(filters: DiagnosticsFilters): URLSearchParams {
  const params = new URLSearchParams();
  // The API takes instants with a time zone: `from` included, `to` excluded.
  // A day is the whole day of the display zone, so `to` is the start of the next one.
  // A `from` that already is an instant (the start of the Answers history) is sent as it is.
  const instant = filters.from?.includes('T') ? filters.from : null;
  const days = dayRangeInstants({ from: instant ? null : filters.from, to: filters.to }, filters.timeZone ?? getDisplayTimeZone());
  const from = instant ? toValidDate(instant)?.toISOString() : days.from;
  if (from) params.set('from', from);
  if (days.to) params.set('to', days.to);
  if (filters.outcome) params.set('outcome', filters.outcome);
  if (filters.mode) params.set('mode', filters.mode);
  if (filters.rating) params.set('rating', filters.rating);
  if (filters.signal) params.set('signal', filters.signal);
  if (filters.userId) params.set('userId', filters.userId);
  return params;
}

// ─── The chat owner (DIAG.3) ─────────────────────────────────────────────────

/** The diagnostics of one answer (`data_agent:read`, chat owner). */
export function downloadMessageDiagnostics(
  chatId: string,
  messageId: string,
  format: Exclude<DiagnosticsFormat, 'jsonl'>,
  level: DiagnosticsLevel,
): Promise<DiagnosticsFile> {
  return downloadAttachment(
    `/data-agent/chats/${enc(chatId)}/messages/${enc(messageId)}/diagnostics?format=${format}&level=${level}`,
    `diagnostics-${messageId}-${level}.${format}`,
  );
}

/** The diagnostics of every finished answer of a chat (`data_agent:read`, chat owner). */
export function downloadChatDiagnostics(chatId: string, format: DiagnosticsFormat, level: DiagnosticsLevel): Promise<DiagnosticsFile> {
  return downloadAttachment(`/data-agent/chats/${enc(chatId)}/diagnostics?format=${format}&level=${level}`, `diagnostics-chat-${chatId}-${level}.${format}`);
}

// ─── The administrator (DIAG.4, #518) ────────────────────────────────────────

/** The bundle of one answer of an ontology (`data_agent:diagnostics`). */
export function downloadOntologyMessageDiagnostics(
  ontologyId: string,
  messageId: string,
  format: Exclude<DiagnosticsFormat, 'jsonl'>,
  level: DiagnosticsLevel,
): Promise<DiagnosticsFile> {
  return downloadAttachment(
    `/ontologies/${enc(ontologyId)}/diagnostics/${enc(messageId)}?format=${format}&level=${level}`,
    `diagnostics-${messageId}-${level}.${format}`,
  );
}

/** The filtered answers of an ontology as one file, at most `DIAGNOSTICS_EXPORT_MAX` (`data_agent:diagnostics`). */
export function exportOntologyDiagnostics(
  ontologyId: string,
  filters: DiagnosticsFilters,
  format: Exclude<DiagnosticsFormat, 'json'>,
  level: DiagnosticsLevel,
): Promise<DiagnosticsFile> {
  const params = filterParams(filters);
  params.set('format', format);
  params.set('level', level);
  return downloadAttachment(`/ontologies/${enc(ontologyId)}/diagnostics/export?${params}`, `diagnostics-ontology-${ontologyId}-${level}.${format}`);
}
