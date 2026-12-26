/**
 * Types of the Ontology Doctor (OD.3, #571). Design record:
 * docs/research/ontology-doctor.md, sections 6.2 to 6.8.
 *
 * A finding holds ids, names, codes, counts and type names only: never a data
 * value, question text, SQL, a description or an expression.
 */

export type DoctorTier = 'quick' | 'full';

export type DoctorSeverity = 'breaking' | 'degraded' | 'inconclusive' | 'info';

export type DoctorLayer = 'warehouse' | 'semantic_model' | 'business_ontology' | 'verified_queries';

/** The layers in the order they are examined. */
export const DOCTOR_LAYERS: readonly DoctorLayer[] = ['warehouse', 'semantic_model', 'business_ontology', 'verified_queries'];

export type DoctorLayerStatus = 'ok' | 'issues' | 'inconclusive' | 'skipped';

/** What one check module says about its layer. */
export interface DoctorLayerSummary {
  layer: DoctorLayer;
  status: DoctorLayerStatus;
  /** How many things were really checked (tables, elements, concepts, queries). */
  checked: number;
  /** Codes, `code` or `code:<count>`; never a name, a data value, SQL or question text. */
  notes?: string[];
}

export type DoctorFindingCode =
  // Quick check-up: warehouse
  | 'table_removed'
  | 'column_removed'
  | 'column_type_changed'
  | 'table_unreadable'
  | 'catalog_unsupported_engine'
  | 'connection_unavailable'
  | 'new_table'
  | 'new_column'
  // Quick check-up: query datasets (#675), warehouse side
  | 'query_table_removed'
  | 'query_dry_run_failed'
  | 'query_dry_run_inconclusive'
  // Quick check-up: semantic model
  | 'query_not_read_only'
  | 'query_unreadable'
  | 'query_column_missing'
  | 'query_column_type_changed'
  | 'query_new_column'
  | 'model_schema_invalid'
  | 'model_rule_broken'
  | 'metric_unresolved'
  | 'computed_field_unresolved'
  | 'relationship_check_failed'
  | 'metric_check_failed'
  | 'relationship_check_inconclusive'
  | 'metric_check_inconclusive'
  // Quick check-up: business ontology
  | 'ontology_not_ready'
  | 'ontology_out_of_date'
  | 'concept_mapping_broken'
  | 'projection_stale'
  | 'value_index_field_failed'
  | 'graph_out_of_sync'
  | 'graph_unreachable'
  // Quick check-up: verified queries
  | 'verified_query_will_fail'
  | 'verified_query_disabled'
  // Full examination
  | 'relationship_proof_failed'
  | 'relationship_orphan_rows'
  | 'relationship_proof_inconclusive'
  | 'metric_dry_run_failed'
  | 'metric_dry_run_inconclusive'
  | 'metric_null_for_groups'
  | 'verified_query_dry_run_failed'
  | 'verified_query_dry_run_inconclusive'
  | 'query_key_not_unique'
  | 'query_key_inconclusive'
  | 'examination_incomplete';

export interface FindingCatalogueEntry {
  layer: DoctorLayer;
  /** The check may set another severity where the design record says so. */
  defaultSeverity: DoctorSeverity;
  /** The lowest tier that raises the code. A full examination raises the quick codes too. */
  tier: DoctorTier;
}

