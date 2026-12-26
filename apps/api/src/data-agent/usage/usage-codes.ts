/**
 * The codes of a usage record (QU.2, #1053). Fixed lists: the sentences shown
 * for them are in docs/specs/QUESTION-USAGE.md and in the web's `usageText.ts`.
 */

/** Raised when the same answer would give another record: a rebuild then derives the older ones again. */
export const USAGE_DERIVE_VERSION = 1;

export const PATTERN_STATUSES = ['complete', 'partial', 'none'] as const;
export type PatternStatus = (typeof PATTERN_STATUSES)[number];

/** Why a pattern does not say everything the answer computed, in the order a record lists them. */
export const USAGE_GAPS = [
  'no_sql',
  'several_statements',
  'sql_not_parsed',
  'no_model_metric',
  'adapted_metric',
  'extra_calculation',
  'undeclared_join',
  'repeated_dataset',
  'unmapped_column',
  'grain_untyped',
  'filter_after_aggregation',
  'several_connections',
  'deep_research',
  'time_fields_unknown',
  'unreadable',
] as const;
export type UsageGap = (typeof USAGE_GAPS)[number];

export const PERIOD_KINDS = ['stated', 'recency', 'none'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];

export const EVIDENCE_SOURCES = ['parsed_sql', 'declared'] as const;
export type EvidenceSource = (typeof EVIDENCE_SOURCES)[number];

export const ELEMENT_KINDS = ['dataset', 'field', 'metric', 'concept', 'relationship'] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];

export const FIELD_ROLES = ['group_by', 'filter', 'time', 'other'] as const;
export type FieldRole = (typeof FIELD_ROLES)[number];

export const METRIC_ROLES = ['verbatim', 'adapted'] as const;
export type MetricRole = (typeof METRIC_ROLES)[number];

/** The role of an element: empty for a dataset, a concept and a relationship. */
export type ElementRole = FieldRole | MetricRole | '';
