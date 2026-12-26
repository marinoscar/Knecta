/**
 * The recommended treatment of every finding (OD.7, #575). Pure: no I/O, no
 * model call, and nothing here applies a treatment. Design record:
 * docs/research/ontology-doctor.md, sections 6.3, 6.6 and 6.8.
 *
 * Parameters hold names, ids and counts, and for `grant_read_access` the
 * template of `grant-statements.ts` with a placeholder for the role.
 */
import type { DependencyIndex } from './dependency-index';
import {
  doctorSubject,
  type DoctorFindingCode,
  type DoctorSubject,
  type RawFinding,
  type Ref,
  type Treatment,
  type TreatmentAction,
  type TreatmentOption,
} from './doctor.types';
import { buildGrantStatement, buildGrantStatements, granteeOf, type GrantConnection } from './grant-statements';

export interface TreatmentContext {
  /** The index of the same model the finding was raised on. */
  index: DependencyIndex;
  /** The engine only: a finding is stored and exported, so it never holds the connection's user or role name. */
  connection: Pick<GrantConnection, 'dbType'>;
  /** The engine of each source, by key; a finding with a `sourceKey` in its evidence is about that one. */
  dbTypes?: ReadonlyMap<string, string>;
}

/** The source a finding names; null for a model with one. */
export const sourceKeyOf = (evidence: Record<string, unknown>): string | null =>
  typeof evidence.sourceKey === 'string' ? evidence.sourceKey : null;

type Params = TreatmentOption['params'];
type TreatmentRule = (finding: RawFinding, ctx: TreatmentContext) => Treatment;

const option = (action: TreatmentAction, params: Params = {}): TreatmentOption => ({ action, params });
const treatment = (first: TreatmentOption, alternatives: TreatmentOption[] = []): Treatment => ({ ...first, alternatives });
const always =
  (action: TreatmentAction): TreatmentRule =>
  () =>
    treatment(option(action));

/** A list of names in the evidence; [] when the check gave none. */
function namesIn(finding: RawFinding, key: string): string[] {
  const value = finding.evidence[key];
  return Array.isArray(value) ? [...value] : [];
}

/** `{ dataset }`, with the whole list beside the first name when there are several. */
const oneOrMore = (one: string, many: string, names: string[]): Params => ({
  ...(names.length > 0 ? { [one]: names[0] } : {}),
  ...(names.length > 1 ? { [many]: names } : {}),
});

/** Names the element a deep link opens. */
function subjectParams(subject: DoctorSubject): Params {
  switch (subject.kind) {
    case 'table':
      return subject.dataset ? { dataset: subject.dataset } : {};
    case 'dataset':
      return { dataset: subject.key };
    case 'field':
    case 'column':
      return { ...(subject.dataset ? { dataset: subject.dataset } : {}), ...(subject.field ? { field: subject.field } : {}) };
    case 'relationship':
      return { relationship: subject.key };
    case 'metric':
      return { metric: subject.key };
    case 'concept':
      return { concept: subject.key };
    case 'verified_query':
      return { queryId: subject.key };
    case 'ontology':
      return {};
  }
}

const onSubject =
  (action: TreatmentAction): TreatmentRule =>
  ({ subject }) =>
    treatment(option(action, subjectParams(subject)));

/** The dataset of a field reference: its key is `dataset.field`, and either name may hold a dot. */
const datasetOf = (field: Ref) => field.key.slice(0, -(field.name.length + 1));

/** Every dataset the finding is about: a table can back several. */
function datasetsOf(finding: RawFinding): string[] {
  const listed = namesIn(finding, 'datasets');
  if (listed.length > 0) return listed;
  const { kind, key, dataset } = finding.subject;
  return dataset ? [dataset] : kind === 'dataset' ? [key] : [];
}

/**
 * A plain field can be pointed at another column; a computed one names the
 * column in its expression, which a person edits.
 */