/** Every finding code. A `Record` over the union, so a missing entry fails typecheck. */
export const FINDING_CATALOGUE: Readonly<Record<DoctorFindingCode, FindingCatalogueEntry>> = {
  table_removed: { layer: 'warehouse', defaultSeverity: 'breaking', tier: 'quick' },
  column_removed: { layer: 'warehouse', defaultSeverity: 'breaking', tier: 'quick' },
  // `info` when the types are compatible, `degraded` when the pair is unknown
  column_type_changed: { layer: 'warehouse', defaultSeverity: 'breaking', tier: 'quick' },
  table_unreadable: { layer: 'warehouse', defaultSeverity: 'inconclusive', tier: 'quick' },
  catalog_unsupported_engine: { layer: 'warehouse', defaultSeverity: 'inconclusive', tier: 'quick' },
  connection_unavailable: { layer: 'warehouse', defaultSeverity: 'inconclusive', tier: 'quick' },
  new_table: { layer: 'warehouse', defaultSeverity: 'info', tier: 'quick' },
  new_column: { layer: 'warehouse', defaultSeverity: 'info', tier: 'quick' },

  // Datasets from a query (#675): what the query reads and whether it still runs
  query_table_removed: { layer: 'warehouse', defaultSeverity: 'breaking', tier: 'quick' },
  query_dry_run_failed: { layer: 'warehouse', defaultSeverity: 'breaking', tier: 'quick' },
  query_dry_run_inconclusive: { layer: 'warehouse', defaultSeverity: 'inconclusive', tier: 'quick' },
  // The stored query against the read-only rules, and its result against the fields
  query_not_read_only: { layer: 'semantic_model', defaultSeverity: 'breaking', tier: 'quick' },
  query_unreadable: { layer: 'semantic_model', defaultSeverity: 'inconclusive', tier: 'quick' },
  query_column_missing: { layer: 'semantic_model', defaultSeverity: 'breaking', tier: 'quick' },
  // `info` when the types are compatible, `breaking` when they are not, as for a table
  query_column_type_changed: { layer: 'semantic_model', defaultSeverity: 'degraded', tier: 'quick' },
  query_new_column: { layer: 'semantic_model', defaultSeverity: 'info', tier: 'quick' },

  model_schema_invalid: { layer: 'semantic_model', defaultSeverity: 'degraded', tier: 'quick' },
  model_rule_broken: { layer: 'semantic_model', defaultSeverity: 'breaking', tier: 'quick' },
  metric_unresolved: { layer: 'semantic_model', defaultSeverity: 'breaking', tier: 'quick' },
  computed_field_unresolved: { layer: 'semantic_model', defaultSeverity: 'breaking', tier: 'quick' },
  relationship_check_failed: { layer: 'semantic_model', defaultSeverity: 'degraded', tier: 'quick' },
  metric_check_failed: { layer: 'semantic_model', defaultSeverity: 'degraded', tier: 'quick' },
  relationship_check_inconclusive: { layer: 'semantic_model', defaultSeverity: 'inconclusive', tier: 'quick' },
  metric_check_inconclusive: { layer: 'semantic_model', defaultSeverity: 'inconclusive', tier: 'quick' },

  ontology_not_ready: { layer: 'business_ontology', defaultSeverity: 'breaking', tier: 'quick' },
  ontology_out_of_date: { layer: 'business_ontology', defaultSeverity: 'degraded', tier: 'quick' },
  concept_mapping_broken: { layer: 'business_ontology', defaultSeverity: 'breaking', tier: 'quick' },
  projection_stale: { layer: 'business_ontology', defaultSeverity: 'degraded', tier: 'quick' },
  value_index_field_failed: { layer: 'business_ontology', defaultSeverity: 'info', tier: 'quick' },
  graph_out_of_sync: { layer: 'business_ontology', defaultSeverity: 'degraded', tier: 'quick' },
  graph_unreachable: { layer: 'business_ontology', defaultSeverity: 'inconclusive', tier: 'quick' },

  verified_query_will_fail: { layer: 'verified_queries', defaultSeverity: 'breaking', tier: 'quick' },
  verified_query_disabled: { layer: 'verified_queries', defaultSeverity: 'info', tier: 'quick' },

  // `breaking` for `join_empty`; `degraded` for the other proof failures
  relationship_proof_failed: { layer: 'semantic_model', defaultSeverity: 'degraded', tier: 'full' },
  relationship_orphan_rows: { layer: 'semantic_model', defaultSeverity: 'degraded', tier: 'full' },
  relationship_proof_inconclusive: { layer: 'semantic_model', defaultSeverity: 'inconclusive', tier: 'full' },
  metric_dry_run_failed: { layer: 'semantic_model', defaultSeverity: 'breaking', tier: 'full' },
  metric_dry_run_inconclusive: { layer: 'semantic_model', defaultSeverity: 'inconclusive', tier: 'full' },
  // #883: whether 0 is the right answer for the group is for a person to say, so it never lowers the verdict
  metric_null_for_groups: { layer: 'semantic_model', defaultSeverity: 'info', tier: 'full' },
  verified_query_dry_run_failed: { layer: 'verified_queries', defaultSeverity: 'breaking', tier: 'full' },
  verified_query_dry_run_inconclusive: { layer: 'verified_queries', defaultSeverity: 'inconclusive', tier: 'full' },
  query_key_not_unique: { layer: 'semantic_model', defaultSeverity: 'degraded', tier: 'full' },
  query_key_inconclusive: { layer: 'semantic_model', defaultSeverity: 'inconclusive', tier: 'full' },
  // The finding carries the layer of the elements that were not examined
  examination_incomplete: { layer: 'semantic_model', defaultSeverity: 'inconclusive', tier: 'full' },
};

export type DoctorSubjectKind =
  | 'table'
  | 'column'
  | 'dataset'
  | 'field'
  | 'relationship'
  | 'metric'
  | 'concept'
  | 'verified_query'
  | 'ontology';

/**
 * What a finding is about. `key` is stable across runs (the fingerprint uses
 * it) and matches the element key of `semantic_model_elements` where one exists:
 * table = its source string; dataset, relationship, concept = the name; metric =
 * the name, or `dataset::name` when it is declared on a dataset;
 * column = `dataset.column`; field = `dataset.field`; verified query = its id;
 * ontology = `ontology`, or for the graph check `graph` (not readable),
 * `graph:physical` and `graph:business` (one finding per part). Build one with `doctorSubject`.
 */
