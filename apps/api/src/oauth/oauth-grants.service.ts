import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { OAuthGrant } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthAuditService } from './oauth-audit.service';
import {
  OAUTH_GRANT_REVOKED_EVENT,
  OAuthGrantRevokedEvent,
  OAuthGrantRevokedReason,
} from './oauth-events';
import { sortScopes } from './oauth.constants';
import { redirectHost } from './redirect-uri.util';

export type GrantChange = 'created' | 'step_up' | 'unchanged';

/**
 * Remembered consent: one grant per user and client (MCP.3, #95).
 */
@Injectable()
export class OAuthGrantsService {
  private readonly logger = new Logger(OAuthGrantsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: OAuthAuditService,
    private readonly events: EventEmitter2,
  ) {}

  async findActive(userId: string, oauthClientId: string): Promise<OAuthGrant | null> {
    const grant = await this.prisma.oAuthGrant.findUnique({
      where: { userId_oauthClientId: { userId, oauthClientId } },
    });
    return grant && !grant.revokedAt ? grant : null;
  }

  /**
   * Record approved scopes. An active grant keeps the union of old and new
   * scopes; a missing or revoked grant starts again from the approved scopes.
   */
  async approve(
    userId: string,
    oauthClientId: string,
    approvedScopes: string[],
    clientIdForAudit: string,
  ): Promise<{ grant: OAuthGrant; change: GrantChange }> {
    const existing = await this.prisma.oAuthGrant.findUnique({
      where: { userId_oauthClientId: { userId, oauthClientId } },
    });

    let grant: OAuthGrant;
    let change: GrantChange;

    if (!existing || existing.revokedAt) {
      const scopes = sortScopes(approvedScopes);
      grant = await this.prisma.oAuthGrant.upsert({
        where: { userId_oauthClientId: { userId, oauthClientId } },
        create: { userId, oauthClientId, scopes },
        update: { scopes, revokedAt: null, lastUsedAt: null },
      });
      change = 'created';
    } else {
      const union = sortScopes([...existing.scopes, ...approvedScopes]);
      const added = union.filter((s) => !existing.scopes.includes(s));
      if (added.length > 0) {
        grant = await this.prisma.oAuthGrant.update({
          where: { id: existing.id },
          data: { scopes: union },
        });
        change = 'step_up';
      } else {
        grant = existing;
        change = 'unchanged';
      }
    }

    if (change === 'created') {
      await this.audit.record('oauth.grant_created', userId, 'oauth_grant', grant.id, {
        clientId: clientIdForAudit,
        scopes: grant.scopes,
      });
    } else if (change === 'step_up') {
      await this.audit.record('oauth.grant_step_up', userId, 'oauth_grant', grant.id, {
        clientId: clientIdForAudit,
        scopes: grant.scopes,
      });
    }
    return { grant, change };
  }

  /**
   * Revoke a grant, its refresh tokens and (through the event) its MCP sessions.
   * Idempotent for an already revoked grant (tokens are revoked again, no event).
   */
  async revoke(
    grant: Pick<OAuthGrant, 'id' | 'userId' | 'oauthClientId' | 'revokedAt'>,
    reason: OAuthGrantRevokedReason,
  ): Promise<void> {
    const now = new Date();
    const wasActive = !grant.revokedAt;
    if (wasActive) {
      await this.prisma.oAuthGrant.update({
        where: { id: grant.id },
        data: { revokedAt: now },
      });
    }
    await this.revokeRefreshTokens(grant.id);

    if (wasActive) {
      const event: OAuthGrantRevokedEvent = {
        grantId: grant.id,
        userId: grant.userId,
        oauthClientId: grant.oauthClientId,
        reason,
      };
      try {
        await this.events.emitAsync(OAUTH_GRANT_REVOKED_EVENT, event);
      } catch (error) {
        this.logger.warn(
          `grant-revoked listener failed for grant ${grant.id}: ${error instanceof Error ? error.message : 'unknown'}`,
        );
      }
    }
  }

  async revokeRefreshTokens(grantId: string): Promise<number> {
    const result = await this.prisma.oAuthRefreshToken.updateMany({
      where: { grantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return result?.count ?? 0;
  }

  /** DELETE /api/oauth/grants/:id: the caller's own grant only. */
  async revokeOwn(userId: string, grantId: string): Promise<void> {
    const grant = await this.prisma.oAuthGrant.findUnique({
      where: { id: grantId },
      include: { client: true },
    });
    if (!grant || grant.userId !== userId || grant.revokedAt) {
      throw new NotFoundException('Connected app not found');
    }
    await this.revoke(grant, 'user_revoked');
    await this.audit.record('oauth.grant_revoked', userId, 'oauth_grant', grant.id, {
      clientId: (grant as any).client?.clientId,
      reason: 'user_revoked',
    });
  }

  async listForUser(userId: string) {
    const grants = await this.prisma.oAuthGrant.findMany({
      where: { userId, revokedAt: null, client: { disabledAt: null } },
      include: { client: true },
      orderBy: { createdAt: 'desc' },
    });
    return grants.map((g: any) => ({
      id: g.id,
      client: {
        name: g.client.name,
        clientId: g.client.clientId,
        redirectHost: g.client.redirectUris?.[0] ? redirectHost(g.client.redirectUris[0]) : null,
        source: g.client.source,
      },
      scopes: sortScopes(g.scopes),
      createdAt: g.createdAt,
      lastUsedAt: g.lastUsedAt,
    }));
  }

  async touch(grantId: string): Promise<void> {
    await this.prisma.oAuthGrant
      .update({ where: { id: grantId }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
  }
}
