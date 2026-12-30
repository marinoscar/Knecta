/**
 * The export of a diagnosis (OD.12, #580): `knecta.doctor.report/v1` as JSON,
 * and the same report as Markdown. Pure. Specification:
 * docs/specs/ONTOLOGY-DOCTOR.md, "Export"; JSON Schema:
 * docs/specs/schemas/doctor-report-v1.schema.json.
 *
 * Safe to share by construction: everything is copied through an allow-list,
 * field by field. A new finding field, evidence key, reason code or treatment
 * parameter is left out until it is added here. The Markdown is written from
 * the JSON document only, so it cannot say more than the JSON does.
 */
import type { ConnectionFailureReason } from '../../discovery/discovery.service';
import type { DryRunInconclusiveReason, MetricReasonCode } from '../../semantic-models/agent/metrics/metric-checks';
import type { ProofReasonCode } from '../../semantic-models/agent/relationships/prove-relationship';
import type { CrossSourceReasonCode } from '../../semantic-models/agent/relationships/cross-source/prove-across-sources';
import type { CatalogReadReason } from '../../semantic-models/catalog/catalog-listing';
import type { QUERY_DATASET_NOT_SUPPORTED_YET } from '../../semantic-models/sources/dataset-source';
import type { QUERY_NOT_READ_ONLY } from '../../semantic-models/sources/dataset-relation';
import type { DatasetQueryProblemCode } from '../../semantic-models/sources/dataset-query';
import type { VerifiedQueryDryRunErrorCode } from '../verified-queries/verified-query-dry-run';
import type { NotCheckedReason } from './checks/full/examination';
import type { DoctorTrigger } from './doctor-run.types';
import {
  DOCTOR_LAYERS,
  FINDING_CATALOGUE,
  type Affects,
  type DoctorEvidence,
  type DoctorFinding,
  type DoctorFindingCode,
  type DoctorLayer,
  type DoctorLayerStatus,
  type DoctorSeverity,
  type DoctorSubject,
  type DoctorSubjectKind,
  type DoctorTier,
  type Ref,
  type Treatment,
  type TreatmentAction,
  type TreatmentOption,
} from './doctor.types';
import {
  AFFECTS,
  LAYER_LABEL,
  affectsText,
  checkedText,
  countsText,
  findingText,
  joinNames,
  layerNoteText,
  parseLayerNote,
  plural,
  treatmentText,
  verdictText,
} from './finding-text';
import { DOCTOR_SEVERITIES, type DoctorCounts, type DoctorLayerResult, type DoctorVerdict } from './verdict';

export const DOCTOR_REPORT_SCHEMA = 'knecta.doctor.report/v1';

/** A completed run. */
export interface DoctorReportRun {
  id: string;
  tier: DoctorTier;
  trigger: DoctorTrigger;
  verdict: DoctorVerdict;
  counts: DoctorCounts;
  layers: readonly DoctorLayerResult[];
  finishedAt: string;
  durationMs: number | null;
  affectedConcepts: number;
}

export interface DoctorReportOntology {
  id: string;
  name: string;
}

/** An affected element. A verified query has no `name`: it is exported by id only. */
export interface DoctorReportRef {
  key: string;
  name?: string;
}

export interface DoctorReportLayer {
  layer: DoctorLayer;
  status: DoctorLayerStatus;
  checked: number;
  /** `code` or `code:<count>`. */
  notes: string[];
  openFindings: DoctorCounts;
}

export interface DoctorReportFinding {
  id: string;
  fingerprint: string;
  code: DoctorFindingCode;
  severity: DoctorSeverity;
  layer: DoctorLayer;
  subject: DoctorSubject;
  concepts: string[];
  firstSeenAt: string;
  /** Fingerprint of the finding that explains this one. */
  causedBy: string | null;
  carriedFromRunId: string | null;
  carriedFromCheckedAt: string | null;
  /** Until when; not by whom. */
  acknowledged: { until: string } | null;
  affects: Record<keyof Affects, DoctorReportRef[]>;
  evidence: DoctorEvidence;
  treatment: Treatment;
}

export interface DoctorReportV1 {
  schema: typeof DOCTOR_REPORT_SCHEMA;
  ontology: DoctorReportOntology;
  run: { id: string; tier: DoctorTier; trigger: DoctorTrigger; checkedAt: string; durationMs: number | null };
  verdict: DoctorVerdict;
  counts: DoctorCounts;
  layers: DoctorReportLayer[];
  findings: DoctorReportFinding[];
  /** Findings left out because this version does not know their code; absent when there are none. */
  omittedFindings?: number;
}

