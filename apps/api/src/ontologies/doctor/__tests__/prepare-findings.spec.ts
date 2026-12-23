import { RawFinding, doctorSubject, emptyAffects } from '../doctor.types';
import { findingFingerprint } from '../fingerprint';
import { NO_TREATMENT, prepareFindings } from '../prepare-findings';

const NOW = new Date('2026-12-21T10:00:00Z');
const BEFORE = new Date('2026-11-01T08:00:00Z');

const raw = (over: Partial<RawFinding> = {}): RawFinding => ({
  code: 'metric_unresolved',
  severity: 'inconclusive',
  layer: 'semantic_model',
  subject: doctorSubject.metric('revenue'),
  concepts: [],
  affects: emptyAffects(),
  evidence: {},
  ...over,
});

const prepare = (findings: RawFinding[], firstSeen = new Map<string, Date>()) => prepareFindings({ findings, firstSeen, now: NOW, treatment: null });

describe('prepareFindings (OD.6)', () => {
  it.each<[string, string, string | undefined]>([
    ['a code', 'parse_error', 'parse_error'],
    ['a code with digits', 'error_42', 'error_42'],
    ['the code of a parser message', "parse_error: unexpected 'Lucía Hernández' near SUM(x)", 'parse_error'],
    ['a code followed by spaces', 'join_empty : no rows', 'join_empty'],
    ['a sentence', 'The formula could not be read', undefined],
    ['SQL', 'SELECT 1', undefined],
    ['an empty text', '', undefined],
  ])('keeps only a reason code (%s)', (_name, reason, expected) => {
    const [out] = prepare([raw({ evidence: { reason, count: 2 } })]);

    expect(out.evidence).toEqual(expected === undefined ? { count: 2 } : { count: 2, reason: expected });
  });

  it('leaves evidence without a reason as it is', () => {
    const [out] = prepare([raw({ evidence: { count: 1, missing: ['orders.x'] } })]);

    expect(out.evidence).toEqual({ count: 1, missing: ['orders.x'] });
  });

  it('does not change the finding it was given', () => {
    const input = raw({ evidence: { reason: 'parse_error: at x' } });

    prepare([input]);

    expect(input.evidence).toEqual({ reason: 'parse_error: at x' });
  });

  it('adds the fingerprint and a treatment of its own to every finding', () => {
    const [one, two] = prepare([raw(), raw({ subject: doctorSubject.metric('other') })]);

    expect(one.fingerprint).toBe(findingFingerprint(one));
    expect(one.treatment).toEqual(NO_TREATMENT);
    expect(one.treatment).not.toBe(two.treatment);
    expect(one.treatment.params).not.toBe(NO_TREATMENT.params);
    expect(one.treatment.alternatives).not.toBe(NO_TREATMENT.alternatives);
  });

  it('folds by the affects of a breaking root and keeps the affects', () => {
    const affects = { ...emptyAffects(), relationships: [{ kind: 'relationship' as const, key: 'r', name: 'r' }] };
    const root = raw({
      code: 'column_removed',
      severity: 'breaking',
      layer: 'warehouse',
      subject: doctorSubject.column('orders', 'store_id'),
      affects,
    });
    const child = raw({ code: 'relationship_check_failed', severity: 'degraded', subject: doctorSubject.relationship('r') });

    const [outRoot, outChild] = prepare([root, child]);

    expect(outRoot.causedBy).toBeNull();
    expect(outRoot.affects).toEqual(affects);
    expect(outChild.causedBy).toBe(outRoot.fingerprint);
  });

  it('keeps the first seen date of a finding of the previous run and dates a new one now', () => {
    const known = raw();
    const fresh = raw({ subject: doctorSubject.metric('margin') });

    const [a, b] = prepare([known, fresh], new Map([[findingFingerprint(known), BEFORE]]));

    expect(a.firstSeenAt).toEqual(BEFORE);
    expect(b.firstSeenAt).toEqual(NOW);
  });

  it('keeps the date when only the severity and the evidence changed', () => {
    const before = raw({ severity: 'inconclusive', evidence: { count: 1 } });
    const after = raw({ severity: 'breaking', evidence: { count: 5 } });

    const [out] = prepare([after], new Map([[findingFingerprint(before), BEFORE]]));

    expect(out.firstSeenAt).toEqual(BEFORE);
  });

  it('returns nothing for no findings', () => {
    expect(prepare([])).toEqual([]);
  });

  it('keeps the first sighting and the source run of a carried finding, over the previous run', () => {
    const carried = {
      ...raw(),
      firstSeenAt: BEFORE,
      carriedFromRunId: 'run-full',
      carriedFromCheckedAt: new Date('2026-12-01T10:00:00Z'),
    };

    const [out] = prepare([carried], new Map([[findingFingerprint(carried), new Date('2026-12-20T00:00:00Z')]]));

    expect(out).toMatchObject({ firstSeenAt: BEFORE, carriedFromRunId: 'run-full', carriedFromCheckedAt: carried.carriedFromCheckedAt });
    expect(out.fingerprint).toBe(findingFingerprint(carried));
  });

  it('folds a carried finding under a cause this run found', () => {
    const cause = raw({
      code: 'column_removed',
      severity: 'breaking',
      layer: 'warehouse',
      subject: doctorSubject.column('orders', 'amount'),
      affects: { ...emptyAffects(), metrics: [{ kind: 'metric', key: 'revenue', name: 'revenue' }] },
    });
    const carried = { ...raw({ code: 'metric_dry_run_failed', severity: 'breaking' }), firstSeenAt: BEFORE, carriedFromRunId: 'run-full' };

    const [root, child] = prepare([cause, carried]);

    expect(child).toMatchObject({ causedBy: root.fingerprint, carriedFromRunId: 'run-full' });
  });
});
