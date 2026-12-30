/**
 * SMS.1 and SMS.2 (epic #459): the generation context of a semantic model and
 * AI suggestions of synonyms and descriptions for one dataset or field.
 *
 * - `GET /semantic-models/:id/context` reads the saved context;
 *   `PUT .../context` replaces it with `If-Match` (409 `MODEL_VERSION_STALE`).
 *   It is an ordered list of parts (#642) with no length limit.
 * - `POST /semantic-models/context/measure` sizes a context; it stores nothing
 *   and calls no model.
 * - `POST /semantic-models/:id/elements/:elementId/suggestions` asks for
 *   suggestions. It never writes the model: a kept suggestion only fills the
 *   reviewer's form, which saves through the normal edit path.
 */
import { api, ApiError } from './api';
import { isTooManyRequests } from './errorCodes';
import { STALE_VERSION_MESSAGE, isStaleVersion } from './semanticModelElements';
import { NO_DATE, formatDate } from '../ui/time';

export interface ContextUser {
  id: string;
  name: string | null;
}

export type ContextPartKind = 'text' | 'file' | 'sql';

export type ContextReadStatus = 'read' | 'partial' | 'unreadable';

/** Why nothing, or not all, of a file could be read (#1337). */
export type ContextReadCode =
  | 'NO_TEXT'
  | 'ENCRYPTED'
  | 'TOO_LARGE'
  | 'TOO_MANY_PAGES'
  | 'READ_TOO_SLOW'
  | 'READER_STOPPED'
  | 'UNSUPPORTED_TYPE'
  | 'NOT_TEXT';

/** What Knecta knows of a file it read; all null for a typed text and for a part from before #1337. */
export interface ContextFileFacts {
  fileName: string | null;
  mime: string | null;
  bytes: number | null;
  /** Of a PDF. */
  pages: number | null;
  pagesWithoutText: number | null;
  /** Characters of its text. */
  chars: number | null;
  /** Words of its text; null when they were not counted. */
  words: number | null;
  /** Null while it is being read. */
  readStatus: ContextReadStatus | null;
  /** A code this version does not know may come from a newer API. */
  readCode: ContextReadCode | (string & {}) | null;
}

/** One stored part of a generation context. An older API leaves the facts of a file out. */
export interface ContextPart extends Partial<ContextFileFacts> {
  id: string;
  kind: ContextPartKind;
  /** The file name, or empty. */
  title: string;
  text: string;
  addedBy: ContextUser | null;
  addedAt: string;
}

/** A part as it is sent; with the id of a stored part it keeps who added it and when. */
export interface ContextPartInput {
  id?: string;
  kind: ContextPartKind;
  title: string;
  text: string;
}

/**
 * A part of a `PUT`. With an id and no text the part stays as it is stored:
 * so a file travels, whose text is never sent back, and so an uploaded file
 * that waits (`staged`) is saved.
 */
export type ContextPartWrite = ContextPartInput | { id: string };

/** What the API takes as files of a context; an administrator can change it. */
export interface ContextLimits {
  maxPdfMb: number;
  maxPages: number;
  maxFiles: number;
}

/** `GET`/`PUT /semantic-models/:id/context`. */
export interface GenerationContext {
  semanticModelId: string;
  /** The joined text of the parts, as the AI reads it. */
  context: string | null;
  /** The parts in order. */
  parts: ContextPart[];
  length: number;
  createdBy: ContextUser | null;
  updatedBy: ContextUser | null;
  updatedAt: string | null;
  modelVersion: number;
  /** An older API leaves it out. */
  limits?: ContextLimits;
  /** PUT only: false when the text was already stored. */
  changed?: boolean;
}

export function getGenerationContext(modelId: string): Promise<GenerationContext> {
  return api.get<GenerationContext>(`/semantic-models/${modelId}/context`);
}

