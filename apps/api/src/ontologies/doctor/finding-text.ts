/**
 * The sentences of a diagnosis (OD.12, #580): a title and one sentence per
 * finding code, what the finding affects, the treatment, the verdict and the
 * layer notes. The server copy of the web's `findingText.ts`, so that the
 * Markdown export and the page read the same: change both together.
 *
 * Pure functions of codes, names and counts. Of the evidence only the keys
 * named here are read, and `doctor-export.ts` passes a finding that its
 * allow-list has already reduced.
 */
import {
  FINDING_CATALOGUE,
  type Affects,
  type DoctorEvidence,
  type DoctorFinding,
  type DoctorFindingCode,
  type DoctorLayer,
  type DoctorSubject,
  type TreatmentAction,
  type TreatmentOption,
} from './doctor.types';
import { DOCTOR_SEVERITIES, type DoctorCounts, type DoctorLayerResult, type DoctorVerdict } from './verdict';

export interface FindingText {
  title: string;
  sentence: string;
}

/** What each `affects` list must hold; a verified query has only an id. */
type AffectsInput = { [K in keyof Affects]: readonly { key: string; name?: string }[] };

/** What the text functions read of a finding. */
export type FindingTextInput = Pick<DoctorFinding, 'code' | 'severity' | 'subject' | 'evidence' | 'concepts'> & { affects: AffectsInput };

// ---------------------------------------------------------------- words

const num = (n: number) => n.toLocaleString('en-US');

export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

const MAX_NAMES = 3;

