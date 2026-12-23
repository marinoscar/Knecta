/**
 * SMA.4 (#622): AI drafts of a dataset's descriptive content, a relationship
 * or a metric. Types, limits and the sentences shared by the route and its
 * per-kind code (docs/research/semantic-model-authoring.md, sections 5.6 and 7).
 *
 * A draft only fills the editor's form: nothing is stored and nothing is
 * checked on the warehouse.
 */
import type { RequestContextSource } from '../context/generation-context';

export const DRAFT_KINDS = ['dataset', 'relationship', 'metric'] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

export const DRAFT_MODES = ['grounded', 'creative'] as const;
export type DraftMode = (typeof DRAFT_MODES)[number];

/** Drafts per user per minute (429 above). */
export const DRAFTS_RATE_LIMIT = 20;
export const DRAFTS_RATE_WINDOW_MS = 60_000;

/** Longest sentence a person may write (characters). */
export const MAX_DRAFT_REQUEST_LENGTH = 1000;
/** Most relationship candidates of one request that names one dataset. */
export const MAX_RELATIONSHIP_CANDIDATES = 5;
/** Most relationships a request may ask to leave out. */
export const MAX_EXCLUDED_RELATIONSHIPS = 200;
/** Most fields one dataset draft describes; the rest are listed in `dropped`. */
export const MAX_DRAFT_FIELDS = 400;
/** Describe calls of one wide dataset that run at the same time. */
export const DESCRIBE_CONCURRENCY = 2;
/** Estimated tokens of the datasets one relationship or metric prompt holds. */
export const DRAFT_DATASETS_TOKEN_BUDGET = 30_000;
/** Longest reason kept (characters). */
export const MAX_DRAFT_REASON_LENGTH = 300;

export type Fragment = Record<string, any>;

export interface Draft {
  /** An Ossie 0.1.1 fragment, ready for the form. */
  fragment: Fragment;
  reason: string;
}

/** Something the answer held (or the request asked for) that is not in a draft. */
export interface Dropped {
  /** An element, field or column name; never a formula or a value. */
  what: string;
  /** One of `DROP_REASONS`. */
  reason: string;
}

/** Why something was dropped, in words a person reads. */
export const DROP_REASONS = {
  unreadable: 'The answer for it could not be read',
  callFailed: 'The model call for it failed',
  notAnswered: 'The model gave no text for it',
  unknownField: 'The dataset has no such field',
  tooManyFields: 'The dataset has more fields than one draft describes',
  unknownDataset: 'The model has no such dataset',
  outsideRequest: 'It does not connect the datasets that were asked for',
  columnPairs: 'Its columns do not pair up',
  existing: 'The model already has this relationship',
  excluded: 'It is already in the editor',
  repeated: 'The answer held it twice',
  tooMany: 'There are more candidates than one request returns',
  unknownColumn: 'No dataset has this column',
  formulaUnreadable: 'Its formula could not be read',
  noMetric: 'The data of the model does not answer the request',
  notConsidered: 'The model is too large to send whole; this dataset was left out',
} as const;

/** `POST /api/semantic-models/:id/elements/draft`, after validation. */
export interface DraftRequest {
  kind: DraftKind;
  mode: DraftMode;
  /** The current form state; may be partial. */
  fragment?: Fragment | null;
  /** Set when the draft is for a stored element. */
  elementId?: string | null;
  request?: string | null;
  from?: string | null;
  to?: string | null;
  dataset?: string | null;
  /** A dataset that is not stored yet. */
  datasetFragment?: Fragment | null;
  /** Relationship fragments already in the editor. */
  exclude?: Fragment[] | null;
  /** Replaces the saved generation context for this request only; "" means none. */
  context?: string | null;
}

export interface DraftResponse {
  drafts: Draft[];
  dropped: Dropped[];
  contextUsed: RequestContextSource;
  /** The `llm_traces` row of the call (of the first call for a wide dataset). */
  traceId: string | null;
}

/** Evidence of the stored element rows: profile counts by element key. */
export interface StoredEvidence {
  dataset: ReadonlyMap<string, unknown>;
  field: ReadonlyMap<string, unknown>;
}
