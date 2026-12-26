import { Logger } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { USAGE_RETENTION_BATCH_SIZE as BATCH, USAGE_RETENTION_MAX_BATCHES, UsageRetentionService } from '../usage-retention.service';
import { UsageRetentionTask } from '../usage-retention.task';

/** #1055 with a mocked database. The SQL runs in `test/usage-rebuild.pg.integration.spec.ts`. */
describe('UsageRetentionService (#1055)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(args.join(' ')));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(stored: unknown, ...batches: number[]) {
    const prisma = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      dataAgentUsageRebuild: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    for (const deleted of batches) prisma.$executeRaw.mockResolvedValueOnce(deleted);
    const settings = { getStoredUsageRetentionDays: jest.fn().mockResolvedValue(stored) };
    return { prisma, settings, service: new UsageRetentionService(prisma as any, settings as any) };
  }

  it.each([0, undefined, null])('stored %p keeps every record, and old rebuilds still go', async (stored) => {
    const { service, prisma } = setup(stored);
    await expect(service.purgeExpired()).resolves.toEqual({ status: 'disabled', deleted: 0, rebuildsDeleted: 2 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it.each([3, 29, -1, 3651, 30.5, '90'])('a stored %p is not guessed at', async (stored) => {
    const { service, prisma } = setup(stored);
    await expect(service.purgeExpired()).resolves.toMatchObject({ status: 'settings_unavailable', deleted: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('deletes nothing when the settings cannot be read', async () => {
    const { service, settings, prisma } = setup(30);
    settings.getStoredUsageRetentionDays.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired()).resolves.toMatchObject({ status: 'settings_unavailable' });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(logs.join()).not.toContain('PLANTED');
  });

  it('works in batches until a short one and audits the count once', async () => {
    const { service, prisma } = setup(30, BATCH, BATCH, 7);
    await expect(service.purgeExpired()).resolves.toMatchObject({ status: 'completed', deleted: 2 * BATCH + 7 });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditEvent.create.mock.calls[0][0].data).toEqual({
      actorUserId: null,
      action: 'data_agent.usage_purged',
      targetType: 'data_agent_usage',
      targetId: 'data_agent_answer_usage',
      meta: { cutoff: expect.any(String), deleted: 2 * BATCH + 7 },
    });
  });

  it('stops at the batch limit', async () => {
    const { service, prisma } = setup(30);
    prisma.$executeRaw.mockResolvedValue(BATCH);
    await service.purgeExpired();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(USAGE_RETENTION_MAX_BATCHES);
  });

  it('failures only log, by their kind', async () => {
    const { service, prisma } = setup(30, BATCH);
    prisma.$executeRaw.mockRejectedValueOnce(new Error('PLANTED'));
    prisma.dataAgentUsageRebuild.deleteMany.mockRejectedValue(new Error('PLANTED'));
    prisma.auditEvent.create.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired()).resolves.toEqual({ status: 'failed', deleted: BATCH, rebuildsDeleted: 0 });
    expect(logs.join()).not.toContain('PLANTED');
  });

  it('refuses to overlap a run that is still going', async () => {
    const { service, prisma } = setup(30);
    let release!: (n: number) => void;
    prisma.$executeRaw.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const first = service.purgeExpired();
    await expect(service.purgeExpired()).resolves.toMatchObject({ status: 'already_running' });
    await new Promise((resolve) => setImmediate(resolve));
    release(0);
    await expect(first).resolves.toMatchObject({ status: 'completed' });
    await expect(service.purgeExpired()).resolves.toMatchObject({ status: 'completed' });
  });

  it('the daily task runs it once, at 05:30', async () => {
    const purgeExpired = jest.fn().mockResolvedValue({});
    await new UsageRetentionTask({ purgeExpired } as any).handleCron();
    expect(purgeExpired).toHaveBeenCalledTimes(1);
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, UsageRetentionTask.prototype.handleCron)).toMatchObject({ cronTime: '30 5 * * *', name: 'question-usage-retention' });
  });
});