/** "a", "a and b", "a, b and c", "a, b, c and 4 more". `total` when `names` is only the first of them. */
export function joinNames(names: string[], total = names.length): string {
  if (total > MAX_NAMES || total > names.length) {
    const shown = names.slice(0, MAX_NAMES);
    return `${shown.join(', ')} and ${num(total - shown.length)} more`;
  }
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "graph_check_skipped" → "Graph check skipped". */
function words(code: string): string {
  const w = code.replace(/[_-]+/g, ' ').trim();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

const isCode = (s: unknown): s is string => typeof s === 'string' && /^[a-z][a-z0-9_]*$/.test(s);

function evidenceNumber(e: DoctorEvidence, ...keys: string[]): number | null {
  for (const k of keys) if (typeof e[k] === 'number' && Number.isFinite(e[k])) return e[k] as number;
  return null;
}

function evidenceText(e: DoctorEvidence, ...keys: string[]): string | null {
  for (const k of keys) if (typeof e[k] === 'string' && e[k] !== '') return e[k] as string;
  return null;
}

function evidenceNames(e: DoctorEvidence, ...keys: string[]): string[] {
  for (const k of keys) {
    const v = e[k];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
    if (typeof v === 'string' && v !== '') return [v];
  }
  return [];
}

/** A param of a treatment as a list. */
function paramList(option: TreatmentOption, key: string): string[] {
  const v = option.params[key];
  return Array.isArray(v) ? v : v ? [v] : [];
}

const paramText = (option: TreatmentOption, key: string): string | null => paramList(option, key)[0] ?? null;

// ---------------------------------------------------------------- names

export const LAYER_LABEL: Record<DoctorLayer, string> = {
  warehouse: 'Source warehouse',
  semantic_model: 'Semantic model',
  business_ontology: 'Business ontology',
  verified_queries: 'Verified queries',
};

const KIND_LABEL: Record<DoctorSubject['kind'], string> = {
  table: 'Table',
  column: 'Column',
  dataset: 'Table',
  field: 'Field',
  relationship: 'Relationship',
  metric: 'Metric',
  concept: 'Concept',
  verified_query: 'Verified query',
  ontology: 'Ontology',
};

/** The metric's own name: `dataset::name` is the key of one declared on a dataset. */
const metricName = (key: string) => key.split('::').pop() ?? key;

/** The subject as a reader names it. A verified query has only an id, so it is described. */
function subjectName(s: DoctorSubject): string {
  if (s.kind === 'metric') return metricName(s.key);
  if (s.kind === 'verified_query') return 'A verified query';
  if (s.kind === 'ontology') return 'The ontology';
  if (s.kind === 'table') return s.source ?? s.key;
  return s.key;
}

// ---------------------------------------------------------------- reasons

const REASONS: Record<string, string> = {
  permission_denied: 'Permission was denied for the Knecta warehouse role.',
  discovery_failed: 'Reading the list of columns failed.',
  no_warehouse: 'The SQL warehouse of the connection is not running.',
  unity_catalog_required: 'The tables of the connection are not in Unity Catalog.',
  timeout: 'The warehouse did not answer in time.',
  check_failed: 'The check itself did not finish.',
  connection_failed: 'The connection was refused or its settings are wrong.',
  time_limit: 'The time limit of the examination was reached.',
  over_limit: 'There are more of them than one examination checks.',
  connection_lost: 'The connection to the warehouse was lost.',
  query_failed: 'A query on the warehouse failed.',
  unsupported_engine: 'This check does not run on this type of database.',
  query_not_read_only: 'A table it reads has a query that no longer passes the read-only rules, so nothing was run.',
  query_dataset_not_supported_yet: 'It reads a table from a query that joins tables of several connections, and this check could not open them, so it was not checked.',
  input_too_large:
    'It reads a table from a query that joins tables of several connections, and one of those tables has more rows than Knecta reads for such a query. Nothing is computed over a part of the rows, so it was not checked.',
  input_type_not_supported:
    'It reads a table from a query that joins tables of several connections, and a column of one of those tables has a type or a value that Knecta cannot carry exactly into the join. Nothing was joined, so it was not checked. Leave the column out of the query of that table, or create a view in that database that casts it.',
  query_dataset_fails: 'The query of a table it reads fails on the warehouse. Its own SQL is not at fault.',
  table_not_a_dataset: 'Its SQL reads a table of the database that is not a table of the semantic model. A verified query reads tables of the semantic model only, so it can no longer be validated as written.',
  statement_not_read: 'Its SQL cannot be read for certain. A verified query is run only when every table of the database it reads is recognised as a table of the semantic model, so it can no longer be validated as written.',
  dataset_reference_not_supported: 'Its SQL names a table from a query in a form that cannot be read as the table, so it can no longer be validated as written.',
  dataset_name_redefined: 'Its SQL declares a WITH query under the name of a table from a query, so it can no longer be validated as written.',
  no_rows: 'No row of the source table has a value in the joined columns.',
  join_empty: 'Joining the two tables returns no rows.',
  target_not_unique: 'The target columns are not unique, so the join can repeat rows.',
  low_containment: 'Fewer than half of the source keys are found in the target.',
  no_better_than_chance: 'It matches no better than an unrelated column of the same type.',
  no_decoy_columns: 'The target has no other column to compare the join with, or the join uses several columns.',
  dense_integer_keys: 'Both sides are small runs of whole numbers, so a match proves nothing.',
  dry_run_failed: 'The dry run on the warehouse failed.',
  dry_run_error: 'The dry run did not finish.',
  dry_run_not_built: 'No test query could be built for it from the model.',
  dry_run_disabled: 'The dry run is switched off in the settings.',
  dry_run_unavailable: 'No warehouse connection was available for the dry run.',
  returns_null: 'The dry run returned nothing.',
  skipped: 'The dry run was skipped.',
  dry_run_skipped: 'The dry run was skipped.',
  read_only_violation: 'Its SQL is not read-only, so it was not run.',
  no_expression: 'It has no formula to run.',
  warehouse_unavailable: 'The warehouse answered that it cannot run queries now.',
  transient: 'The warehouse was not available.',
  stats_failed: 'Counting its values failed.',
  values_failed: 'Reading its values failed.',
  unknown_dataset: 'It names a table that is not in the model.',
  unknown_field: 'It names a field that is not in the model.',
  no_join_path: 'The tables it uses are not joined by relationships of the model.',
  column_missing: 'A column it names does not exist.',
  parse_error: 'Its expression cannot be read.',
  source_unavailable: 'Its connection could not be opened.',
  source_unresolved: 'The model has several connections and does not say which one it is on.',
  cross_source_metric: 'It uses tables of several connections, and no single query can run it.',
  verified_query_cross_source: 'Its SQL reads tables of several connections, and a verified query runs on one.',
  verified_query_source_invalid: 'The connection chosen for it is no longer in the model, or does not hold its tables.',
  source_ambiguous: 'Its SQL does not tell which connection of the model it runs on.',
  sample_too_small: 'The source table has fewer than 20 different keys, too few to tell a match from chance.',
  unsupported_type: 'The type of a joined column cannot be compared between two connections.',
  duckdb_failed: 'Knecta could not compare the keys it read from the two connections.',
  unknown_source: 'The model does not say which connection a joined table is on.',
};

/** Reasons that mean something else for a relationship between two connections, where a sample of keys is compared. */
const REASONS_BETWEEN: Record<string, string> = {
  join_empty: 'None of the sampled keys is found on the other side.',
  low_containment: 'Fewer than half of the sampled keys are found on the other side.',
  no_decoy_columns: 'The target has no other column that could tell the match from chance, or the join uses several columns.',
  dense_integer_keys: 'The target key is a run of whole numbers with few gaps. The serial numbers of any other system match it too, so a match proves nothing.',
};

/** The finding is about a relationship whose ends are on two connections (or two databases). */
const isBetweenSources = ({ code, evidence }: Pick<FindingTextInput, 'code' | 'evidence'>) =>
  code.startsWith('relationship_') && evidenceNames(evidence, 'sourceKeys').length > 0;

/** The reason code of the evidence as a sentence, with a leading space; '' without one. */
function reason(e: DoctorEvidence, texts: Record<string, string> = REASONS): string {
  // `parse_error: <detail>`: the detail can quote the formula, so only the code is read.
  const code = evidenceText(e, 'reason', 'reasonCode', 'errorCode')?.split(':')[0].trim();
  if (!isCode(code)) return '';
  return ` ${texts[code] ?? REASONS[code] ?? `Reason: ${words(code).toLowerCase()}.`}`;
}

/** `reason` of a relationship. */
const proofReason = (f: FindingTextInput) => reason(f.evidence, isBetweenSources(f) ? REASONS_BETWEEN : REASONS);

// ---------------------------------------------------------------- what another examination would only repeat

const CHECK_JOIN = 'Check by hand that the joined columns mean the same thing on both sides. If they do, nothing needs to change.';

/**
 * Reasons of the findings about a dataset whose source is a query (#675).
 * Never the query, a value or a message of the warehouse.
 */
const QUERY_REASONS: Record<string, string> = {
  ...REASONS,
  not_a_select: 'It is not a single SELECT statement.',
  multiple_statements: 'It holds more than one statement.',
  writes_data: 'It holds a statement that writes or changes data.',
  locks_rows: 'It locks rows, which a read-only query may not do.',
  not_parsed: 'Knecta could not read it as a query.',
  query_too_long: 'It is longer than the limit for the query of a table.',
  unknown_table: 'It reads a table that is not on a connection of the model.',
  query_table_not_in_model: 'It reads a table that is not on a connection of the model.',
  query_not_read_only: 'It no longer passes the read-only rules.',
  write_refused: 'It calls something that writes: the read-only session stopped it, and nothing was written.',
  query_dataset_not_supported_yet: 'It reads tables of several connections, and this check could not open them, so it was not checked.',
  input_too_large: 'A table it reads has more rows than Knecta reads for a query over several connections. Nothing is run over a part of the rows, so it was not checked.',
  input_type_not_supported:
    'A column of a table it reads has a type or a value that Knecta cannot carry exactly into the join of a query over several connections. Nothing was joined, so it was not checked. Leave the column out of the query, or create a view in that database that casts it.',
  permission_denied: 'The login of a connection can no longer read a table it reads, or cannot tell whether the table exists. Nothing was run, so it was not checked.',
  query_fails: 'The warehouse returned an error for it.',
  fails_on_rows: 'It runs with no rows, and the warehouse returns an error once it reads rows, as a division by zero or a value that no longer converts does.',
  time_limit: 'The check-up had no time left to run it.',
  query_column_missing: 'It names a column that the warehouse no longer has.',
  query_table_missing: 'It names a table that the warehouse no longer has.',
  not_supported: 'This type of database cannot run the query of a table in a check.',
  unsupported_engine: 'This type of database cannot run the query of a table in a check.',
  connection_unavailable: 'Its connection could not be reached.',
  source_unresolved: 'The model does not say which connection the query runs on.',
  no_primary_key: 'The table names no primary key.',
};

/**
 * Reasons for which the same model, data and settings end a full examination
 * the same way every time, and what to do instead of running it again. A lost
 * connection, a timeout, a denied permission or a failed query is not here.
 */
export const SAME_RESULT: Partial<Record<DoctorFindingCode, Readonly<Record<string, string>>>> = {
  relationship_proof_inconclusive: {
    no_decoy_columns: `Another examination gives the same result while there is nothing to compare the join with. ${CHECK_JOIN}`,
    dense_integer_keys: `Another examination gives the same result while both sides are small runs of whole numbers. ${CHECK_JOIN}`,
    unsupported_engine: `Another examination gives the same result on this type of database. ${CHECK_JOIN}`,
    no_rows: 'Another examination gives the same result until the source table has rows with a value in the joined columns.',
    sample_too_small: `Another examination gives the same result until the source table has at least 20 different keys. ${CHECK_JOIN}`,
    unsupported_type: `Another examination gives the same result while the joined columns have these types. ${CHECK_JOIN}`,
    source_unresolved: 'Another examination gives the same result until the semantic model says which connection each table is on.',
    column_missing: 'Another examination gives the same result until the relationship names columns that its tables have. Correct it in the semantic model.',
  },
  metric_dry_run_inconclusive: {
    no_expression: 'Another examination gives the same result until the metric has a formula. Add one, or remove the metric.',
    parse_error: 'Another examination gives the same result until the formula can be read. Correct the formula of the metric.',
    cross_source_metric: 'Another examination gives the same result while the metric uses tables of several connections. Check by hand that the formula gives the right result.',
    source_unresolved: 'Another examination gives the same result until the semantic model says which connection each table is on.',
    dry_run_not_built: 'Another examination gives the same result while no test query can be built. Check the formula of the metric and the relationships it needs.',
    unsupported_engine: 'Another examination gives the same result on this type of database. Check by hand that the formula gives the right result.',
    input_type_not_supported: 'Another examination gives the same result while the column has this type or value.',
  },
  verified_query_dry_run_inconclusive: {
    verified_query_cross_source: 'Another examination gives the same result until the SQL reads tables of one connection only.',
    verified_query_source_invalid: 'Another examination gives the same result until the connection of the query is chosen again, or its SQL names tables of the model.',
    source_ambiguous: 'Another examination gives the same result until the SQL names the schema or the database of its tables, so that they are on one connection only.',
    dry_run_skipped: 'Another examination skips it again: this kind of statement has no dry run. Check by hand that the query runs.',
    unsupported_engine: 'Another examination gives the same result on this type of database. Check by hand that the query runs.',
    query_dataset_not_supported_yet: 'Another examination gives the same result while the SQL reads a table from a query that joins tables of several connections. Check by hand that the query runs.',
    input_type_not_supported: 'Another examination gives the same result while the column has this type or value.',
  },
  query_dry_run_inconclusive: {
    query_dataset_not_supported_yet: 'Another examination gives the same result while the query reads tables of several connections. Check by hand that it runs.',
    unsupported_engine: 'Another examination gives the same result on this type of database. Check by hand that the query runs.',
    not_supported: 'Another examination gives the same result on this type of database. Check by hand that the query runs.',
    input_type_not_supported: 'Another examination gives the same result while the column has this type or value.',
  },
  query_key_inconclusive: {
    no_primary_key: 'Another examination gives the same result until the table names a primary key. Choose one in the semantic model.',
    input_type_not_supported: 'Another examination gives the same result while the column has this type or value.',
  },
  examination_incomplete: {
    over_limit: 'Another examination stops at the same limit. An administrator can raise it in the Ontology Doctor settings.',
  },
};

/** The same for a `relationship_proof_inconclusive` between two connections, where the reason means something else. */
export const SAME_RESULT_BETWEEN: Readonly<Record<string, string>> = {
  dense_integer_keys: `Another examination gives the same result while the target key is a run of whole numbers with few gaps. ${CHECK_JOIN}`,
};

/** What to do about a finding that another examination would only repeat; null when running it again can help. */
export function sameResultText(f: Pick<FindingTextInput, 'code' | 'evidence'>): string | null {
  const texts = SAME_RESULT[f.code];
  const reason = String(f.evidence.reason);
  if (f.code === 'relationship_proof_inconclusive' && isBetweenSources(f) && Object.prototype.hasOwnProperty.call(SAME_RESULT_BETWEEN, reason)) {
    return SAME_RESULT_BETWEEN[reason];
  }
  return texts && Object.prototype.hasOwnProperty.call(texts, reason) ? texts[reason] : null;
}

/** #676: `tables` of a query over several connections, each with the connection it is on (`tableSources`, same order). */
function withSources(tables: string[], e: DoctorEvidence): string[] {
  const at = evidenceNames(e, 'tableSources');
  return at.length === 0 ? tables : tables.map((t, i) => (at[i] ? `${t} (connection ${at[i]})` : t));
}

/** #676: the one table of a query over several connections that a reason is about; nothing for a query over one. */
function tableAt(e: DoctorEvidence): string {
  const tables = evidenceNames(e, 'tables');
  const at = evidenceNames(e, 'tableSources');
  if (tables.length !== 1 || at.length !== 1) return '';
  // A type that cannot be carried over is the type of one column: it is named with its table
  const columns = e.reason === 'input_type_not_supported' ? evidenceNames(e, 'columns') : [];
  return columns.length === 1 ? ` The column is ${columns[0]} of table ${tables[0]}, on connection ${at[0]}.` : ` The table is ${tables[0]}, on connection ${at[0]}.`;
}

// ---------------------------------------------------------------- one function per code

const concept = (f: FindingTextInput) => f.concepts[0] ?? null;

function missingSentence(e: DoctorEvidence): string {
  const datasets = evidenceNames(e, 'missingDatasets', 'datasets');
  const fields = evidenceNames(e, 'missingFields', 'fields');
  const parts = [
    datasets.length > 0 ? `${datasets.length === 1 ? 'the table' : 'the tables'} ${joinNames(datasets)}` : null,
    fields.length > 0 ? `${fields.length === 1 ? 'the field' : 'the fields'} ${joinNames(fields)}` : null,
  ].filter((p): p is string => p !== null);
  const what = parts.length > 0 ? parts.join(' and ') : 'a table or field';
  return `Its data mapping names ${what}, which the semantic model no longer has.`;
}

/** The names a formula needs and does not find. */
const missingNames = (e: DoctorEvidence, fallback: string) => {
  const names = evidenceNames(e, 'missing');
  return names.length > 0 ? joinNames(names, evidenceNumber(e, 'count') ?? names.length) : `${fallback} that does not exist`;
};

/** With the connection it is on, for a model with several. */
function tableName({ subject, evidence }: FindingTextInput): string {
  const source = evidenceText(evidence, 'sourceKey');
  return source ? `${subjectName(subject)} (${source})` : subjectName(subject);
}

/** What stands on a connection of which nothing was read; '' when the finding does not say. */
const onSource = (e: DoctorEvidence) => {
  const datasets = evidenceNames(e, 'datasets');
  const count = evidenceNumber(e, 'count') ?? datasets.length;
  return count > 0 ? ` It holds ${plural(count, 'table')} of the model${datasets.length > 0 ? `: ${joinNames(datasets, count)}` : ''}.` : '';
};

/** A share of 1. */
const percentText = (share: number) => `${(share * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;

/** The hint that a key is padded with zeros on one side; '' when leaving them out matches no more keys. */
function withoutZeros(e: DoctorEvidence): string {
  const rate = evidenceNumber(e, 'zeroPaddingMatchRate');
  return rate !== null && rate > (evidenceNumber(e, 'matchRate') ?? 0) ? ` Without leading zeros, ${percentText(rate)} of them are found.` : '';
}

/** One entry per code of `FINDING_CATALOGUE`: a missing one fails typecheck. */
export const FINDING_TEXT: Readonly<Record<DoctorFindingCode, (f: FindingTextInput) => FindingText>> = {
  table_removed: (f) => {
    const name = tableName(f);
    const c = concept(f);
    const effect = c
      ? `The concept ${c} has no data behind it, so the Data Agent cannot answer questions about it.`
      : 'Nothing that uses this table can be answered.';
    return f.evidence.existenceConfirmed === false
      ? { title: `Table ${name} is not visible`, sentence: `It was removed, or Knecta lost access to it: the warehouse does not say which. ${effect}` }
      : { title: `Table ${name} was removed`, sentence: `The warehouse no longer has it. ${effect}` };
  },
  column_removed: (f) => {
    const candidates = evidenceNames(f.evidence, 'renameCandidates');
    const rename =
      candidates.length === 1
        ? ` The same table has a column of a matching type that the model does not use, ${candidates[0]}: likely a rename.`
        : candidates.length > 1
          ? ` The same table has columns of a matching type that the model does not use: ${joinNames(candidates)}. One of them may be the new name.`
          : '';
    // On one of several connections: which one, as for a table that is gone
    const source = evidenceText(f.evidence, 'sourceKey');
    return {
      title: `Column ${f.subject.key}${source ? ` (${source})` : ''} no longer exists`,
      sentence: `The model uses it and ${source ? `the connection ${source}` : 'the warehouse'} no longer has it.${rename}`,
    };
  },
  column_type_changed: (f) => {
    const from = evidenceText(f.evidence, 'storedType');
    const to = evidenceText(f.evidence, 'liveType');
    const sentence =
      f.severity === 'info'
        ? 'The new type holds everything the old one held. Nothing is broken.'
        : f.severity === 'breaking'
          ? 'Metrics and filters that use this column can fail on the warehouse.'
          : 'Knecta cannot tell whether the two types behave the same, so what uses this column needs a look.';
    return { title: `Column ${f.subject.key} changed${from && to ? ` from ${from} to ${to}` : ' its type'}`, sentence };
  },
  table_unreadable: (f) => {
    const hidden = evidenceNames(f.evidence, 'hiddenColumns');
    if (f.evidence.partial === true) {
      const count = evidenceNumber(f.evidence, 'count') ?? Math.max(hidden.length, 1);
      return {
        title: `${plural(count, 'column')} of table ${tableName(f)} could not be read${hidden.length > 0 ? `: ${joinNames(hidden, count)}` : ''}`,
        sentence: `${reason(f.evidence).trim() || 'Reading the table failed.'} What depends on ${count === 1 ? 'it' : 'them'} was not checked, so it is not reported as healthy.`,
      };
    }
    return {
      title: `Table ${tableName(f)} could not be read`,
      sentence: `${reason(f.evidence).trim() || 'Reading its columns failed.'} Nothing that depends on it was checked, so it is not reported as healthy.`,
    };
  },
  catalog_unsupported_engine: (f) => {
    const source = evidenceText(f.evidence, 'sourceKey');
    return {
      title: source ? `The type of database of connection ${source} cannot be examined` : 'This type of database cannot be examined',
      sentence: `Knecta cannot read the list of tables and columns of this type of connection, so the source was not compared with the model.${source ? onSource(f.evidence) : ''}`,
    };
  },
  connection_unavailable: (f) => {
    const source = evidenceText(f.evidence, 'sourceKey');
    return {
      title: source ? `The connection ${source} could not be opened` : 'The warehouse connection could not be opened',
      sentence: `The source was not checked, so nothing that depends on it is reported as healthy.${source ? onSource(f.evidence) : ''}${reason(f.evidence)}`,
    };
  },
  new_table: (f) => {
    const tables = evidenceNames(f.evidence, 'tables');
    const count = evidenceNumber(f.evidence, 'count') ?? Math.max(tables.length, 1);
    const title = `${plural(count, 'new table')} found${tables.length > 0 ? `: ${joinNames(tables, count)}` : ''}`;
    return {
      title,
      sentence: `${count === 1 ? 'It is' : 'They are'} in a schema the model already uses, but not in the model. Nothing is broken.`,
    };
  },
  new_column: (f) => {
    const columns = evidenceNames(f.evidence, 'columns');
    const count = evidenceNumber(f.evidence, 'count') ?? Math.max(columns.length, 1);
    const dataset = f.subject.dataset ?? f.subject.key;
    return {
      title: `${plural(count, 'new column')} in ${dataset}${columns.length > 0 ? `: ${joinNames(columns, count)}` : ''}`,
      sentence: `${count === 1 ? 'The table has it' : 'The table has them'} and the model does not. Nothing is broken.`,
    };
  },
  model_schema_invalid: (f) => {
    const n = evidenceNumber(f.evidence, 'count');
    return {
      title: 'The semantic model does not follow its specification',
      sentence: `${n === null ? 'The check of the stored model found problems.' : `The check of the stored model found ${plural(n, 'problem')}.`} Exports and other tools may not accept it.`,
    };
  },
  model_rule_broken: (f) => {
    if (f.severity === 'inconclusive') {
      return { title: 'The rules of the semantic model could not be checked', sentence: `The stored model could not be read as a whole, so it is not reported as healthy.${reason(f.evidence)}` };
    }
    const n = evidenceNumber(f.evidence, 'count') ?? 1;
    return {
      title: `${f.subject.kind === 'ontology' ? 'The semantic model' : `${KIND_LABEL[f.subject.kind]} ${subjectName(f.subject)}`} breaks ${n === 1 ? 'a rule' : `${num(n)} rules`} of the semantic model`,
      sentence: 'Something in it is missing or names what the model does not have, so it cannot be used in an answer.',
    };
  },
  metric_unresolved: (f) =>
    f.severity === 'inconclusive'
      ? { title: `The formula of metric ${subjectName(f.subject)} could not be read`, sentence: `What it uses is unknown, so it is not reported as healthy.${reason(f.evidence)}` }
      : {
          title: `Metric ${subjectName(f.subject)} uses something the model does not have`,
          sentence: `Its formula names ${missingNames(f.evidence, 'a table or field')}, so the metric cannot be calculated.`,
        },
  computed_field_unresolved: (f) =>
    f.severity === 'inconclusive'
      ? { title: `The formula of calculated field ${f.subject.key} could not be read`, sentence: `What it uses is unknown, so it is not reported as healthy.${reason(f.evidence)}` }
      : {
          title: `Calculated field ${f.subject.key} uses something that does not exist`,
          sentence: `Its formula names ${missingNames(f.evidence, 'a column')}, so queries that use the field fail.`,
        },
  relationship_check_failed: (f) => ({
    title: `Relationship ${f.subject.key} failed its last proof`,
    sentence: `Answers that join these tables may be wrong or miss rows.${proofReason(f)}`,
  }),
  metric_check_failed: (f) => ({
    title: `Metric ${subjectName(f.subject)} failed its last check`,
    sentence: `Answers that use it may fail or be wrong.${reason(f.evidence)}`,
  }),
  relationship_check_inconclusive: (f) => ({
    title: `Relationship ${f.subject.key} could not be proved`,
    sentence: `Its last check ended without a result, so it is not reported as healthy.${proofReason(f)}`,
  }),
  metric_check_inconclusive: (f) => ({
    title: `Metric ${subjectName(f.subject)} could not be checked`,
    sentence: `Its last check ended without a result, so it is not reported as healthy.${reason(f.evidence)}`,
  }),
  ontology_not_ready: () => ({
    title: 'The ontology was not built',
    sentence: 'Its last build failed, so the Data Agent cannot use it.',
  }),
  ontology_out_of_date: () => ({
    title: 'The ontology is older than its semantic model',
    sentence: 'The semantic model changed after the ontology was built, so the Data Agent works from the older version.',
  }),
  concept_mapping_broken: (f) => ({
    title: `Concept ${f.subject.key} points to data that is not there`,
    sentence: missingSentence(f.evidence),
  }),
  projection_stale: () => ({
    title: 'The business graph is behind the business ontology',
    sentence: 'The last copy of the concepts to the graph did not finish, so the Data Agent may miss recent changes to them.',
  }),
  value_index_field_failed: (f) => ({
    title: `The stored values of ${f.subject.key} are missing`,
    sentence: `The Data Agent cannot match the words of a question to this field.${reason(f.evidence)}`,
  }),
  graph_out_of_sync: () => ({
    title: 'The graph does not match the ontology',
    sentence: 'The graph holds a different number of items than Knecta recorded, so the Data Agent may work from an incomplete copy.',
  }),
  graph_unreachable: () => ({
    title: 'The graph could not be read',
    sentence: 'The graph database did not answer, so the graph was not compared with the ontology.',
  }),
  verified_query_will_fail: (f) => {
    const missing = [...evidenceNames(f.evidence, 'missingTables', 'tables'), ...evidenceNames(f.evidence, 'missingColumns', 'columns')];
    return {
      title: 'A verified query will fail',
      sentence: `Its SQL names ${missing.length > 0 ? joinNames(missing) : 'a table or column'}, which the warehouse no longer has.`,
    };
  },
  verified_query_disabled: () => ({
    title: 'A verified query is disabled',
    sentence: 'It failed its last validation, so the Data Agent does not use it as an example.',
  }),
  relationship_proof_failed: (f) => ({
    title: `Relationship ${f.subject.key} no longer proves`,
    sentence: `${proofReason(f).trim() || 'The proof on the warehouse failed.'}${withoutZeros(f.evidence)} ${
      f.severity === 'breaking' ? 'Answers that join these tables come back empty.' : 'Answers that join these tables may be wrong.'
    }`,
  }),
  relationship_orphan_rows: (f) => {
    const sampled = evidenceNumber(f.evidence, 'sampledKeys');
    const matched = evidenceNumber(f.evidence, 'matchedKeys');
    if (sampled && matched !== null) {
      return {
        title: `Relationship ${f.subject.key} leaves keys out`,
        sentence: `${percentText(1 - matched / sampled)} of the sampled keys (${num(sampled - matched)} of ${num(sampled)}) have no match on the other side, so answers that join these tables may miss what belongs to them.`,
      };
    }
    const percent = evidenceNumber(f.evidence, 'percentage', 'percent', 'orphanPercent');
    const rows = evidenceNumber(f.evidence, 'orphanRows', 'orphanCount', 'orphans');
    const share =
      percent !== null
        ? `${percent.toLocaleString('en-US', { maximumFractionDigits: 1 })}% of the rows${rows !== null ? ` (${num(rows)})` : ''} have`
        : rows !== null
          ? `${plural(rows, 'row')} ${rows === 1 ? 'has' : 'have'}`
          : 'Some rows have';
    return { title: `Relationship ${f.subject.key} leaves rows out`, sentence: `${share} no match on the other side, so answers that join these tables may miss them.` };
  },
  relationship_proof_inconclusive: (f) => ({
    title: `Relationship ${f.subject.key} could not be proved`,
    sentence: `The proof ${sameResultText(f) ? 'could not decide' : 'did not finish'}, so the relationship is not reported as healthy.${proofReason(f)}${tableAt(f.evidence)}`,
  }),
  metric_dry_run_failed: (f) =>
    evidenceText(f.evidence, 'reason') === 'returns_null'
      ? { title: `Metric ${subjectName(f.subject)} returns nothing`, sentence: 'It runs on the warehouse and has no result, so answers that use it are empty.' }
      : { title: `Metric ${subjectName(f.subject)} does not run`, sentence: `Answers that use it fail.${reason(f.evidence)}` },
  metric_dry_run_inconclusive: (f) => {
    // #883: the formula ran over all rows, and only its test by group gave no result
    const dimension = evidenceText(f.evidence, 'dimension');
    return dimension
      ? {
          title: `Metric ${subjectName(f.subject)} could not be tested by group`,
          sentence: `It runs over all rows, and its test by ${dimension} did not finish, so it is not reported as healthy.${reason(f.evidence)}${tableAt(f.evidence)}`,
        }
      : {
          title: `Metric ${subjectName(f.subject)} could not be tested`,
          sentence: `${sameResultText(f) ? 'It has no dry run that could judge it' : 'Its dry run did not finish'}, so it is not reported as healthy.${reason(f.evidence)}${tableAt(f.evidence)}`,
        };
  },
  metric_null_for_groups: (f) => {
    const dimension = evidenceText(f.evidence, 'dimension');
    const groups = evidenceNumber(f.evidence, 'groups');
    const empty = evidenceNumber(f.evidence, 'emptyGroups');
    const which = groups !== null && empty !== null ? `${num(empty)} of ${plural(groups, 'group')} ${empty === 1 ? 'has' : 'have'}` : 'some groups have';
    return {
      title: `Metric ${subjectName(f.subject)} is empty for some groups`,
      sentence: `${dimension ? `By ${dimension}, ${which}` : words(which)} rows but no value, because no row meets the condition of the numerator. An answer shows nothing there, not 0.`,
    };
  },
  verified_query_dry_run_failed: (f) => {
    // #675: the query of a dataset it reads fails, so the dataset is what is corrected
    const datasets = evidenceText(f.evidence, 'reason') === 'query_dataset_fails' ? evidenceNames(f.evidence, 'datasets') : [];
    if (datasets.length > 0) {
      return {
        title: 'A verified query reads a table whose query fails',
        sentence: `The query of table ${joinNames(datasets)} fails on the warehouse, so the verified query cannot run. Its own SQL is not at fault. It stays active: the Doctor disables nothing.`,
      };
    }
    return {
      title: 'A verified query does not run',
      sentence: `It cannot be used as an example until it is corrected. It stays active: the Doctor disables nothing.${reason(f.evidence)}`,
    };
  },
  verified_query_dry_run_inconclusive: (f) => ({
    title: 'A verified query could not be tested',
    sentence: `${sameResultText(f) ? 'It has no dry run that could judge it' : 'Its dry run did not finish'}, so it is not reported as healthy.${reason(f.evidence)}${tableAt(f.evidence)}`,
  }),
  // Datasets from a query (#675): the dataset by name, never its query
  query_table_removed: (f) => {
    const tables = evidenceNames(f.evidence, 'tables');
    const count = evidenceNumber(f.evidence, 'count') ?? Math.max(tables.length, 1);
    // #676: over several connections, each table with the connection it was on
    const what = tables.length > 0 ? `${count === 1 ? 'the table' : 'the tables'} ${joinNames(withSources(tables, f.evidence), count)}` : 'a table';
    return {
      title: `The query of table ${f.subject.key} reads ${count === 1 ? 'a table that is' : 'tables that are'} gone`,
      sentence:
        f.evidence.existenceConfirmed === false
          ? `It reads ${what}, which ${count === 1 ? 'was' : 'were'} removed or which Knecta can no longer see: the warehouse does not say which. Nothing that uses this table can be answered.`
          : `It reads ${what}, which the warehouse no longer has. Nothing that uses this table can be answered.`,
    };
  },
  query_dry_run_failed: (f) =>
    f.evidence.reason === 'fails_on_rows'
      ? {
          title: `The query of table ${f.subject.key} fails when rows are read`,
          sentence: `${reason(f.evidence, QUERY_REASONS).trim()} Questions that use this table can fail.`,
        }
      : {
          title: `The query of table ${f.subject.key} no longer runs`,
          sentence: `The warehouse refuses it.${reason(f.evidence, QUERY_REASONS)} Nothing that uses this table can be answered.`,
        },
  query_dry_run_inconclusive: (f) => ({
    title: `The query of table ${f.subject.key} could not be checked`,
    sentence: `${reason(f.evidence, QUERY_REASONS).trim() || 'It was not run.'}${tableAt(f.evidence)} The table and what depends on it are not reported as healthy.`,
  }),
  query_not_read_only: (f) => ({
    title: `The query of table ${f.subject.key} is not read-only`,
    sentence: `${reason(f.evidence, QUERY_REASONS).trim() || 'It no longer passes the read-only rules.'} Knecta does not run it, so nothing that uses this table can be answered.`,
  }),
  query_unreadable: (f) => ({
    title: `The query of table ${f.subject.key} could not be read`,
    sentence: 'Knecta could not tell what the query does, so it was not run. The table and what depends on it are not reported as healthy.',
  }),
  query_column_missing: (f) => {
    const candidates = evidenceNames(f.evidence, 'renameCandidates');
    const rename =
      candidates.length === 1
        ? ` The query returns a column of a matching type that the model does not use, ${candidates[0]}: likely a rename.`
        : candidates.length > 1
          ? ` The query returns columns of a matching type that the model does not use: ${joinNames(candidates)}. One of them may be the new name.`
          : '';
    return { title: `The query no longer returns ${f.subject.key}`, sentence: `The model uses this column and the result of the table's query does not have it.${rename}` };
  },
  query_column_type_changed: (f) => {
    const from = evidenceText(f.evidence, 'storedType');
    const to = evidenceText(f.evidence, 'liveType');
    const sentence =
      f.severity === 'info'
        ? 'The new type holds everything the old one held. Nothing is broken.'
        : f.severity === 'breaking'
          ? 'Metrics and filters that use this column can fail on the warehouse.'
          : 'Knecta cannot tell whether the two types behave the same, so what uses this column needs a look.';
    return { title: `Query column ${f.subject.key} changed${from && to ? ` from ${from} to ${to}` : ' its type'}`, sentence };
  },
  query_new_column: (f) => {
    const columns = evidenceNames(f.evidence, 'columns');
    const count = evidenceNumber(f.evidence, 'count') ?? Math.max(columns.length, 1);
    return {
      title: `The query of table ${f.subject.key} returns ${plural(count, 'column')} the model does not use`,
      sentence: `${columns.length > 0 ? `${joinNames(columns, count)}. ` : ''}Nothing is broken; add a field if the business needs questions about ${count === 1 ? 'it' : 'them'}.`,
    };
  },
  query_key_not_unique: (f) => {
    const columns = evidenceNames(f.evidence, 'columns');
    const key = columns.length > 0 ? `${columns.length === 1 ? 'The key' : 'The key columns'} ${joinNames(columns)}` : 'The primary key';
    const nulls = f.evidence.reason === 'key_has_nulls';
    return {
      title: `The primary key of table ${f.subject.key} ${nulls ? 'has empty values' : 'is not unique'}`,
      sentence: `${key} ${nulls ? `${columns.length > 1 ? 'hold' : 'holds'} rows with no value` : `${columns.length > 1 ? 'repeat' : 'repeats'} in the result of the query${f.evidence.hasNulls === true ? ', and some rows have no value' : ''}`}. Joins to this table can repeat or lose rows, so totals may be wrong.`,
    };
  },
  query_key_inconclusive: (f) => ({
    title: `The primary key of table ${f.subject.key} could not be checked`,
    sentence: `${reason(f.evidence, QUERY_REASONS).trim() || 'The check did not finish.'}${tableAt(f.evidence)} The key is not reported as unique.`,
  }),
  examination_incomplete: (f) => {
    const n = evidenceNumber(f.evidence, 'notChecked');
    return {
      title: 'The examination did not cover everything',
      sentence: `${n === null ? 'Some items were' : `${plural(n, 'item')} ${n === 1 ? 'was' : 'were'}`} not checked, so they are not reported as healthy.${reason(f.evidence)}`,
    };
  },
};

