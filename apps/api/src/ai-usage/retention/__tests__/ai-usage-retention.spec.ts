import { Logger } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import {
  AI_USAGE_RETENTION_BATCH_SIZE as BATCH,
  AI_USAGE_RETENTION_MAX_BATCHES as MAX_BATCHES,
  AiUsageRetentionService,
} from '../ai-usage-retention.service';
import { AiUsageRetentionTask } from '../ai-usage-retention.task';

/** #994 with a mocked database. The SQL itself runs in `test/ai-usage-retention.pg.integration.spec.ts`. */

const NOW = new Date('2026-12-25T05:20:00.000Z');
const CUTOFF_365 = '2025-12-25';

describe('AiUsageRetentionService (#994)', () => {
  let logs: string[];

  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(`${level} ${args.map(String).join(' ')}`));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(stored: unknown, ...batches: number[]) {
    const prisma = { $executeRaw: jest.fn().mockResolvedValue(0), auditEvent: { create: jest.fn().mockResolvedValue({}) } };
    for (const deleted of batches) prisma.$executeRaw.mockResolvedValueOnce(deleted);
    const settings = { getStoredAiUsageRetentionDays: jest.fn().mockResolvedValue(stored) };
    return { prisma, settings, service: new AiUsageRetentionService(prisma as any, settings as any) };
  }

  it('0 keeps everything: no statement, no audit', async () => {
    const { service, prisma } = setup(0);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'disabled', cutoff: null, deleted: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it.each([undefined, null])('nothing stored (%p) means 365 days', async (stored) => {
    const { service } = setup(stored);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', retentionDays: 365, cutoff: CUTOFF_365, complete: true });
  });

  it.each(['2026-12-25T00:00:00.000Z', '2026-12-25T23:59:59.999Z'])('the cut-off is a UTC day, at %s too', async (now) => {
    const { service } = setup(365);
    await expect(service.purgeExpired({ now: new Date(now) })).resolves.toMatchObject({ cutoff: CUTOFF_365 });
  });

  it.each([3, -1, 3651, 7.5, '0'])('a stored %p is not guessed at: nothing is deleted, and a warning says so', async (stored) => {
    const { service, prisma } = setup(stored);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'settings_unavailable', retentionDays: null });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(logs).toEqual(['warn AI usage retention skipped: the stored aiUsage.retentionDays is not valid']);
  });

  it('deletes nothing when the settings cannot be read', async () => {
    const { service, prisma, settings } = setup(365);
    settings.getStoredAiUsageRetentionDays.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'settings_unavailable' });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('works in batches until a short one, and audits the cut-off and the count once', async () => {
    const { service, prisma } = setup(365, BATCH, BATCH, 2_000);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', deleted: 12_000, batches: 3, complete: true });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    expect(prisma.auditEvent.create.mock.calls).toEqual([
      [{
        data: {
          actorUserId: null,
          action: 'ai_usage.purged',
          targetType: 'ai_usage',
          targetId: 'ai_usage_events',
          meta: { cutoff: CUTOFF_365, deleted: 12_000 },
        },
      }],
    ]);
  });

  it('writes no audit row when nothing was deleted', async () => {
    const { service, prisma } = setup(365);
    await service.purgeExpired({ now: NOW });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('stops at 200 batches and does not call the run complete', async () => {
    const { service, prisma } = setup(365);
    prisma.$executeRaw.mockResolvedValue(BATCH);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ batches: 200, complete: false });
    expect(MAX_BATCHES).toBe(200);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(200);
  });

  it('a failing batch keeps the earlier count, and its message is not logged', async () => {
    const { service, prisma } = setup(365, BATCH);
    prisma.$executeRaw.mockRejectedValueOnce(Object.assign(new Error('PLANTED statement'), { code: 'P2010' }));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'failed', deleted: BATCH, complete: false });
    expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('P2010');
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('a failing audit write only logs', async () => {
    const { service, prisma } = setup(365, 2);
    prisma.auditEvent.create.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', deleted: 2 });
    expect(logs.join('\n')).toContain('ai_usage.purged not written');
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('refuses to overlap a run that is still going, and runs again afterwards', async () => {
    const { service, prisma } = setup(365);
    let release!: (n: number) => void;
    prisma.$executeRaw.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const first = service.purgeExpired({ now: NOW });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'already_running' });
    await new Promise((resolve) => setImmediate(resolve));
    release(0);
    await expect(first).resolves.toMatchObject({ status: 'completed' });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed' });
  });

  it('the daily task runs it once, at 05:20', async () => {
    const purgeExpired = jest.fn().mockResolvedValue({});
    await new AiUsageRetentionTask({ purgeExpired } as any).handleCron();
    expect(purgeExpired).toHaveBeenCalledTimes(1);
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, AiUsageRetentionTask.prototype.handleCron)).toMatchObject({
      cronTime: '20 5 * * *',
      name: 'ai-usage-retention',
    });
  });
});
