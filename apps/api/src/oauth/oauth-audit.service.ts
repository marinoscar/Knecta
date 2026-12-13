import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type OAuthAuditAction =
  | 'oauth.grant_created'
  | 'oauth.grant_step_up'
  | 'oauth.consent_denied'
  | 'oauth.grant_revoked'
  | 'oauth.refresh_reuse_detected'
  | 'oauth.client_registered'
  | 'oauth.client_created'
  | 'oauth.client_updated'
  | 'oauth.client_disabled'
  | 'oauth.client_secret_rotated';

/**
 * Writes OAuth audit events. Never pass a secret, token, code or question text
 * in `meta`. A failure to write is logged and never fails the request.
 */
@Injectable()
export class OAuthAuditService {
  private readonly logger = new Logger(OAuthAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(
    action: OAuthAuditAction,
    actorUserId: string | null,
    targetType: 'oauth_grant' | 'oauth_client',
    targetId: string,
    meta: Record<string, unknown> = {},
  ): Promise<void> {
    try {
      await this.prisma.auditEvent.create({
        data: { actorUserId, action, targetType, targetId, meta: meta as any },
      });
    } catch (error) {
      this.logger.warn(
        `Audit write failed for ${action}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }
}
