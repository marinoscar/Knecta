import { Inject, Injectable, Logger } from '@nestjs/common';
import { OAuthClient, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { McpSettings } from '../common/schemas/settings.schema';
import { redirectUriPolicyError } from './redirect-uri.util';
import {
  SafeFetchError,
  SafeFetchTransport,
  cacheLifetimeMs,
  safeFetchJson,
} from './ssrf/safe-fetch';

/** DI token for the transport behind document and JWKS fetches (tests replace it). */
export const SAFE_FETCH_TRANSPORT = Symbol('SAFE_FETCH_TRANSPORT');

export const METADATA_CACHE_MIN_MS = 5 * 60 * 1000;
export const METADATA_CACHE_MAX_MS = 24 * 60 * 60 * 1000;

/** Auth methods a metadata-document client may declare (contract §10.3). */
export type MetadataDocumentAuthMethod = 'none' | 'private_key_jwt';

export interface JsonWebKeySetLike {
  keys: Array<Record<string, unknown>>;
}

/** Document fields we keep (no secrets can be in a public document; we drop unknown fields anyway). */
const KEPT_FIELDS = [
  'client_id',
  'client_name',
  'client_uri',
  'logo_uri',
  'redirect_uris',
  'grant_types',
  'response_types',
  'token_endpoint_auth_method',
  'token_endpoint_auth_methods_supported',
  'token_endpoint_auth_signing_alg',
  'jwks_uri',
  'jwks',
  'application_type',
  'scope',
  'software_id',
  'software_version',
] as const;

export class ClientMetadataDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClientMetadataDocumentError';
  }
}

/**
 * A `client_id` that is an https URL with a path names a client metadata
 * document (draft-ietf-oauth-client-id-metadata-document).
 */
export function isMetadataDocumentClientId(clientId: string | null | undefined): boolean {
  if (!clientId || clientId.length > 1024) return false;
  try {
    const u = new URL(clientId);
    return (
      u.protocol === 'https:' &&
      !!u.hostname &&
      u.pathname !== '/' &&
      u.pathname.length > 1 &&
      !u.hash &&
      !u.username &&
      !u.password
    );
  } catch {
    return false;
  }
}

/** Plain text, no control characters, at most `max` characters. */
export function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, '').trim();
  return text ? text.slice(0, max) : null;
}

/** The method a metadata-document client authenticates with at the token endpoint. */
export function metadataDocumentAuthMethod(client: Pick<OAuthClient, 'metadata'>): MetadataDocumentAuthMethod {
  const m = (client.metadata as Record<string, unknown> | null)?.token_endpoint_auth_method;
  return m === 'private_key_jwt' ? 'private_key_jwt' : 'none';
}

/**
 * Client metadata documents (MCP.5, #97): an unregistered https `client_id`
 * is fetched on the server under the SSRF rules, validated, and cached in
 * `oauth_clients` (source `metadata_document`) for as long as its HTTP cache
 * headers say (5 min to 24 h). An expired row is refreshed on next use.
 */
