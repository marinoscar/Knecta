import { createHash } from 'crypto';
import { doctorSubject } from '../doctor.types';
import { findingFingerprint } from '../fingerprint';

describe('findingFingerprint (OD.6)', () => {
  const column = doctorSubject.column('orders', 'store_id', 'knecta_bench.orders');

  it('is sha256 of code, subject kind and subject key, in hex', () => {
    const expected = createHash('sha256').update('column_removed|column:orders.store_id').digest('hex');

    const fingerprint = findingFingerprint({ code: 'column_removed', subject: column });

    expect(fingerprint).toBe(expected);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores everything of the subject but its kind and key', () => {
    const same = findingFingerprint({ code: 'column_removed', subject: { ...column, source: 'other.orders', dataset: 'other' } });

    expect(same).toBe(findingFingerprint({ code: 'column_removed', subject: column }));
  });

  it('ignores severity, evidence, concepts and affects', () => {
    const base = { code: 'column_removed' as const, subject: column };
    const changed = { ...base, severity: 'info', evidence: { count: 9 }, concepts: ['Order'], affects: {} };

    expect(findingFingerprint(changed)).toBe(findingFingerprint(base));
  });

  it('differs by code, by subject kind and by key', () => {
    const all = [
      findingFingerprint({ code: 'column_removed', subject: column }),
      findingFingerprint({ code: 'column_type_changed', subject: column }),
      findingFingerprint({ code: 'column_removed', subject: doctorSubject.field('orders', 'store_id') }),
      findingFingerprint({ code: 'column_removed', subject: doctorSubject.column('orders', 'ship_date') }),
    ];

    expect(new Set(all).size).toBe(all.length);
  });
});
