// The sentences of question usage (epic #1051), the one place for them. They
// are those of docs/specs/QUESTION-USAGE.md: change both together. A code this
// build does not know reads as its own words.
import type { UsageElementKind, UsagePatternSort } from '../../types/answers';
import { statusLabel } from '../../ui';

const textOf = (table: Readonly<Record<string, string>>, code: string): string => (Object.prototype.hasOwnProperty.call(table, code) ? table[code] : statusLabel(code));

const PATTERN_STATUS_TEXT = {
  complete: 'Everything this answer computed is described in business terms.',
  partial: 'Only part of what this answer computed is described.',
  none: 'This answer has no pattern.',
};
export const patternStatusText = (status: string): string => textOf(PATTERN_STATUS_TEXT, status);

const GAP_TEXT = {
  no_sql: 'No query was kept with the answer',
  several_statements: 'The answer needed more than one query',
  sql_not_parsed: 'The query could not be read in full',
  no_model_metric: 'The calculation is not a metric of the semantic model',
  adapted_metric: 'A metric was changed for the answer',
  extra_calculation: 'It calculates more than the metrics of the semantic model',
  undeclared_join: 'It joins data in a way the model does not declare',
  unmapped_column: 'It uses a column that is not a field of the model',
  grain_untyped: 'The time step (day, month, year) could not be read',
  filter_after_aggregation: 'It filters on a calculated result',
  several_connections: 'It combines more than one connection',
  deep_research: 'It is a Deep research answer',
  time_fields_unknown: 'The model could not be read when the answer was recorded',
  unreadable: 'The stored answer could not be read',
};
export const gapText = (code: string): string => textOf(GAP_TEXT, code);

const PERIOD_KIND_TEXT = {
  stated: 'The question names a period.',
  recency: 'The question asks for the latest data, with no date.',
  none: 'The question names no period.',
};
export const periodKindText = (kind: string | null): string => (kind === null ? 'The question could not be read.' : textOf(PERIOD_KIND_TEXT, kind));

const ROLE_TEXT = {
  group_by: 'Used to group results',
  filter: 'Used to filter',
  time: 'Used as the date',
  other: 'Read in the query',
  verbatim: 'As defined',
  adapted: 'Adapted',
};
export const roleText = (role: string): string => textOf(ROLE_TEXT, role);

const REASON_TEXT = {
  asked_often: 'Asked often',
  rated_helpful: 'Rated helpful',
  same_query_every_time: 'Same query every time',
  several_people: 'Several people',
};
/** The chip of why a question is suggested as a verified query. */
export const suggestionReasonText = (code: string): string => textOf(REASON_TEXT, code);

export const PATTERN_SORT_LABELS: Record<UsagePatternSort, string> = { answers: 'Most answers', people: 'Most people', tokens: 'Most tokens' };

export interface ElementWords {
  /** The kind's button. */
  label: string;
  one: string;
  many: string;
  /** What declares the elements. */
  model: string;
  /** An element can be used in several ways: one row per way. */
  roles: boolean;
  /** What else can need one that was never used, before "a question nobody has asked yet". */
  neededBy: string;
}

/** The kinds in the order of their buttons. A relationship is a join to the reader. */
export const ELEMENT_WORDS: Record<UsageElementKind, ElementWords> = {
  metric: { label: 'Metrics', one: 'metric', many: 'metrics', model: 'the semantic model', roles: true, neededBy: '' },
  field: { label: 'Fields', one: 'field', many: 'fields', model: 'the semantic model', roles: true, neededBy: 'a join, a metric or ' },
  dataset: { label: 'Datasets', one: 'dataset', many: 'datasets', model: 'the semantic model', roles: false, neededBy: 'a join, a metric or ' },
  concept: { label: 'Concepts', one: 'concept', many: 'concepts', model: 'the business ontology', roles: false, neededBy: '' },
  relationship: { label: 'Joins', one: 'join', many: 'joins', model: 'the semantic model', roles: false, neededBy: '' },
};
