/** #819: signs of life, the sweep and the shutdown of rows that live only as long as their process. */
import { Logger } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { ABANDONED_CHECK_INTERVAL_MS, HEARTBEAT_INTERVAL_MS } from '../job-timing';
import { LiveRows, SWEEP_BATCH, type LeftBehindAudit, type LeftBehindCode } from '../live-rows';

/** `W` is a tag that says which condition the base class passed on. */
class Fake extends LiveRows<string> {
  protected readonly noun = 'fake rows';
  rows: Record<LeftBehindCode, string[]> = { abandoned: [], interrupted: [] };
  calls: string[] = [];
  find = jest.fn(async (where: string, _take: number): Promise<{ id: string }[] | undefined> => {
    this.calls.push(`find ${where}`);
    return this.rows[where as LeftBehindCode].map((id) => ({ id }));
  });
  renew = jest.fn(async (_id: string, _token: string): Promise<unknown> => undefined);
  end = jest.fn(async (id: string, code: LeftBehindCode, where: string): Promise<{ audit: LeftBehindAudit | null } | null> => {
    this.calls.push(`end ${id} ${code} ${where}`);
    return { audit: { action: 'fake.interrupted', targetType: 'fake', meta: { rowId: id } } };
  });
  protected leftBehind(code: LeftBehindCode) {
    return code;
  }
  protected heldBy(token: string) {
    return `held by ${token}`;
  }
  constructor(prisma: any, host?: HttpAdapterHost) {
    super(prisma, host);
  }
}

const server = { httpAdapter: {} } as unknown as HttpAdapterHost;