// ---------------------------------------------------------------- allow-list: values

type Value = DoctorEvidence[string];
/** The value as it may be exported, or undefined to leave it out. */
type Rule = (value: unknown) => Value | undefined;

const has = <K extends string>(record: Readonly<Record<K, unknown>>, key: unknown): key is K =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(record, key);

const isName = (v: unknown): v is string => typeof v === 'string' && v !== '';
const oneOf =
  (...values: string[]): Rule =>
  (v) =>
    typeof v === 'string' && values.includes(v) ? v : undefined;
const matching =
  (pattern: RegExp): Rule =>
  (v) =>
    typeof v === 'string' && pattern.test(v) ? v : undefined;

const count: Rule = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const flag: Rule = (v) => (typeof v === 'boolean' ? v : undefined);
/** A name of a table, column, dataset, field, metric, relationship or concept. */
const name: Rule = (v) => (isName(v) ? v : undefined);
const names: Rule = (v) => (Array.isArray(v) ? v.filter(isName) : undefined);

/** Ids and never a question: no spaces or punctuation. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const id = matching(ID);

/**
 * `numeric(12,2)`, `timestamp(3) without time zone`, `text[]`. A type that
 * lists values or names inside its brackets, as an enum can, is left out.
 */
const typeName = matching(/^[A-Za-z_][\w$ ]{0,99}(?:\(\d+(?:\s*,\s*\d+)?\)[\w ]{0,40})?(?:\[\])*$/);

/** Places in the model document. */
const pointers: Rule = (v) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && /^(?:\/[\w$.-]*)+$/.test(p)) : undefined);

/** SQLSTATE or the engine's number. */
const engineCode = matching(/^(?:[0-9A-Z]{5}|\d{1,6})$/);

// The reasons of a proof or dry run over a query dataset, `QUERY_DATASET_NOT_SUPPORTED_YET` (#670) and
// `QUERY_NOT_READ_ONLY` (#673), are codes of the authoring routes. A finding holds them in lower case
// (`doctorReason`), as every reason of the report is written: `query_dataset_not_supported_yet`, `query_not_read_only`
type QueryDatasetReason = typeof QUERY_DATASET_NOT_SUPPORTED_YET | typeof QUERY_NOT_READ_ONLY;
type ReasonCode =
  | ConnectionFailureReason
  | CatalogReadReason
  | Exclude<ProofReasonCode, QueryDatasetReason>
  | Exclude<CrossSourceReasonCode, QueryDatasetReason>
  | Exclude<MetricReasonCode, 'fan_out' | 'filter_value_unknown'> // the Doctor runs the dry run only
  | Exclude<DryRunInconclusiveReason, QueryDatasetReason>
  | VerifiedQueryDryRunErrorCode
  | NotCheckedReason
  // Datasets from a query (#675): the rule that refuses the stored query, why it was not run, what its key shows
  | DatasetQueryProblemCode
  | 'query_not_read_only'
  | 'query_dataset_not_supported_yet'
  | 'query_table_not_in_model'
  | 'write_refused'
  | 'query_fails'
  | 'query_column_missing'
  | 'query_table_missing'
  | 'fails_on_rows'
  | 'not_supported'
  | 'connection_unavailable'
  | 'key_not_unique'
  | 'key_has_nulls'
  | 'no_primary_key'
  // Checks that did not finish or could not start
  | 'check_failed'
  | 'model_unreadable'
  | 'no_expression'
  | 'dry_run_skipped'
  // Models with several sources
  | 'source_unresolved'
  | 'cross_source_metric'
  | 'verified_query_cross_source'
  | 'verified_query_source_invalid'
  | 'source_ambiguous'
  // A verified query of a model with query datasets (#675): why its statement can no longer be validated as written
  | 'query_dataset_fails'
  | 'table_not_a_dataset'
  | 'statement_not_read'
  | 'dataset_reference_not_supported'
  | 'dataset_name_redefined'
  // Value index
  | 'source_unavailable'
  | 'stats_failed'
  | 'values_failed'
  // Graph
  | 'unavailable'
  | 'access_denied'
  | 'not_read';

