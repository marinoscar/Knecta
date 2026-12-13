import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { randomUUID } from 'crypto';
import { McpSession, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { McpAuthContext } from './mcp-auth.types';
import {
  OAUTH_GRANT_REVOKED_EVENT,
  OAuthGrantRevokedEvent,
} from '../oauth/oauth-events';
import { McpClock } from './mcp-clock';
import { McpMetricsService } from './mcp-metrics.service';
import { McpSettingsService } from './mcp-settings.service';

/** Closed sessions are kept this long (for support), then deleted by the sweep */
const CLOSED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export type McpSessionRejection =
  | 'not_found'
  | 'closed'
  | 'expired'
  | 'other_user'
  | 'other_client';

export type McpSessionLookup =
  | { ok: true; session: McpSession }
  | { ok: false; reason: McpSessionRejection };

export interface CreateMcpSessionInput {
  protocolVersion?: string | null;
  clientInfo?: Record<string, unknown> | null;
}

/**
 * MCP sessions persisted in `mcp_sessions` (MCP.8).
 *
 * A session is bound to the user and OAuth client that created it. It lives
 * until it has been idle for `mcp.sessionIdleMinutes`, the client deletes it,
 * or its grant is revoked. Nothing about a session is held in memory, so a
 * session keeps working across an API restart and across replicas.
 */
@Injectable()
export class McpSessionsService implements OnModuleInit {
  private readonly logger = new Logger(McpSessionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: McpClock,
    private readonly settings: McpSettingsService,
    private readonly metrics: McpMetricsService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const live = await this.prisma.mcpSession.count({
        where: { closedAt: null, expiresAt: { gt: this.clock.now() } },
      });
      this.metrics.seedActive(typeof live === 'number' ? live : 0);
    } catch {
      this.logger.warn('Could not count live MCP sessions at startup');
    }
  }

  /** Creates a session for an `initialize` request */
  async create(
    auth: McpAuthContext,
    input: CreateMcpSessionInput = {},
  ): Promise<McpSession> {
    const now = this.clock.now();
    const { sessionIdleMinutes } = await this.settings.get();
    const session = await this.prisma.mcpSession.create({
      data: {
        id: randomUUID(),
        userId: auth.userId,
        oauthClientId: auth.oauthClientId || null,
        grantId: auth.grantId || null,
        scopes: auth.scopes,
        protocolVersion: input.protocolVersion ?? null,
        clientInfo: (input.clientInfo ?? undefined) as
          | Prisma.InputJsonValue
          | undefined,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date(now.getTime() + sessionIdleMinutes * 60_000),
      },
    });
    this.metrics.sessionCreated();
    this.logger.log(
      `MCP session created for user ${auth.userId} (client ${auth.clientId})`,
    );
    return session;
  }

  /**
   * Looks a session up for a request and, when it is usable, extends it.
   * Any rejection maps to HTTP 404 so the client re-initialises.
   */
  async resume(id: string, auth: McpAuthContext): Promise<McpSessionLookup> {
    const session = await this.prisma.mcpSession.findUnique({ where: { id } });
    if (!session) return { ok: false, reason: 'not_found' };
    if (session.closedAt) return { ok: false, reason: 'closed' };

    const now = this.clock.now();
    if (session.expiresAt.getTime() <= now.getTime()) {
      await this.expire(session.id, now);
      return { ok: false, reason: 'expired' };
    }
    if (session.userId !== auth.userId) {
      return { ok: false, reason: 'other_user' };
    }
    if ((session.oauthClientId ?? null) !== (auth.oauthClientId || null)) {
      return { ok: false, reason: 'other_client' };
    }

    const { sessionIdleMinutes } = await this.settings.get();
    const expiresAt = new Date(now.getTime() + sessionIdleMinutes * 60_000);
    const updated = await this.prisma.mcpSession.update({
      where: { id: session.id },
      data: { lastSeenAt: now, expiresAt },
    });
    return { ok: true, session: updated ?? { ...session, lastSeenAt: now, expiresAt } };
  }

  /** Ends a session at the client's request (HTTP DELETE) */
  async close(id: string): Promise<void> {
    const { count } = await this.prisma.mcpSession.updateMany({
      where: { id, closedAt: null },
      data: { closedAt: this.clock.now() },
    });
    this.metrics.sessionsEnded(count, false);
  }

  /**
   * Ends every live session of a grant. Called when the grant is revoked
   * (user disconnects the app, admin disables the client, refresh-token reuse).
   */
  async closeForGrant(grantId: string): Promise<number> {
    const { count } = await this.prisma.mcpSession.updateMany({
      where: { grantId, closedAt: null },
      data: { closedAt: this.clock.now() },
    });
    this.metrics.sessionsEnded(count, false);
    if (count > 0) {
      this.logger.log(`Closed ${count} MCP session(s) for a revoked grant`);
    }
    return count;
  }

  /**
   * Closes the sessions of a revoked grant. The OAuth module emits
   * OAUTH_GRANT_REVOKED_EVENT with EventEmitter2 (emitAsync, so the revoking
   * request waits for this) when a user disconnects an app, an admin disables
   * a client, a refresh token is reused or a client revokes the grant.
   */
  @OnEvent(OAUTH_GRANT_REVOKED_EVENT)
  async onGrantRevoked(
    event: Pick<OAuthGrantRevokedEvent, 'grantId'> & Partial<OAuthGrantRevokedEvent>,
  ): Promise<void> {
    if (!event?.grantId) return;
    await this.closeForGrant(event.grantId);
  }

  /**
   * Closes sessions past their idle expiry and deletes long-closed rows.
   * Runs every 5 minutes (McpSessionsSweepTask).
   */
  async sweep(): Promise<{ expired: number; deleted: number }> {
    const now = this.clock.now();
    const { count: expired } = await this.prisma.mcpSession.updateMany({
      where: { closedAt: null, expiresAt: { lte: now } },
      data: { closedAt: now },
    });
    this.metrics.sessionsEnded(expired, true);
    const { count: deleted } = await this.prisma.mcpSession.deleteMany({
      where: { closedAt: { lt: new Date(now.getTime() - CLOSED_RETENTION_MS) } },
    });
    return { expired, deleted };
  }

  private async expire(id: string, now: Date): Promise<void> {
    const { count } = await this.prisma.mcpSession.updateMany({
      where: { id, closedAt: null },
      data: { closedAt: now },
    });
    this.metrics.sessionsEnded(count, true);
  }
}
