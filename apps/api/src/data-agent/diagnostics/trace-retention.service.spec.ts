import { Logger } from '@nestjs/common';
import {
  TRACE_RETENTION_BATCH_SIZE,
  TRACE_RETENTION_MAX_BATCHES,
  TraceRetentionService,
} from './trace-retention.service';
import { TraceRetentionTask } from './trace-retention.task';

/**
 * DIAG.5 (#519): the retention service with a mocked database. The SQL itself
 * runs in `test/trace-retention.pg.integration.spec.ts`.
 */

const NOW = new Date('2026-12-22T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const CUTOFF_90 = new Date(NOW.getTime() - 90 * DAY).toISOString();

/** Planted in every id: no log line or audit row may hold it. */
const ID = 'PLANTEDID';

const rows = (n: number, messageId = (i: number) => `${ID}-message-${i % 3}`) =>
  Array.from({ length: n }, (_, i) => ({ id: `${ID}-trace-${i}`, messageId: messageId(i) }));

function setup(options: { retentionDays?: unknown; clock?: () => Date } = {}) {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockReturnValue({}),
    $transaction: jest.fn().mockResolvedValue([0, 0, 0]),
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
  };
  const settings = {
    getStoredRetentionDays: jest.fn().mockResolvedValue(options.retentionDays),
  };
  const service = new TraceRetentionService(prisma as any, settings as any, options.clock);
  /** One batch of `n` selected rows, deleting `deleted` and marking `messages`. */
  const batch = (n: number, deleted = n, messages = 3) => {
    prisma.$queryRaw.mockResolvedValueOnce(rows(n));
    // lock, delete, metadata update
    prisma.$transaction.mockResolvedValueOnce([messages, deleted, messages]);
  };
  return { prisma, settings, service, batch };
}

/** The values bound into the nth tagged-template call. */
const bound = (mock: jest.Mock, n = 0): unknown[] => mock.mock.calls[n].slice(1);