/** One passage of the context (#1348): a part's text is split into sections. */
export interface ContextSection {
  id: string;
  partId: string;
  title: string;
  fileName: string | null;
  kind: ContextPartKind;
  heading: string | null;
  /** Of a PDF. */
  pageFrom: number | null;
  pageTo: number | null;
  text: string;
}

/** `GET /semantic-models/:id/context/sections/:sectionId`; 404 `CONTEXT_SECTION_NOT_FOUND` once the text was changed or removed. */
export function getContextSection(modelId: string, sectionId: string): Promise<ContextSection> {
  return api.get<ContextSection>(`/semantic-models/${modelId}/context/sections/${sectionId}`);
}

/** Replaces the whole context: a string is one text part (`""` clears), an array is the new list of parts (`[]` clears). */
export function saveGenerationContext(modelId: string, context: string | ContextPartWrite[], modelVersion: number): Promise<GenerationContext> {
  const body = typeof context === 'string' ? { context } : { parts: context };
  return api.put<GenerationContext>(`/semantic-models/${modelId}/context`, body, { headers: { 'If-Match': `"${modelVersion}"` } });
}

export type ContextChangeKind = 'note_added' | 'note_changed' | 'note_removed' | 'file_added' | 'file_removed' | 'file_replaced';

/** One difference between the stored context and the one a person is about to save. */
export interface ContextChange {
  kind: ContextChangeKind;
  /** The stored part; null for an added one. */
  partId: string | null;
  /** The name of the file or note, or empty. */
  title: string;
  /** Every step reads it, so it is about the whole model; the lists then hold all of it. */
  everything: boolean;
  datasets: string[];
  metrics: string[];
}

/** `POST /semantic-models/:id/context/impact` (#1341). */
export interface ContextImpact {
  changes: ContextChange[];
  everything: boolean;
  datasets: string[];
  metrics: string[];
  /** The stored context says the same. */
  unchanged: boolean;
}

/** What saving these parts would affect. Writes nothing, calls no model. */
export function getContextImpact(modelId: string, parts: ContextPartWrite[]): Promise<ContextImpact> {
  return api.post<ContextImpact>(`/semantic-models/${modelId}/context/impact`, { parts });
}

/** True when saving the context as one text loses nothing: no part, or one untitled text part. */
export function isPlainContext(ctx: Pick<GenerationContext, 'parts'>): boolean {
  // An answer without `parts` holds one text
  const parts = ctx.parts ?? [];
  return parts.length === 0 || (parts.length === 1 && parts[0].kind === 'text' && !parts[0].title);
}

/** Either `parts` or `text`. `perRun*` are answered only when `tables` and `columns` are sent. */
export type MeasureContextRequest = ({ parts: ContextPartInput[]; text?: never } | { text: string; parts?: never }) & {
  provider?: string;
  tables?: number;
  columns?: number;
};

export interface ContextMeasure {
  characters: number;
  /** An estimate: say "about". */
  tokensEstimate: number;
  /** `characters_per_4`, or another method once a tokenizer is available. */
  estimateMethod: string;
  /** Null when the window of the model is not known; so are `share` and `fitsOneCall`. */
  modelWindowTokens: number | null;
  share: number | null;
  fitsOneCall: boolean | null;
  perRunCalls: number | null;
  perRunTokensEstimate: number | null;
  /**
   * #1339: `whole`: every step reads all of it. `selected`: it is large, so each step reads the notes, the general
   * parts and the parts about its tables. Null when that cannot be said; absent on an older API, which always sent all of it.
   */
  mode?: 'whole' | 'selected' | null;
  /**
   * In tokens: up to `wholeTokens` every step reads all of the context; `callTokens` is the most of it one call reads,
   * and what every step reads must fit in it. `windowKnown` false: worked out from an assumed window. Absent on an older API.
   */
  limits?: { windowTokens: number; windowKnown: boolean; wholeTokens: number; callTokens: number };
}