function columnRemoved(finding: RawFinding, { index }: TreatmentContext): Treatment {
  const { dataset, field: column } = finding.subject;
  if (!dataset || !column) return treatment(option('edit_model', subjectParams(finding.subject)));

  const affects = index.impactOfColumn(dataset, column);
  const isComputed = (f: Ref) =>
    index.referencesOfComputedField(datasetOf(f), f.name) !== null ||
    index.unresolved.some((u) => u.kind === 'computed_field' && u.key === f.key);
  const plain = affects.fields.filter((f) => !isComputed(f));

  if (plain.length === 0) {
    // Only computed fields read it, or no field does and only a key names it
    if (affects.fields.length === 0) return treatment(option('edit_model', { dataset }));
    const owner = datasetOf(affects.fields[0]);
    const names = affects.fields.filter((f) => datasetOf(f) === owner).map((f) => f.name);
    return treatment(option('edit_field', { dataset: owner, ...oneOrMore('field', 'fields', names) }));
  }

  // Each dependent once, without the treated fields
  const treated = new Set(plain.map((f) => f.key));
  const dependents = new Set(
    Object.values(affects)
      .flat()
      .filter((r: Ref) => r.kind !== 'field' || !treated.has(r.key))
      .map((r: Ref) => `${r.kind}:${r.key}`),
  ).size;
  const params: Params = {
    dataset,
    ...oneOrMore('field', 'fields', plain.map((f) => f.name)),
    ...(dependents > 0 ? { dependents: String(dependents) } : {}),
  };
  const remove = option('remove_field', params);
  const remaps = namesIn(finding, 'renameCandidates').map((toColumn) => option('remap_field', { ...params, toColumn }));
  return remaps.length === 1 ? treatment(remaps[0], [remove]) : treatment(remove, remaps);
}

function tableRemoved(finding: RawFinding, { index }: TreatmentContext): Treatment {
  const datasets = datasetsOf(finding);
  if (datasets.length === 0) return treatment(option('edit_model'));
  const remove = option('remove_dataset', oneOrMore('dataset', 'datasets', datasets));
  const concepts = [...new Set(datasets.flatMap((d) => index.conceptsOf(doctorSubject.dataset(d))))].sort();
  return concepts.length > 0 ? treatment(option('open_concept_mapping', oneOrMore('concept', 'concepts', concepts)), [remove]) : treatment(remove);
}

function tableUnreadable(finding: RawFinding, { connection, dbTypes }: TreatmentContext): Treatment {
  const { evidence, subject } = finding;
  if (evidence.reason === 'source_unresolved') return treatment(option('edit_model', oneOrMore('dataset', 'datasets', datasetsOf(finding))));
  if (evidence.reason !== 'permission_denied') return treatment(option('rerun_checkup'));
  // The warehouse check lists the hidden columns in `columns` of a `partial` finding
  const listed = namesIn(finding, 'hiddenColumns');
  const hiddenColumns = listed.length > 0 || evidence.partial !== true ? listed : namesIn(finding, 'columns');
  const source = subject.source ?? subject.key;
  return treatment(
    option('grant_read_access', {
      source,
      statement: buildGrantStatement({ dbType: dbTypes?.get(sourceKeyOf(evidence) ?? '') ?? connection.dbType, grantee: null, source, hiddenColumns }),
      ...(hiddenColumns.length > 0 ? { hiddenColumns } : {}),
    }),
  );
}

// ─── Datasets from a query (#675) ─────────────────────────────────────────────

/** "Edit the query of dataset X": the dataset by name, never its query. */
const editQuery: TreatmentRule = ({ subject }) => treatment(option('edit_query', subject.dataset ? { dataset: subject.dataset } : {}));

/** One likely new name: point the field at it. Otherwise the query is what a person changes. */
function queryColumnMissing(finding: RawFinding): Treatment {
  const { dataset, field: column } = finding.subject;
  const edit = option('edit_query', dataset ? { dataset } : {});
  const candidates = namesIn(finding, 'renameCandidates');
  const fields = namesIn(finding, 'fields').map((key) => (dataset && key.startsWith(`${dataset}.`) ? key.slice(dataset.length + 1) : key));
  if (!dataset || !column || candidates.length !== 1 || fields.length === 0) return treatment(edit);
  return treatment(option('remap_field', { dataset, ...oneOrMore('field', 'fields', fields), toColumn: candidates[0] }), [edit]);
}