/** Title and sentence of a finding. */
export const findingText = (f: FindingTextInput): FindingText => FINDING_TEXT[f.code](f);

// ---------------------------------------------------------------- affects

export const AFFECTS: readonly [keyof Affects, string, string][] = [
  ['fields', 'field', 'fields'],
  ['relationships', 'relationship', 'relationships'],
  ['metrics', 'metric', 'metrics'],
  ['concepts', 'business concept', 'business concepts'],
  ['verifiedQueries', 'verified query', 'verified queries'],
  ['valueIndexFields', 'value index field', 'value index fields'],
];

/** "1 field, 2 metrics, 2 verified queries"; an inconclusive finding says they were not checked. */
export function affectsText(f: Pick<FindingTextInput, 'affects' | 'severity' | 'subject'>): string {
  const parts = AFFECTS.flatMap(([key, one, many]) => {
    const n = f.affects[key].length;
    return n > 0 ? [plural(n, one, many)] : [];
  });
  if (parts.length === 0) {
    if (f.severity === 'info') return 'Nothing today';
    return f.subject.kind === 'ontology' ? 'The whole ontology' : 'Nothing else';
  }
  return `${parts.join(', ')}${f.severity === 'inconclusive' ? ' (not checked)' : ''}`;
}

// ---------------------------------------------------------------- treatment

