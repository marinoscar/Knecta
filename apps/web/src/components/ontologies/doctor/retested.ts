/**
 * Whether a check-up tested a finding again (OD.9). A finding that a new
 * check-up does not list is treated only then: a check that did not run says
 * nothing about it. Pure.
 */
import type { DoctorFinding, DoctorFindingCode, DoctorLayer, DoctorRunSummary } from '../../../services/ontologyDoctor';
import { FULL_EXAMINATION_AVAILABLE, needsFullExamination } from './doctorFeatures';

/** The notes that leave only some checks of a layer out. Any other note, also an unknown one, leaves all of them in doubt. */
const NOTE_LEAVES_OUT: Record<string, (code: DoctorFindingCode) => boolean> = {
  types_not_compared: (code) => code === 'column_type_changed',
  full_results_stale: needsFullExamination,
};

export type Retest = 'tested' | 'needs_full' | 'layer_incomplete';

/** `unread`: the inconclusive findings the check-up lists. */
export function retestOf(
  run: Pick<DoctorRunSummary, 'tier' | 'layers'>,
  { code, layer }: { code: DoctorFindingCode; layer: DoctorLayer },
  unread: readonly Pick<DoctorFinding, 'code' | 'layer'>[] = [],
): Retest {
  const full = needsFullExamination(code);
  // A quick check-up repeats these results or drops them; it never tests them.
  if (full && run.tier !== 'full') return 'needs_full';
  const summary = run.layers.find((l) => l.layer === layer);
  const examined =
    !!summary &&
    (summary.status === 'ok' || summary.status === 'issues') &&
    !summary.openFindings?.inconclusive &&
    // An unfinished full examination is reported in one layer and concerns all.
    !unread.some((f) => f.layer === layer || (full && f.code === 'examination_incomplete')) &&
    !(summary.notes ?? []).some((note) => NOTE_LEAVES_OUT[note.split(':')[0]]?.(code) ?? true);
  return examined ? 'tested' : 'layer_incomplete';
}

/** What to say of a finding that the latest check-up no longer lists. */
export function goneText(retest: Retest, code: DoctorFindingCode): string {
  if (retest === 'tested') return 'The treatment worked, or another finding explains it now.';
  const lead = 'It is not confirmed as treated: ';
  if (retest === 'needs_full') {
    return `${lead}a quick check-up does not test it. Only a full examination confirms it.${FULL_EXAMINATION_AVAILABLE ? '' : ' It is not available yet.'}`;
  }
  return `${lead}that check-up could not examine everything in this layer. ${needsFullExamination(code) ? 'A full examination' : 'A check-up'} that examines the whole layer confirms it.`;
}
