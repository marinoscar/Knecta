import type { DoctorFinding, DoctorFindingCode } from '../../../services/ontologyDoctor';

const FULL_EXAMINATION_CODES: ReadonlySet<DoctorFindingCode> = new Set<DoctorFindingCode>([
  'relationship_proof_failed',
  'relationship_orphan_rows',
  'relationship_proof_inconclusive',
  'metric_dry_run_failed',
  'metric_dry_run_inconclusive',
  'metric_null_for_groups',
  'verified_query_dry_run_failed',
  'verified_query_dry_run_inconclusive',
  'query_key_not_unique',
  'query_key_inconclusive',
  'examination_incomplete',
]);

/** Only a full examination tests it: a quick check-up repeats the last result. */
export const needsFullExamination = (code: DoctorFindingCode) => FULL_EXAMINATION_CODES.has(code);

const CHECK_JOIN = 'Check by hand that the joined columns mean the same thing on both sides. If they do, nothing needs to change.';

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
    source_unresolved: 'Another examination gives the same result until the semantic model says which connection each dataset is on.',
    column_missing: 'Another examination gives the same result until the relationship names columns that its datasets have. Correct it in the semantic model.',
  },
  metric_dry_run_inconclusive: {
    no_expression: 'Another examination gives the same result until the metric has a formula. Add one, or remove the metric.',
    parse_error: 'Another examination gives the same result until the formula can be read. Correct the formula of the metric.',
    cross_source_metric: 'Another examination gives the same result while the metric uses datasets of several connections. Check by hand that the formula gives the right result.',
    source_unresolved: 'Another examination gives the same result until the semantic model says which connection each dataset is on.',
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
    query_dataset_not_supported_yet: 'Another examination gives the same result while the SQL reads a dataset whose query reads tables of several connections. Check by hand that the query runs.',
    input_type_not_supported: 'Another examination gives the same result while the column has this type or value.',
  },
  query_dry_run_inconclusive: {
    query_dataset_not_supported_yet: 'Another examination gives the same result while the query reads tables of several connections. Check by hand that it runs.',
    unsupported_engine: 'Another examination gives the same result on this type of database. Check by hand that the query runs.',
    not_supported: 'Another examination gives the same result on this type of database. Check by hand that the query runs.',
    input_type_not_supported: 'Another examination gives the same result while the column has this type or value.',
  },
  query_key_inconclusive: {
    no_primary_key: 'Another examination gives the same result until the dataset names a primary key. Choose one in the semantic model.',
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

/** The finding is about a relationship whose ends are on two connections (or two databases). */
export const isBetweenSources = ({ code, evidence }: Pick<DoctorFinding, 'code' | 'evidence'>) =>
  code.startsWith('relationship_') && Array.isArray(evidence.sourceKeys) && evidence.sourceKeys.length > 0;

/** What to do about a finding that another examination would only repeat; null when running it again can help. */
export function sameResultText(f: Pick<DoctorFinding, 'code' | 'evidence'>): string | null {
  const texts = SAME_RESULT[f.code];
  const reason = String(f.evidence.reason);
  if (f.code === 'relationship_proof_inconclusive' && isBetweenSources(f) && Object.prototype.hasOwnProperty.call(SAME_RESULT_BETWEEN, reason)) {
    return SAME_RESULT_BETWEEN[reason];
  }
  return texts && Object.prototype.hasOwnProperty.call(texts, reason) ? texts[reason] : null;
}
