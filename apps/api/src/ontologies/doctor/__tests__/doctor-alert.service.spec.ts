/**
 * OD.14 (#582): who is told about a new breaking finding, and what the message
 * holds. The real DoctorAlertService, DoctorAcknowledgementService and
 * NotificationsService with a fake email channel, over an in-memory Prisma.
 */
import { Logger } from '@nestjs/common';
import { NotificationsService } from '../../../notifications/notifications.service';
import type { NotificationPayload } from '../../../notifications/notifications.types';
import { DoctorAcknowledgementService } from '../doctor-acknowledgement.service';
import { ALERT_WAIT_MS, DoctorAlertService } from '../doctor-alert.service';
import type { DoctorTrigger } from '../doctor-run.types';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const SENTINELS = ['SENTINEL-value', 'SENTINEL-question', 'SENTINEL-sql', 'SENTINEL-description'];

interface Finding {
  fingerprint: string;
  code: string;
  severity?: string;
  causedBy?: string | null;
  carriedFromRunId?: string | null;
  carriedFromCheckedAt?: Date | null;
}

const finding = (fingerprint: string, over: Partial<Finding> = {}): Finding => ({ fingerprint, code: 'column_removed', ...over });

function build() {
  const world = {
    emailEnabled: true as boolean | null,
    users: [
      { id: 'admin-1', isActive: true, roles: ['admin'] },
      { id: 'admin-2', isActive: true, roles: ['admin', 'contributor'] },
      { id: 'admin-gone', isActive: false, roles: ['admin'] },
      { id: 'contributor', isActive: true, roles: ['contributor'] },
      { id: 'viewer', isActive: true, roles: ['viewer'] },
    ] as { id: string; isActive: boolean; roles: string[]; settings?: unknown }[],
    runs: [] as { id: string; status: string; createdAt: Date; finishedAt: Date; findings: Record<string, unknown>[] }[],
    acknowledgements: [] as { fingerprint: string; snoozedUntil: Date }[],
  };
  const matches = (row: Record<string, unknown>, where: Record<string, any>): boolean =>
    Object.entries(where).every(([key, condition]) =>
      condition && typeof condition === 'object' && 'in' in condition ? condition.in.includes(row[key]) : (row[key] ?? null) === condition,
    );

  const prisma: any = {
    ontology: {
      findUnique: jest.fn(async () => ({
        name: 'Commercial operations',
        description: SENTINELS[3],
        doctorSchedule: world.emailEnabled === null ? null : { emailEnabled: world.emailEnabled },
      })),
    },
    ontologyDoctorFinding: {
      findMany: jest.fn(async ({ where }: any) => {
        const run = world.runs.find((r) => r.id === where.runId)!;
        return run.findings.filter((f) => matches({ ...f, runId: run.id }, where));
      }),
    },
    ontologyDoctorRun: {
      findUniqueOrThrow: jest.fn(async ({ where }: any) => world.runs.find((r) => r.id === where.id)!),
      findFirst: jest.fn(async ({ where }: any) => {
        const before = world.runs
          .filter((r) => r.status === where.status && r.id !== where.id.not && r.createdAt < where.createdAt.lt)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return before[0] ?? null;
      }),
    },
    ontologyDoctorAcknowledgement: {
      findMany: jest.fn(async ({ where }: any) =>
        world.acknowledgements
          .filter((a) => a.snoozedUntil > where.snoozedUntil.gt)
          .map((a) => ({ ...a, ontologyId: 'o1', acknowledgedByUserId: 'admin-1' })),
      ),
    },
    user: {
      findMany: jest.fn(async ({ where }: any) =>
        world.users
          .filter((u) => u.isActive === where.isActive && u.roles.includes(where.userRoles.some.role.name))
          .map((u) => ({ id: u.id, userSettings: u.settings === undefined ? null : { value: u.settings } })),
      ),
    },
  };

  const sent: NotificationPayload[] = [];
  const email: {
    name: 'email';
    enabled: boolean;
    isEnabled: jest.Mock<boolean, []>;
    send: jest.Mock<Promise<void>, [NotificationPayload]>;
  } = {
    name: 'email',
    enabled: true,
    isEnabled: jest.fn(() => email.enabled),
    send: jest.fn(async (payload: NotificationPayload) => {
      sent.push(payload);
    }),
  };
  const notifications = new NotificationsService();
  notifications.onModuleInit();
  notifications.registerChannel(email);
  const config: any = { get: jest.fn(() => 'https://knecta.example.com/') };
  const service = new DoctorAlertService(prisma, new DoctorAcknowledgementService(prisma, () => NOW), notifications, config);

  /** A completed run, one minute after the run before. */
  const addRun = (findings: Finding[], status = 'completed') => {
    const run = {
      id: `run-${world.runs.length + 1}`,
      status,
      createdAt: new Date(NOW.getTime() + world.runs.length * 60_000),
      finishedAt: NOW,
      findings: findings.map((f) => ({
        severity: 'breaking',
        causedBy: null,
        carriedFromRunId: null,
        carriedFromCheckedAt: null,
        // Columns a message must never read from
        subject: { key: SENTINELS[0] },
        evidence: { question: SENTINELS[1], sql: SENTINELS[2], description: SENTINELS[3] },
        ...f,
      })),
    };
    world.runs.push(run);
    return run.id;
  };
  const announce = (id: string, trigger: DoctorTrigger = 'schedule') => service.announce({ id, ontologyId: 'o1', trigger });
  const recipients = () => sent.map((p) => p.userId).sort();
  return { world, prisma, sent, email, notifications, service, addRun, announce, recipients };
}

