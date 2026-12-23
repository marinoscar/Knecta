// API functions of the Data Agent diagnostics (epic #514).
//
// The owner's downloads (DIAG.3, #517) are documented in docs/API.md,
// "Diagnostics downloads". The administrator's routes (DIAG.4, #518) follow
// the contract of that issue: every path, query name, header name and response
// shape of them is in this file, so a change there is a change here only.
//
// The downloads are attachments, not the `{ data }` envelope: `download` reads
// the raw response with the web token (refreshed once on a 401).
import { api, ApiError } from './api';
import type {
  DiagnosticsFile,
  DiagnosticsFilters,
  DiagnosticsFormat,
  DiagnosticsLevel,
  DiagnosticsListResponse,
} from '../types/diagnostics';

const enc = encodeURIComponent;

/** The permission the administrator's routes enforce (#518). */
export const DIAGNOSTICS_PERMISSION = 'data_agent:diagnostics';

/** The most answers one export holds (#518). */
export const DIAGNOSTICS_EXPORT_MAX = 500;

const TRUNCATED_HEADER = 'X-Diagnostics-Truncated';
const COUNT_HEADER = 'X-Diagnostics-Count';
const TOTAL_HEADER = 'X-Diagnostics-Total';

/** The most rows one page of the list holds (#518). */
export const DIAGNOSTICS_PAGE_SIZE_MAX = 100;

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
async function download(endpoint: string, fallbackName: string): Promise<DiagnosticsFile> {
  const base = import.meta.env.VITE_API_BASE_URL || '/api';
  const send = () => {
    const token = api.getAccessToken();
    return fetch(`${base}${endpoint}`, {
      method: 'GET',
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  };
  let response = await send();
  if (response.status === 401 && (await api.refreshToken())) response = await send();
  if (response.status === 429) throw new DiagnosticsRateLimitError(retryAfterOf(response.headers.get('Retry-After')));
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))) as { message?: string; code?: string; details?: unknown };
    // 404: the switch is off, or the answer or chat is unknown, not the caller's or a benchmark trial's.
    const message = response.status === 404 ? 'Diagnostics are not available here.' : error.message || 'Download failed';
    throw new ApiError(message, response.status, error.code, error.details);
  }
  const numberOf = (name: string) => {
    const value = response.headers.get(name);
    return value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  return {
    blob: await response.blob(),
    filename: filenameOf(response.headers.get('Content-Disposition'), fallbackName),
    truncated: response.headers.get(TRUNCATED_HEADER) === 'true',
    count: numberOf(COUNT_HEADER),
    total: numberOf(TOTAL_HEADER),
  };
}

function filterParams(filters: DiagnosticsFilters): URLSearchParams {
  const params = new URLSearchParams();
  // The API takes instants with a time zone: `from` included, `to` excluded.
  // A day picked in the browser is the whole local day, so `to` is the start of the next one.
  if (filters.from) {
    const from = new Date(`${filters.from}T00:00:00`);
    if (!Number.isNaN(from.getTime())) params.set('from', from.toISOString());
  }
  if (filters.to) {
    const to = new Date(`${filters.to}T00:00:00`);
    if (!Number.isNaN(to.getTime())) {
      to.setDate(to.getDate() + 1);
      params.set('to', to.toISOString());
    }
  }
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
  return download(
    `/data-agent/chats/${enc(chatId)}/messages/${enc(messageId)}/diagnostics?format=${format}&level=${level}`,
    `diagnostics-${messageId}-${level}.${format}`,
  );
}

/** The diagnostics of every finished answer of a chat (`data_agent:read`, chat owner). */
export function downloadChatDiagnostics(chatId: string, format: DiagnosticsFormat, level: DiagnosticsLevel): Promise<DiagnosticsFile> {
  return download(`/data-agent/chats/${enc(chatId)}/diagnostics?format=${format}&level=${level}`, `diagnostics-chat-${chatId}-${level}.${format}`);
}

// ─── The administrator (DIAG.4, #518) ────────────────────────────────────────

/** Answers of an ontology, newest first (`data_agent:diagnostics`). Never a question. */
export function getOntologyDiagnostics(
  ontologyId: string,
  query: DiagnosticsFilters & { page?: number; pageSize?: number } = {},
): Promise<DiagnosticsListResponse> {
  const params = filterParams(query);
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(Math.min(query.pageSize, DIAGNOSTICS_PAGE_SIZE_MAX)));
  const qs = params.toString();
  return api.get<DiagnosticsListResponse>(`/ontologies/${enc(ontologyId)}/diagnostics${qs ? `?${qs}` : ''}`);
}

/** The bundle of one answer of an ontology (`data_agent:diagnostics`). */
export function downloadOntologyMessageDiagnostics(
  ontologyId: string,
  messageId: string,
  format: Exclude<DiagnosticsFormat, 'jsonl'>,
  level: DiagnosticsLevel,
): Promise<DiagnosticsFile> {
  return download(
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
  return download(`/ontologies/${enc(ontologyId)}/diagnostics/export?${params}`, `diagnostics-ontology-${ontologyId}-${level}.${format}`);
}