/** A `Record` over the unions of the checks, so a reason one of them adds fails typecheck here. */
const REASONS: Readonly<Record<ReasonCode, true>> = {
  credentials_unreadable: true,
  authentication_failed: true,
  permission_denied: true,
  timeout: true,
  unreachable: true,
  connection_failed: true,
  discovery_failed: true,
  no_warehouse: true,
  unity_catalog_required: true,
  target_not_unique: true,
  join_empty: true,
  low_containment: true,
  no_better_than_chance: true,
  dense_integer_keys: true,
  no_decoy_columns: true,
  no_rows: true,
  column_missing: true,
  sample_too_small: true,
  unsupported_type: true,
  duckdb_failed: true,
  unknown_source: true,
  unsupported_engine: true,
  query_failed: true,
  // #676: a table of a query over several sources holds more rows than the cap
  input_too_large: true,
  // #676: a column of such a table has a type or a value that cannot be loaded exactly
  input_type_not_supported: true,
  parse_error: true,
  no_join_path: true,
  aggregates_key: true,
  aggregates_code: true,
  plain_aggregate: true,
  duplicate: true,
  dry_run_failed: true,
  returns_null: true,
  dry_run_disabled: true,
  dry_run_unavailable: true,
  dry_run_not_built: true,
  dry_run_error: true,
  check_failed: true,
  model_unreadable: true,
  no_expression: true,
  dry_run_skipped: true,
  source_unresolved: true,
  cross_source_metric: true,
  verified_query_cross_source: true,
  verified_query_source_invalid: true,
  source_ambiguous: true,
  source_unavailable: true,
  read_only_violation: true,
  warehouse_unavailable: true,
  time_limit: true,
  over_limit: true,
  connection_lost: true,
  stats_failed: true,
  values_failed: true,
  unavailable: true,
  access_denied: true,
  not_read: true,
  not_a_select: true,
  multiple_statements: true,
  writes_data: true,
  locks_rows: true,
  not_parsed: true,
  query_too_long: true,
  unknown_table: true,
  query_not_read_only: true,
  query_dataset_not_supported_yet: true,
  query_dataset_fails: true,
  table_not_a_dataset: true,
  statement_not_read: true,
  dataset_reference_not_supported: true,
  dataset_name_redefined: true,
  query_table_not_in_model: true,
  write_refused: true,
  query_fails: true,
  query_column_missing: true,
  query_table_missing: true,
  fails_on_rows: true,
  not_supported: true,
  connection_unavailable: true,
  key_not_unique: true,
  key_has_nulls: true,
  no_primary_key: true,
};

