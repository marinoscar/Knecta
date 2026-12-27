import { Logger } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { ChangeHistoryRetentionService, HISTORY_RETENTION_LIMITS } from '../change-history-retention.service';
import { ChangeHistoryRetentionTask } from '../change-history-retention.task';

/** #1171 with a mocked database. What is deleted is checked on PostgreSQL (`test/change-history-retention.pg.integration.spec.ts`). */

const NOW = new Date('2026-12-26T05:40:00.000Z');
const CUTOFF = '2025-12-26';
const A = '55555555-5555-4555-8555-555555555555';
const B = '66666666-6666-4666-8666-666666666666';

describe('ChangeHistoryRetentionService (#1171)', () => {
  let logs: string[];

  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(`${level} ${args.map(String).join(' ')}`));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  /** Models with two old versions and a new one each; the second old one has a full copy. */
  function setup(stored: unknown, subjects: { semanticModelId: string | null; ontologyId: string | null }[] = []) {
    const row = (version: number, createdAt: string, copy: boolean) => ({
      id: `v${version}`, version, createdAt: new Date(createdAt), pinnedAt: null, builtOntology: false, beforeImport: false, beforeRestore: false, detailOmitted: false, itemCount: 1,
      snapshot: copy ? { versionId: `v${version}` } : null,
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ status: 'ready' }]),
      changeVersion: {
        findMany: jest.fn().mockResolvedValue([row(1, '2025-01-01', true), row(2, '2025-01-02', true), row(3, '2026-12-01', true)]),
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      changeBlob: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue(subjects),
      $transaction: jest.fn(async (work: any) => work(tx)),
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const settings = { getStoredHistoryRetentionDays: jest.fn().mockResolvedValue(stored) };
    return { prisma, tx, settings, service: new ChangeHistoryRetentionService(prisma as any, settings as any) };
  }
  const model = (id = A) => ({ semanticModelId: id, ontologyId: null });

  it('0 keeps everything: no statement, no audit', async () => {
    const { service, prisma } = setup(0, [model()]);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'disabled', cutoff: null, versions: 0 });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it.each([undefined, null])('nothing stored (%p) means 365 days', async (stored) => {
    const { service } = setup(stored);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', retentionDays: 365, cutoff: CUTOFF, complete: true });
  });

  it.each(['2026-12-26T00:00:00.000Z', '2026-12-26T23:59:59.999Z'])('the cut-off is a UTC day, at %s too', async (now) => {
    const { service } = setup(365);
    await expect(service.purgeExpired({ now: new Date(now) })).resolves.toMatchObject({ cutoff: CUTOFF });
  });

  it.each([7, 29, -1, 3651, 40.5, '0'])('a stored %p is not guessed at: nothing is deleted, and a warning says so', async (stored) => {
    const { service, prisma } = setup(stored, [model()]);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'settings_unavailable', retentionDays: null });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(logs).toEqual(['warn Change history retention skipped: the stored changeHistory.retentionDays is not valid']);
  });

  it('deletes nothing when the settings cannot be read', async () => {
    const { service, prisma, settings } = setup(365, [model()]);
    settings.getStoredHistoryRetentionDays.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'settings_unavailable' });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('audits one run once, with counts, the period and the cut-off only', async () => {
    const { service, prisma } = setup(365, [model(), { semanticModelId: null, ontologyId: B }]);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', versions: 4, semanticModels: 1, ontologies: 1, complete: true });
    expect(prisma.auditEvent.create.mock.calls).toEqual([
      [{
        data: {
          actorUserId: null,
          action: 'change_history.retention_purged',
          targetType: 'change_history',
          targetId: 'change_versions',
          meta: { retentionDays: 365, cutoff: CUTOFF, versions: 4, semanticModels: 1, ontologies: 1 },
        },
      }],
    ]);
  });

  it('writes no audit row when nothing was deleted', async () => {
    const { service, prisma } = setup(365);
    await service.purgeExpired({ now: NOW });
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('takes at most 200 subjects, and does not call the run complete then', async () => {
    const { service, prisma } = setup(365, Array.from({ length: 201 }, () => model()));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ semanticModels: 200, complete: false });
    expect(prisma.$transaction).toHaveBeenCalledTimes(200);
    expect(HISTORY_RETENTION_LIMITS).toMatchObject({ subjects: 200, versions: 50_000 });
  });

  it('one that fails does not stop the others, and its message is not logged', async () => {
    const { service, prisma } = setup(365, [model(), model(B)]);
    prisma.$transaction.mockRejectedValueOnce(Object.assign(new Error('PLANTED statement'), { code: 'P2010' }));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', failed: 1, semanticModels: 1, versions: 2, complete: false });
    expect(logs.join('\n')).toContain(`semantic model ${A} (Error P2010)`);
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it.each([
    ['gone', []],
    ['being deleted', [{ status: 'deleting' }]],
  ])('leaves a subject that is %s, and says nothing', async (_, rows) => {
    const { service, tx } = setup(365, [model(), { semanticModelId: null, ontologyId: B }]);
    tx.$queryRaw.mockResolvedValue(rows);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ versions: 0, failed: 0, unreadable: 0, complete: true });
    expect(tx.changeVersion.findMany).not.toHaveBeenCalled();
    expect(logs.filter((line) => !line.startsWith('log '))).toEqual([]);
  });

  it('fails without a word of the error when the subjects cannot be listed', async () => {
    const { service, prisma } = setup(365);
    prisma.$queryRaw.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'failed', complete: false });
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('a failing audit write only logs', async () => {
    const { service, prisma } = setup(365, [model()]);
    prisma.auditEvent.create.mockRejectedValue(new Error('PLANTED'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', versions: 2 });
    expect(logs.join('\n')).toContain('change_history.retention_purged not written');
    expect(logs.join('\n')).not.toContain('PLANTED');
  });

  it('refuses to overlap a run that is still going, and runs again afterwards', async () => {
    const { service, prisma } = setup(365);
    let release!: (rows: unknown[]) => void;
    prisma.$queryRaw.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    const first = service.purgeExpired({ now: NOW });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'already_running' });
    await new Promise((resolve) => setImmediate(resolve));
    release([]);
    await expect(first).resolves.toMatchObject({ status: 'completed' });
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed' });
  });

  it('the daily task runs it once, at 05:40 UTC', async () => {
    const purgeExpired = jest.fn().mockResolvedValue({});
    await new ChangeHistoryRetentionTask({ purgeExpired } as any).handleCron();
    expect(purgeExpired).toHaveBeenCalledTimes(1);
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, ChangeHistoryRetentionTask.prototype.handleCron)).toMatchObject({
      cronTime: '40 5 * * *',
      timeZone: 'UTC',
      name: 'change-history-retention',
    });
  });
});
