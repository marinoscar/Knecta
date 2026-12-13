import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { McpSettings } from '../common/schemas/settings.schema';
import { OAuthAuditService } from './oauth-audit.service';
import { cleanText } from './client-metadata.service';
import { generateClientId } from './client-id.util';
import { generateClientSecret, hashClientSecret } from './client-secret.util';
import { redirectHost, redirectUriPolicyError } from './redirect-uri.util';

/** RFC 7591 §3.2.2 error. */
export class RegistrationError extends Error {
  constructor(
    public readonly error: 'invalid_redirect_uri' | 'invalid_client_metadata',
    public readonly description: string,
  ) {
    super(description);
    this.name = 'RegistrationError';
  }

  toJSON() {
    return { error: this.error, error_description: this.description };
  }
}

const SUPPORTED_GRANT_TYPES = ['authorization_code', 'refresh_token'];
const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const;
type RegistrationAuthMethod = (typeof AUTH_METHODS)[number];

export interface RegistrationResponse {
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: RegistrationAuthMethod;
  application_type?: string;
  client_uri?: string;
  logo_uri?: string;
  client_secret?: string;
  client_secret_expires_at?: number;
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    return new URL(value).protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Dynamic client registration (RFC 7591, MCP.5 #97, contract §5 and §10.4).
 * Public clients (`none`) and confidential clients (`client_secret_post` /
 * `client_secret_basic`, for Microsoft 365 Copilot) are created with source
 * `dynamic`. The secret is returned once and stored as a scrypt hash.
 */
@Injectable()
export class OAuthRegistrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: OAuthAuditService,
  ) {}

  async register(
    rawBody: unknown,
    settings: Pick<McpSettings, 'redirectHostAllowlist'>,
  ): Promise<RegistrationResponse> {
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      throw new RegistrationError('invalid_client_metadata', 'The body must be a JSON object');
    }
    const body = rawBody as Record<string, unknown>;

    // redirect_uris
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20) {
      throw new RegistrationError('invalid_redirect_uri', 'redirect_uris must list 1 to 20 addresses');
    }
    for (const uri of uris) {
      const problem = redirectUriPolicyError(uri, settings.redirectHostAllowlist ?? []);
      if (problem) throw new RegistrationError('invalid_redirect_uri', problem);
    }
    const redirectUris = [...new Set(uris as string[])];

    // token_endpoint_auth_method
    const method = (body.token_endpoint_auth_method ?? 'none') as RegistrationAuthMethod;
    if (!AUTH_METHODS.includes(method)) {
      throw new RegistrationError(
        'invalid_client_metadata',
        'token_endpoint_auth_method must be none, client_secret_post or client_secret_basic',
      );
    }
    if (body.jwks !== undefined || body.jwks_uri !== undefined) {
      throw new RegistrationError(
        'invalid_client_metadata',
        'Keys are not accepted at registration; use a client metadata document for private_key_jwt',
      );
    }

    // grant_types / response_types: only what we support is kept and echoed.
    let grantTypes = [...SUPPORTED_GRANT_TYPES];
    if (body.grant_types !== undefined) {
      if (!Array.isArray(body.grant_types) || !body.grant_types.includes('authorization_code')) {
        throw new RegistrationError('invalid_client_metadata', 'grant_types must include authorization_code');
      }
      grantTypes = SUPPORTED_GRANT_TYPES.filter((g) => (body.grant_types as unknown[]).includes(g));
    }
    if (body.response_types !== undefined) {
      if (!Array.isArray(body.response_types) || !body.response_types.includes('code')) {
        throw new RegistrationError('invalid_client_metadata', 'response_types must include code');
      }
    }
    const applicationType = body.application_type;
    if (applicationType !== undefined && applicationType !== 'web' && applicationType !== 'native') {
      throw new RegistrationError('invalid_client_metadata', 'application_type must be web or native');
    }

    const name = cleanText(body.client_name, 200) ?? redirectHost(redirectUris[0]);
    const clientUri = httpsUrl(body.client_uri);
    const logoUri = httpsUrl(body.logo_uri);
    const confidential = method !== 'none';
    const clientSecret = confidential ? generateClientSecret() : undefined;

    const metadata: Record<string, unknown> = {
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: method,
    };
    if (applicationType) metadata.application_type = applicationType;
    if (clientUri) metadata.client_uri = clientUri;
    if (logoUri) metadata.logo_uri = logoUri;
    const softwareId = cleanText(body.software_id, 200);
    if (softwareId) metadata.software_id = softwareId;

    const client = await this.prisma.oAuthClient.create({
      data: {
        clientId: generateClientId(),
        name,
        redirectUris,
        type: confidential ? 'confidential' : 'public',
        secretHash: clientSecret ? await hashClientSecret(clientSecret) : null,
        source: 'dynamic',
        metadata: metadata as Prisma.InputJsonValue,
      },
    });

    await this.audit.record('oauth.client_registered', null, 'oauth_client', client.id, {
      clientId: client.clientId,
      type: client.type,
      redirectHosts: [...new Set(redirectUris.map(redirectHost))],
    });

    const response: RegistrationResponse = {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(new Date(client.createdAt ?? Date.now()).getTime() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: ['code'],
      token_endpoint_auth_method: method,
    };
    if (applicationType) response.application_type = applicationType as string;
    if (clientUri) response.client_uri = clientUri;
    if (logoUri) response.logo_uri = logoUri;
    if (clientSecret) {
      response.client_secret = clientSecret;
      response.client_secret_expires_at = 0;
    }
    return response;
  }
}
