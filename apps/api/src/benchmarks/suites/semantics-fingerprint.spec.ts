import { createHash } from 'crypto';
import { computeSemanticsFingerprint } from './semantics-fingerprint';

describe('computeSemanticsFingerprint', () => {
  const base = {
    suiteKey: 'knecta-fixture',
    suiteVersion: 2,
    modelHash: 'sha256:model',
    examplesHash: 'sha256:examples',
    dataFingerprint: 'sha256:data',
  };

  it('is sha256 of the suite key, version, model and examples hashes and data fingerprint', () => {
    const expected =
      'sha256:' +
      createHash('sha256')
        .update(
          JSON.stringify({
            suite: 'knecta-fixture',
            version: '2',
            model: 'sha256:model',
            examples: 'sha256:examples',
            data: 'sha256:data',
          }),
        )
        .digest('hex');
    expect(computeSemanticsFingerprint(base)).toBe(expected);
  });

  it('hashes the version as a string: the manifest number and the stored string agree', () => {
    expect(computeSemanticsFingerprint({ ...base, suiteVersion: 2 })).toBe(
      computeSemanticsFingerprint({ ...base, suiteVersion: '2' }),
    );
  });

  it('treats a missing data fingerprint as null', () => {
    expect(computeSemanticsFingerprint({ ...base, dataFingerprint: undefined })).toBe(
      computeSemanticsFingerprint({ ...base, dataFingerprint: null }),
    );
  });

  it.each([
    ['suiteKey', 'other-suite'],
    ['suiteVersion', 3],
    ['modelHash', 'sha256:model2'],
    ['examplesHash', 'sha256:examples2'],
    ['dataFingerprint', 'sha256:data2'],
  ])('changes when %s changes', (field, value) => {
    expect(computeSemanticsFingerprint({ ...base, [field]: value })).not.toBe(computeSemanticsFingerprint(base));
  });
});