/** The rules that refuse a stored dataset query, by code. */
const ruleCodes: Rule = (v) => (Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string' && has(REASONS, c)) : undefined);

/** Only the code of `parse_error: <detail>`: the detail can quote an expression. */
const reason: Rule = (v) => {
  const code = typeof v === 'string' ? v.split(':', 1)[0].trim() : '';
  return has(REASONS, code) ? code : undefined;
};

type Rules = Readonly<Record<string, Rule>>;

function allowed(rules: Rules, values: Readonly<Record<string, unknown>> | null | undefined): DoctorEvidence {
  const out: DoctorEvidence = {};
  for (const [key, rule] of Object.entries(rules)) {
    const value = rule(values?.[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------- allow-list: evidence

/** The parts of the graph that are counted (OD.18): `<name>_expected` and `<name>_actual`. */
const GRAPH_PARTS = ['Dataset', 'Field', 'Metric', 'OntologyMeta', 'HAS_FIELD', 'RELATES_TO', 'USES', 'Concept', 'ConceptRelationship'];

/** The source a finding is on, by its key, in a model with several; `sourceKeys` when it is about more than one. */
const SOURCE: Rules = { sourceKey: name };
const TESTED: Rules = { ...SOURCE, sourceKeys: names };
/** A dataset from a query: its one source, or the sources a query over several reads (#676). */
const QUERY_SOURCE: Rules = { ...SOURCE, sourceKeys: names };

const PROOF: Rules = {
  ...TESTED,
  reason,
  fromRows: count,
  fromDistinct: count,
  matchedDistinct: count,
  orphanRows: count,
  orphanPercent: count,
  toKeyRows: count,
  toKeyDistinct: count,
  otherColumnMatchPercent: count,
  comparedAsText: flag,
  // Between two sources: distinct sampled keys, and shares of 1
  sampledKeys: count,
  matchedKeys: count,
  matchRate: count,
  zeroPaddingMatchRate: count,
  denseLeftOut: count,
  // #676: the table of a query over several sources that the reason (`input_too_large`) is about
  tables: names,
  tableSources: names,
  columns: names,
};
const STORED_PROOF: Rules = { reason, sourceKeys: names };
// #676: `tables` and `tableSources` name the table of a query over several sources that a reason (`input_too_large`) is about
const METRIC_DRY_RUN: Rules = { ...TESTED, reason, engineCode, portableFormRuns: flag, missing: names, datasets: names, tables: names, tableSources: names, columns: names };
/** `datasets`: the query datasets a refusal of the statement names (#675). */
const QUERY_DRY_RUN: Rules = { ...TESTED, reason, engineCode, datasets: names, tables: names, tableSources: names, columns: names };
const UNRESOLVED: Rules = { count, missing: names, reason };

/** The evidence keys of each code that are exported. A `Record` over the codes: a new one fails typecheck. */
const EVIDENCE: Readonly<Record<DoctorFindingCode, Rules>> = {
  table_removed: { ...SOURCE, datasets: names, existenceConfirmed: flag, queryDatasets: names },
  column_removed: { ...SOURCE, fields: names, storedType: typeName, renameCandidates: names, queryDatasets: names },
  column_type_changed: { ...SOURCE, fields: names, storedType: typeName, liveType: typeName, change: oneOf('breaking', 'unknown', 'compatible') },
  table_unreadable: { ...SOURCE, datasets: names, reason, partial: flag, count, hiddenColumns: names, queryDatasets: names },
  catalog_unsupported_engine: { ...SOURCE, datasets: names, count },
  connection_unavailable: { ...SOURCE, reason, datasets: names, count },
  new_table: { ...SOURCE, count, tables: names },
  new_column: { ...SOURCE, count, columns: names },

  // Datasets from a query (#675): names, types, codes and counts; never the query
  // #676, a query over several sources: `sourceKeys` are those it reads, `tableSources` the source of each of `tables`
  query_table_removed: { ...QUERY_SOURCE, tables: names, tableSources: names, count, existenceConfirmed: flag },
  query_dry_run_failed: { ...QUERY_SOURCE, reason, engineCode, tables: names, tableSources: names, columns: names, sampleRows: count },
  query_dry_run_inconclusive: { ...QUERY_SOURCE, reason, engineCode, tables: names, tableSources: names, columns: names },
  query_not_read_only: { ...QUERY_SOURCE, reason, rules: ruleCodes },
  query_unreadable: { ...QUERY_SOURCE, reason },
  query_column_missing: { ...QUERY_SOURCE, fields: names, storedType: typeName, renameCandidates: names },
  query_column_type_changed: { ...QUERY_SOURCE, fields: names, storedType: typeName, liveType: typeName, change: oneOf('breaking', 'unknown', 'compatible') },
  query_new_column: { ...QUERY_SOURCE, count, columns: names },

  model_schema_invalid: { count, truncated: flag, pointers },
  // Without `issues`: they are messages, not codes
  model_rule_broken: { count, reason },
  metric_unresolved: UNRESOLVED,
  computed_field_unresolved: UNRESOLVED,
  relationship_check_failed: STORED_PROOF,
  metric_check_failed: { reason },
  relationship_check_inconclusive: STORED_PROOF,
  metric_check_inconclusive: { reason },

  ontology_not_ready: {},
  ontology_out_of_date: {},
  concept_mapping_broken: { missingDatasets: names, missingFields: names },
  projection_stale: {},
  value_index_field_failed: { reason },
  graph_out_of_sync: {
    part: oneOf('physical', 'business'),
    reason,
    expected: count,
    actual: count,
    labels: (v) => (Array.isArray(v) ? v.filter((l): l is string => GRAPH_PARTS.includes(l)) : undefined),
    ...Object.fromEntries(GRAPH_PARTS.flatMap((p) => [`${p}_expected`, `${p}_actual`]).map((key) => [key, count])),
  },
  graph_unreachable: { reason },

  verified_query_will_fail: { missingTables: names, missingColumns: names },
  verified_query_disabled: {},

  relationship_proof_failed: PROOF,
  relationship_orphan_rows: PROOF,
  relationship_proof_inconclusive: PROOF,
  metric_dry_run_failed: METRIC_DRY_RUN,
  // #883: `dimension` is the field the formula was tested by, when only the test by group did not finish
  metric_dry_run_inconclusive: { ...METRIC_DRY_RUN, dimension: name },
  metric_null_for_groups: { ...TESTED, dimension: name, groups: count, emptyGroups: count },
  verified_query_dry_run_failed: QUERY_DRY_RUN,
  verified_query_dry_run_inconclusive: QUERY_DRY_RUN,
  query_key_not_unique: { ...QUERY_SOURCE, columns: names, reason, hasNulls: flag },
  // #676: `columns` is the column of the table a reason (`input_type_not_supported`) is about
  query_key_inconclusive: { ...QUERY_SOURCE, reason, tables: names, tableSources: names, columns: names },
  examination_incomplete: { notChecked: count, reason },
};

// ---------------------------------------------------------------- allow-list: treatment

/** The statements of `buildGrantStatement`, whose names are always quoted: one can hold anything and still not end the statement. */
const GRANT_TEMPLATE = (() => {
  const quoted = '"(?:[^"]|"")*"';
  const grant = `GRANT (?:USAGE ON SCHEMA ${quoted}|SELECT (?:\\(${quoted}(?:, ${quoted})*\\) )?ON (?:TABLE )?${quoted}(?:\\.${quoted}){0,2}) TO (?:ROLE )?<role>;`;
  return new RegExp(`^${grant}(?:\\s${grant})*$`);
})();

/** For a data lake, or a source that is no table name: a sentence without a login. */
const GRANT_SENTENCE = /^Give the connection's (?:(?:access key|identity) permission to|user read access to) .+$/;

/** The grant template as the run stores it. Every statement must grant to the `<role>` placeholder, so one that names a real login never leaves. */
const grantTemplate: Rule = (v) => (typeof v === 'string' && (GRANT_TEMPLATE.test(v) || GRANT_SENTENCE.test(v)) ? v : undefined);

const FIELD_PARAMS: Rules = { dataset: name, field: name, fields: names, dependents: matching(/^\d{1,9}$/) };

/** The parameters of each action that are exported. A `Record` over the actions: a new one fails typecheck. */
const TREATMENT_PARAMS: Readonly<Record<TreatmentAction, Rules>> = {
  remap_field: { ...FIELD_PARAMS, toColumn: name },
  remove_field: FIELD_PARAMS,
  remove_dataset: { dataset: name, datasets: names },
  edit_field: { dataset: name, field: name, fields: names },
  edit_metric: { metric: name },
  edit_model: { dataset: name, datasets: names, field: name, relationship: name, metric: name },
  edit_query: { dataset: name },
  choose_key: { dataset: name },
  regenerate_datasets: { datasets: names },
  add_tables: { tables: names },
  review_relationship: { relationship: name },
  rebuild_ontology: {},
  open_concept_mapping: { concept: name, concepts: names },
  edit_verified_query: { queryId: id },
  revalidate_verified_query: { queryId: id },
  refresh_value_index: {},
  grant_read_access: { source: name, statement: grantTemplate, hiddenColumns: names, dataset: name, tables: names },
  // #676: the table of a dataset query over several connections that kept a check from running; `reason` is a code of the finding
  change_query_input: { reason: oneOf('input_type_not_supported', 'input_too_large', 'permission_denied'), dataset: name, table: name, sourceKey: name, column: name },
  test_connection: {},
  open_model_validation: {},
  rerun_checkup: {},
  none: {},
};

function treatmentOption(option: TreatmentOption): TreatmentOption | null {
  if (!has(TREATMENT_PARAMS, option.action)) return null;
  return { action: option.action, params: allowed(TREATMENT_PARAMS[option.action], option.params) as TreatmentOption['params'] };
}

function treatment(stored: Treatment): Treatment {
  return {
    ...(treatmentOption(stored) ?? { action: 'none', params: {} }),
    alternatives: (stored.alternatives ?? []).flatMap((o) => treatmentOption(o) ?? []),
  };
}

// ---------------------------------------------------------------- allow-list: finding, layer

const SUBJECT_KINDS: Readonly<Record<DoctorSubjectKind, true>> = {
  table: true,
  column: true,
  dataset: true,
  field: true,
  relationship: true,
  metric: true,
  concept: true,
  verified_query: true,
  ontology: true,
};

function subject(s: DoctorSubject): DoctorSubject | null {
  if (!has(SUBJECT_KINDS, s.kind) || !isName(s.key)) return null;
  if (s.kind === 'verified_query') return ID.test(s.key) ? { kind: s.kind, key: s.key } : null;
  return {
    kind: s.kind,
    key: s.key,
    ...(isName(s.dataset) ? { dataset: s.dataset } : {}),
    ...(isName(s.field) ? { field: s.field } : {}),
    ...(isName(s.source) ? { source: s.source } : {}),
  };
}

const namedRefs = (refs: readonly Ref[] | undefined): DoctorReportRef[] =>
  (refs ?? []).filter((r) => isName(r.key)).map((r) => ({ key: r.key, ...(isName(r.name) ? { name: r.name } : {}) }));

const queryRefs = (refs: readonly Ref[] | undefined): DoctorReportRef[] => (refs ?? []).filter((r) => ID.test(r.key)).map((r) => ({ key: r.key }));

const counts = (c: DoctorCounts): DoctorCounts => ({ breaking: c.breaking, degraded: c.degraded, inconclusive: c.inconclusive, info: c.info });

/** Null for a finding this version does not know. */
function reportFinding(f: DoctorFinding): DoctorReportFinding | null {
  const about = subject(f.subject);
  if (!about || !has(FINDING_CATALOGUE, f.code) || !DOCTOR_SEVERITIES.includes(f.severity) || !DOCTOR_LAYERS.includes(f.layer)) return null;
  return {
    id: f.id,
    fingerprint: f.fingerprint,
    code: f.code,
    severity: f.severity,
    layer: f.layer,
    subject: about,
    concepts: f.concepts.filter(isName),
    firstSeenAt: f.firstSeenAt,
    causedBy: f.causedBy,
    carriedFromRunId: f.carriedFromRunId,
    carriedFromCheckedAt: f.carriedFromCheckedAt,
    acknowledged: f.acknowledged ? { until: f.acknowledged.until } : null,
    affects: {
      fields: namedRefs(f.affects.fields),
      relationships: namedRefs(f.affects.relationships),
      metrics: namedRefs(f.affects.metrics),
      concepts: namedRefs(f.affects.concepts),
      verifiedQueries: queryRefs(f.affects.verifiedQueries),
      valueIndexFields: namedRefs(f.affects.valueIndexFields),
    },
    evidence: allowed(EVIDENCE[f.code], f.evidence),
    treatment: treatment(f.treatment),
  };
}

const LAYER_STATUSES: Readonly<Record<DoctorLayerStatus, true>> = { ok: true, issues: true, inconclusive: true, skipped: true };

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The order of the findings route: the worst first, then the concept (none last), the subject and the code. */
function compareFindings(a: DoctorReportFinding, b: DoctorReportFinding): number {
  const [ca, cb] = [a.concepts[0], b.concepts[0]];
  return (
    DOCTOR_SEVERITIES.indexOf(a.severity) - DOCTOR_SEVERITIES.indexOf(b.severity) ||
    (ca === undefined || cb === undefined ? Number(ca === undefined) - Number(cb === undefined) : byText(ca, cb)) ||
    byText(a.subject.key, b.subject.key) ||
    byText(a.code, b.code) ||
    byText(a.id, b.id)
  );
}

/** The report of a completed run. `findings` are all of its findings, folded and acknowledged ones included. */
export function toReportJson(run: DoctorReportRun, findings: readonly DoctorFinding[], ontology: DoctorReportOntology): DoctorReportV1 {
  const exported = findings.flatMap((f) => reportFinding(f) ?? []).sort(compareFindings);
  const omitted = findings.length - exported.length;
  return {
    schema: DOCTOR_REPORT_SCHEMA,
    ontology: { id: ontology.id, name: ontology.name },
    run: { id: run.id, tier: run.tier, trigger: run.trigger, checkedAt: run.finishedAt, durationMs: run.durationMs },
    verdict: run.verdict,
    counts: counts(run.counts),
    layers: run.layers
      .filter((l) => DOCTOR_LAYERS.includes(l.layer) && has(LAYER_STATUSES, l.status))
      .map((l) => ({
        layer: l.layer,
        status: l.status,
        checked: l.checked,
        notes: (l.notes ?? []).filter((n) => parseLayerNote(n) !== null),
        openFindings: counts(l.openFindings),
      })),
    findings: exported,
    ...(omitted > 0 ? { omittedFindings: omitted } : {}),
  };
}

// ---------------------------------------------------------------- Markdown

/** Names come from the warehouse and the model: shown as they are, never as markup. */
function text(value: string): string {
  return value
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .replace(/[\\`*<>[\]|~&]/g, '\\$&')
    .replace(/(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '\\_');
}

/** A block whose content cannot close it. */
function codeBlock(content: string, indent = ''): string[] {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const marks = '`'.repeat(longest + 1);
  return [`${marks}text`, ...content.split('\n'), marks].map((line) => indent + line);
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const dayOf = (isoDate: string) => isoDate.slice(0, 10);

function durationText(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return plural(s, 'second');
  return s % 60 === 0 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

const VERDICT_LABEL: Record<DoctorVerdict, string> = { healthy: 'Healthy', needs_attention: 'Needs attention', needs_treatment: 'Needs treatment' };
const TIER_LABEL: Record<DoctorTier, string> = { quick: 'quick check-up', full: 'full examination' };
const TRIGGER_LABEL: Record<DoctorTrigger, string> = {
  manual: 'started by hand',
  schedule: 'scheduled',
  model_change: 'after a change to the semantic model',
  rebuild: 'after a rebuild',
};

function layerRow(layer: DoctorLayer, l: DoctorReportLayer | undefined): string {
  // A layer the run says nothing about was not examined: never shown as healthy
  if (!l) return `| ${LAYER_LABEL[layer]} | Not examined | |`;
  const open = countsText(l.openFindings);
  const total = DOCTOR_SEVERITIES.reduce((sum, s) => sum + l.openFindings[s], 0);
  const result: Record<DoctorLayerStatus, string> = {
    ok: 'No problems',
    issues: total > 0 ? plural(total, 'finding') : 'Affected',
    inconclusive: 'Not fully checked',
    skipped: 'Not examined',
  };
  const details = [
    ...(open ? [`${open}.`] : []),
    ...(!open && l.status === 'issues' ? ['Explained by another layer, or acknowledged.'] : []),
    ...(l.status === 'skipped' && l.checked === 0 ? [] : [checkedText(layer, l.checked)]),
    ...l.notes.map(layerNoteText),
  ];
  return `| ${LAYER_LABEL[layer]} | ${result[l.status]} | ${text(details.join(' '))} |`;
}

/** "Fields: a, b, c and 4 more" of each list; a verified query by its id. */
function affectedNames(f: DoctorReportFinding): string[] {
  return AFFECTS.flatMap(([list, , label]) => {
    const refs = f.affects[list];
    return refs.length > 0 ? [`  - ${capital(label)}: ${text(joinNames(refs.map((r) => r.name ?? r.key)))}`] : [];
  });
}

function treatmentLines(option: TreatmentOption, f: DoctorReportFinding): string[] {
  const { statement } = option.params;
  return [text(treatmentText(option, f)), ...(typeof statement === 'string' ? ['', ...codeBlock(statement, '  '), ''] : [])];
}

function findingSection(f: DoctorReportFinding, folded: readonly DoctorReportFinding[]): string[] {
  const { title, sentence } = findingText(f);
  const carried = f.carriedFromCheckedAt ? ` Found by the full examination on ${dayOf(f.carriedFromCheckedAt)}.` : '';
  const [recommended, ...statement] = treatmentLines(f.treatment, f);
  return [
    `#### ${capital(f.severity)}: ${text(title)}`,
    '',
    text(sentence) + carried,
    '',
    `- Layer: ${LAYER_LABEL[f.layer]}`,
    ...(f.subject.kind === 'verified_query' ? [`- Verified query: \`${f.subject.key}\``] : []),
    ...(f.concepts.length > 1 ? [`- Also touches: ${text(joinNames(f.concepts.slice(1)))}`] : []),
    `- Affects: ${text(affectsText(f))}`,
    ...affectedNames(f),
    `- Recommended treatment: ${recommended}`,
    ...statement,
    ...f.treatment.alternatives.map((o) => `- Other option: ${treatmentLines(o, f)[0]}`),
    ...(folded.length > 0 ? [`- Explains ${plural(folded.length, 'other finding')}:`, ...folded.map(foldedLine)] : []),
    ...(f.acknowledged ? [`- Acknowledged until ${dayOf(f.acknowledged.until)}`] : []),
    `- First seen: ${dayOf(f.firstSeenAt)}`,
    `- Code: \`${f.code}\``,
    '',
  ];
}

const foldedLine = (f: DoctorReportFinding): string =>
  `  - ${text(findingText(f).title)}${f.subject.kind === 'verified_query' ? ` (\`${f.subject.key}\`)` : ''}`;

/** By first business concept, in the order of their worst finding; the whole ontology last. */
function groupByConcept(findings: readonly DoctorReportFinding[]): [string | null, DoctorReportFinding[]][] {
  const groups = new Map<string | null, DoctorReportFinding[]>();
  for (const f of findings) {
    const concept = f.concepts[0] ?? null;
    const group = groups.get(concept);
    if (group) group.push(f);
    else groups.set(concept, [f]);
  }
  const all = [...groups];
  return [...all.filter(([concept]) => concept !== null), ...all.filter(([concept]) => concept === null)];
}

/** The same report for a person, with the sentences of the page. Dates are in UTC. */
export function toReportMarkdown(run: DoctorReportRun, findings: readonly DoctorFinding[], ontology: DoctorReportOntology): string {
  const report = toReportJson(run, findings, ontology);
  const verdict = verdictText(run);
  const fingerprints = new Set(report.findings.map((f) => f.fingerprint));
  // A finding whose cause was left out stands on its own rather than disappear
  const isFolded = (f: DoctorReportFinding) => f.causedBy !== null && fingerprints.has(f.causedBy);
  const listed = report.findings.filter((f) => !isFolded(f));
  const open = listed.filter((f) => !f.acknowledged);
  const acknowledged = listed.filter((f) => f.acknowledged);
  const foldedUnder = (root: DoctorReportFinding) => report.findings.filter((f) => f.causedBy === root.fingerprint);

  const sections = (group: readonly DoctorReportFinding[]) =>
    groupByConcept(group).flatMap(([concept, findingsOf]) => [
      `### ${concept === null ? 'Whole ontology' : text(concept)}`,
      '',
      ...findingsOf.flatMap((f) => findingSection(f, foldedUnder(f))),
    ]);

  const { checkedAt, durationMs } = report.run;
  const details = [TIER_LABEL[report.run.tier], TRIGGER_LABEL[report.run.trigger], ...(durationMs !== null ? [durationText(durationMs)] : [])];
  const lines = [
    `# Diagnosis of ${text(report.ontology.name)}`,
    '',
    `**${VERDICT_LABEL[report.verdict]}: ${text(verdict.title)}**`,
    '',
    text(verdict.sentence),
    '',
    `- Checked: ${dayOf(checkedAt)} ${checkedAt.slice(11, 16)} UTC (${details.join(', ')})`,
    `- Findings: ${countsText(report.counts) || (acknowledged.length > 0 ? 'none open' : 'none')}`,
    ...(acknowledged.length > 0 ? [`- Acknowledged: ${plural(acknowledged.length, 'finding')}, not in the counts above`] : []),
    `- Ontology: \`${report.ontology.id}\``,
    `- Check-up: \`${report.run.id}\``,
    '',
    '## What was examined',
    '',
    '| Layer | Result | Details |',
    '| --- | --- | --- |',
    ...DOCTOR_LAYERS.map((layer) => layerRow(layer, report.layers.find((l) => l.layer === layer))),
    '',
    '## Findings',
    '',
    ...(open.length === 0 && !report.omittedFindings ? [acknowledged.length > 0 ? 'No open findings.' : 'No findings.', ''] : []),
    ...sections(open),
    ...(report.omittedFindings ? [`${plural(report.omittedFindings, 'finding')} left out: this version of Knecta does not know ${report.omittedFindings === 1 ? 'its' : 'their'} code.`, ''] : []),
    ...(acknowledged.length > 0 ? ['## Acknowledged findings', '', 'They are still there. They do not count until their date.', '', ...sections(acknowledged)] : []),
    '---',
    '',
    'This report holds names, codes and counts only. It holds no data values and no question text.',
  ];
  return `${lines.join('\n')}\n`;
}

/** `ontology-doctor-<ontology-slug>-<date>.<format>`: ASCII only, so that it is safe in a header. */
export function reportFilename(ontologyName: string, checkedAt: string, format: 'json' | 'md'): string {
  const slug = ontologyName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
  return `ontology-doctor-${slug ? `${slug}-` : ''}${dayOf(checkedAt)}.${format}`;
}