type TreatmentText = (option: TreatmentOption, f: FindingTextInput) => string;

/** A person reads a dataset as a "table"; the params keep their names. */
const word = (kind: string): string => (kind === 'dataset' ? 'table' : kind === 'datasets' ? 'tables' : kind);

/** "the table a", "the tables a and b": a treatment names one in `one`, or all of them in `many`. */
function named(o: TreatmentOption, one: string, many: string, fallback: string): string {
  const names = paramList(o, many).length > 0 ? paramList(o, many) : [paramText(o, one) ?? fallback];
  return `the ${word(names.length === 1 ? one : many)} ${joinNames(names)}`;
}

const datasetOf = (o: TreatmentOption, f: FindingTextInput) => paramText(o, 'dataset') ?? f.subject.dataset ?? f.subject.key;
const theDatasets = (o: TreatmentOption, f: FindingTextInput) => named(o, 'dataset', 'datasets', datasetOf(o, f));
const theFields = (o: TreatmentOption, f: FindingTextInput) => named(o, 'field', 'fields', f.affects.fields[0]?.name ?? f.subject.field ?? f.subject.key);
/** Reads "it" for one name and "them" for several. */
const itOrThem = (o: TreatmentOption, many: string) => (paramList(o, many).length > 1 ? 'them' : 'it');

