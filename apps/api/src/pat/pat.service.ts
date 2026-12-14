import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CreatePatDto } from './dto/create-pat.dto';
import { CreatedPatResponseDto, PatListItemDto } from './dto/pat-response.dto';
import { computePatExpiry } from './pat-expiry';
import {
  PAT_AUDIT_TARGET_TYPE,
  PAT_CREATED_AUDIT_ACTION,
  PAT_DELETED_AUDIT_ACTION,
  PAT_REVOKED_AUDIT_ACTION,
  PAT_TOKEN_PREFIX,
} from './pat.types';

/** Revoked tokens are kept this long before the daily cleanup removes them. */
const REVOKED_RETENTION_DAYS = 30;

export interface ResolvedPat {
  user: AuthenticatedUser;
  tokenId: string;
}

/** SHA-256 hex of a raw token: the only form ever stored. */
export function hashPat(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

/**
 * Personal Access Tokens: a user's own long-lived bearer tokens for the web API.
 *
 * The raw token is returned once, at creation; only its SHA-256 hash is
 * stored. Neither the token nor the hash is ever logged or audited.
 */
@Injectable()
export class PatService {
  private readonly logger = new Logger(PatService.name);

  constructor(private readonly prisma: PrismaService) {}

  async createToken(userId: string, dto: CreatePatDto): Promise<CreatedPatResponseDto> {
    const hexPart = randomBytes(32).toString('hex');
    const rawToken = `${PAT_TOKEN_PREFIX}${hexPart}`;
    const tokenPrefix = `${PAT_TOKEN_PREFIX}${hexPart.slice(0, 4)}`;
    const expiresAt = computePatExpiry(new Date(), dto.durationUnit, dto.durationValue);

    const pat = await this.prisma.personalAccessToken.create({
      data: {
        userId,
        name: dto.name,
        tokenHash: hashPat(rawToken),
        tokenPrefix,
        durationValue: dto.durationValue,
        durationUnit: dto.durationUnit,
        expiresAt,
      },
    });

    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: PAT_CREATED_AUDIT_ACTION,
        targetType: PAT_AUDIT_TARGET_TYPE,
        targetId: pat.id,
        meta: { name: pat.name },
      },
    });

    this.logger.log(`Created PAT ${pat.id} for user ${userId}`);

    return {
      token: rawToken,
      id: pat.id,
      name: pat.name,
      tokenPrefix: pat.tokenPrefix,
      expiresAt: pat.expiresAt.toISOString(),
      createdAt: pat.createdAt.toISOString(),
    };
  }

  /** The caller's tokens, newest first, without the hash. */
  async listTokens(userId: string): Promise<PatListItemDto[]> {
    return this.prisma.personalAccessToken.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        tokenPrefix: true,
        durationValue: true,
        durationUnit: true,
        expiresAt: true,
        lastUsedAt: true,
        createdAt: true,
        revokedAt: true,
      },
    });
  }

  /** Revoke one of the caller's tokens. 404 when unknown, not theirs or already revoked. */
  async revokeToken(userId: string, tokenId: string): Promise<void> {
    const pat = await this.prisma.personalAccessToken.findFirst({
      where: { id: tokenId, userId },
    });
    if (!pat || pat.revokedAt !== null) {
      throw new NotFoundException('Token not found');
    }

    await this.prisma.personalAccessToken.update({
      where: { id: pat.id },
      data: { revokedAt: new Date() },
    });

    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: PAT_REVOKED_AUDIT_ACTION,
        targetType: PAT_AUDIT_TARGET_TYPE,
        targetId: pat.id,
        meta: { name: pat.name },
      },
    });

    this.logger.log(`Revoked PAT ${pat.id} for user ${userId}`);
  }

  /**
   * Permanently delete one of the caller's revoked or expired tokens. An active
   * token is refused (409): revoke stays the one kill switch, so a live token
   * never disappears without a `pat:revoked` record.
   */
  async deleteToken(userId: string, tokenId: string): Promise<void> {
    const pat = await this.prisma.personalAccessToken.findFirst({
      where: { id: tokenId, userId },
    });
    if (!pat) {
      throw new NotFoundException('Token not found');
    }

    const revoked = pat.revokedAt !== null;
    if (!revoked && pat.expiresAt.getTime() > Date.now()) {
      throw new ConflictException('Revoke the token before deleting it');
    }

    await this.prisma.$transaction([
      this.prisma.personalAccessToken.delete({ where: { id: pat.id } }),
      this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action: PAT_DELETED_AUDIT_ACTION,
          targetType: PAT_AUDIT_TARGET_TYPE,
          targetId: pat.id,
          meta: { name: pat.name, reason: revoked ? 'revoked' : 'expired' },
        },
      }),
    ]);

    this.logger.log(`Deleted PAT ${pat.id} for user ${userId}`);
  }

  /**
   * Resolve a raw PAT to its owner (the same user graph the JWT strategy
   * returns) and the token id. Null when the token is unknown, revoked,
   * expired, or its owner is inactive.
   */
  async resolveToken(rawToken: string): Promise<ResolvedPat | null> {
    if (!rawToken.startsWith(PAT_TOKEN_PREFIX)) {
      return null;
    }

    const pat = await this.prisma.personalAccessToken.findUnique({
      where: { tokenHash: hashPat(rawToken) },
      include: {
        user: {
          include: {
            userRoles: {
              include: {
                role: {
                  include: {
                    rolePermissions: {
                      include: { permission: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!pat || pat.revokedAt !== null || pat.expiresAt.getTime() <= Date.now() || !pat.user.isActive) {
      return null;
    }

    // Fire-and-forget: a failed timestamp write never fails the request.
    this.prisma.personalAccessToken
      .update({ where: { id: pat.id }, data: { lastUsedAt: new Date() } })
      .catch((err: unknown) => {
        this.logger.warn(`Could not update lastUsedAt for PAT ${pat.id}: ${(err as Error)?.message ?? err}`);
      });

    return { user: pat.user, tokenId: pat.id };
  }

  /** Delete expired tokens and tokens revoked more than 30 days ago. */
  async cleanupExpiredTokens(): Promise<number> {
    const now = new Date();
    const revokedBefore = new Date(now.getTime() - REVOKED_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const result = await this.prisma.personalAccessToken.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: now } },
          { revokedAt: { not: null, lt: revokedBefore } },
        ],
      },
    });
    return result.count;
  }
}