describe('DoctorAlertService (OD.14, #582)', () => {
  const logged: string[] = [];

  beforeEach(() => {
    logged.length = 0;
    for (const method of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('tells each active administrator once, on the first run, with names, codes and counts only', async () => {
    const ctx = build();
    const run = ctx.addRun([
      finding('a', { code: 'table_removed' }),
      finding('b'),
      finding('c'),
      finding('d', { code: 'metric_check_failed', severity: 'degraded' }),
    ]);
    await ctx.announce(run);

    expect(ctx.recipients()).toEqual(['admin-1', 'admin-2']);
    for (const payload of ctx.sent) {
      expect(payload).toEqual({
        title: 'Ontology Doctor: Commercial operations needs treatment',
        body: 'New breaking findings: 3 (column_removed, table_removed)\nChecked Dec 23, 2026, 12:00 UTC.',
        module: 'ontologies',
        severity: 'error',
        clickUrl: 'https://knecta.example.com/ontologies/o1?section=doctor',
        userId: payload.userId,
      });
    }
    for (const sentinel of SENTINELS) {
      expect(JSON.stringify(ctx.sent)).not.toContain(sentinel);
      expect(logged.join('\n')).not.toContain(sentinel);
    }
  });

  describe('the time the run finished (TZ.11, #1161)', () => {
    /** Three administrators of one run: two with their own zone, one without. */
    const bodiesAt = async (finishedAt: string, zones: unknown[]) => {
      const ctx = build();
      ctx.world.users = zones.map((timeZone, index) => ({
        id: `admin-${index + 1}`,
        isActive: true,
        roles: ['admin'],
        settings: timeZone === undefined ? undefined : { theme: 'dark', timeZone },
      }));
      const run = ctx.addRun([finding('a')]);
      ctx.world.runs[0].finishedAt = new Date(finishedAt);
      await ctx.announce(run);
      return Object.fromEntries(ctx.sent.map((p) => [p.userId, p.body.split('\n')[1]]));
    };

    it('is in the zone of each administrator, with the UTC time, and in UTC without one', async () => {
      expect(await bodiesAt('2026-12-26T12:00:00.000Z', ['America/Mexico_City', 'Asia/Kolkata', undefined])).toEqual({
        'admin-1': 'Checked Dec 26, 2026, 06:00 America/Mexico_City (12:00 UTC).',
        'admin-2': 'Checked Dec 26, 2026, 17:30 Asia/Kolkata (12:00 UTC).',
        'admin-3': 'Checked Dec 26, 2026, 12:00 UTC.',
      });
    });

    it('gives the UTC date too only to an administrator whose day differs from the UTC day', async () => {
      expect(await bodiesAt('2026-12-26T03:00:00.000Z', ['America/Mexico_City', 'Asia/Tokyo', 'UTC'])).toEqual({
        'admin-1': 'Checked Dec 25, 2026, 21:00 America/Mexico_City (Dec 26, 2026, 03:00 UTC).',
        'admin-2': 'Checked Dec 26, 2026, 12:00 Asia/Tokyo (03:00 UTC).',
        'admin-3': 'Checked Dec 26, 2026, 03:00 UTC.',
      });
    });

    it('is in UTC when the stored zone is not one', async () => {
      const utc = 'Checked Dec 26, 2026, 12:00 UTC.';
      expect(await bodiesAt('2026-12-26T12:00:00.000Z', ['Mars/Olympus_Mons', 42, null])).toEqual({
        'admin-1': utc,
        'admin-2': utc,
        'admin-3': utc,
      });
    });
  });

  it.each(['schedule', 'rebuild', 'model_change'] as const)('sends after a %s run', async (trigger) => {
    const ctx = build();
    await ctx.announce(ctx.addRun([finding('a')]), trigger);
    expect(ctx.sent).toHaveLength(2);
  });

  it('sends nothing on a repeat run, and only the new finding afterwards', async () => {
    const ctx = build();
    ctx.addRun([finding('a')]);
    await ctx.announce(ctx.addRun([finding('a')]));
    expect(ctx.sent).toEqual([]);

    await ctx.announce(ctx.addRun([finding('a'), finding('b', { code: 'table_removed' })]));
    expect(ctx.sent.map((p) => p.body)).toEqual(Array(2).fill('New breaking findings: 1 (table_removed)\nChecked Dec 23, 2026, 12:00 UTC.'));
  });

  it('compares with the previous completed run, not with a failed one', async () => {
    const ctx = build();
    ctx.addRun([finding('a')]);
    ctx.addRun([], 'failed');
    await ctx.announce(ctx.addRun([finding('a')]));
    expect(ctx.sent).toEqual([]);
  });

  it('tells again when a finding went away and came back', async () => {
    const ctx = build();
    ctx.addRun([finding('a')]);
    ctx.addRun([]);
    await ctx.announce(ctx.addRun([finding('a')]));
    expect(ctx.sent).toHaveLength(2);
  });

  it.each([
    ['folded under another', { causedBy: 'root' }],
    ['carried from an earlier full run', { carriedFromRunId: 'run-0' }],
    ['carried, its run pruned', { carriedFromCheckedAt: NOW }],
    ['not breaking', { severity: 'degraded' }],
  ])('sends nothing for a finding %s', async (_name, over) => {
    const ctx = build();
    await ctx.announce(ctx.addRun([finding('a', over)]));
    expect(ctx.sent).toEqual([]);
  });

  it('sends nothing for an acknowledged finding, and sends for one whose acknowledgement ended', async () => {
    const ctx = build();
    const run = ctx.addRun([finding('a'), finding('b')]);
    ctx.world.acknowledgements.push(
      { fingerprint: 'a', snoozedUntil: new Date(NOW.getTime() + 1000) },
      { fingerprint: 'b', snoozedUntil: NOW },
    );
    await ctx.announce(run);
    expect(ctx.sent.map((p) => p.body)).toEqual(Array(2).fill('New breaking findings: 1 (column_removed)\nChecked Dec 23, 2026, 12:00 UTC.'));
  });

  it('sends nothing after a manual run', async () => {
    const ctx = build();
    await ctx.announce(ctx.addRun([finding('a')]), 'manual');
    expect(ctx.sent).toEqual([]);
    expect(ctx.prisma.user.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ['off', false],
    ['never set', null],
  ])('sends nothing while the switch of the ontology is %s', async (_name, value) => {
    const ctx = build();
    ctx.world.emailEnabled = value;
    await ctx.announce(ctx.addRun([finding('a')]));
    expect(ctx.sent).toEqual([]);
  });

  it('sends nothing and reports email as unavailable while the channel is disabled', async () => {
    const ctx = build();
    expect(ctx.service.emailAvailable()).toBe(true);
    ctx.email.enabled = false;
    expect(ctx.service.emailAvailable()).toBe(false);
    await ctx.announce(ctx.addRun([finding('a')]));
    expect(ctx.email.send).not.toHaveBeenCalled();
  });

  it('reports email as unavailable with the built-in channels only', () => {
    const notifications = new NotificationsService();
    notifications.onModuleInit();
    expect(new DoctorAlertService({} as any, {} as any, notifications, {} as any).emailAvailable()).toBe(false);
  });

  it('goes on to the next administrator when the channel throws, and logs ids', async () => {
    const ctx = build();
    ctx.email.send.mockRejectedValue(new Error('mail server refused'));
    await expect(ctx.announce(ctx.addRun([finding('a')]))).resolves.toBeUndefined();
    expect(ctx.email.send).toHaveBeenCalledTimes(2);
    expect(logged.join('\n')).toContain('user=admin-1');
  });

  it('does not reject when notify itself rejects', async () => {
    const ctx = build();
    jest.spyOn(ctx.notifications, 'notify').mockRejectedValue(new TypeError('SENTINEL-value'));
    await expect(ctx.announce(ctx.addRun([finding('a')]))).resolves.toBeUndefined();
    expect(logged.join('\n')).toContain('admin-2');
    expect(logged.join('\n')).not.toContain('SENTINEL');
  });

  it('stops waiting for a channel that hangs after the limit', async () => {
    jest.useFakeTimers();
    const ctx = build();
    ctx.email.send.mockImplementation(() => new Promise<void>(() => undefined));
    const run = ctx.addRun([finding('a')]);
    let done = false;
    void ctx.announce(run).then(() => (done = true));

    await jest.advanceTimersByTimeAsync(ALERT_WAIT_MS - 1);
    expect(ctx.email.send).toHaveBeenCalledTimes(2);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(logged.join('\n')).toContain('still sending');
    expect(jest.getTimerCount()).toBe(0);
  });
});