/** #676: "the table crm.accounts (connection ops)", or `fallback` when the treatment names none. */
function inputTable(o: TreatmentOption, fallback: string): string {
  const table = paramText(o, 'table');
  const at = paramText(o, 'sourceKey');
  return table ? `the table ${table}${at ? ` (connection ${at})` : ''}` : fallback;
}

/** #676: what to do about the table that kept a check over a dataset query from running, by the reason. */
function queryInputText(o: TreatmentOption, again: string): string | null {
  const dataset = paramText(o, 'dataset');
  const query = dataset ? `the query of table ${dataset}` : 'the query of the table';
  switch (paramText(o, 'reason')) {
    case 'input_type_not_supported': {
      const column = paramText(o, 'column');
      const what = column ? `the column ${column}${paramText(o, 'table') ? ` of ${inputTable(o, '')}` : ''}` : `the column of ${inputTable(o, 'the table')} that cannot be carried over`;
      return `Leave ${what} out of ${query}, or create a view in that database that casts it and read the view instead. Another examination gives the same result until then.`;
    }
    case 'input_too_large':
      return `Narrow ${inputTable(o, 'the table')} with a view in that database and read the view in ${query}, or ask an administrator to raise the row limit of a query over several connections in Administration. Then ${again}.`;
    case 'permission_denied':
      return `Give the login of the connection read access to ${inputTable(o, `the tables ${query} reads`)}, then ${again}.`;
    default:
      return null;
  }
}

