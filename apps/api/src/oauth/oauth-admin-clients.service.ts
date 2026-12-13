import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { OAuthClient } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OAuthAuditService } from './oauth-audit.service';
import { OAuthGrantsService } from './oauth-grants.service';
import { generateClientId } from './client-id.util';
import { generateClientSecret, hashClientSecret } from './client-secret.util';
import { redirectUriPolicyError } from './redirect-uri.util';

export interface AdminClientView {
  id: string;
  clientId: string;
  name: string;
  type: string;
  source: string;
  redirectUris: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  disabledAt: Date | null;
  activeGrantCount: number;
}

export interface CreateClientInput {
  name: string;
  redirectUris: string[];
  type: 'public' | 'confidential';
}

export interface UpdateClientInput {
  name?: string;
  redirectUris?: string[];
  disabled?: boolean;
}

/**
 * Admin management of OAuth clients (MCP.6 #98, API part of MCP.9 #101).
 * Secrets are shown once and stored as scrypt hashes. Disabling a client
 * revokes every active grant (each emits the grant-revoked event, which
 * closes that grant's MCP sessions).
 */
@Injectable()
export class OAuthAdminClientsService {
  private readonly logger = new Logger(OAuthAdminClientsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly grants: OAuthGrantsService,
    private readonly audit: OAuthAuditService,
  ) {}

  async list(filter: { source?: string; includeDisabled?: boolean } = {}): Promise<AdminClientView[]> {
    const where: Record<string, unknown> = {};
    if (filter.source) where.source = filter.source;
    if (!filter.includeDisabled) where.disabledAt = null;
    const rows = await this.prisma.oAuthClient.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { grants: { where: { revokedAt: null } } } } },
    });
    return (rows ?? []).map((row: any) => this.view(row, row._count?.grants ?? 0));
  }

  async create(
    input: CreateClientInput,
    actorUserId: string,
  ): Promise<{ client: AdminClientView; clientSecret?: string }> {
    const redirectUris = this.checkRedirectUris(input.redirectUris);
    const clientSecret = input.type === 'confidential' ? generateClientSecret() : undefined;
    const row = await this.prisma.oAuthClient.create({
      data: {
        clientId: generateClientId(),
        name: input.name.trim(),
        redirectUris,
        type: input.type,
        secretHash: clientSecret ? await hashClientSecret(clientSecret) : null,
        source: 'admin',
        createdById: actorUserId,
      },
    });
    await this.audit.record('oauth.client_created', actorUserId, 'oauth_client', row.id, {
      clientId: row.clientId,
      type: row.type,
    });
    return clientSecret
      ? { client: this.view(row, 0), clientSecret }
      : { client: this.view(row, 0) };
  }

  async update(id: string, input: UpdateClientInput, actorUserId: string): Promise<AdminClientView> {
    const client = await this.findOrThrow(id);
    if (
      client.source === 'metadata_document' &&
      (input.name !== undefined || input.redirectUris !== undefined)
    ) {
      throw new BadRequestException(
        'The name and return addresses of a metadata-document client come from its document',
      );
    }

    const data: Record<string, unknown> = {};
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.redirectUris !== undefined) data.redirectUris = this.checkRedirectUris(input.redirectUris);

    const disabling = input.disabled === true && !client.disabledAt;
    const enabling = input.disabled === false && !!client.disabledAt;
    if (disabling) data.disabledAt = new Date();
    if (enabling) data.disabledAt = null;

    let updated = client;
    if (Object.keys(data).length > 0) {
      updated = await this.prisma.oAuthClient.update({ where: { id }, data });
    }

    let revoked = 0;
    if (disabling) revoked = await this.revokeAllGrants(client);

    const changed = Object.keys(data).filter((k) => k !== 'disabledAt');
    if (disabling) {
      await this.audit.record('oauth.client_disabled', actorUserId, 'oauth_client', id, {
        clientId: client.clientId,
        revokedGrants: revoked,
      });
    }
    if (changed.length > 0 || enabling) {
      await this.audit.record('oauth.client_updated', actorUserId, 'oauth_client', id, {
        clientId: client.clientId,
        fields: enabling ? [...changed, 'enabled'] : changed,
      });
    }
    return this.view(updated, await this.activeGrantCount(id));
  }

  async rotateSecret(id: string, actorUserId: string): Promise<{ clientSecret: string }> {
    const client = await this.findOrThrow(id);
    if (client.type !== 'confidential' || client.source === 'metadata_document') {
      throw new BadRequestException('Only confidential clients with a secret can rotate it');
    }
    const clientSecret = generateClientSecret();
    await this.prisma.oAuthClient.update({
      where: { id },
      data: { secretHash: await hashClientSecret(clientSecret) },
    });
    await this.audit.record('oauth.client_secret_rotated', actorUserId, 'oauth_client', id, {
      clientId: client.clientId,
    });
    return { clientSecret };
  }

  private async revokeAllGrants(client: OAuthClient): Promise<number> {
    const grants = await this.prisma.oAuthGrant.findMany({
      where: { oauthClientId: client.id, revokedAt: null },
    });
    for (const grant of grants ?? []) {
      await this.grants.revoke(grant, 'client_disabled');
      await this.audit.record('oauth.grant_revoked', grant.userId, 'oauth_grant', grant.id, {
        clientId: client.clientId,
        reason: 'client_disabled',
      });
    }
    if (grants?.length) {
      this.logger.log(`Revoked ${grants.length} grant(s) of a disabled client`);
    }
    return grants?.length ?? 0;
  }

  private async activeGrantCount(oauthClientId: string): Promise<number> {
    const count = await this.prisma.oAuthGrant.count({
      where: { oauthClientId, revokedAt: null },
    });
    return typeof count === 'number' ? count : 0;
  }

  private async findOrThrow(id: string): Promise<OAuthClient> {
    const client = await this.prisma.oAuthClient.findUnique({ where: { id } });
    if (!client) throw new NotFoundException('Client not found');
    return client;
  }

  private checkRedirectUris(uris: string[]): string[] {
    const unique = [...new Set(uris.map((u) => u.trim()).filter(Boolean))];
    if (unique.length === 0 || unique.length > 20) {
      throw new BadRequestException('Enter 1 to 20 return addresses');
    }
    for (const uri of unique) {
      // Admins are trusted: the host allowlist is for self-registered clients.
      const problem = redirectUriPolicyError(uri);
      if (problem) throw new BadRequestException(problem);
    }
    return unique;
  }

  private view(row: OAuthClient, activeGrantCount: number): AdminClientView {
    return {
      id: row.id,
      clientId: row.clientId,
      name: row.name,
      type: row.type,
      source: row.source,
      redirectUris: row.redirectUris ?? [],
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt ?? null,
      disabledAt: row.disabledAt ?? null,
      activeGrantCount,
    };
  }
}