/** `POST /semantic-models/context/measure`: the size of a context. Stores nothing, calls no model. */
export function measureContext(body: MeasureContextRequest): Promise<ContextMeasure> {
  return api.post<ContextMeasure>('/semantic-models/context/measure', body);
}

/**
 * Words for a request refused because of its size, or null for any other
 * error: 413 (the transport limit of the API or of a proxy, whose answer may
 * have no code) and 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`.
 */
export function contextSizeMessage(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 413) return 'The text is too large to send in one request (the limit is 20 MB), so nothing was saved or started. Shorten the context, then try again.';
  if (err.code !== 'CONTEXT_EXCEEDS_MODEL_WINDOW') return null;
  const { generalTokens, budgetTokens, window, modelWindowTokens } = (err.details ?? {}) as Record<string, unknown>;
  // #1339: what every call reads is over the part of the window a context may take
  if (typeof generalTokens === 'number' && typeof budgetTokens === 'number') {
    const of = typeof window === 'number' ? ` of the ${window.toLocaleString('en-US')} the AI model reads in one call` : ' in one call to the AI model';
    return `Your notes and the general parts of your files are too large: about ${generalTokens.toLocaleString('en-US')} tokens, and they may take ${budgetTokens.toLocaleString('en-US')}${of}. Every step needs them, so nothing was sent. Shorten the notes or remove a file, or ask an administrator for a model that reads more.`;
  }
  const reads = typeof modelWindowTokens === 'number' ? `, which reads at most ${modelWindowTokens.toLocaleString('en-US')} tokens in one call` : '';
  return `The context does not fit the AI model${reads}, so nothing was sent. Shorten the context, or ask an administrator for a model that reads more.`;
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
  const size = contextSizeMessage(err);
  if (size) return size;
  if (isTooManyRequests(err)) {
    const s = retryAfterSeconds(err);
    return s ? `Too many suggestion requests. Try again in ${s} ${s === 1 ? 'second' : 'seconds'}.` : 'Too many suggestion requests. Try again in a minute.';
  }
  if (err.code === 'SUGGESTIONS_INVALID_RESPONSE') return 'The AI answered in a form Knecta could not read. Suggest again to retry.';
  if ((err.status === 502 && err.kind !== 'unavailable') || err.code === 'SUGGESTIONS_FAILED') return 'The AI could not be reached for suggestions. Suggest again to retry.';
  if (err.code === 'ELEMENT_NOT_IN_MODEL') return 'This element is not in the model (it was rejected), so nothing can be suggested for it.';
  if (err.code === 'SUGGESTIONS_NOT_SUPPORTED') return 'Suggestions are offered for datasets and fields only.';
  return err.message || 'Suggestions could not be loaded';
}

/** Words for a failed context write. */
export function contextErrorMessage(err: unknown): string {
  if (isStaleVersion(err)) return STALE_VERSION_MESSAGE;
  if (err instanceof ApiError && err.code === 'CONTEXT_FILE_READING') return 'A file is still being read, so nothing was saved. Try again when it is read.';
  return contextSizeMessage(err) ?? (err instanceof Error ? err.message : 'The context could not be saved');
}

/** "Dec 12, 2026" in the display zone; null without a readable date. */
function contextDate(iso: string | null | undefined): string | null {
  const text = formatDate(iso);
  return text === NO_DATE ? null : text;
}

/** Who saved and who edited the context, as up to two lines. */
export function contextAuthorLines(ctx: Pick<GenerationContext, 'context' | 'createdBy' | 'updatedBy' | 'updatedAt'>): string[] {
  if (!ctx.context) return [];
  const date = contextDate(ctx.updatedAt);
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
  const date = contextDate(ctx.updatedAt);
  const who = ctx.updatedBy?.name ?? ctx.createdBy?.name;
  const edited = ctx.updatedBy && ctx.updatedBy.id !== ctx.createdBy?.id;
  if (!who) return "Model's context";
  return `Model's context · ${edited ? 'edited' : 'saved'} by ${who}${date ? `, ${date}` : ''}`;
}
