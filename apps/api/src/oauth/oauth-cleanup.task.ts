import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';

/** Dynamically registered clients unused this long are removed (MCP.5 #97). */
export const DYNAMIC_CLIENT_MAX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;

export interface OAuthCleanupResult {
  dynamicClients: number;
  pendingAuthorizations: number;
  authorizationCodes: number;
  refreshTokens: number;
}

/**
 * Daily OAuth cleanup (same pattern as TokenCleanupTask):
 * - `dynamic` clients not used for 30 days (never used: created 30 days ago);
 *   their grants, tokens and pending requests go with them (cascade);
 * - expired pending authorizations, authorization codes and refresh tokens.
 */
@Injectable()
export class OAuthCleanupTask {
  private readonly logger = new Logger(OAuthCleanupTask.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_4AM, { timeZone: 'UTC', name: 'oauth-cleanup' })
  async handleCron(): Promise<void> {
    try {
      const result = await this.cleanup();
      this.logger.log(
        `OAuth cleanup: ${result.dynamicClients} dynamic clients, ${result.pendingAuthorizations} pending requests, ` +
          `${result.authorizationCodes} codes, ${result.refreshTokens} refresh tokens removed`,
      );
    } catch (error) {
      this.logger.warn(`OAuth cleanup failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }

  async cleanup(now: Date = new Date()): Promise<OAuthCleanupResult> {
    const idleBefore = new Date(now.getTime() - DYNAMIC_CLIENT_MAX_IDLE_MS);
    const count = (r: { count?: number } | undefined | null) => r?.count ?? 0;

    const dynamicClients = count(
      await this.prisma.oAuthClient.deleteMany({
        where: {
          source: 'dynamic',
          OR: [
            { lastUsedAt: { lt: idleBefore } },
            { lastUsedAt: null, createdAt: { lt: idleBefore } },
          ],
        },
      }),
    );
    const pendingAuthorizations = count(
      await this.prisma.oAuthPendingAuthorization.deleteMany({ where: { expiresAt: { lt: now } } }),
    );
    const authorizationCodes = count(
      await this.prisma.oAuthAuthorizationCode.deleteMany({ where: { expiresAt: { lt: now } } }),
    );
    const refreshTokens = count(
      await this.prisma.oAuthRefreshToken.deleteMany({ where: { expiresAt: { lt: now } } }),
    );
    return { dynamicClients, pendingAuthorizations, authorizationCodes, refreshTokens };
  }
}
