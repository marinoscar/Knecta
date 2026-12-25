/**
 * Which fields the value index reads (DA2.14). Pure; no I/O.
 *
 * Static rules (`selectFieldCandidates`) run on the semantic model alone: a
 * field is a candidate when it is a plain text column that is not a key, not
 * a time field, not marked sensitive and whose name matches no deny pattern.
 * A field without a recorded type (models generated before `data_type` was
 * injected) stays a candidate with `typeKnown: false`; the build then skips
 * it when every value it reads is a number or a date (`looksNonText`).
 * The cardinality rules (`applyCardinality`) run after the build has counted
 * the candidates' distinct values: at most `maxValuesPerField` values, at most
 * `maxFieldsPerOntology` fields, lowest distinct count first.
 *
 * A field of a query dataset (#673) is a candidate under the same rules: its
 * column is one of the query result, and the build reads it through the query.
 *
 * A time field (`dimension.is_time`, #854) is never a candidate for values, but
 * the build reads the dates it covers (`timeFields`), a key such as the day of
 * a calendar included. Sensitive, denied and calculated ones are not read.
 */
import { sensitiveFieldsOfQueryDataset } from '../../semantic-models/sources/dataset-query';
import { isQueryDataset, sourceNames } from '../../semantic-models/sources/dataset-source';
import type { OSIAIContextValue, OSICustomExtension, OSIDataset, OSIField, OSISemanticModel } from '../../semantic-models/agent/osi/types';
import { knectaValue } from '../../semantic-models/agent/osi/knecta-extensions';
import { compileDenyPatterns, type DenyMatcher } from './deny-patterns';
import type { SkippedField, ValueFieldCandidate } from './value-index.types';

