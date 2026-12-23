/** OD.10 (#578): which findings of the last full examination a quick check-up keeps. */
import { carryForward, FULL_RESULTS_STALE, inconclusiveChecksReplaced, relationshipsJudgedByFullRun, type CarryForwardInput, type StoredFinding } from '../carry-forward';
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

  it.each([['hash-2'], [null]])('carries nothing and counts the known failures when the full run hash is %s', (modelHash) => {
    const result = carryForward(input({ fullRun: { ...fullRun, modelHash } }));
    expect(result).toEqual({ carried: [], staleNote: `${FULL_RESULTS_STALE}:${all.length}` });
    expect(FULL_RESULTS_STALE).toBe('full_results_stale');
  });

  describe('known failures after the model changed (#614)', () => {
    const note = (findings: StoredFinding[], over: Partial<CarryForwardInput> = {}) =>
      carryForward(input({ findings, modelHash: 'hash-2', ...over })).staleNote;
    const [orphans, dryRun, verified] = all;

    it('counts the open breaking and degraded findings of the full tier', () => {
      expect(note([orphans, { ...dryRun, severity: 'breaking' }])).toBe('full_results_stale:2');
    });

    it.each<[string, StoredFinding, Partial<CarryForwardInput>]>([
      ['inconclusive', { ...orphans, severity: 'inconclusive' }, {}],
      ['info', { ...orphans, severity: 'info' }, {}],
      ['folded under a cause', { ...orphans, causedBy: 'fp-cause' }, {}],
      ['of the quick tier', stored('relationship_check_failed', doctorSubject.relationship('orders_to_customers')), {}],
      ['acknowledged', orphans, { isAcknowledged: (fingerprint) => fingerprint === orphans.fingerprint }],
    ])('does not count a finding that is %s', (_name, finding, over) => {
      expect(note([finding], over)).toBe('full_results_stale');
    });

    it('counts a finding whose element was removed', () => {
      const current = { model: doctorFixture((i) => void (i.model.semantic_model[0].relationships = [])).model, verifiedQueries: [] };
      expect(note([orphans], { current })).toBe('full_results_stale:1');
    });

    it.each([
      ['saved again since', [{ id: query, status: 'active', updatedAt: new Date(finishedAt.getTime() + 1) }]],
      ['inactive', [{ id: query, status: 'disabled', updatedAt: finishedAt }]],
    ])('does not count a verified query that is %s', (_name, verifiedQueries) => {
      expect(note([verified], { current: { model: doctorFixture().model, verifiedQueries } })).toBe('full_results_stale');
    });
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

describe('relationshipsJudgedByFullRun', () => {
  const startedAt = new Date('2026-12-01T09:50:00Z');
  const before = new Date(startedAt.getTime() - 1);
  const after = new Date(startedAt.getTime() + 1);
  const row = (key: string, updatedAt: Date = before, kind = 'relationship') => ({ kind, key, updatedAt });
  const about = (code: DoctorFindingCode, key: string) => stored(code, doctorSubject.relationship(key));

  const judged = (elements: ReturnType<typeof row>[], findings: StoredFinding[] = [], over: object = {}) => [
    ...relationshipsJudgedByFullRun({ fullRun: { ...fullRun, startedAt }, findings, modelHash: 'hash-1', elements, ...over }),
  ];

  it('judges nothing without a full run or when the model changed since', () => {
    expect(judged([row('a')], [], { fullRun: null })).toEqual([]);
    expect(judged([row('a')], [], { modelHash: 'hash-2' })).toEqual([]);
  });

  it('replaces the stored check of a relationship the run passed or found orphan rows in', () => {
    expect(judged([row('a'), row('b', startedAt)], [about('relationship_orphan_rows', 'b')])).toEqual(['a', 'b']);
  });

  it('keeps a stored check the run repeated, because it could not decide', () => {
    expect(judged([row('a'), row('b')], [about('relationship_check_failed', 'a')])).toEqual(['b']);
  });

  it('lets a check stored after the run started count again, unless the run found it failing too', () => {
    const elements = [row('a', after), row('b', after), row('c', after)];
    expect(judged(elements, [about('relationship_proof_failed', 'b'), about('relationship_orphan_rows', 'c')])).toEqual(['b']);
  });

  it('judges relationships only', () => {
    expect(judged([row('a', before, 'metric'), row('b', before, 'field')])).toEqual([]);
  });

  it('counts from the end of the run when its start is not known', () => {
    expect(judged([row('a', after), row('b', new Date(finishedAt.getTime() + 1))], [], { fullRun })).toEqual(['a']);
  });
});

describe('inconclusiveChecksReplaced (#627)', () => {
  const startedAt = new Date('2026-12-01T09:50:00Z');
  const before = new Date(startedAt.getTime() - 1);
  const after = new Date(startedAt.getTime() + 1);

  describe.each([
    ['relationship', 'relationship_check_inconclusive', 'relationship_proof_inconclusive', 'relationship_proof_failed'],
    ['metric', 'metric_check_inconclusive', 'metric_dry_run_inconclusive', 'metric_dry_run_failed'],
  ] as const)('of a %s', (kind, code, undecided, failed) => {
    const about = (c: DoctorFindingCode, key: string) => stored(c, doctorSubject[kind](key));
    const row = (key: string, updatedAt = before) => ({ kind: kind as string, key, updatedAt });
    const replaced = (elements: ReturnType<typeof row>[], findings: StoredFinding[] = [], over: object = {}) => [
      ...inconclusiveChecksReplaced({ fullRun: { ...fullRun, startedAt }, findings, modelHash: 'hash-1', elements, ...over })[code],
    ];

    it('replaces nothing without a full run or when the model changed since', () => {
      expect(replaced([row('a')], [], { fullRun: null })).toEqual([]);
      expect(replaced([row('a')], [], { modelHash: 'hash-2' })).toEqual([]);
    });

    it('replaces the check of every element that was tested, also without a result, and keeps the one that was not reached', () => {
      expect(replaced([row('passed'), row('undecided'), row('left')], [about(undecided, 'undecided'), about(code, 'left')])).toEqual(['passed', 'undecided']);
    });

    it('lets a check stored after the run started count again only where the run found nothing', () => {
      const elements = [row('passed', after), row('undecided', after), row('failed', after)];
      expect(replaced(elements, [about(undecided, 'undecided'), about(failed, 'failed')])).toEqual(['undecided', 'failed']);
    });

    it('leaves the other kind alone', () => {
      const other = kind === 'metric' ? 'relationship' : 'metric';
      expect(replaced([{ ...row('a'), kind: other }])).toEqual([]);
    });
  });
});
