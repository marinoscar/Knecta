import type { DoctorFinding, DoctorFindingCode } from '../../../services/ontologyDoctor';

const FULL_EXAMINATION_CODES: ReadonlySet<DoctorFindingCode> = new Set<DoctorFindingCode>([
  'relationship_proof_failed',
  'relationship_orphan_rows',
  'relationship_proof_inconclusive',
  'metric_dry_run_failed',
  'metric_dry_run_inconclusive',
  'verified_query_dry_run_failed',
  'verified_query_dry_run_inconclusive',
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
    column_missing: 'Another examination gives the same result until the relationship names columns that its datasets have. Correct it in the semantic model.',
  },
  metric_dry_run_inconclusive: {
    no_expression: 'Another examination gives the same result until the metric has a formula. Add one, or remove the metric.',
    parse_error: 'Another examination gives the same result until the formula can be read. Correct the formula of the metric.',
    dry_run_not_built: 'Another examination gives the same result while no test query can be built. Check the formula of the metric and the relationships it needs.',
    unsupported_engine: 'Another examination gives the same result on this type of database. Check by hand that the formula gives the right result.',
  },
  verified_query_dry_run_inconclusive: {
    dry_run_skipped: 'Another examination skips it again: this kind of statement has no dry run. Check by hand that the query runs.',
    unsupported_engine: 'Another examination gives the same result on this type of database. Check by hand that the query runs.',
  },
  examination_incomplete: {
    over_limit: 'Another examination stops at the same limit. An administrator can raise it in the Ontology Doctor settings.',
  },
};

/** What to do about a finding that another examination would only repeat; null when running it again can help. */
export function sameResultText({ code, evidence }: Pick<DoctorFinding, 'code' | 'evidence'>): string | null {
  const texts = SAME_RESULT[code];
  const reason = String(evidence.reason);
  return texts && Object.prototype.hasOwnProperty.call(texts, reason) ? texts[reason] : null;
}