/** Column types (from `ai_context.data_type`) that hold text. */
const TEXT_TYPE = /^(character varying|varchar|nvarchar|text|ntext|citext|character|char|nchar|bpchar|string|user-defined|enum|tinytext|mediumtext|longtext|varchar2|nvarchar2)\b/i;
const TIME_TYPE = /date|time/i;
const KEY_NAME = /(^id$|_id$|^key$|_key$|uuid|guid)/i;
const PLAIN_IDENTIFIER = /^["`[]?([A-Za-z_][A-Za-z0-9_$]*)["`\]]?$/;
const SENSITIVE_FLAG_KEYS = new Set(['sensitive', 'is_sensitive', 'pii', 'is_pii', 'contains_pii', 'personal_data', 'confidential']);
const SENSITIVE_LABEL_KEYS = new Set(['sensitivity', 'classification', 'data_classification', 'privacy', 'tags', 'labels']);
const SENSITIVE_WORD = /sensitive|pii|confidential|restricted|secret|personal/i;

export interface FieldSelectionSettings {
  maxValuesPerField: number;
  maxFieldsPerOntology: number;
  denyPatterns: string[];
}

export interface FieldSelectionResult {
  candidates: ValueFieldCandidate[];
  skipped: SkippedField[];
  /** Time fields read for their range only (#854); each is also in `skipped`. */
  timeFields: ValueFieldCandidate[];
}

/** The datasets of an OSI model (`semantic_model[0].datasets`), or none. */
export function modelDefinition(model: unknown): { datasets: OSIDataset[]; relationships: NonNullable<OSISemanticModel['semantic_model'][number]['relationships']> } {
  const def = (model as OSISemanticModel | null)?.semantic_model?.[0];
  return {
    datasets: Array.isArray(def?.datasets) ? def!.datasets : [],
    relationships: Array.isArray(def?.relationships) ? def!.relationships! : [],
  };
}

function aiContextObject(value: OSIAIContextValue | undefined): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function marksSensitive(obj: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(obj)) {
    const k = key.toLowerCase();
    if (SENSITIVE_FLAG_KEYS.has(k) && (value === true || value === 'true' || value === 'yes')) return true;
    if (SENSITIVE_LABEL_KEYS.has(k)) {
      const labels = Array.isArray(value) ? value : [value];
      if (labels.some((l) => typeof l === 'string' && SENSITIVE_WORD.test(l))) return true;
    }
  }
  return false;
}

/**
 * True when `ai_context` or a custom extension marks the object sensitive:
 * a flag such as `sensitive: true` / `pii: true`, or a `sensitivity`,
 * `classification` or `tags` value naming sensitive, PII, confidential,
 * restricted, secret or personal data.
 */
export function isMarkedSensitive(node: { ai_context?: OSIAIContextValue; custom_extensions?: OSICustomExtension[] }): boolean {
  if (marksSensitive(aiContextObject(node.ai_context))) return true;
  for (const ext of node.custom_extensions ?? []) {
    let data: unknown = ext?.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        continue;
      }
    }
    if (data && typeof data === 'object' && !Array.isArray(data) && marksSensitive(data as Record<string, unknown>)) return true;
  }
  return false;
}

function columnOf(field: OSIField): string | null {
  const expression = field.expression?.dialects?.[0]?.expression?.trim() || field.name;
  const m = PLAIN_IDENTIFIER.exec(expression);
  return m ? m[1] : null;
}

/** The static reason a field is not indexed, or null when it is a candidate. */
export function staticSkipReason(
  dataset: OSIDataset,
  field: OSIField,
  keyColumns: Set<string>,
  deny: DenyMatcher,
  /** S4: for a dataset from a query, whether a result column is derived from a sensitive column (`ssn AS a`). */
  derivedSensitive?: (column: string) => boolean,
): SkippedField['reason'] | null {
  // Knecta values: the extension (SMQ.4) or ai_context (models stored before)
  const rawType = knectaValue(field, 'data_type');
  const dataType = typeof rawType === 'string' ? rawType : '';
  if (isMarkedSensitive(dataset) || isMarkedSensitive(field)) return 'sensitive';
  // A label has always been matched with `_` for its spaces: patterns may be written for that spelling
  if (deny.name(field.name) || deny.name(field.label?.replace(/\s+/g, '_'))) return 'deny_pattern';
  // The name of the field says nothing about a column the query renamed
  if (derivedSensitive?.(field.expression?.dialects?.[0]?.expression?.trim() || field.name)) return 'deny_pattern';
  const column = columnOf(field);
  if (!column) return 'calculated';
  if (
    knectaValue(field, 'is_primary_key') === true ||
    keyColumns.has(field.name.toLowerCase()) ||
    keyColumns.has(column.toLowerCase()) ||
    KEY_NAME.test(field.name)
  ) {
    return 'key';
  }
  if (field.dimension?.is_time === true || (dataType && TIME_TYPE.test(dataType) && !TEXT_TYPE.test(dataType))) return 'time';
  if (dataType && !TEXT_TYPE.test(dataType.trim())) return 'not_text';
  return null;
}

/**
 * Key columns of a dataset: primary key and single-column unique keys.
 * Foreign-key columns are not keys here: a low-cardinality code such as
 * `customers.state_code` is exactly what a filter names ("in California").
 * Surrogate ids are caught by name (`*_id`, `*_key`, `uuid`) and by count.
 */
function keyColumnsOf(dataset: OSIDataset): Set<string> {
  const keys = new Set<string>();
  for (const k of dataset.primary_key ?? []) keys.add(String(k).toLowerCase());
  for (const uk of dataset.unique_keys ?? []) {
    if (Array.isArray(uk) && uk.length === 1) keys.add(String(uk[0]).toLowerCase());
  }
  return keys;
}

const NUMBER_LIKE = /^[-+]?\d+([.,]\d+)?$/;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/;

const BOOLEAN_LIKE = /^(true|false)$/i;

/** True when every value is a number, a date or a boolean: the column is not text. */
export function looksNonText(values: string[]): boolean {
  return (
    values.length > 0 &&
    values.every((v) => NUMBER_LIKE.test(v.trim()) || DATE_LIKE.test(v.trim()) || BOOLEAN_LIKE.test(v.trim()))
  );
}

/**
 * Apply the static rules to every field of the model. Returns the candidates
 * to count, in model order, and the skipped fields with their reason.
 */
export function selectFieldCandidates(
  model: unknown,
  defaultDatabase: string,
  settings: Pick<FieldSelectionSettings, 'denyPatterns'>,
): FieldSelectionResult {
  const { datasets } = modelDefinition(model);
  const deny = compileDenyPatterns(settings.denyPatterns);
  const candidates: ValueFieldCandidate[] = [];
  const skipped: SkippedField[] = [];
  const timeFields: ValueFieldCandidate[] = [];

  for (const dataset of datasets) {
    if (!dataset?.name) continue;
    const query = isQueryDataset(dataset);
    const [table, schema = '', database = defaultDatabase] = query ? [] : [...(sourceNames(dataset.source) ?? [])].reverse();
    // A query dataset has no table: its fields are read through its query
    const location = query ? { database: '', schema: '', table: '' } : table ? { database, schema, table } : null;
    const keys = keyColumnsOf(dataset);
    // A query that is not read at all is refused by the reader of the dataset, with its reason; nothing is sent
    const sensitive = query ? sensitiveFieldsOfQueryDataset(dataset, deny) : undefined;
    const derivedSensitive = sensitive && !sensitive.queryNotRead ? sensitive : undefined;
    for (const field of dataset.fields ?? []) {
      if (!field?.name) continue;
      const reason = location ? staticSkipReason(dataset, field, keys, deny, derivedSensitive) : 'no_source';
      if (reason) skipped.push({ dataset: dataset.name, field: field.name, reason });
      const rangeOnly = (reason === 'time' || reason === 'key') && field.dimension?.is_time === true;
      if (reason && !rangeOnly) continue;
      (rangeOnly ? timeFields : candidates).push({
        dataset: dataset.name,
        field: field.name,
        database: location!.database,
        schema: location!.schema,
        table: location!.table,
        column: columnOf(field)!,
        typeKnown: (() => {
          const t = knectaValue(field, 'data_type');
          return typeof t === 'string' && t !== '';
        })(),
        ...(query ? { query: true } : {}),
        ...(rangeOnly ? { rangeOnly } : {}),
      });
    }
  }
  return { candidates, skipped, timeFields };
}

/**
 * Choose the fields to index from counted candidates: a distinct count of 1
 * to `maxValuesPerField`, then the `maxFieldsPerOntology` lowest counts (ties
 * in model order). Everything else is skipped with its reason.
 */
export function applyCardinality(
  counted: Array<{ candidate: ValueFieldCandidate; distinctCount: number }>,
  settings: Pick<FieldSelectionSettings, 'maxValuesPerField' | 'maxFieldsPerOntology'>,
): { selected: Array<{ candidate: ValueFieldCandidate; distinctCount: number }>; skipped: SkippedField[] } {
  const skipped: SkippedField[] = [];
  const eligible: Array<{ candidate: ValueFieldCandidate; distinctCount: number; order: number }> = [];
  counted.forEach((c, order) => {
    const base = { dataset: c.candidate.dataset, field: c.candidate.field, distinctCount: c.distinctCount };
    if (!Number.isFinite(c.distinctCount) || c.distinctCount <= 0) skipped.push({ ...base, reason: 'no_values' });
    else if (c.distinctCount > settings.maxValuesPerField) skipped.push({ ...base, reason: 'too_many_values' });
    else eligible.push({ ...c, order });
  });
  eligible.sort((a, b) => a.distinctCount - b.distinctCount || a.order - b.order);
  const selected = eligible.slice(0, settings.maxFieldsPerOntology).map(({ candidate, distinctCount }) => ({ candidate, distinctCount }));
  for (const c of eligible.slice(settings.maxFieldsPerOntology)) {
    skipped.push({ dataset: c.candidate.dataset, field: c.candidate.field, distinctCount: c.distinctCount, reason: 'field_cap' });
  }
  return { selected, skipped };
}
