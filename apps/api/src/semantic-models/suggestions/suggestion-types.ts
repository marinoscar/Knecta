/**
 * SMS.2 (#461): AI suggestions of synonyms and descriptions for a dataset or
 * a field (SMA.4: also a relationship or a metric) of a semantic model. Types and limits shared by the single-element
 * route and the bulk synonym suggestions of SMS.4 (#463).
 *
 * A suggestion never changes the model: it only fills the reviewer's form.
 */

export const SUGGESTION_TARGETS = ['synonyms', 'description'] as const;
export type SuggestionTarget = (typeof SUGGESTION_TARGETS)[number];

export const SUGGESTION_MODES = ['grounded', 'creative'] as const;
export type SuggestionMode = (typeof SUGGESTION_MODES)[number];

/** Kind of one suggestion: supported by the evidence, or a plausible business term. */
export type SuggestionKind = SuggestionMode;

/** Most synonyms one request returns (also the default `count`). */
export const MAX_SYNONYM_SUGGESTIONS = 8;
/** Description alternatives one request returns (also the most). */
export const MAX_DESCRIPTION_SUGGESTIONS = 3;
/** Longest reason kept (characters). */
export const MAX_REASON_LENGTH = 300;
/** Longest description suggestion kept (characters). */
export const MAX_DESCRIPTION_LENGTH = 2000;

/** Suggestions per user per minute (429 above). */
export const SUGGESTIONS_RATE_LIMIT = 30;
export const SUGGESTIONS_RATE_WINDOW_MS = 60_000;

/** Where the context of a request came from. */
export type ContextUsed = 'model' | 'override' | 'none';

/**
 * Another element of the model that already uses a suggested synonym as its
 * name, label or synonym. The web shows such a suggestion disabled.
 */
export interface SuggestionConflict {
  kind: 'dataset' | 'field' | 'metric';
  /** Element key: `orders`, `orders.order_date` or `return_rate`. */
  name: string;
  /** What of that element the suggestion equals. */
  matchedOn: 'name' | 'label' | 'synonym';
}

export interface Suggestion {
  text: string;
  kind: SuggestionKind;
  reason: string;
  conflict?: SuggestionConflict;
}

/** `POST /api/semantic-models/:id/elements/:elementId/suggestions` */
export interface SuggestionsResponse {
  suggestions: Suggestion[];
  contextUsed: ContextUsed;
  /** The `llm_traces` row of the call. */
  traceId: string | null;
}

/** Profile facts already stored for a field (element evidence and the document). Never queried live. */
export interface FieldProfileFacts {
  distinctCount?: number | null;
  emptyShare?: number | null;
  sampledRows?: number | null;
  isUnique?: boolean;
  allEmpty?: boolean;
  dateFormat?: string;
}

/** What the prompt knows about one field. */
export interface FieldFacts {
  dataset: string;
  name: string;
  label?: string;
  dataType?: string;
  description?: string;
  synonyms: string[];
  isPrimaryKey?: boolean;
  isTime?: boolean;
  profile?: FieldProfileFacts;
  /** At most `semanticModel.profiling.maxSampleValues`, none for a deny-pattern column. */
  sampleValues: string[];
}

/** What the prompt knows about one dataset. */
export interface DatasetFacts {
  name: string;
  label?: string;
  source?: string;
  description?: string;
  synonyms: string[];
  primaryKey: string[];
  rowCountEstimate?: number | null;
  sampledRows?: number | null;
  fieldNames: string[];
}

/** What the prompt knows about one relationship (SMA.4). Never a value. */
export interface RelationshipFacts {
  name: string;
  from: { name: string; label?: string; description?: string };
  to: { name: string; label?: string; description?: string };
  columns: Array<{ from: string; fromType?: string; to: string; toType?: string }>;
  cardinality?: string;
  /** `ai_context.instructions`: the 0.1.1 relationship has no `description`. */
  description?: string;
}

/** What the prompt knows about one metric (SMA.4). Never a value. */
export interface MetricFacts {
  name: string;
  label?: string;
  expression: string;
  description?: string;
  question?: string;
  synonyms: string[];
}

/** Synonym suggestions for one field of a bulk request (SMS.4). */
export interface FieldSynonymSuggestions {
  field: string;
  /** Element key `dataset.field`. */
  key: string;
  suggestions: Suggestion[];
}

/** Result of `SuggestionsService.suggestFieldSynonyms` (SMS.4 adds the route). */
export interface BulkSynonymSuggestionsResult {
  dataset: string;
  fields: FieldSynonymSuggestions[];
  contextUsed: ContextUsed;
  traceId: string | null;
}

/** SMS.4 (#463): most fields one `POST /suggestions/synonyms` request covers. */
export const MAX_BULK_SYNONYM_TARGETS = 200;
/** Batches of one bulk request run at most this many at a time. */
export const BULK_SYNONYM_CONCURRENCY = 2;
/** Bulk synonym requests per user per minute (429 above); separate from the 30 of one element. */
export const BULK_SUGGESTIONS_RATE_LIMIT = 5;

/** Why a field of a bulk request got no suggestions. */
export type BulkSynonymSkipReason =
  | 'not_found'
  | 'not_a_field'
  | 'not_in_model'
  | 'dataset_not_found'
  | 'llm_error'
  /** The model did not answer within `semanticModel.llm.callTimeoutSeconds`. */
  | 'llm_timeout'
  | 'invalid_response';

/** One field of `POST /api/semantic-models/:id/suggestions/synonyms`. */
export interface BulkSynonymItem {
  elementId: string;
  dataset: string;
  field: string;
  suggestions: Suggestion[];
}

export interface BulkSynonymSkipped {
  elementId?: string;
  dataset: string;
  field?: string;
  reason: BulkSynonymSkipReason;
}

/**
 * The `result` of `GET /api/semantic-models/:id/suggestions/synonyms/:jobId`
 * (SMS.4, #827). Of a job that was cancelled or cut short: the batches answered
 * until then; the fields of the others are in neither list.
 */
export interface BulkSynonymsResponse {
  items: BulkSynonymItem[];
  skipped: BulkSynonymSkipped[];
  contextUsed: ContextUsed;
  /** One `llm_traces` row per batch that ended (null when it could not be stored). */
  traceIds: Array<string | null>;
  /** More fields matched than `MAX_BULK_SYNONYM_TARGETS`; the rest were left out. */
  truncated: boolean;
  /** Batches (one model call each) and fields of the request. */
  batches: number;
  fieldCount: number;
}
