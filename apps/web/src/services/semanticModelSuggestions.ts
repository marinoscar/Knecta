/**
 * SMS.1 and SMS.2 (epic #459): the generation context of a semantic model and
 * AI suggestions of synonyms and descriptions for one dataset or field.
 *
 * - `GET /semantic-models/:id/context` reads the saved context;
 *   `PUT .../context` replaces it with `If-Match` (409 `MODEL_VERSION_STALE`).
 * - `POST /semantic-models/:id/elements/:elementId/suggestions` asks for
 *   suggestions. It never writes the model: a kept suggestion only fills the
 *   reviewer's form, which saves through the normal edit path.
 */
import { api, ApiError } from './api';
import { STALE_VERSION_MESSAGE, isStaleVersion } from './semanticModelElements';

/** Most characters of a generation context (the API refuses more). */
export const MAX_CONTEXT = 8000;

export interface ContextUser {
  id: string;
  name: string | null;
}

/** `GET`/`PUT /semantic-models/:id/context`. */
export interface GenerationContext {
  semanticModelId: string;
  context: string | null;
  length: number;
  createdBy: ContextUser | null;
  updatedBy: ContextUser | null;
  updatedAt: string | null;
  modelVersion: number;
  /** PUT only: false when the text was already stored. */
  changed?: boolean;
}

export function getGenerationContext(modelId: string): Promise<GenerationContext> {
  return api.get<GenerationContext>(`/semantic-models/${modelId}/context`);
}

export function saveGenerationContext(modelId: string, context: string, modelVersion: number): Promise<GenerationContext> {
  return api.put<GenerationContext>(`/semantic-models/${modelId}/context`, { context }, { headers: { 'If-Match': `"${modelVersion}"` } });
}

export type SuggestionTarget = 'synonyms' | 'description';
export type SuggestionMode = 'grounded' | 'creative';

export interface SuggestionConflict {
  kind: 'dataset' | 'field' | 'metric';
  /** Element key: `orders`, `orders.order_date` or `return_rate`. */
  name: string;
  matchedOn: 'name' | 'label' | 'synonym';
}

export interface Suggestion {
  text: string;
  kind: SuggestionMode;
  reason: string;
  conflict?: SuggestionConflict;
}

export interface SuggestionsResponse {
  suggestions: Suggestion[];
  contextUsed: 'model' | 'override' | 'none';
  traceId: string | null;
}

export interface SuggestionsRequest {
  target: SuggestionTarget;
  mode: SuggestionMode;
  /** Overrides the saved context for this request only ("" means none). */
  context?: string;
  count?: number;
}

export function requestSuggestions(modelId: string, elementId: string, body: SuggestionsRequest): Promise<SuggestionsResponse> {
  return api.post<SuggestionsResponse>(`/semantic-models/${modelId}/elements/${elementId}/suggestions`, body);
}

/** Seconds to wait after a 429, when the API said. */
export function retryAfterSeconds(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 429) return null;
  const s = (err.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  return typeof s === 'number' && Number.isFinite(s) ? Math.max(1, Math.ceil(s)) : null;
}

/** Words for a failed suggestion request, by status and code. */
export function suggestionErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : 'Suggestions could not be loaded';
  if (err.status === 429) {
    const s = retryAfterSeconds(err);
    return s ? `Too many suggestion requests. Try again in ${s} ${s === 1 ? 'second' : 'seconds'}.` : 'Too many suggestion requests. Try again in a minute.';
  }
  if (err.code === 'SUGGESTIONS_INVALID_RESPONSE') return 'The AI answered in a form Knecta could not read. Suggest again to retry.';
  if (err.status === 502 || err.code === 'SUGGESTIONS_FAILED') return 'The AI could not be reached for suggestions. Suggest again to retry.';
  if (err.code === 'ELEMENT_NOT_IN_MODEL') return 'This element is not in the model (it was rejected), so nothing can be suggested for it.';
  if (err.code === 'SUGGESTIONS_NOT_SUPPORTED') return 'Suggestions are offered for datasets and fields only.';
  return err.message || 'Suggestions could not be loaded';
}

/** Words for a failed context write. */
export function contextErrorMessage(err: unknown): string {
  if (isStaleVersion(err)) return STALE_VERSION_MESSAGE;
  return err instanceof Error ? err.message : 'The context could not be saved';
}

/** "12 Dec 2026" */
export function formatContextDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Who saved and who edited the context, as up to two lines. */
export function contextAuthorLines(ctx: Pick<GenerationContext, 'context' | 'createdBy' | 'updatedBy' | 'updatedAt'>): string[] {
  if (!ctx.context) return [];
  const date = formatContextDate(ctx.updatedAt);
  const name = (u: ContextUser | null) => u?.name || 'a former user';
  const lines: string[] = [];
  if (ctx.createdBy) lines.push(`Saved by ${name(ctx.createdBy)}`);
  if (ctx.updatedBy && ctx.updatedBy.id !== ctx.createdBy?.id) lines.push(`Edited by ${name(ctx.updatedBy)}${date ? ` · ${date}` : ''}`);
  else if (date) lines.push(`Last changed ${date}`);
  return lines;
}

/** The one-line summary next to a Context button ("Model's context · edited by …"). */
export function contextSummary(ctx: GenerationContext | null, override: string | null): string {
  if (override !== null) return override.trim() ? 'Your context for this request' : 'No context for this request';
  if (!ctx) return "Model's context";
  if (!ctx.context) return 'No context saved for this model';
  const date = formatContextDate(ctx.updatedAt);
  const who = ctx.updatedBy?.name ?? ctx.createdBy?.name;
  const edited = ctx.updatedBy && ctx.updatedBy.id !== ctx.createdBy?.id;
  if (!who) return "Model's context";
  return `Model's context · ${edited ? 'edited' : 'saved'} by ${who}${date ? `, ${date}` : ''}`;
}