@Injectable()
export class ClientMetadataDocumentsService {
  private readonly logger = new Logger(ClientMetadataDocumentsService.name);
  private readonly jwksCache = new Map<string, { jwks: JsonWebKeySetLike; expiresAt: number }>();
  private readonly inflight = new Map<string, Promise<OAuthClient | null>>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SAFE_FETCH_TRANSPORT) private readonly transport: SafeFetchTransport,
  ) {}

  /**
   * The client for a metadata-document `client_id`, fetching or refreshing the
   * document when needed. Null when the setting is off, the client is
   * disabled, or the document is missing, unreachable or invalid.
   */
  async resolve(clientId: string, settings: McpSettings): Promise<OAuthClient | null> {
    const existing = await this.prisma.oAuthClient.findUnique({ where: { clientId } });
    if (existing) {
      if (existing.disabledAt) return null;
      // An admin row under this id is not a document client.
      if (existing.source !== 'metadata_document') return existing;
    }
    if (!settings.acceptClientMetadataDocuments) return null;
    if (!isMetadataDocumentClientId(clientId)) return null;
    if (
      existing?.metadataExpiresAt &&
      new Date(existing.metadataExpiresAt).getTime() > Date.now()
    ) {
      return existing;
    }

    // One fetch per client id at a time.
    const running = this.inflight.get(clientId);
    if (running) return running;
    const task = this.refresh(clientId, existing, settings).finally(() =>
      this.inflight.delete(clientId),
    );
    this.inflight.set(clientId, task);
    return task;
  }

  private async refresh(
    clientId: string,
    existing: OAuthClient | null,
    settings: McpSettings,
  ): Promise<OAuthClient | null> {
    let doc: Record<string, unknown>;
    let lifetimeMs: number;
    try {
      const result = await safeFetchJson(clientId, this.transport);
      doc = result.json;
      lifetimeMs = cacheLifetimeMs(result.headers, METADATA_CACHE_MIN_MS, METADATA_CACHE_MAX_MS);
    } catch (error) {
      const code = error instanceof SafeFetchError ? error.code : 'network_error';
      if (existing) {
        // Keep the last good document while its host is unreachable.
        this.logger.warn(`Client metadata document refresh failed (${code}); using the cached copy`);
        return existing;
      }
      this.logger.warn(`Client metadata document refused (${code})`);
      return null;
    }

    let validated: ReturnType<ClientMetadataDocumentsService['validate']>;
    try {
      validated = this.validate(clientId, doc, settings);
    } catch (error) {
      this.logger.warn(
        `Client metadata document invalid: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return null;
    }

    const data = {
      name: validated.name,
      redirectUris: validated.redirectUris,
      type: validated.authMethod === 'private_key_jwt' ? 'confidential' : 'public',
      metadata: validated.metadata as Prisma.InputJsonValue,
      metadataExpiresAt: new Date(Date.now() + lifetimeMs),
    };
    // A new document may change keys: drop the cached JWKS.
    if (typeof validated.metadata.jwks_uri === 'string') {
      this.jwksCache.delete(validated.metadata.jwks_uri);
    }
    const row = await this.prisma.oAuthClient.upsert({
      where: { clientId },
      create: { clientId, source: 'metadata_document', secretHash: null, ...data },
      update: data,
    });
    if (row?.disabledAt) return null;
    return row;
  }

  /** Validate a fetched document. Throws ClientMetadataDocumentError. */
  validate(
    clientId: string,
    doc: Record<string, unknown>,
    settings: Pick<McpSettings, 'redirectHostAllowlist'>,
  ): {
    name: string;
    redirectUris: string[];
    authMethod: MetadataDocumentAuthMethod;
    metadata: Record<string, unknown>;
  } {
    if (doc.client_id !== clientId) {
      throw new ClientMetadataDocumentError('client_id in the document does not equal its URL');
    }
    const uris = doc.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20) {
      throw new ClientMetadataDocumentError('redirect_uris must list 1 to 20 addresses');
    }
    for (const uri of uris) {
      const problem = redirectUriPolicyError(uri, settings.redirectHostAllowlist ?? []);
      if (problem) throw new ClientMetadataDocumentError(problem);
    }
    if ('client_secret' in doc || 'client_secret_expires_at' in doc) {
      throw new ClientMetadataDocumentError('A metadata document must not contain a client secret');
    }
    const method = doc.token_endpoint_auth_method ?? 'none';
    if (method !== 'none' && method !== 'private_key_jwt') {
      throw new ClientMetadataDocumentError('token_endpoint_auth_method must be none or private_key_jwt');
    }
    if (method === 'private_key_jwt') {
      const jwksUri = doc.jwks_uri;
      const jwks = doc.jwks as JsonWebKeySetLike | undefined;
      if (jwksUri !== undefined) {
        if (typeof jwksUri !== 'string' || !/^https:\/\//i.test(jwksUri)) {
          throw new ClientMetadataDocumentError('jwks_uri must be an https URL');
        }
      } else if (!jwks || !Array.isArray(jwks.keys) || jwks.keys.length === 0) {
        throw new ClientMetadataDocumentError('private_key_jwt needs jwks_uri or jwks');
      }
    }
    if (doc.grant_types !== undefined) {
      if (!Array.isArray(doc.grant_types) || !doc.grant_types.includes('authorization_code')) {
        throw new ClientMetadataDocumentError('grant_types must include authorization_code');
      }
    }
    if (doc.response_types !== undefined) {
      if (!Array.isArray(doc.response_types) || !doc.response_types.includes('code')) {
        throw new ClientMetadataDocumentError('response_types must include code');
      }
    }

    const metadata: Record<string, unknown> = {};
    for (const key of KEPT_FIELDS) {
      if (doc[key] !== undefined) metadata[key] = doc[key];
    }
    metadata.token_endpoint_auth_method = method;
    const name = cleanText(doc.client_name, 200) ?? new URL(clientId).host;
    return { name, redirectUris: uris as string[], authMethod: method, metadata };
  }

  /**
   * The keys a `private_key_jwt` metadata-document client signs with: the
   * document's inline `jwks`, or its `jwks_uri` fetched under the SSRF rules
   * and cached per its cache headers.
   */
  async getJwks(
    client: Pick<OAuthClient, 'metadata'>,
    options: { forceRefresh?: boolean } = {},
  ): Promise<JsonWebKeySetLike> {
    const metadata = (client.metadata ?? {}) as Record<string, unknown>;
    const inline = metadata.jwks as JsonWebKeySetLike | undefined;
    const uri = metadata.jwks_uri;
    if (typeof uri !== 'string') {
      if (inline && Array.isArray(inline.keys)) return inline;
      throw new ClientMetadataDocumentError('The client has no keys');
    }
    const cached = this.jwksCache.get(uri);
    if (!options.forceRefresh && cached && cached.expiresAt > Date.now()) return cached.jwks;

    const result = await safeFetchJson(uri, this.transport);
    const keys = (result.json as unknown as JsonWebKeySetLike).keys;
    if (!Array.isArray(keys)) throw new ClientMetadataDocumentError('The JWKS has no keys');
    const jwks = { keys: keys.filter((k) => k && typeof k === 'object') };
    this.jwksCache.set(uri, {
      jwks,
      expiresAt:
        Date.now() + cacheLifetimeMs(result.headers, METADATA_CACHE_MIN_MS, METADATA_CACHE_MAX_MS),
    });
    if (this.jwksCache.size > 500) {
      const oldest = this.jwksCache.keys().next().value;
      if (oldest !== undefined) this.jwksCache.delete(oldest);
    }
    return jwks;
  }
}
