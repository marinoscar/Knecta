import { mockDeep } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { McpSessionsService } from './mcp-sessions.service';
import { McpMetricsService } from './mcp-metrics.service';
import { McpSettingsService } from './mcp-settings.service';
import { McpClock } from './mcp-clock';
import {
  FakeMcpClock,
  installMcpSessionStore,
  makeMcpAuth,
} from '../../test/helpers/mcp-test-utils';

describe('McpSessionsService', () => {
  let prisma: any;
  let rows: Map<string, any>;
  let clock: FakeMcpClock;
  let metrics: jest.Mocked<McpMetricsService>;
  let settings: { get: jest.Mock };

  const build = () =>
    new McpSessionsService(
      prisma,
      clock as unknown as McpClock,
      settings as unknown as McpSettingsService,
      metrics,
    );

  beforeEach(() => {
    prisma = mockDeep<PrismaClient>();
    rows = installMcpSessionStore(prisma.mcpSession);
    clock = new FakeMcpClock();
    metrics = {
      sessionCreated: jest.fn(),
      sessionsEnded: jest.fn(),
      seedActive: jest.fn(),
      toolCalled: jest.fn(),
    } as any;
    settings = {
      get: jest
        .fn()
        .mockResolvedValue({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 120 }),
    };
  });

  it('persists a session bound to user, client and grant', async () => {
    const auth = makeMcpAuth();
    const session = await build().create(auth, {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'claude-ai', version: '1.0' },
    });

    const row = rows.get(session.id);
    expect(row).toMatchObject({
      userId: auth.userId,
      oauthClientId: auth.oauthClientId,
      grantId: auth.grantId,
      scopes: auth.scopes,
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'claude-ai', version: '1.0' },
      closedAt: null,
    });
    expect(row.expiresAt.getTime() - row.lastSeenAt.getTime()).toBe(30 * 60_000);
    expect(metrics.sessionCreated).toHaveBeenCalledTimes(1);
  });

  it('resumes a live session and slides its expiry', async () => {
    const service = build();
    const auth = makeMcpAuth();
    const session = await service.create(auth);

    clock.advanceMinutes(29);
    const lookup = await service.resume(session.id, auth);
    expect(lookup.ok).toBe(true);
    expect(rows.get(session.id).expiresAt.getTime()).toBe(
      clock.now().getTime() + 30 * 60_000,
    );

    clock.advanceMinutes(29);
    expect((await service.resume(session.id, auth)).ok).toBe(true);
  });

  it('expires an idle session (fake clock) and counts it', async () => {
    const service = build();
    const auth = makeMcpAuth();
    const session = await service.create(auth);

    clock.advanceMinutes(31);
    expect(await service.resume(session.id, auth)).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(rows.get(session.id).closedAt).toBeInstanceOf(Date);
    expect(metrics.sessionsEnded).toHaveBeenCalledWith(1, true);
    // Stays gone
    expect(await service.resume(session.id, auth)).toEqual({
      ok: false,
      reason: 'closed',
    });
  });

  it('uses the configured idle timeout', async () => {
    settings.get.mockResolvedValue({ sessionIdleMinutes: 5, askQuestionTimeoutSeconds: 120 });
    const service = build();
    const auth = makeMcpAuth();
    const session = await service.create(auth);
    clock.advanceMinutes(6);
    expect((await service.resume(session.id, auth)).ok).toBe(false);
  });

  it('refuses a session used by another user or another client', async () => {
    const service = build();
    const session = await service.create(makeMcpAuth());

    expect(
      await service.resume(session.id, makeMcpAuth({ userId: 'user-2' })),
    ).toEqual({ ok: false, reason: 'other_user' });
    expect(
      await service.resume(
        session.id,
        makeMcpAuth({ oauthClientId: '33333333-3333-3333-3333-333333333333' }),
      ),
    ).toEqual({ ok: false, reason: 'other_client' });
    // The rightful owner can still use it
    expect((await service.resume(session.id, makeMcpAuth())).ok).toBe(true);
  });

  it('refuses an unknown session', async () => {
    expect(await build().resume('nope', makeMcpAuth())).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('works after a restart: a fresh service reads the persisted row', async () => {
    const auth = makeMcpAuth();
    const session = await build().create(auth);

    // "Restart": new service instance, same table
    const restarted = build();
    await restarted.onModuleInit();
    expect(metrics.seedActive).toHaveBeenCalledWith(1);
    expect((await restarted.resume(session.id, auth)).ok).toBe(true);
  });

  it('closes a session on DELETE', async () => {
    const service = build();
    const auth = makeMcpAuth();
    const session = await service.create(auth);
    await service.close(session.id);
    expect((await service.resume(session.id, auth)).ok).toBe(false);
    expect(metrics.sessionsEnded).toHaveBeenCalledWith(1, false);
  });

  it('closeForGrant ends every live session of the grant only', async () => {
    const service = build();
    const a = await service.create(makeMcpAuth());
    const b = await service.create(makeMcpAuth());
    const other = await service.create(
      makeMcpAuth({ grantId: '44444444-4444-4444-4444-444444444444' }),
    );

    expect(await service.closeForGrant(makeMcpAuth().grantId)).toBe(2);
    expect(rows.get(a.id).closedAt).toBeInstanceOf(Date);
    expect(rows.get(b.id).closedAt).toBeInstanceOf(Date);
    expect(rows.get(other.id).closedAt).toBeNull();
  });

  it('onGrantRevoked closes the grant sessions', async () => {
    const service = build();
    const s = await service.create(makeMcpAuth());
    await service.onGrantRevoked({ grantId: makeMcpAuth().grantId });
    expect(rows.get(s.id).closedAt).toBeInstanceOf(Date);
  });

  it('sweep expires idle sessions and deletes long-closed rows', async () => {
    const service = build();
    const idle = await service.create(makeMcpAuth());
    clock.advanceMinutes(20);
    const fresh = await service.create(makeMcpAuth());
    clock.advanceMinutes(15);

    expect(await service.sweep()).toEqual({ expired: 1, deleted: 0 });
    expect(rows.get(idle.id).closedAt).toBeInstanceOf(Date);
    expect(rows.get(fresh.id).closedAt).toBeNull();
    expect(metrics.sessionsEnded).toHaveBeenCalledWith(1, true);

    clock.advanceMinutes(8 * 24 * 60);
    const result = await service.sweep();
    expect(result.expired).toBe(1); // the fresh one has gone idle by now
    expect(result.deleted).toBe(1); // the first closed row is past retention
    expect(rows.has(idle.id)).toBe(false);
  });
});
