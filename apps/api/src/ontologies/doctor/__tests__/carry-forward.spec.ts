/** OD.10 (#578): which findings of the last full examination a quick check-up keeps. */
import { carryForward, FULL_RESULTS_STALE, type CarryForwardInput, type StoredFinding } from '../carry-forward';
import { emptyAffects, type DoctorFindingCode, type DoctorSubject, doctorSubject } from '../doctor.types';
import { doctorFixture, VERIFIED_QUERY_IDS } from './doctor-fixture';

const finishedAt = new Date('2026-12-01T10:00:00Z');
const firstSeenAt = new Date('2026-11-20T10:00:00Z');
const fullRun = { id: 'run-full', modelHash: 'hash-1', finishedAt };
const query = VERIFIED_QUERY_IDS.customersByRegion;

const stored = (code: DoctorFindingCode, subject: DoctorSubject): StoredFinding => ({
  code,
  severity: 'degraded',
  layer: 'semantic_model',
  subject,
  concepts: ['Customer'],
  affects: emptyAffects(),
  evidence: { reason: 'returns_null' },
  fingerprint: `fp-${code}-${subject.key}`,
  firstSeenAt,
});

const all = [
  stored('relationship_orphan_rows', doctorSubject.relationship('orders_to_customers')),
  stored('metric_dry_run_failed', doctorSubject.metric('Revenue by region')),
  stored('verified_query_dry_run_failed', doctorSubject.verifiedQuery(query)),
  stored('examination_incomplete', { kind: 'ontology', key: 'examination:semantic_model:over_limit' }),
];

const input = (over: Partial<CarryForwardInput> = {}): CarryForwardInput => ({
  fullRun,
  findings: all,
  modelHash: 'hash-1',
  current: {
    model: doctorFixture().model,
    verifiedQueries: [{ id: query, status: 'active', updatedAt: finishedAt }],
  },
  ...over,
});

const keys = (r: ReturnType<typeof carryForward>) => r.carried.map((f) => f.subject.key);

describe('carryForward', () => {
  it('carries the full-tier findings with their fingerprint, first sighting and source run', () => {
    const result = carryForward(input());
    expect(result.staleNote).toBeNull();
    expect(keys(result)).toEqual(all.map((f) => f.subject.key));
    for (const [i, carried] of result.carried.entries()) {
      expect(carried).toEqual({ ...all[i], carriedFromRunId: 'run-full', carriedFromCheckedAt: finishedAt });
    }
  });

  it('does not carry causedBy or anything else of the stored row', () => {
    const row = { ...all[0], causedBy: 'fp-x', id: 'row-1', acknowledged: null } as StoredFinding;
    const [carried] = carryForward(input({ findings: [row] })).carried;
    expect(carried).not.toHaveProperty('causedBy');
    expect(carried).not.toHaveProperty('id');
  });

  it('carries no quick finding', () => {
    const quick = stored('relationship_check_failed', doctorSubject.relationship('orders_to_customers'));
    expect(carryForward(input({ findings: [quick] })).carried).toEqual([]);
  });

  it('carries nothing and no note without a full examination', () => {
    expect(carryForward(input({ fullRun: null }))).toEqual({ carried: [], staleNote: null });
  });

  it.each([['hash-2'], [null]])('carries nothing and says stale when the full run hash is %s', (modelHash) => {
    const result = carryForward(input({ fullRun: { ...fullRun, modelHash } }));
    expect(result).toEqual({ carried: [], staleNote: FULL_RESULTS_STALE });
    expect(FULL_RESULTS_STALE).toBe('full_results_stale');
  });

  it('drops a finding whose element is gone', () => {
    const model = doctorFixture((i) => {
      i.model.semantic_model[0].relationships = [];
      i.model.semantic_model[0].metrics = [];
    }).model;
    const result = carryForward(input({ current: { model, verifiedQueries: input().current.verifiedQueries } }));
    expect(keys(result)).toEqual([query, 'examination:semantic_model:over_limit']);
    expect(result.staleNote).toBeNull();
  });

  it.each([
    ['saved again since', [{ id: query, status: 'active', updatedAt: new Date(finishedAt.getTime() + 1) }]],
    ['disabled', [{ id: query, status: 'disabled', updatedAt: finishedAt }]],
    ['deleted', []],
  ])('drops the finding of a verified query that was %s', (_name, verifiedQueries) => {
    const result = carryForward(input({ current: { model: doctorFixture().model, verifiedQueries } }));
    expect(keys(result)).not.toContain(query);
    expect(result.carried).toHaveLength(3);
  });
});
