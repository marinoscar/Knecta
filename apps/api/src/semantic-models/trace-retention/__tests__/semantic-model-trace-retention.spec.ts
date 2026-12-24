import { Logger } from '@nestjs/common';
import {
  SEMANTIC_MODEL_TRACE_RETENTION_BATCH_SIZE as BATCH,
  SEMANTIC_MODEL_TRACE_RETENTION_MAX_BATCHES as MAX_BATCHES,
  SemanticModelTraceRetentionService,
} from '../semantic-model-trace-retention.service';
import { SemanticModelTraceRetentionTask } from '../semantic-model-trace-retention.task';

/** #741 with a mocked database. The SQL itself runs in `test/semantic-model-trace-retention.pg.integration.spec.ts`. */

const NOW = new Date('2026-12-24T05:10:00.000Z');
const CUTOFF_90 = '2026-09-25T05:10:00.000Z';

describe('SemanticModelTraceRetentionService (#741)', () => {
  let logs: string[];

  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(' ')));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(stored: unknown, ...batches: number[]) {
    const prisma = { $executeRaw: jest.fn().mockResolvedValue(0), auditEvent: { create: jest.fn().mockResolvedValue({}) } };
    for (const deleted of batches) prisma.$executeRaw.mockResolvedValueOnce(deleted);
    const settings = { getStoredSemanticModelTraceRetentionDays: jest.fn().mockResolvedValue(stored) };
    return { prisma, settings, service: new SemanticModelTraceRetentionService(prisma as any, settings as any) };
  }

  it('0 keeps everything: no statement, no audit', async () => {
    const { service, prisma } = setup(0);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'disabled', cutoff: null, tracesDeleted: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it.each([undefined, null])('nothing stored (%p) means 90 days', async (stored) => {
    const { service } = setup(stored);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', retentionDays: 90, cutoff: CUTOFF_90, complete: true });
  });

  it.each([3, -1, 3651, 7.5, '0'])('a stored %p is not guessed at: nothing is deleted', async (stored) => {
    const { service, prisma } = setup(stored);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'settings_unavailable', retentionDays: null });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('deletes nothing when the settings cannot be read', async () => {
    const { service, prisma, settings } = setup(90);
    settings.getStoredSemanticModelTraceRetentionDays.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'settings_unavailable' });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('works in batches until a short one, and audits the counts once', async () => {
    const { service, prisma } = setup(90, BATCH, BATCH, 4);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', tracesDeleted: 2 * BATCH + 4, batches: 3, complete: true });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    expect(prisma.auditEvent.create.mock.calls).toEqual([
      [{
        data: {
          actorUserId: null,
          action: 'semantic_model.traces_purged',
          targetType: 'semantic_model',
          targetId: 'llm_traces',
          meta: { tracesDeleted: 2 * BATCH + 4, cutoff: CUTOFF_90, retentionDays: 90, batches: 3, complete: true },
        },
      }],
    ]);
  });

  it('stops at the batch limit and does not call the run complete', async () => {
    const { service, prisma } = setup(90);
    prisma.$executeRaw.mockResolvedValue(BATCH);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ batches: MAX_BATCHES, complete: false });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(MAX_BATCHES);
  });

  it('a failing batch keeps the earlier counts, and its message is not logged', async () => {
    const { service, prisma } = setup(90, BATCH);
    prisma.$executeRaw.mockRejectedValueOnce(Object.assign(new Error('PLANTED statement'), { code: 'P2010' }));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'failed', tracesDeleted: BATCH, complete: false });
    expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('P2010');
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('a failing audit write only logs', async () => {
    const { service, prisma } = setup(90, 2);
    prisma.auditEvent.create.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', tracesDeleted: 2 });
    expect(logs.join('\n')).toContain('semantic_model.traces_purged not written');
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('refuses to overlap a run that is still going, and runs again afterwards', async () => {
    const { service, prisma } = setup(90);
    let release!: (n: number) => void;
    prisma.$executeRaw.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const first = service.purgeExpired({ now: NOW });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'already_running' });
    await new Promise((resolve) => setImmediate(resolve));
    release(0);
    await expect(first).resolves.toMatchObject({ status: 'completed' });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed' });
  });

  it('the daily task runs it once', async () => {
    const purgeExpired = jest.fn().mockResolvedValue({});
    await new SemanticModelTraceRetentionTask({ purgeExpired } as any).handleCron();
    expect(purgeExpired).toHaveBeenCalledTimes(1);
  });
});
