import { Injectable, Logger } from '@nestjs/common';
import { OAuthClient } from '@prisma/client';
import { createLocalJWKSet, decodeProtectedHeader, errors as joseErrors, jwtVerify } from 'jose';
import { ClientMetadataDocumentsService } from './client-metadata.service';
import { OAuthTokensService } from './oauth-tokens.service';
import { OAuthError } from './oauth-errors';

export const CLIENT_ASSERTION_TYPE_JWT_BEARER =
  'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
export const CLIENT_ASSERTION_ALGORITHMS = ['RS256', 'ES256'];

/** An assertion may not be valid for longer than this (contract §10.3). */
const MAX_ASSERTION_LIFETIME_S = 5 * 60;
const CLOCK_TOLERANCE_S = 30;
/** A forced JWKS refresh (unknown key id) at most this often per client. */
const FORCED_REFRESH_INTERVAL_MS = 60 * 1000;

/**
 * `private_key_jwt` client authentication (RFC 7523) for metadata-document
 * clients (contract §10.3). Checks the signature (RS256 or ES256) against the
 * document's keys, `iss` = `sub` = client_id, `aud` = the token endpoint or the
 * issuer, `exp` within 5 minutes, and that `jti` is used once.
 */
@Injectable()
export class ClientAssertionService {
  private readonly logger = new Logger(ClientAssertionService.name);
  /** jti → expiry (ms). Kept until the assertion expires. */
  private readonly seenJti = new Map<string, number>();
  private readonly lastForcedRefresh = new Map<string, number>();

  constructor(
    private readonly metadataDocs: ClientMetadataDocumentsService,
    private readonly tokens: OAuthTokensService,
  ) {}

  get tokenEndpoint(): string {
    return `${this.tokens.appUrl}/api/oauth/token`;
  }

  async verify(
    client: Pick<OAuthClient, 'clientId' | 'metadata'>,
    assertion: string | undefined,
    assertionType: string | undefined,
  ): Promise<void> {
    const fail = (reason: string): never => {
      this.logger.warn(`Client assertion refused: ${reason}`);
      throw new OAuthError('invalid_client', 'Client authentication failed');
    };

    if (assertionType !== CLIENT_ASSERTION_TYPE_JWT_BEARER) fail('unsupported client_assertion_type');
    if (!assertion || assertion.length > 8192) fail('missing or oversized assertion');

    let alg: string | undefined;
    try {
      alg = decodeProtectedHeader(assertion!).alg;
    } catch {
      fail('malformed assertion');
    }
    if (!alg || !CLIENT_ASSERTION_ALGORITHMS.includes(alg)) fail('unsupported algorithm');

    const verifyWith = async (forceRefresh: boolean) => {
      const jwks = await this.metadataDocs.getJwks(client, { forceRefresh });
      return jwtVerify(assertion!, createLocalJWKSet(jwks as any), {
        algorithms: CLIENT_ASSERTION_ALGORITHMS,
        issuer: client.clientId,
        subject: client.clientId,
        audience: [this.tokenEndpoint, this.tokens.appUrl],
        clockTolerance: CLOCK_TOLERANCE_S,
        requiredClaims: ['exp', 'jti', 'iss', 'sub', 'aud'],
      });
    };

    let payload: { exp?: number; jti?: string };
    try {
      payload = (await verifyWith(false)).payload;
    } catch (error) {
      if (error instanceof joseErrors.JWKSNoMatchingKey && this.mayForceRefresh(client.clientId)) {
        // The client may have rotated its keys.
        try {
          payload = (await verifyWith(true)).payload;
        } catch (retryError) {
          return fail(describe(retryError));
        }
      } else {
        return fail(describe(error));
      }
    }

    const now = Math.floor(Date.now() / 1000);
    const exp = payload.exp!;
    if (exp - now > MAX_ASSERTION_LIFETIME_S + CLOCK_TOLERANCE_S) fail('exp too far in the future');
    const jti = payload.jti;
    if (typeof jti !== 'string' || !jti || jti.length > 256) fail('missing jti');

    this.pruneJti();
    const key = `${client.clientId}\u0000${jti}`;
    if (this.seenJti.has(key)) fail('jti replay');
    this.seenJti.set(key, (exp + CLOCK_TOLERANCE_S) * 1000);
  }

  private mayForceRefresh(clientId: string): boolean {
    const last = this.lastForcedRefresh.get(clientId) ?? 0;
    if (Date.now() - last < FORCED_REFRESH_INTERVAL_MS) return false;
    this.lastForcedRefresh.set(clientId, Date.now());
    return true;
  }

  private pruneJti(): void {
    const now = Date.now();
    for (const [key, expiresAt] of this.seenJti) {
      if (expiresAt <= now) this.seenJti.delete(key);
    }
  }
}

function describe(error: unknown): string {
  if (error instanceof joseErrors.JOSEError) return error.code;
  return error instanceof Error ? error.name : 'unknown';
}
