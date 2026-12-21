import { BUILT_IN_PACKS } from '../packs';
import { buildFixtureData } from '../packs/knecta-fixture/data';
import { canonicalJson, computePackFingerprint } from './pack-fingerprint';
import { loadPack } from './suite-registry';

describe('canonicalJson', () => {
  it('ignores key order and undefined values, keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: undefined } })).toBe('{"a":{"d":[2,1]},"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
});

describe('computePackFingerprint', () => {
  const [pack] = BUILT_IN_PACKS;
  const suite = loadPack(pack);

  it('is stable for the same content', () => {
    expect(computePackFingerprint(pack, suite)).toEqual(computePackFingerprint(pack, suite));
  });

  it('changes when a question, its reference SQL, a verified query, a value phrase, the DDL or the schema dump changes', () => {
    const base = computePackFingerprint(pack, suite).fingerprint;
    const q = suite.questions.find((x) => x.referenceSql)!;
    const variants = [
      { ...suite, questions: suite.questions.map((x) => (x === q ? { ...x, question: `${x.question}?` } : x)) },
      { ...suite, questions: suite.questions.map((x) => (x === q ? { ...x, referenceSql: `${x.referenceSql} LIMIT 1` } : x)) },
      { ...suite, questions: suite.questions.slice(1) },
      { ...suite, verifiedQueries: suite.verifiedQueries.slice(1) },
      { ...suite, valuePhrases: suite.valuePhrases.slice(1) },
      { ...suite, schemaSql: `${suite.schemaSql}\n-- changed` },
      { ...suite, schemaDump: `${suite.schemaDump}\n  extra INTEGER` },
    ];
    for (const v of variants) expect(computePackFingerprint(pack, v).fingerprint).not.toBe(base);
  });

  it('changes when the seeded data or the gold model changes', () => {
    const base = computePackFingerprint(pack, suite).fingerprint;
    const otherData = { ...pack, buildData: () => buildFixtureData(1) };
    expect(computePackFingerprint(otherData, suite).fingerprint).not.toBe(base);
    const otherModel = {
      ...pack,
      buildSemanticModel: () => {
        const m = pack.buildSemanticModel();
        m.semantic_model[0].metrics = (m.semantic_model[0].metrics ?? []).slice(1);
        return m;
      },
    };
    expect(computePackFingerprint(otherModel, suite).fingerprint).not.toBe(base);
  });
});

/**
 * Suite version rule (docs/specs/BENCHMARKS.md §4.1): a change to questions,
 * reference SQL, data, the gold model, verified examples or value phrases
 * raises the pack's `version` with a changelog line, and the new fingerprint
 * is stored beside it. This test fails when the content changed but the
 * stored fingerprint (and so the version) did not.
 */
describe.each(BUILT_IN_PACKS.map((p) => [p.key, p] as const))('suite pack %s', (_key, pack) => {
  it('has a changelog line for its current version, newest first', () => {
    expect(Number.isInteger(pack.version) && pack.version >= 1).toBe(true);
    expect(pack.changelog[0]?.version).toBe(pack.version);
    const versions = pack.changelog.map((c) => c.version);
    expect([...versions].sort((a, b) => b - a)).toEqual(versions);
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('content matches the fingerprint stored for its version', () => {
    const { fingerprint, parts } = computePackFingerprint(pack, loadPack(pack));
    if (fingerprint !== pack.fingerprint) {
      throw new Error(
        `The content of suite pack "${pack.key}" changed but its version (${pack.version}) and stored fingerprint did not.\n` +
          `Raise \`version\` in pack.ts, add a changelog line, and store fingerprint: '${fingerprint}'.\n` +
          `Part hashes: ${JSON.stringify(parts, null, 2)}`,
      );
    }
    expect(fingerprint).toBe(pack.fingerprint);
  });
});
