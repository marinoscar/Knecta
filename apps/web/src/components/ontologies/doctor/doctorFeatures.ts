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

/** The proof ran and has nothing to compare against, so it ends the same way every time. */
export const rerunCannotHelp = (f: Pick<DoctorFinding, 'code' | 'evidence'>) =>
  f.code === 'relationship_proof_inconclusive' && f.evidence.reason === 'no_decoy_columns';
