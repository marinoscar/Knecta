/** The overview of the Ontology Doctor (OD.6, #574): the failure of the newest ended run. No database. */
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
