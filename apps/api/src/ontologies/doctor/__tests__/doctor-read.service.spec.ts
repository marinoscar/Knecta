/** Reads of the Ontology Doctor without a database: the failure of the newest ended run (OD.6, #574) and which groups a findings page asks for (OD.20, #588). */
import { DoctorReadService } from '../doctor-read.service';

const finishedAt = new Date('2026-12-22T06:00:04.000Z');

function overviewWith(ended: object | null) {
  const findFirst = jest.fn(async ({ where }: any) => (where.status?.notIn ? ended : null));
  const prisma = { ontology: { findUnique: jest.fn(async () => ({ id: 'o1' })) }, ontologyDoctorRun: { findFirst } };
  const settings = { getSettings: jest.fn(async () => ({ ontologyDoctor: { enabled: true } })) };
  return new DoctorReadService(prisma as any, settings as any, {} as any).getOverview('o1');
}

describe('DoctorReadService.getOverview', () => {
  it.each(['quick', 'full'])('gives the tier of a failed %s run', async (tier) => {
    const overview = await overviewWith({ id: 'r1', tier, status: 'failed', errorCode: 'timeout', finishedAt });
    expect(overview.previousFailure).toEqual({ runId: 'r1', tier, errorCode: 'timeout', finishedAt: finishedAt.toISOString() });
  });

  it('gives no failure when the newest ended run was cancelled, or none has ended', async () => {
    expect((await overviewWith({ id: 'r1', tier: 'full', status: 'cancelled', errorCode: null, finishedAt })).previousFailure).toBeNull();
    expect((await overviewWith(null)).previousFailure).toBeNull();
  });
});

describe('DoctorReadService.listFindings groups', () => {
  /** The values of the groups query when the page has findings of these concepts. */
  async function groupsAskedFor(conceptsOfRows: string[][]) {
    const rows = conceptsOfRows.map((concepts, i) => ({ id: `f${i}`, concepts }));
    const queries: { sql: string; values: unknown[] }[] = [];
    const $queryRaw = jest.fn(async (query: { sql: string; values: unknown[] }) => {
      queries.push(query);
      if (query.sql.includes('LIMIT')) return rows;
      return query.sql.includes('AS total') ? [{ total: 3000 }] : [];
    });
    const run = { id: 'r1', ontologyId: 'o1', createdAt: finishedAt, verdict: 'needs_treatment', counts: {}, layers: [] };
    const prisma = {
      $queryRaw,
      ontologyDoctorRun: { findFirst: jest.fn(async ({ select }: any) => (select?.verdict ? run : null)) },
      ontologyDoctorFinding: { findMany: jest.fn(async () => []), groupBy: jest.fn(async () => []) },
    };
    const acknowledgements = { latestCompletedRunId: async () => 'r2', inForce: async () => new Map() };
    const service = new DoctorReadService(prisma as any, {} as any, acknowledgements as any);
    await service.listFindings('o1', 'r1', { page: 1, pageSize: 50 } as any, { id: 'u1', roles: [], permissions: [] });
    return queries.find((q) => q.sql.includes('unnest'))!.values;
  }

  it('asks for the concepts of the page, each once, and for the whole ontology only when a finding needs it', async () => {
    const named = await groupsAskedFor([['Customer', 'Order'], ['Order']]);
    expect(named).toContainEqual(['Customer', 'Order']);
    expect(named).toContain(false);
    const whole = await groupsAskedFor([['Customer'], []]);
    expect(whole).toContainEqual(['Customer']);
    expect(whole).toContain(true);
  });

  it('asks for no concept on a page past the end', async () => {
    const none = await groupsAskedFor([]);
    expect(none).toContainEqual([]);
    expect(none).toContain(false);
  });
});
