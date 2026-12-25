/**
 * Types of the value index (DA2.14, epic #108 finding F13).
 *
 * Stored values are warehouse data copied into Knecta: they are read only
 * through the ontology's permissions and are never written to logs, audit
 * entries or the discovery event. LLM traces store prompts, which contain the
 * values the context pack put there.
 */

import type { JobProgressView } from '../../common/jobs/job-steps';

export type ValueMatchType = 'exact' | 'prefix' | 'trigram';

/** A phrase of the question that matched a stored value. */
export interface ValueMatch {
  /** Normalised phrase of the question. */
  phrase: string;
  dataset: string;
  field: string;
  /** The value exactly as the column stores it (the literal to filter on). */
  value: string;
  matchType: ValueMatchType;
  /** Trigram similarity (0–1) for `trigram` matches. */
  similarity?: number;
}

/** Every stored value of a small field of a pack dataset. */
export interface FieldValueList {
  dataset: string;
  field: string;
  values: string[];
  distinctCount: number;
}

/** Why a field is not in the value index. */
export type ValueSkipReason =
  | 'not_text'
  | 'calculated'
  | 'key'
  | 'time'
  | 'sensitive'
  | 'deny_pattern'
  | 'no_source'
  | 'stats_failed'
  | 'no_values'
  | 'too_many_values'
  | 'field_cap'
  | 'values_failed'
  /** The connection of its source could not be opened (a model with several sources, #648). */
  | 'source_unavailable'
  /** The model does not tell which of its sources the dataset is in. */
  | 'source_unresolved'
  /** The stored query of a query dataset no longer passes the read-only rules: nothing was sent (#673). */
  | 'query_not_read_only'
  /** A query dataset that cannot be read: an engine without dataset queries. */
  | 'query_not_supported'
  /** #676: a table of a query over several sources has more rows than the cap: no value was read from a part of them. */
  | 'input_too_large'
  /** #676: a column of such a table has a type or a value that cannot be loaded exactly: no value was read. */
  | 'input_type_not_supported';

/** A field the build will count and maybe index. */
export interface ValueFieldCandidate {
  dataset: string;
  field: string;
  /** Warehouse location of the column. */
  database: string;
  schema: string;
  table: string;
  column: string;
  /** False when the model records no `data_type`: values decide (numbers and dates are not text). */
  typeKnown: boolean;
  /**
   * True for a field of a query dataset (#673): `column` is a column of the
   * query result, read through the query; `database`, `schema` and `table` are empty.
   */
  query?: boolean;
  /** #854: a time field, read for its earliest and latest value only, never for its values. */
  rangeOnly?: true;
}

/** The dates a time field covers in the warehouse (#854), as `time-range.ts` spells them. Never logged. */
export interface FieldTimeRange {
  dataset: string;
  field: string;
  min: string;
  max: string;
  /** When it was read (ISO timestamp, UTC). */
  refreshedAt: string;
}

export interface SkippedField {
  dataset: string;
  field: string;
  reason: ValueSkipReason;
  distinctCount?: number | null;
}

export type ValueIndexJobState = 'idle' | 'running';

/** `GET /api/ontologies/:id/values`: the index's state, never its values. */
export interface ValueIndexStatus {
  ontologyId: string;
  enabled: boolean;
  state: ValueIndexJobState;
  /** Progress of the running refresh. */
  progress: { fieldsDone: number; fieldsTotal: number; startedAt: string } | null;
  /** The last refresh, running or ended, whichever process runs it (#825); null when there was none. */
  refresh: JobProgressView | null;
  lastRefreshedAt: string | null;
  fieldsIndexed: number;
  fieldsSkipped: number;
  valuesStored: number;
  /** The last build's outcome per field. */
  fields: Array<{
    dataset: string;
    field: string;
    indexed: boolean;
    distinctCount: number | null;
    reasonSkipped: string | null;
    refreshedAt: string;
    /** #854: whether the dates a time field covers are stored; the dates themselves are never returned. */
    hasRange: boolean;
    /** When they were read; null when the last build did not read them. Set with `hasRange: false`: the column holds no date. */
    rangeRefreshedAt: string | null;
  }>;
}
