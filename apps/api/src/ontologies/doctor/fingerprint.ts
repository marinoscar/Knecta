/** The identity of a finding across check-ups (OD.6, #574). Pure. */
import { createHash } from 'crypto';
import type { RawFinding } from './doctor.types';

/**
 * `sha256(code + '|' + subject.kind + ':' + subject.key)` in hex. Counts, evidence and severity do not change it.
 *
 * A subject with a `cause` (#675, the findings about a dataset query) adds `'|' + cause`: another
 * cause under the same dataset is another finding, so it is new to the alert and to `isNew`, and
 * an acknowledgement of the first does not cover it. A subject without one hashes as it always did.
 */
export function findingFingerprint(finding: Pick<RawFinding, 'code' | 'subject'>): string {
  const { kind, key, cause } = finding.subject;
  const identity = `${finding.code}|${kind}:${key}${typeof cause === 'string' && cause !== '' ? `|${cause}` : ''}`;
  return createHash('sha256').update(identity).digest('hex');
}

/**
 * The `cause` of a subject (`DoctorSubject.cause`). `codes` are reason codes, rule codes and the
 * engine's own error code; anything else (a message can never be one) is left out. `names` are
 * names of the warehouse (the tables that are gone): only a digest of them is kept, in lower
 * case and whatever their order. Undefined when nothing is left.
 */
export function findingCause(codes: Iterable<string | number | null | undefined>, names: Iterable<string> = []): string | undefined {
  const kept = [...codes].map((code) => (code === null || code === undefined ? '' : String(code).trim())).filter((code) => /^[A-Za-z0-9_]{1,64}$/.test(code));
  const parts = [...new Set(kept.map((code) => code.toLowerCase()))].sort();
  const named = [...new Set([...names].map((name) => name.trim().toLowerCase()))].filter((name) => name !== '').sort();
  if (named.length > 0) parts.push(`names:${createHash('sha256').update(named.join('\u0000')).digest('hex').slice(0, 32)}`);
  return parts.length > 0 ? parts.join(',') : undefined;
}