/** Reasons that say the connection, not the query, kept it from running. */
const CONNECTION_REASONS: ReadonlySet<string> = new Set(['connection_unavailable', 'connection_failed', 'credentials_unreadable']);

/**
 * Reasons that are about a table a dataset query reads (#676): another run ends the same way until
 * the table can be read (`permission_denied`), is narrowed (`input_too_large`) or its column is left
 * out or cast (`input_type_not_supported`). The treatment says which, never "run it again" alone.
 */
const INPUT_REASONS: ReadonlySet<string> = new Set(['input_type_not_supported', 'input_too_large', 'permission_denied']);

/** The dataset whose query is meant: of the finding, or the one dataset its evidence names. */
function queryDatasetOf(finding: RawFinding): string | undefined {
  if (finding.subject.dataset) return finding.subject.dataset;
  const named = namesIn(finding, 'datasets');
  return named.length === 1 ? named[0] : undefined;
}

/**
 * What to do about the table that kept a check over a dataset query from running; null for any
 * other reason. Names only: the dataset, the table, the key of its source and the column.
 */
function queryInput(finding: RawFinding, { connection, dbTypes }: TreatmentContext): Treatment | null {
  const { evidence } = finding;
  const reason = typeof evidence.reason === 'string' ? evidence.reason : '';
  if (!INPUT_REASONS.has(reason)) return null;
  const dataset = queryDatasetOf(finding);
  const tables = namesIn(finding, 'tables');
  if (reason === 'permission_denied' && tables.length > 0) {
    // The login may not read a table the query reads: the grant names each of them
    const dbType = dbTypes?.get(sourceKeyOf(evidence) ?? '') ?? connection.dbType;
    return treatment(option('grant_read_access', { ...(dataset ? { dataset } : {}), tables, statement: buildGrantStatements({ dbType, grantee: null, sources: tables }) }));
  }
  const sources = namesIn(finding, 'tableSources');
  const columns = reason === 'input_type_not_supported' ? namesIn(finding, 'columns') : [];
  const sourceKey = tables.length === 1 ? (sources[0] ?? sourceKeyOf(evidence)) : null;
  return treatment(
    option('change_query_input', {
      reason,
      ...(dataset ? { dataset } : {}),
      ...(tables.length === 1 ? { table: tables[0] } : {}),
      ...(sourceKey ? { sourceKey } : {}),
      ...(tables.length === 1 && columns.length === 1 ? { column: columns[0] } : {}),
    }),
  );
}

function queryNotRun(finding: RawFinding, ctx: TreatmentContext): Treatment {
  const { evidence, subject } = finding;
  const reason = typeof evidence.reason === 'string' ? evidence.reason : '';
  if (CONNECTION_REASONS.has(reason)) return treatment(option('test_connection'));
  if (reason === 'source_unresolved') return treatment(option('edit_query', subject.dataset ? { dataset: subject.dataset } : {}));
  return queryInput(finding, ctx) ?? treatment(option('rerun_checkup'));
}

/**
 * A proof or a dry run of the full examination that did not finish. When its evidence names the
 * table of a dataset query that kept it from running (#676), the treatment is about that table;
 * a denied permission that names no table is left to another examination, as before.
 */
const examinedAgain: TreatmentRule = (finding, ctx) => {
  const { reason } = finding.evidence;
  const aboutTable = reason !== 'permission_denied' || namesIn(finding, 'tables').length > 0;
  return (aboutTable ? queryInput(finding, ctx) : null) ?? treatment(option('rerun_checkup'));
};

const regenerate: TreatmentRule = (finding) => treatment(option('regenerate_datasets', { datasets: datasetsOf(finding) }));

/** #675: when the query of a dataset it reads fails, that query is what a person corrects; the SQL of the verified query otherwise. */
function verifiedQueryFails(finding: RawFinding): Treatment {
  const edit = option('edit_verified_query', subjectParams(finding.subject));
  const [dataset] = finding.evidence.reason === 'query_dataset_fails' ? namesIn(finding, 'datasets') : [];
  return dataset ? treatment(option('edit_query', { dataset }), [edit]) : treatment(edit);
}