/** "run the check-up again", or the full examination for a finding only it tests. */
const runAgain = (f: FindingTextInput) => (FINDING_CATALOGUE[f.code].tier === 'full' ? 'run the full examination again' : 'run the check-up again');

const TREATMENT: Record<TreatmentAction, TreatmentText> = {
  remap_field: (o, f) =>
    `If the column was renamed, point ${theFields(o, f)} at ${paramText(o, 'toColumn') ?? 'its new column'}. It is a suggestion; you confirm it.`,
  remove_field: (o, f) => {
    const dependents = Number(paramText(o, 'dependents') ?? 0);
    return `Remove ${theFields(o, f)} from the model, or change the column behind ${itOrThem(o, 'fields')}.${
      dependents > 0 ? ` ${plural(dependents, 'element depends', 'elements depend')} on it: change ${dependents === 1 ? 'it' : 'them'} first.` : ''
    }`;
  },
  remove_dataset: (o, f) => `Remove ${theDatasets(o, f)} from the model, or restore the table in the warehouse.`,
  edit_field: (o, f) => `Correct the formula of ${theFields(o, f)}.`,
  edit_metric: (o, f) =>
    f.code === 'metric_check_inconclusive'
      ? 'Open the metric and check it again, or correct its formula.'
      : f.code === 'metric_null_for_groups'
      ? `If 0 is the right answer there, put COALESCE(..., 0) around each conditional sum in the numerator of the metric ${metricName(paramText(o, 'metric') ?? f.subject.key)}, and keep NULLIF on the denominator only. If no value is right, nothing needs to change.`
      : `Correct the formula of the metric ${metricName(paramText(o, 'metric') ?? f.subject.key)}, then check it again.`,
  edit_model: (_, f) =>
    f.code === 'query_column_type_changed' || f.code === 'query_new_column'
      ? f.code === 'query_new_column'
        ? 'Add a field for it in the semantic model if the business needs questions about it.'
        : 'Open the table in the semantic model and correct the type of the field, or change the query.'
      : f.code === 'table_unreadable'
      ? 'State in the semantic model which connection the table is on, then run the check-up again.'
      : 'Correct the relationship or key in the semantic model.',
  regenerate_datasets: (o, f) => {
    const datasets = paramList(o, 'datasets');
    const names = datasets.length > 0 ? datasets : [datasetOf(o, f)];
    if (f.code === 'new_column') return `Regenerate ${joinNames(names)} if the business needs questions about the new ${(evidenceNumber(f.evidence, 'count') ?? 1) === 1 ? 'column' : 'columns'}.`;
    return `Regenerate ${names.length === 1 ? 'the table' : 'the tables'} ${joinNames(names)} so the fields and what uses them are rebuilt and checked.`;
  },
  add_tables: (o) =>
    paramList(o, 'tables').length === 1 ? 'Add it to the semantic model if the business needs questions about it.' : 'Add them to the semantic model if the business needs questions about them.',
  review_relationship: (_, f) =>
    f.code === 'relationship_check_inconclusive'
      ? 'Review the relationship: run its proof again, or keep it if you know the join is right.'
      : 'Review the relationship. Keep it and accept the caveat, correct its columns, or ask the data owner about the rows.',
  rebuild_ontology: () => 'Rebuild the ontology. Chats, preferences and business concepts are kept.',
  open_concept_mapping: (o, f) =>
    `Map ${paramList(o, 'concepts').length > 1 ? joinNames(paramList(o, 'concepts')) : (paramText(o, 'concept') ?? concept(f) ?? 'the concept')} to another table, or leave ${itOrThem(o, 'concepts')} until the data returns. The definition is kept.`,
  edit_verified_query: () => 'Change the SQL of the verified query, or delete it.',
  revalidate_verified_query: () => 'Validate the verified query again. Change its SQL if it still fails.',
  refresh_value_index: () => 'Refresh the stored values.',
  grant_read_access: (o, f) =>
    `Ask the warehouse administrator to grant read access, then ${runAgain(f)}.${
      paramText(o, 'statement')?.includes('<role>') ? ' Replace <role> in the statement with the role Knecta uses.' : ''
    }`,
  change_query_input: (o, f) => queryInputText(o, runAgain(f)) ?? `${runAgain(f).charAt(0).toUpperCase()}${runAgain(f).slice(1)}.`,
  test_connection: () => 'Test the connection and correct its settings, then run the check-up again.',
  open_model_validation: () => 'Open the semantic model and choose “Validate against Ossie” to see each problem.',
  edit_query: (o, f) =>
    f.code === 'query_dry_run_inconclusive'
      ? `State the connection of the table ${datasetOf(o, f)} in the semantic model, then run the check-up again.`
      : `Edit the query of table ${datasetOf(o, f)}, test it, then run the check-up again.`,
  choose_key: (o, f) => `Choose a primary key for table ${datasetOf(o, f)} that is unique and never empty, or change its query so that it returns one row per key.`,
  rerun_checkup: (_, f) => sameResultText(f) ?? (FINDING_CATALOGUE[f.code].tier === 'full' ? 'Run the full examination again.' : 'Run the check-up again.'),
  none: () => 'No treatment is needed.',
};