describe('TraceRetentionService (DIAG.5, #519)', () => {
  let logs: string[];

  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(' '));
      });
    }
  });

  afterEach(() => jest.restoreAllMocks());

  it('retentionDays 0 keeps everything: no query, no audit', async () => {
    const { service, prisma } = setup({ retentionDays: 0 });
    const result = await service.purgeExpired({ now: NOW });
    expect(result).toMatchObject({ status: 'disabled', retentionDays: 0, cutoff: null, tracesDeleted: 0 });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('a settings read failure deletes nothing', async () => {
    const { service, prisma, settings } = setup();
    settings.getStoredRetentionDays.mockRejectedValue(new Error(`connection lost ${ID}`));
    const result = await service.purgeExpired({ now: NOW });
    expect(result).toMatchObject({ status: 'settings_unavailable', retentionDays: null, cutoff: null });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    expect(logs.join('\n')).not.toContain(ID);
  });

  it.each([3, 6, -1, 3651, 7.5, '0'])('a stored value of %p is not guessed at: nothing is deleted', async (days) => {
    const { service, prisma } = setup({ retentionDays: days });
    const result = await service.purgeExpired({ now: NOW });
    expect(result.status).toBe('settings_unavailable');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it.each([undefined, null])('nothing stored (%p) means 90 days', async (days) => {
    const { service } = setup({ retentionDays: days });
    const result = await service.purgeExpired({ now: NOW });
    expect(result).toMatchObject({ status: 'completed', retentionDays: 90, cutoff: CUTOFF_90, batches: 0, complete: true });
  });

  it('the cut-off comes from `now`, else from the injected clock', async () => {
    const clock = jest.fn(() => new Date('2030-01-31T00:00:00.000Z'));
    const { service, prisma, batch } = setup({ retentionDays: 7, clock });

    batch(2);
    const withNow = await service.purgeExpired({ now: NOW });
    expect(withNow.cutoff).toBe('2026-12-15T05:00:00.000Z');
    expect(clock).not.toHaveBeenCalled();
    expect(bound(prisma.$queryRaw)).toEqual([new Date('2026-12-15T05:00:00.000Z'), TRACE_RETENTION_BATCH_SIZE]);

    const withClock = await service.purgeExpired();
    expect(withClock.cutoff).toBe('2030-01-24T00:00:00.000Z');
  });

  it('loops until a short batch and sums the counts; ids are passed once per message', async () => {
    const { service, prisma, batch } = setup({ retentionDays: 90 });
    batch(TRACE_RETENTION_BATCH_SIZE, TRACE_RETENTION_BATCH_SIZE, 3);
    batch(TRACE_RETENTION_BATCH_SIZE, TRACE_RETENTION_BATCH_SIZE, 2);
    batch(10, 10, 1);

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({
      status: 'completed',
      batches: 3,
      tracesDeleted: 2 * TRACE_RETENTION_BATCH_SIZE + 10,
      messagesAffected: 6,
      complete: true,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    // The update binds the run time, the period and each message id once
    const update = bound(prisma.$executeRaw, 2);
    expect(update).toEqual([
      NOW.toISOString(),
      90,
      [`${ID}-message-0`, `${ID}-message-1`, `${ID}-message-2`],
      new Date(CUTOFF_90),
    ]);
  });

  it('excludes kept messages in the select, the delete and the update, after locking the messages (#545)', async () => {
    const { service, prisma, batch } = setup({ retentionDays: 90 });
    batch(3);
    await service.purgeExpired({ now: NOW });
    const sql = (mock: jest.Mock, n = 0) => mock.mock.calls[n][0].join('?').replace(/\s+/g, ' ');
    const kept = /NOT EXISTS \( SELECT 1 FROM data_agent_answer_reviews r WHERE r\.message_id = (t\.message_id|m\.id) AND r\.keep_traces \)/;
    expect(sql(prisma.$queryRaw)).toMatch(kept);
    expect(sql(prisma.$executeRaw, 0)).toMatch(/FROM data_chat_messages WHERE .* ORDER BY id FOR NO KEY UPDATE/);
    expect(sql(prisma.$executeRaw, 1)).toMatch(/^ ?DELETE FROM llm_traces/);
    expect(sql(prisma.$executeRaw, 1)).toMatch(kept);
    expect(sql(prisma.$executeRaw, 2)).toMatch(/^ ?UPDATE data_chat_messages/);
    expect(sql(prisma.$executeRaw, 2)).toMatch(kept);
    // Messages are purged whole: the delete binds message ids, not the selected trace ids
    expect(bound(prisma.$executeRaw, 1)[0]).toEqual([`${ID}-message-0`, `${ID}-message-1`, `${ID}-message-2`]);
  });

  it('stops after a full last batch with an empty select, without counting an empty batch', async () => {
    const { service, prisma, batch } = setup({ retentionDays: 90 });
    batch(TRACE_RETENTION_BATCH_SIZE);
    const result = await service.purgeExpired({ now: NOW });
    expect(result).toMatchObject({ batches: 1, complete: true });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('stops at the batch limit and does not call the run complete', async () => {
    const { service, prisma } = setup({ retentionDays: 90 });
    const full = rows(TRACE_RETENTION_BATCH_SIZE);
    prisma.$queryRaw.mockResolvedValue(full);
    prisma.$transaction.mockResolvedValue([1, TRACE_RETENTION_BATCH_SIZE, 1]);

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({
      status: 'completed',
      batches: TRACE_RETENTION_MAX_BATCHES,
      tracesDeleted: TRACE_RETENTION_MAX_BATCHES * TRACE_RETENTION_BATCH_SIZE,
      complete: false,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(TRACE_RETENTION_MAX_BATCHES);
    expect(prisma.auditEvent.create.mock.calls[0][0].data.meta.complete).toBe(false);
  });

  it('a full batch that deletes nothing ends the run instead of looping', async () => {
    const { service, prisma } = setup({ retentionDays: 90 });
    prisma.$queryRaw.mockResolvedValue(rows(TRACE_RETENTION_BATCH_SIZE));
    prisma.$transaction.mockResolvedValue([3, 0, 0]);
    const result = await service.purgeExpired({ now: NOW });
    expect(result).toMatchObject({ batches: 1, tracesDeleted: 0, complete: false });
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('a failing batch keeps the earlier counts, audits them and never throws', async () => {
    const { service, prisma, batch } = setup({ retentionDays: 90 });
    batch(TRACE_RETENTION_BATCH_SIZE, TRACE_RETENTION_BATCH_SIZE, 3);
    prisma.$queryRaw.mockResolvedValueOnce(rows(5));
    prisma.$transaction.mockRejectedValueOnce(
      Object.assign(new Error(`deadlock on DELETE ${ID}`), { code: 'P2034' }),
    );

    const result = await service.purgeExpired({ now: NOW });

    expect(result).toMatchObject({
      status: 'failed',
      batches: 1,
      tracesDeleted: TRACE_RETENTION_BATCH_SIZE,
      messagesAffected: 3,
      complete: false,
    });
    expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('P2034');
    expect(logs.join('\n')).not.toContain(ID);
  });

  it('a failing first select deletes nothing and writes no audit event', async () => {
    const { service, prisma } = setup({ retentionDays: 90 });
    prisma.$queryRaw.mockRejectedValue(new Error('down'));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({
      status: 'failed',
      tracesDeleted: 0,
      complete: false,
    });
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('refuses to overlap a run that is still going, and runs again afterwards', async () => {
    const { service, prisma } = setup({ retentionDays: 90 });
    let release!: (value: unknown[]) => void;
    prisma.$queryRaw.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));

    const first = service.purgeExpired({ now: NOW });
    const second = await service.purgeExpired({ now: NOW });
    expect(second).toMatchObject({ status: 'already_running', tracesDeleted: 0 });

    // Let the first run reach the select before releasing it
    await new Promise((resolve) => setImmediate(resolve));
    release([]);
    await expect(first).resolves.toMatchObject({ status: 'completed' });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed' });
  });

  it('writes one audit event of counts and the cut-off after deletions', async () => {
    const { service, prisma, batch } = setup({ retentionDays: 90 });
    batch(TRACE_RETENTION_BATCH_SIZE, TRACE_RETENTION_BATCH_SIZE, 2);
    batch(4, 4, 1);

    await service.purgeExpired({ now: NOW });

    expect(prisma.auditEvent.create).toHaveBeenCalledTimes(1);
    expect(prisma.auditEvent.create.mock.calls[0][0]).toEqual({
      data: {
        actorUserId: null,
        action: 'data_agent.traces_purged',
        targetType: 'data_agent',
        targetId: 'llm_traces',
        meta: {
          tracesDeleted: TRACE_RETENTION_BATCH_SIZE + 4,
          messagesAffected: 3,
          cutoff: CUTOFF_90,
          retentionDays: 90,
          batches: 2,
          complete: true,
        },
      },
    });
    // Log lines hold counts only: no message or trace id
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toContain(ID);
  });

  it('writes no audit event when nothing was deleted', async () => {
    const { service, prisma } = setup({ retentionDays: 90 });
    await service.purgeExpired({ now: NOW });
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('a failing audit write only logs', async () => {
    const { service, prisma, batch } = setup({ retentionDays: 90 });
    batch(2);
    prisma.auditEvent.create.mockRejectedValue(new Error(`audit table gone ${ID}`));
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', tracesDeleted: 2 });
    expect(logs.join('\n')).toContain('data_agent.traces_purged not written');
    expect(logs.join('\n')).not.toContain(ID);
  });

  it('does not depend on the downloads switch (dataAgent.diagnostics.enabled)', async () => {
    // The service asks for the retention period only; with the switch off it still purges
    const { service, settings, batch } = setup({ retentionDays: 90 });
    (settings as any).getSettings = jest.fn().mockResolvedValue({ dataAgent: { diagnostics: { enabled: false } } });
    batch(3);
    await expect(service.purgeExpired({ now: NOW })).resolves.toMatchObject({ status: 'completed', tracesDeleted: 3 });
    expect((settings as any).getSettings).not.toHaveBeenCalled();
  });
});

describe('TraceRetentionTask (DIAG.5, #519)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('the cron handler runs one retention run with the current time', async () => {
    const retention = { purgeExpired: jest.fn().mockResolvedValue({ status: 'completed' }) };
    await expect(new TraceRetentionTask(retention as any).handleCron()).resolves.toBeUndefined();
    expect(retention.purgeExpired).toHaveBeenCalledTimes(1);
    expect(retention.purgeExpired).toHaveBeenCalledWith();
  });

  it('does not throw when everything underneath fails', async () => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    const down = () => Promise.reject(new Error('down'));
    const service = new TraceRetentionService(
      { $queryRaw: down, auditEvent: { create: down } } as any,
      { getStoredRetentionDays: down } as any,
    );
    await expect(new TraceRetentionTask(service).handleCron()).resolves.toBeUndefined();
    const failingDb = new TraceRetentionService(
      { $queryRaw: down, auditEvent: { create: down } } as any,
      { getStoredRetentionDays: async () => 90 } as any,
    );
    await expect(new TraceRetentionTask(failingDb).handleCron()).resolves.toBeUndefined();
  });
});
