import { Injectable } from '@nestjs/common';
import { OAuthClient } from '@prisma/client';
import { decodeJwt } from 'jose';
import { PrismaService } from '../prisma/prisma.service';
import { McpSettings, resolveMcpSettings } from '../common/schemas/settings.schema';
import { findMatchingRedirectUri } from './redirect-uri.util';
import { verifyClientSecret } from './client-secret.util';
import { OAuthError } from './oauth-errors';
import {
  ClientMetadataDocumentsService,
  isMetadataDocumentClientId,
  metadataDocumentAuthMethod,
} from './client-metadata.service';
import { ClientAssertionService } from './client-assertion.service';

export interface ClientCredentials {
  clientId?: string;
  clientSecret?: string;
  /** How the secret arrived, for the public/confidential checks. */
  method: 'none' | 'client_secret_basic' | 'client_secret_post' | 'private_key_jwt';
  /** `private_key_jwt` only. */
  clientAssertion?: string;
  clientAssertionType?: string;
}

/**
 * OAuth client registry (MCP.2, #94). Clients are rows in `oauth_clients`;
 * a disabled client is treated as unknown everywhere.
 */
@Injectable()
export class OAuthClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly metadataDocs: ClientMetadataDocumentsService,
    private readonly assertions: ClientAssertionService,
  ) {}

  /**
   * The client to use for `client_id` at the authorize, token and revocation
   * endpoints: a registered, enabled client, or (for an https `client_id`) a
   * client metadata document, fetched or refreshed when needed (MCP.5).
   */
  async resolveForUse(
    clientId: string | undefined | null,
    settings: McpSettings = resolveMcpSettings(undefined),
  ): Promise<OAuthClient | null> {
    if (!clientId || clientId.length > 1024) return null;
    if (isMetadataDocumentClientId(clientId)) {
      return this.metadataDocs.resolve(clientId, settings);
    }
    return this.findActiveByClientId(clientId);
  }

  async findActiveByClientId(clientId: string | undefined | null): Promise<OAuthClient | null> {
    if (!clientId || clientId.length > 1024) return null;
    const client = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    if (!client || client.disabledAt) return null;
    return client;
  }

  isRedirectUriAllowed(client: Pick<OAuthClient, 'redirectUris'>, redirectUri: string | undefined | null): boolean {
    return findMatchingRedirectUri(client.redirectUris ?? [], redirectUri);
  }

  /**
   * Extract client credentials from a token/revocation request: HTTP Basic
   * (`client_secret_basic`) or body (`client_secret_post`), or `client_id` only.
   */
  extractCredentials(
    authorizationHeader: string | undefined,
    body: Record<string, unknown>,
  ): ClientCredentials {
    const bodyId = typeof body.client_id === 'string' ? body.client_id : undefined;
    const bodySecret = typeof body.client_secret === 'string' ? body.client_secret : undefined;

    if (body.client_assertion !== undefined || body.client_assertion_type !== undefined) {
      if (bodySecret || (authorizationHeader && /^basic\s+/i.test(authorizationHeader))) {
        throw new OAuthError('invalid_request', 'Use one client authentication method');
      }
      const assertion = typeof body.client_assertion === 'string' ? body.client_assertion : undefined;
      let clientId = bodyId;
      if (!clientId && assertion) {
        // RFC 7523 §3: client_id may be omitted; it is the assertion's subject.
        try {
          const claims = decodeJwt(assertion);
          clientId = typeof claims.sub === 'string' ? claims.sub : undefined;
        } catch {
          clientId = undefined;
        }
      }
      return {
        clientId,
        method: 'private_key_jwt',
        clientAssertion: assertion,
        clientAssertionType:
          typeof body.client_assertion_type === 'string' ? body.client_assertion_type : undefined,
      };
    }

    if (authorizationHeader && /^basic\s+/i.test(authorizationHeader)) {
      if (bodySecret) {
        throw new OAuthError('invalid_request', 'Use one client authentication method');
      }
      let decoded: string;
      try {
        decoded = Buffer.from(authorizationHeader.replace(/^basic\s+/i, ''), 'base64').toString('utf8');
      } catch {
        throw new OAuthError('invalid_client', 'Malformed client credentials');
      }
      const idx = decoded.indexOf(':');
      if (idx < 0) throw new OAuthError('invalid_client', 'Malformed client credentials');
      const id = safeDecode(decoded.slice(0, idx));
      const secret = safeDecode(decoded.slice(idx + 1));
      if (bodyId && bodyId !== id) {
        throw new OAuthError('invalid_client', 'client_id does not match the credentials');
      }
      return { clientId: id, clientSecret: secret, method: 'client_secret_basic' };
    }

    if (bodySecret) {
      return { clientId: bodyId, clientSecret: bodySecret, method: 'client_secret_post' };
    }
    return { clientId: bodyId, method: 'none' };
  }

  /**
   * Authenticate the client at the token endpoint.
   * Public clients send `client_id` only; confidential clients must send a
   * secret that matches the stored hash. Disabled or unknown → invalid_client.
   */
  async authenticate(
    credentials: ClientCredentials,
    settings: McpSettings = resolveMcpSettings(undefined),
  ): Promise<OAuthClient> {
    if (!credentials.clientId) {
      throw new OAuthError('invalid_client', 'Client authentication failed');
    }
    const client = await this.resolveForUse(credentials.clientId, settings);
    if (!client) {
      throw new OAuthError('invalid_client', 'Client authentication failed');
    }

    if (client.source === 'metadata_document') {
      // Only the method the document declares (contract §10.3).
      if (metadataDocumentAuthMethod(client) === 'private_key_jwt') {
        if (credentials.method !== 'private_key_jwt') {
          throw new OAuthError('invalid_client', 'Client authentication failed');
        }
        await this.assertions.verify(
          client,
          credentials.clientAssertion,
          credentials.clientAssertionType,
        );
        return client;
      }
      if (credentials.method !== 'none') {
        throw new OAuthError('invalid_client', 'Client authentication failed');
      }
      return client;
    }

    // private_key_jwt is for metadata-document clients only.
    if (credentials.method === 'private_key_jwt') {
      throw new OAuthError('invalid_client', 'Client authentication failed');
    }

    if (client.type === 'confidential') {
      if (credentials.method === 'none' || !credentials.clientSecret) {
        throw new OAuthError('invalid_client', 'Client authentication failed');
      }
      const ok = await verifyClientSecret(credentials.clientSecret, client.secretHash);
      if (!ok) throw new OAuthError('invalid_client', 'Client authentication failed');
      return client;
    }

    // Public client: must not present a secret.
    if (credentials.method !== 'none') {
      throw new OAuthError('invalid_client', 'Client authentication failed');
    }
    return client;
  }

  async touch(oauthClientId: string): Promise<void> {
    await this.prisma.oAuthClient
      .update({ where: { id: oauthClientId }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}