/** The recommended treatment, or one of its alternatives, as a sentence. */
export function treatmentText(option: TreatmentOption, f: FindingTextInput): string {
  if (option.action === 'none' && f.code === 'catalog_unsupported_engine') return 'Compare the tables with the model by hand. Knecta cannot do it for this type of database.';
  if (option.action === 'none' && f.severity !== 'info') return 'No treatment is recommended yet.';
  return TREATMENT[option.action](option, f);
}

// ---------------------------------------------------------------- verdict

/**
 * A layer has problems and none of them is open: without any other open problem
 * to explain them, somebody acknowledged them. Acknowledging changes
 * `openFindings`, never the status of a layer. An open `info` finding is no problem.
 */
const hasAcknowledgedProblems = (layers: readonly DoctorLayerResult[]): boolean =>
  layers.some((l) => l.status === 'issues' && !l.openFindings.breaking && !l.openFindings.degraded);

/** The headline and the sentence under it, from the counts, the affected concepts and the layers. */
export function verdictText(run: { verdict: DoctorVerdict; counts: DoctorCounts; affectedConcepts: number; layers: readonly DoctorLayerResult[] }): FindingText {
  const { breaking, degraded, inconclusive, info } = run.counts;
  const affected = run.affectedConcepts > 0 ? `, ${plural(run.affectedConcepts, 'business concept')} affected` : '';
  if (run.verdict === 'needs_treatment') {
    return {
      title: `${plural(breaking, 'breaking problem')} found${affected}`,
      sentence: `Questions that depend on ${breaking === 1 ? 'it' : 'them'} will fail or be refused until ${breaking === 1 ? 'it is' : 'they are'} treated.`,
    };
  }
  if (run.verdict === 'needs_attention') {
    // The API also gives this verdict when a layer was only partly examined and has no finding.
    if (degraded === 0 && inconclusive === 0) {
      const found = hasAcknowledgedProblems(run.layers)
        ? 'No open problem was found in what was examined; the acknowledged ones are still there.'
        : 'No problem was found in what was examined.';
      return { title: 'Some things could not be checked', sentence: `${found} The rest is unknown, so the ontology is not reported as healthy.` };
    }
    const unknown = `${plural(inconclusive, 'check')} could not finish`;
    if (degraded === 0) return { title: `${unknown}${affected}`, sentence: 'What was not checked is unknown, so the ontology is not reported as healthy.' };
    return {
      title: `${plural(degraded, 'problem')} found${affected}`,
      sentence: `Questions still get answers, but some may be incomplete or out of date.${inconclusive > 0 ? ` ${unknown}.` : ''}`,
    };
  }
  // A gap always gives needs_attention, so a healthy run was examined in full
  if (hasAcknowledgedProblems(run.layers)) {
    return { title: 'No open problems', sentence: 'Acknowledged findings are still there. They do not count until their date.' };
  }
  return {
    title: 'No problems found',
    sentence: `Everything that was examined agrees, from the source up to the business meaning.${info > 0 ? ` ${plural(info, 'finding')} for your information.` : ''}`,
  };
}