describe('LiveRows', () => {
  let auditCreate: jest.Mock;
  let logs: string[];
  const made: Fake[] = [];
  const make = (host?: HttpAdapterHost) => {
    const rows = new Fake({ auditEvent: { create: auditCreate } }, host);
    made.push(rows);
    return rows;
  };

  beforeEach(() => {
    jest.useFakeTimers();
    auditCreate = jest.fn().mockResolvedValue({});
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(' ')));
    }
  });
  afterEach(async () => {
    for (const rows of made.splice(0)) await rows.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('the worker', () => {
    it('renews a held row every interval, with its token, until it releases it', async () => {
      const rows = make();
      rows.hold('r1', 'token-1');
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS - 1);
      expect(rows.renew).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1 + HEARTBEAT_INTERVAL_MS);
      expect(rows.renew.mock.calls).toEqual([
        ['r1', 'token-1'],
        ['r1', 'token-1'],
      ]);
      rows.release('r1');
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 3);
      expect(rows.renew).toHaveBeenCalledTimes(2);
    });

    it('holding a row again replaces its timer', async () => {
      const rows = make();
      rows.hold('r1', 'old');
      rows.hold('r1', 'new');
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
      expect(rows.renew.mock.calls).toEqual([['r1', 'new']]);
    });

    it('a heartbeat that cannot be written is logged by id and error class, and the next one is tried', async () => {
      const rows = make();
      rows.renew.mockRejectedValue(new TypeError('password=secret'));
      rows.hold('r1');
      await jest.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS * 2);
      expect(rows.renew).toHaveBeenCalledTimes(2);
      expect(logs.join('\n')).toContain('r1');
      expect(logs.join('\n')).not.toContain('secret');
    });
  });

  describe('the sweep', () => {
    it('looks for abandoned rows before interrupted ones, each in a batch', async () => {
      const rows = make();
      rows.rows = { abandoned: ['a'], interrupted: ['i'] };
      await rows.sweep();
      expect(rows.calls).toEqual(['find abandoned', 'end a abandoned abandoned', 'find interrupted', 'end i interrupted interrupted']);
      expect(rows.find.mock.calls.map((c) => c[1])).toEqual([SWEEP_BATCH, SWEEP_BATCH]);
    });

    it('never touches a row this process holds, also when the query finds it', async () => {
      const rows = make();
      rows.rows = { abandoned: ['held'], interrupted: ['held', 'other'] };
      rows.hold('held', 't');
      await rows.sweep();
      expect(rows.end.mock.calls.map((c) => c[0])).toEqual(['other']);
      rows.release('held');
      rows.end.mockClear();
      await rows.sweep();
      expect(rows.end.mock.calls.map((c) => c[0])).toContain('held');
    });

    it('a row that fails does not stop the others, and is audited by nobody', async () => {
      const rows = make();
      rows.rows.interrupted = ['bad', 'good'];
      rows.end.mockImplementationOnce(async () => {
        throw new Error('deadlock');
      });
      await rows.sweep();
      expect(rows.end.mock.calls.map((c) => c[0])).toEqual(['bad', 'good']);
      expect(auditCreate.mock.calls.map((c) => c[0].data.targetId)).toEqual(['good']);
      expect(logs.join('\n')).not.toContain('deadlock');
    });

    it('audits with no actor, the meta of the kind and the code', async () => {
      const rows = make();
      rows.rows.abandoned = ['a'];
      await rows.sweep();
      expect(auditCreate).toHaveBeenCalledWith({
        data: { actorUserId: null, action: 'fake.interrupted', targetType: 'fake', targetId: 'a', meta: { rowId: 'a', code: 'abandoned' } },
      });
    });

    it.each([
      ['no longer meets the condition', null],
      ['has nothing to audit', { audit: null }],
    ])('writes no audit row when the row %s', async (_why, result) => {
      const rows = make();
      rows.rows.interrupted = ['r'];
      rows.end.mockResolvedValue(result);
      await rows.sweep();
      expect(auditCreate).not.toHaveBeenCalled();
    });

    it('tolerates an audit row that cannot be written', async () => {
      const rows = make();
      rows.rows.interrupted = ['r1', 'r2'];
      auditCreate.mockRejectedValue(new Error('down'));
      await expect(rows.sweep()).resolves.toBeUndefined();
      expect(rows.end).toHaveBeenCalledTimes(2);
    });

    it('never throws when the rows cannot be read, and tries again later', async () => {
      const rows = make();
      rows.find.mockRejectedValueOnce(new Error('down'));
      await expect(rows.sweep()).resolves.toBeUndefined();
      rows.rows.interrupted = ['r'];
      await rows.sweep();
      expect(rows.end).toHaveBeenCalledTimes(1);
    });

    it('does not start while a round is running', async () => {
      const rows = make();
      let open!: (rows: { id: string }[]) => void;
      rows.find.mockImplementationOnce(() => new Promise((resolve) => (open = resolve)));
      const first = rows.sweep();
      await rows.sweep();
      expect(rows.find).toHaveBeenCalledTimes(1);
      open([]);
      await first;
    });
  });

  describe('start', () => {
    it('sweeps at once and then every interval in a process with an HTTP server', async () => {
      const rows = make(server);
      rows.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      expect(rows.find).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(ABANDONED_CHECK_INTERVAL_MS);
      expect(rows.find).toHaveBeenCalledTimes(4);
    });

    it('sweeps nothing in an application without an HTTP server', async () => {
      const rows = make({ httpAdapter: undefined } as unknown as HttpAdapterHost);
      rows.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(ABANDONED_CHECK_INTERVAL_MS * 3);
      expect(rows.find).not.toHaveBeenCalled();
    });
  });

  describe('shutdown', () => {
    it('ends what this process holds as interrupted at once, by its token, and nothing else', async () => {
      const rows = make(server);
      rows.rows.interrupted = ['not-mine'];
      rows.hold('r1', 't1');
      rows.hold('r2', 't2');
      rows.hold('r3', 't3');
      rows.release('r3');
      await rows.onModuleDestroy();
      expect(rows.end.mock.calls).toEqual([
        ['r1', 'interrupted', 'held by t1'],
        ['r2', 'interrupted', 'held by t2'],
      ]);
      expect(rows.find).not.toHaveBeenCalled();
      expect(auditCreate).toHaveBeenCalledTimes(2);
    });

    it('stops the heartbeats and the sweep, and a second call does nothing', async () => {
      const rows = make(server);
      rows.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      rows.hold('r1', 't1');
      await rows.onModuleDestroy();
      await rows.onModuleDestroy();
      await rows.sweep();
      await jest.advanceTimersByTimeAsync(ABANDONED_CHECK_INTERVAL_MS * 3);
      expect(rows.renew).not.toHaveBeenCalled();
      expect(rows.find).toHaveBeenCalledTimes(2);
      expect(rows.end).toHaveBeenCalledTimes(1);
    });
  });
});