export interface DoctorSubject {
  kind: DoctorSubjectKind;
  key: string;
  dataset?: string;
  /** The field name, or the source column name of a `column` subject. */
  field?: string;
  /** The dataset's source table. */
  source?: string;
  /**
   * What makes this finding another one than a finding of the same code on the same key (#675):
   * the stable cause, as codes and names (the tables that are gone, the reason and the engine's
   * code of a failure, the rules that refuse a query). Part of the fingerprint when set
   * (`findingFingerprint`); only the findings about a dataset query set it. Never text of the
   * warehouse or of a query.
   */
  cause?: string;
}

/** A dependent element. `name` of a verified query is its id: the question text is never stored. */
export interface Ref {
  kind: DoctorSubjectKind;
  key: string;
  name: string;
}

/** Everything that depends on a subject. Lists are deduplicated and sorted by key. */
export interface Affects {
  fields: Ref[];
  relationships: Ref[];
  metrics: Ref[];
  concepts: Ref[];
  verifiedQueries: Ref[];
  valueIndexFields: Ref[];
}

export function emptyAffects(): Affects {
  return { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] };
}

/** Builders of subjects, so that every check module uses the same keys. */
export const doctorSubject = {
  table: (source: string, dataset?: string): DoctorSubject => ({ kind: 'table', key: source, source, ...(dataset ? { dataset } : {}) }),
  column: (dataset: string, column: string, source?: string): DoctorSubject => ({
    kind: 'column',
    key: `${dataset}.${column}`,
    dataset,
    field: column,
    ...(source ? { source } : {}),
  }),
  dataset: (name: string): DoctorSubject => ({ kind: 'dataset', key: name, dataset: name }),
  /** A dataset from a query, with the cause of the finding (#675): another cause is another finding. */
  queryDataset: (name: string, cause: string | undefined): DoctorSubject => ({ kind: 'dataset', key: name, dataset: name, ...(cause ? { cause } : {}) }),
  field: (dataset: string, field: string): DoctorSubject => ({ kind: 'field', key: `${dataset}.${field}`, dataset, field }),
  relationship: (name: string): DoctorSubject => ({ kind: 'relationship', key: name }),
  /** By element key (`name`, or `dataset::name` for a metric declared on a dataset). */
  metric: (key: string): DoctorSubject => ({ kind: 'metric', key }),
  concept: (name: string): DoctorSubject => ({ kind: 'concept', key: name }),
  verifiedQuery: (id: string): DoctorSubject => ({ kind: 'verified_query', key: id }),
  ontology: (): DoctorSubject => ({ kind: 'ontology', key: 'ontology' }),
};

export type TreatmentAction =
  | 'remap_field'
  | 'remove_field'
  | 'remove_dataset'
  | 'edit_field'
  | 'edit_metric'
  | 'edit_model'
  | 'edit_query'
  | 'choose_key'
  | 'regenerate_datasets'
  | 'add_tables'
  | 'review_relationship'
  | 'rebuild_ontology'
  | 'open_concept_mapping'
  | 'edit_verified_query'
  | 'revalidate_verified_query'
  | 'refresh_value_index'
  | 'grant_read_access'
  | 'change_query_input'
  | 'test_connection'
  | 'open_model_validation'
  | 'rerun_checkup'
  | 'none';

export interface TreatmentOption {
  action: TreatmentAction;
  params: Record<string, string | string[]>;
}

export interface Treatment extends TreatmentOption {
  alternatives: TreatmentOption[];
}

/** Counts, type names, reason codes and lists of names (columns, datasets, fields); never a data value. */
export type DoctorEvidence = Record<string, number | string | boolean | string[]>;

/** A finding as a check raises it, before folding, treatment and persistence. */
export interface RawFinding {
  code: DoctorFindingCode;
  severity: DoctorSeverity;
  layer: DoctorLayer;
  subject: DoctorSubject;
  /** Business concepts the finding belongs to, for grouping; [] = the whole ontology. */
  concepts: string[];
  affects: Affects;
  evidence: DoctorEvidence;
}

/** What every check module returns. */
export interface DoctorCheckResult {
  findings: RawFinding[];
  layer: DoctorLayerSummary;
}

/** A finding as it is stored and returned. */
export interface DoctorFinding extends RawFinding {
  id: string;
  /** sha256(code + '|' + subject.kind + ':' + subject.key), with '|' + subject.cause where the subject has one; stable across runs. */
  fingerprint: string;
  /** Fingerprint of the root finding that explains this one (folded). */
  causedBy: string | null;
  /** The full run a quick check-up carried this from. */
  carriedFromRunId: string | null;
  /** Date of that full run. */
  carriedFromCheckedAt: string | null;
  treatment: Treatment;
  firstSeenAt: string;
  /** Set while an acknowledgement is in force; `byUserId` is null once that user was deleted. */
  acknowledged: { until: string; byUserId: string | null } | null;
}
