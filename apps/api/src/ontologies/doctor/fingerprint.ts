/** The identity of a finding across check-ups (OD.6, #574). Pure. */
import { createHash } from 'crypto';
import type { RawFinding } from './doctor.types';

/** `sha256(code + '|' + subject.kind + ':' + subject.key)` in hex. Counts, evidence and severity do not change it. */
export function findingFingerprint(finding: Pick<RawFinding, 'code' | 'subject'>): string {
  return createHash('sha256').update(`${finding.code}|${finding.subject.kind}:${finding.subject.key}`).digest('hex');
}