/** A `Record` over the union, so a code without a treatment fails typecheck. */
const TREATMENTS: Readonly<Record<DoctorFindingCode, TreatmentRule>> = {
  table_removed: tableRemoved,
  column_removed: columnRemoved,
  column_type_changed: regenerate,
  table_unreadable: tableUnreadable,
  catalog_unsupported_engine: always('none'),
  connection_unavailable: always('test_connection'),
  new_table: (finding) => treatment(option('add_tables', { tables: namesIn(finding, 'tables') })),
  new_column: regenerate,

  query_table_removed: editQuery,
  query_dry_run_failed: editQuery,
  query_dry_run_inconclusive: queryNotRun,
  query_not_read_only: editQuery,
  query_unreadable: editQuery,
  query_column_missing: queryColumnMissing,
  query_column_type_changed: (finding) => treatment(option('edit_model', subjectParams(finding.subject)), [option('edit_query', finding.subject.dataset ? { dataset: finding.subject.dataset } : {})]),
  query_new_column: (finding) => treatment(option('edit_model', subjectParams(finding.subject))),

  model_schema_invalid: always('open_model_validation'),
  model_rule_broken: onSubject('edit_model'),
  metric_unresolved: onSubject('edit_metric'),
  computed_field_unresolved: onSubject('edit_field'),
  relationship_check_failed: onSubject('review_relationship'),
  metric_check_failed: onSubject('edit_metric'),
  relationship_check_inconclusive: onSubject('review_relationship'),
  metric_check_inconclusive: onSubject('edit_metric'),

  ontology_not_ready: always('rebuild_ontology'),
  ontology_out_of_date: always('rebuild_ontology'),
  concept_mapping_broken: onSubject('open_concept_mapping'),
  projection_stale: always('rebuild_ontology'),
  value_index_field_failed: always('refresh_value_index'),
  graph_out_of_sync: always('rebuild_ontology'),
  graph_unreachable: always('rerun_checkup'),

  verified_query_will_fail: onSubject('edit_verified_query'),
  verified_query_disabled: onSubject('revalidate_verified_query'),

  relationship_proof_failed: onSubject('review_relationship'),
  relationship_orphan_rows: onSubject('review_relationship'),
  relationship_proof_inconclusive: examinedAgain,
  metric_dry_run_failed: onSubject('edit_metric'),
  metric_dry_run_inconclusive: examinedAgain,
  metric_null_for_groups: onSubject('edit_metric'),
  verified_query_dry_run_failed: verifiedQueryFails,
  verified_query_dry_run_inconclusive: examinedAgain,
  query_key_not_unique: ({ subject }) => treatment(option('choose_key', subject.dataset ? { dataset: subject.dataset } : {}), [option('edit_query', subject.dataset ? { dataset: subject.dataset } : {})]),
  query_key_inconclusive: (finding, ctx) => queryInput(finding, ctx) ?? treatment(option('rerun_checkup')),
  examination_incomplete: always('rerun_checkup'),
};

/** The recommended action for a finding, with what else would treat it. */
export function buildTreatment(finding: RawFinding, ctx: TreatmentContext): Treatment {
  return TREATMENTS[finding.code](finding, ctx);
}

/**
 * A `grant_read_access` treatment with the connection's own user or role in
 * the statement; any other treatment as it is. Only for the response to a
 * caller who may read connections: never store, log or export the result.
 */
export function withGrantRole(treatment: Treatment, connection: GrantConnection): Treatment {
  const { source, hiddenColumns, tables } = treatment.params;
  if (treatment.action !== 'grant_read_access') return treatment;
  // #675: the tables a dataset query reads
  if (Array.isArray(tables) && tables.length > 0) {
    const statement = buildGrantStatements({ dbType: connection.dbType, grantee: granteeOf(connection), sources: tables });
    return { ...treatment, params: { ...treatment.params, statement } };
  }
  if (typeof source !== 'string') return treatment;
  const statement = buildGrantStatement({
    dbType: connection.dbType,
    grantee: granteeOf(connection),
    source,
    hiddenColumns: Array.isArray(hiddenColumns) ? hiddenColumns : [],
  });
  return { ...treatment, params: { ...treatment.params, statement } };
}