/** "3 breaking, 1 info" of a tally; '' when it is empty. */
export function countsText(counts: Partial<DoctorCounts>): string {
  return DOCTOR_SEVERITIES.flatMap((s) => (counts[s] ? [`${num(counts[s])} ${s}`] : [])).join(', ');
}

// ---------------------------------------------------------------- layers

const CHECKED_UNIT: Record<DoctorLayer, [string, string]> = {
  warehouse: ['table', 'tables'],
  semantic_model: ['element', 'elements'],
  business_ontology: ['concept', 'concepts'],
  verified_queries: ['active query', 'active queries'],
};

export const checkedText = (layer: DoctorLayer, checked: number) => `${plural(checked, ...CHECKED_UNIT[layer])} checked.`;

/** Each note with its count, or without one (null). */
const NOTES: Record<string, (n: number | null) => string> = {
  schemas_not_listed: (n) =>
    n === null ? 'Some schemas could not be listed, so new tables in them are unknown.' : `${plural(n, 'schema')} could not be listed, so new tables in ${n === 1 ? 'it' : 'them'} are unknown.`,
  dataset_without_table: (n) => `${some(n, 'table')} not compared: the source is not a single table of the database.`,
  types_not_compared: (n) => `${some(n, 'column type')} not compared.`,
  computed_fields_not_compared: (n) => `${some(n, 'calculated field')} not compared with the source.`,
  ontology_building: () => 'The ontology was being built, so it was not examined.',
  build_state_unknown: () => 'Knecta has no record of the model this ontology was built from, so it cannot tell whether it is out of date.',
  mappings_not_checked: (n) => `${some(n, 'concept mapping')} not checked.`,
  graph_check_skipped: () => 'The graph was not compared with the ontology.',
  queries_catalog_unread: (n) => `${some(n, 'verified query', 'verified queries')} not checked: the tables could not be read.`,
  queries_sql_unread: (n) => `${some(n, 'verified query', 'verified queries')} not checked: the SQL could not be read.`,
  queries_not_compared: (n) => `${some(n, 'verified query', 'verified queries')} not compared with the source.`,
  full_results_stale: () => 'The results of the full examination are older than the model. Run a full examination.',
  stored_checks_not_run: (n) =>
    n === 1
      ? '1 relationship or metric has never been checked. A full examination tests it.'
      : `${n === null ? 'Some' : num(n)} relationships and metrics have never been checked. A full examination tests them.`,
};

/** "3 datasets were", "1 dataset was", "Some datasets were". */
function some(n: number | null, one: string, many = `${one}s`): string {
  return n === null ? `Some ${many} were` : `${plural(n, one, many)} ${n === 1 ? 'was' : 'were'}`;
}

/** The code and the count of a note, `code` or `code:<count>`; null for a code that is not listed here. */
export function parseLayerNote(note: string): { code: string; count: number | null } | null {
  const m = /^([a-z][a-z0-9_]*)(?::(\d+))?$/.exec(note);
  if (!m || !Object.prototype.hasOwnProperty.call(NOTES, m[1])) return null;
  return { code: m[1], count: m[2] === undefined ? null : Number(m[2]) };
}

/** A layer note as a sentence; '' for one that is not listed here. */
export function layerNoteText(note: string): string {
  const parsed = parseLayerNote(note);
  return parsed ? NOTES[parsed.code](parsed.count) : '';
}
