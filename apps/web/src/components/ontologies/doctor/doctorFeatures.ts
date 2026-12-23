import type { DoctorFindingCode } from '../../../services/ontologyDoctor';

/** The full examination (OD.10, #578). Set to `true` when the API accepts `tier: "full"`. */
export const FULL_EXAMINATION_AVAILABLE: boolean = false;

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
