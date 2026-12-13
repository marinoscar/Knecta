import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'crypto';
import { OAuthClient, OAuthGrant, OAuthRefreshToken } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  DEFAULT_REFRESH_TTL_DAYS,
  MCP_TOKEN_USE,
  mcpResourceUri,
  normalizeAppUrl,
} from './oauth.constants';

/** Claims of an MCP access token (contract §4). */
export interface McpAccessTokenPayload {
  sub: string;
  token_use: typeof MCP_TOKEN_USE;
  scope: string;
  client_id: string;
  gid: string;
  aud?: string | string[];
  iss?: string;
  exp?: number;
  iat?: number;
}

export interface IssuedTokens {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * MCP access tokens (JWT, audience = the MCP resource) and opaque rotating
 * refresh tokens (MCP.4, #96).
 */
@Injectable()
export class OAuthTokensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  get appUrl(): string {
    return normalizeAppUrl(this.config.get<string>('appUrl'));
  }

  get accessTtlSeconds(): number {
    const minutes = Number(this.config.get<number>('jwt.accessTtlMinutes')) || 15;
    return minutes * 60;
  }

  get refreshTtlMs(): number {
    const days =
      Number(this.config.get<string>('OAUTH_REFRESH_TTL_DAYS')) || DEFAULT_REFRESH_TTL_DAYS;
    return days * 24 * 60 * 60 * 1000;
  }

  async signAccessToken(
    userId: string,
    client: Pick<OAuthClient, 'clientId'>,
    grant: Pick<OAuthGrant, 'id'>,
    scopes: string[],
  ): Promise<string> {
    const payload: McpAccessTokenPayload = {
      sub: userId,
      token_use: MCP_TOKEN_USE,
      scope: scopes.join(' '),
      client_id: client.clientId,
      gid: grant.id,
    };
    return this.jwtService.signAsync(payload, {
      secret: this.config.get<string>('jwt.secret'),
      expiresIn: this.accessTtlSeconds,
      audience: mcpResourceUri(this.appUrl),
      issuer: this.appUrl,
    });
  }

  /** Create a new opaque refresh token for the grant; returns the raw value. */
  async createRefreshToken(grantId: string): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    await this.prisma.oAuthRefreshToken.create({
      data: {
        grantId,
        tokenHash: hashRefreshToken(raw),
        expiresAt: new Date(Date.now() + this.refreshTtlMs),
      },
    });
    return raw;
  }

  async issue(
    userId: string,
    client: Pick<OAuthClient, 'clientId'>,
    grant: Pick<OAuthGrant, 'id'>,
    scopes: string[],
  ): Promise<IssuedTokens> {
    const [accessToken, refreshToken] = await Promise.all([
      this.signAccessToken(userId, client, grant, scopes),
      this.createRefreshToken(grant.id),
    ]);
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: this.accessTtlSeconds,
      refresh_token: refreshToken,
      scope: scopes.join(' '),
    };
  }

  async findRefreshToken(
    raw: string,
  ): Promise<(OAuthRefreshToken & { grant: OAuthGrant & { client: OAuthClient } }) | null> {
    if (!raw || raw.length > 512) return null;
    return (await this.prisma.oAuthRefreshToken.findUnique({
      where: { tokenHash: hashRefreshToken(raw) },
      include: { grant: { include: { client: true } } },
    })) as any;
  }

  /**
   * Mark a refresh token rotated. Returns false when another request already
   * rotated or revoked it (treated as reuse by the caller).
   */
  async markRotated(id: string): Promise<boolean> {
    const result = await this.prisma.oAuthRefreshToken.updateMany({
      where: { id, rotatedAt: null, revokedAt: null },
      data: { rotatedAt: new Date() },
    });
    return (result?.count ?? 0) === 1;
  }

  async revokeRefreshToken(id: string): Promise<void> {
    await this.prisma.oAuthRefreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
