/**
 * OD.11 (#579, epic #565): `isNew` of a finding, through the finding read with
 * a stand-in for the database. A finding is new when the previous completed run
 * does not have its fingerprint; a carried one never is.
 */
import { DoctorReadService } from '../doctor-read.service';

const at = new Date('2027-03-10T08:00:00.000Z');

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'finding-1',
    runId: 'run-2',
    fingerprint: 'fp-1',
    code: 'column_removed',
    severity: 'breaking',
    layer: 'warehouse',
    subject: { kind: 'column', key: 'orders.store_id' },
    concepts: [] as string[],
    causedBy: null,
    affects: { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] },
    evidence: {},
    treatment: { action: 'none', params: {}, alternatives: [] },
    firstSeenAt: at,
    carriedFromRunId: null,
    carriedFromCheckedAt: null,
    ...over,
  };
}

/** `previous` holds the fingerprints of the completed run before; null = there is none. */
async function read(previous: string[] | null, over: Record<string, unknown> = {}) {
  const finding = row(over);
  const prisma = {
    ontologyDoctorRun: {
      // The first call reads the run of the route, the second the one before it
      findFirst: jest
        .fn()
        .mockResolvedValueOnce({ id: 'run-2', ontologyId: 'o-1', createdAt: at })
        .mockResolvedValueOnce(previous === null ? null : { id: 'run-1' }),
    },
    ontologyDoctorFinding: {
      findMany: jest.fn(async ({ where }: any) =>
        where.runId === 'run-1'
          ? (previous ?? []).filter((f) => where.fingerprint.in.includes(f)).map((fingerprint) => ({ fingerprint }))
          : where.id.in.includes(finding.id)
            ? [finding]
            : [],
      ),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    dataAgentVerifiedQuery: { findMany: jest.fn().mockResolvedValue([]) },
    ontologyConcept: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const acknowledgements = { latestCompletedRunId: jest.fn().mockResolvedValue('run-2'), inForce: jest.fn().mockResolvedValue(new Map()) };
  const service = new DoctorReadService(prisma as never, {} as never, acknowledgements as never);
  const detail = await service.getFinding('o-1', 'run-2', finding.id, { id: 'u1', roles: [], permissions: [] });
  return { detail, prisma };
}

describe('isNew of a finding (OD.11)', () => {
  it('is true for a fingerprint the previous completed run does not have', async () => {
    expect((await read(['fp-other'])).detail.isNew).toBe(true);
    expect((await read([])).detail.isNew).toBe(true);
  });

  it('is false for a fingerprint the previous completed run has', async () => {
    expect((await read(['fp-1', 'fp-other'])).detail.isNew).toBe(false);
  });

  it('is false for every finding of the first completed run', async () => {
    expect((await read(null)).detail.isNew).toBe(false);
  });

  it('is false for a carried finding, also once the run it came from was pruned', async () => {
    expect((await read([], { carriedFromRunId: 'run-0', carriedFromCheckedAt: at })).detail.isNew).toBe(false);
    expect((await read([], { carriedFromRunId: null, carriedFromCheckedAt: at })).detail.isNew).toBe(false);
  });

  it('compares with the newest completed run created before this one', async () => {
    const { prisma } = await read([]);

    expect(prisma.ontologyDoctorRun.findFirst.mock.calls[1][0]).toMatchObject({
      where: { ontologyId: 'o-1', status: 'completed', id: { not: 'run-2' }, createdAt: { lt: at } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  });
});
