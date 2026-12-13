import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { OAuthClient } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { McpSettings, resolveMcpSettings } from '../common/schemas/settings.schema';
import { OAuthClientsService, ClientCredentials } from './oauth-clients.service';
import { OAuthGrantsService } from './oauth-grants.service';
import { OAuthTokensService, IssuedTokens } from './oauth-tokens.service';
import { OAuthAuditService } from './oauth-audit.service';
import { OAuthError } from './oauth-errors';
import {
  AUTHORIZATION_CODE_TTL_MS,
  IGNORED_REQUEST_SCOPES,
  PENDING_AUTHORIZATION_TTL_MS,
  SCOPES_SUPPORTED,
  SCOPE_LABELS,
  McpScope,
  isSameResource,
  isSupportedScope,
  mcpResourceUri,
  sortScopes,
  splitScopes,
} from './oauth.constants';
import { redirectHost } from './redirect-uri.util';

export type AuthorizeOutcome =
  /** Never redirect to the client: show our error page. */
  | { kind: 'error_page'; code: 'mcp_disabled' | 'invalid_client' | 'invalid_redirect_uri' }
  /** Redirect is valid but the request is bad: send the error to the client. */
  | {
      kind: 'client_error';
      redirectUri: string;
      error: 'invalid_request' | 'invalid_scope' | 'invalid_target';
      description: string;
      state?: string;
    }
  | { kind: 'consent'; requestId: string };

export interface ConsentRequestView {
  id: string;
  expiresAt: Date;
  client: { name: string; clientId: string; source: string; redirectHost: string };
  account: { email: string; displayName: string | null };
  scopes: Array<{ scope: string; label: string; previouslyGranted: boolean }>;
  coveredByExistingGrant: boolean;
}

export interface DecisionResult {
  redirectUri: string;
  params: Record<string, string>;
}

const PKCE_CHALLENGE = /^[A-Za-z0-9\-._~]{43,128}$/;
const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * OAuth 2.1 authorization server for MCP hosted clients (epic #92, MCP.2–MCP.4).
 */
@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly systemSettings: SystemSettingsService,
    private readonly clients: OAuthClientsService,
    private readonly grants: OAuthGrantsService,
    private readonly tokens: OAuthTokensService,
    private readonly audit: OAuthAuditService,
  ) {}

  get appUrl(): string {
    return this.tokens.appUrl;
  }

  async getMcpSettings(): Promise<McpSettings> {
    try {
      const settings: any = await this.systemSettings.getSettings();
      return resolveMcpSettings(settings?.mcp);
    } catch (error) {
      this.logger.warn('Could not read MCP settings; using defaults');
      return resolveMcpSettings(undefined);
    }
  }

  // ===========================================================================
  // Authorize
  // ===========================================================================

  async authorize(query: Record<string, unknown>): Promise<AuthorizeOutcome> {
    const settings = await this.getMcpSettings();
    if (!settings.enabled) return { kind: 'error_page', code: 'mcp_disabled' };

    const clientId = str(query.client_id);
    const client = await this.clients.resolveForUse(clientId, settings);
    if (!client) return { kind: 'error_page', code: 'invalid_client' };

    const redirectUri = str(query.redirect_uri);
    if (!redirectUri || !this.clients.isRedirectUriAllowed(client, redirectUri)) {
      return { kind: 'error_page', code: 'invalid_redirect_uri' };
    }

    const state = str(query.state);
    const fail = (
      error: 'invalid_request' | 'invalid_scope' | 'invalid_target',
      description: string,
    ): AuthorizeOutcome => ({ kind: 'client_error', redirectUri, error, description, state });

    if (state !== undefined && state.length > 1024) return fail('invalid_request', 'state is too long');
    if (str(query.response_type) !== 'code') {
      return fail('invalid_request', 'response_type must be code');
    }
    const codeChallenge = str(query.code_challenge);
    if (!codeChallenge || !PKCE_CHALLENGE.test(codeChallenge)) {
      return fail('invalid_request', 'A PKCE code_challenge is required');
    }
    if (str(query.code_challenge_method) !== 'S256') {
      return fail('invalid_request', 'code_challenge_method must be S256');
    }

    const requested = splitScopes(str(query.scope)).filter((s) => !IGNORED_REQUEST_SCOPES.has(s));
    const unknown = requested.filter((s) => !isSupportedScope(s));
    if (unknown.length > 0) return fail('invalid_scope', 'Unknown scope requested');
    const scopes = requested.length > 0 ? sortScopes(requested) : [...SCOPES_SUPPORTED];

    const resourceParam = query.resource;
    if (Array.isArray(resourceParam)) {
      return fail('invalid_target', 'Only one resource is supported');
    }
    const resource = str(resourceParam);
    if (resource !== undefined && !isSameResource(resource, this.appUrl)) {
      return fail('invalid_target', 'Unknown resource');
    }

    const pending = await this.prisma.oAuthPendingAuthorization.create({
      data: {
        oauthClientId: client.id,
        redirectUri,
        scopes,
        state: state ?? null,
        codeChallenge,
        codeChallengeMethod: 'S256',
        resource: mcpResourceUri(this.appUrl),
        expiresAt: new Date(Date.now() + PENDING_AUTHORIZATION_TTL_MS),
      },
    });
    return { kind: 'consent', requestId: pending.id };
  }

  // ===========================================================================
  // Consent
  // ===========================================================================

  private async loadLivePending(id: string) {
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException('Request not found');
    const pending: any = await this.prisma.oAuthPendingAuthorization.findUnique({
      where: { id },
      include: { client: true },
    });
    if (
      !pending ||
      pending.consumedAt ||
      new Date(pending.expiresAt).getTime() <= Date.now() ||
      !pending.client ||
      pending.client.disabledAt
    ) {
      throw new NotFoundException('Request not found or expired');
    }
    return pending as typeof pending & { client: OAuthClient };
  }

  async getConsentRequest(
    id: string,
    user: { id: string; email: string; displayName?: string | null; providerDisplayName?: string | null },
  ): Promise<ConsentRequestView> {
    const pending = await this.loadLivePending(id);
    const grant = await this.grants.findActive(user.id, pending.client.id);
    const granted = new Set(grant?.scopes ?? []);
    const scopes = sortScopes(pending.scopes);

    return {
      id: pending.id,
      expiresAt: pending.expiresAt,
      client: {
        name: pending.client.name,
        clientId: pending.client.clientId,
        source: pending.client.source,
        redirectHost: redirectHost(pending.redirectUri),
      },
      account: {
        email: user.email,
        displayName: user.displayName ?? user.providerDisplayName ?? null,
      },
      scopes: scopes.map((scope) => ({
        scope,
        label: SCOPE_LABELS[scope as McpScope] ?? scope,
        previouslyGranted: granted.has(scope),
      })),
      coveredByExistingGrant: !!grant && scopes.every((s) => granted.has(s)),
    };
  }

  async decide(
    id: string,
    userId: string,
    approve: boolean,
    approvedScopes?: string[],
  ): Promise<DecisionResult> {
    const pending = await this.loadLivePending(id);
    const requested = sortScopes(pending.scopes);

    let scopes = requested;
    if (approve && approvedScopes !== undefined) {
      if (
        approvedScopes.length === 0 ||
        approvedScopes.some((s) => !requested.includes(s))
      ) {
        throw new BadRequestException('scopes must be a non-empty subset of the requested scopes');
      }
      scopes = sortScopes(approvedScopes);
    }

    // Single use: only the first decision wins.
    const consumed = await this.prisma.oAuthPendingAuthorization.updateMany({
      where: { id, consumedAt: null, expiresAt: { gt: new Date() } },
      data: { consumedAt: new Date() },
    });
    if ((consumed?.count ?? 0) !== 1) throw new NotFoundException('Request not found or expired');

    const base: Record<string, string> = {};
    if (pending.state) base.state = pending.state;

    if (!approve) {
      await this.audit.record('oauth.consent_denied', userId, 'oauth_client', pending.client.id, {
        clientId: pending.client.clientId,
      });
      return {
        redirectUri: pending.redirectUri,
        params: { error: 'access_denied', error_description: 'The user denied the request', ...base },
      };
    }

    const { grant } = await this.grants.approve(
      userId,
      pending.client.id,
      scopes,
      pending.client.clientId,
    );

    // The code carries the grant's full scope set after the upsert (the union of
    // earlier and newly approved scopes), so a step-up approving only the extra
    // scope does not drop scopes granted before. The refresh path issues the same.
    const codeScopes = sortScopes(grant.scopes);

    const code = randomBytes(32).toString('base64url');
    await this.prisma.oAuthAuthorizationCode.create({
      data: {
        code,
        userId,
        clientId: pending.client.clientId,
        redirectUri: pending.redirectUri,
        scope: codeScopes.join(' '),
        codeChallenge: pending.codeChallenge,
        codeChallengeMethod: pending.codeChallengeMethod,
        resource: pending.resource,
        expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS),
        used: false,
        grantId: grant.id,
      },
    });

    return { redirectUri: pending.redirectUri, params: { code, ...base } };
  }

  // ===========================================================================
  // Token endpoint
  // ===========================================================================

  async token(body: Record<string, unknown>, authorizationHeader?: string): Promise<IssuedTokens> {
    const grantType = str(body.grant_type);
    if (!grantType) throw new OAuthError('invalid_request', 'grant_type is required');
    if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
      throw new OAuthError('unsupported_grant_type', 'Unsupported grant_type');
    }

    const settings = await this.getMcpSettings();
    if (!settings.enabled) {
      throw new OAuthError('invalid_client', 'MCP access is disabled');
    }

    const credentials: ClientCredentials = this.clients.extractCredentials(authorizationHeader, body);
    const client = await this.clients.authenticate(credentials, settings);

    const result =
      grantType === 'authorization_code'
        ? await this.exchangeAuthorizationCode(client, body)
        : await this.exchangeRefreshToken(client, body);

    await this.clients.touch(client.id);
    return result;
  }

  private async exchangeAuthorizationCode(
    client: OAuthClient,
    body: Record<string, unknown>,
  ): Promise<IssuedTokens> {
    const code = str(body.code);
    const verifier = str(body.code_verifier);
    const redirectUri = str(body.redirect_uri);
    if (!code || !verifier || !redirectUri) {
      throw new OAuthError(
        'invalid_request',
        'code, code_verifier and redirect_uri are required for authorization_code',
      );
    }
    if (code.length > 128) throw new OAuthError('invalid_grant', 'Invalid authorization code');

    const authCode = await this.prisma.oAuthAuthorizationCode.findUnique({ where: { code } });
    if (!authCode || authCode.clientId !== client.clientId) {
      throw new OAuthError('invalid_grant', 'Invalid authorization code');
    }

    if (authCode.used) {
      // Code reuse: revoke what the grant issued (RFC 6749 §4.1.2).
      if (authCode.grantId) await this.grants.revokeRefreshTokens(authCode.grantId);
      this.logger.warn(`Authorization code reuse detected for client ${client.clientId}`);
      throw new OAuthError('invalid_grant', 'Authorization code already used');
    }
    if (new Date(authCode.expiresAt).getTime() <= Date.now()) {
      throw new OAuthError('invalid_grant', 'Authorization code expired');
    }
    if (authCode.redirectUri !== redirectUri) {
      throw new OAuthError('invalid_grant', 'redirect_uri does not match');
    }
    if (!PKCE_VERIFIER.test(verifier) || !this.verifyPkce(verifier, authCode.codeChallenge)) {
      throw new OAuthError('invalid_grant', 'PKCE verification failed');
    }
    const resource = str(body.resource);
    if (resource !== undefined && !isSameResource(resource, this.appUrl)) {
      throw new OAuthError('invalid_target', 'Unknown resource');
    }
    if (!authCode.grantId) throw new OAuthError('invalid_grant', 'Invalid authorization code');

    const marked = await this.prisma.oAuthAuthorizationCode.updateMany({
      where: { id: authCode.id, used: false },
      data: { used: true },
    });
    if ((marked?.count ?? 0) !== 1) {
      await this.grants.revokeRefreshTokens(authCode.grantId);
      throw new OAuthError('invalid_grant', 'Authorization code already used');
    }

    const grant = await this.prisma.oAuthGrant.findUnique({ where: { id: authCode.grantId } });
    if (!grant || grant.revokedAt || grant.oauthClientId !== client.id) {
      throw new OAuthError('invalid_grant', 'The grant is no longer valid');
    }

    const user = await this.authService.validateJwtPayload({ sub: authCode.userId } as any);
    if (!user) throw new OAuthError('invalid_grant', 'User not found or inactive');

    const scopes = sortScopes(splitScopes(authCode.scope));
    const tokens = await this.tokens.issue(user.id, client, grant, scopes);
    await this.grants.touch(grant.id);
    return tokens;
  }

  private async exchangeRefreshToken(
    client: OAuthClient,
    body: Record<string, unknown>,
  ): Promise<IssuedTokens> {
    const raw = str(body.refresh_token);
    if (!raw) throw new OAuthError('invalid_request', 'refresh_token is required');

    const stored = await this.tokens.findRefreshToken(raw);
    if (!stored) throw new OAuthError('invalid_grant', 'Invalid refresh token');

    const grant = stored.grant;
    if (grant.oauthClientId !== client.id) {
      throw new OAuthError('invalid_grant', 'Invalid refresh token');
    }

    if (stored.rotatedAt || stored.revokedAt) {
      await this.handleRefreshReuse(grant);
      throw new OAuthError('invalid_grant', 'Invalid refresh token');
    }
    if (new Date(stored.expiresAt).getTime() <= Date.now()) {
      throw new OAuthError('invalid_grant', 'Refresh token expired');
    }
    if (grant.revokedAt) throw new OAuthError('invalid_grant', 'The grant was revoked');

    let scopes = sortScopes(grant.scopes);
    const requestedScope = str(body.scope);
    if (requestedScope !== undefined) {
      const requested = splitScopes(requestedScope).filter((s) => !IGNORED_REQUEST_SCOPES.has(s));
      if (requested.some((s) => !grant.scopes.includes(s))) {
        throw new OAuthError('invalid_scope', 'scope exceeds the grant');
      }
      if (requested.length > 0) scopes = sortScopes(requested);
    }

    const user = await this.authService.validateJwtPayload({ sub: grant.userId } as any);
    if (!user) throw new OAuthError('invalid_grant', 'User not found or inactive');

    if (!(await this.tokens.markRotated(stored.id))) {
      await this.handleRefreshReuse(grant);
      throw new OAuthError('invalid_grant', 'Invalid refresh token');
    }

    const tokens = await this.tokens.issue(user.id, client, grant, scopes);
    await this.grants.touch(grant.id);
    return tokens;
  }

  private async handleRefreshReuse(grant: {
    id: string;
    userId: string;
    oauthClientId: string;
    revokedAt: Date | null;
    client?: { clientId: string };
  }): Promise<void> {
    await this.grants.revoke(grant, 'refresh_reuse_detected');
    await this.audit.record('oauth.refresh_reuse_detected', grant.userId, 'oauth_grant', grant.id, {
      clientId: grant.client?.clientId,
    });
    this.logger.warn(`Refresh token reuse detected; grant ${grant.id} revoked`);
  }

  // ===========================================================================
  // Revocation (RFC 7009)
  // ===========================================================================

  /** Always succeeds from the caller's point of view. */
  async revoke(body: Record<string, unknown>, authorizationHeader?: string): Promise<void> {
    const token = str(body.token);
    if (!token) throw new OAuthError('invalid_request', 'token is required');

    const settings = await this.getMcpSettings();
    const credentials = this.clients.extractCredentials(authorizationHeader, body);
    const client = await this.clients.authenticate(credentials, settings);

    const stored = await this.tokens.findRefreshToken(token);
    if (!stored || stored.grant.oauthClientId !== client.id) return;

    if (str(body.token_type_hint) === 'grant') {
      await this.grants.revoke(stored.grant, 'token_revocation');
      await this.audit.record('oauth.grant_revoked', stored.grant.userId, 'oauth_grant', stored.grant.id, {
        clientId: client.clientId,
        reason: 'token_revocation',
      });
    } else {
      await this.tokens.revokeRefreshToken(stored.id);
    }
  }

  // ===========================================================================
  // Info for the settings pages
  // ===========================================================================

  async mcpInfo() {
    const settings = await this.getMcpSettings();
    return {
      enabled: settings.enabled,
      mcpUrl: mcpResourceUri(this.appUrl),
      scopes: SCOPES_SUPPORTED.map((scope) => ({ scope, label: SCOPE_LABELS[scope] })),
      allowDynamicRegistration: settings.allowDynamicRegistration,
      acceptClientMetadataDocuments: settings.acceptClientMetadataDocuments,
    };
  }

  private verifyPkce(codeVerifier: string, codeChallenge: string): boolean {
    const hash = createHash('sha256').update(codeVerifier).digest('base64url');
    return hash === codeChallenge;
  }

  /** Removes expired authorization codes and pending authorizations. */
  async cleanupExpiredCodes(): Promise<number> {
    const now = new Date();
    const codes = await this.prisma.oAuthAuthorizationCode.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    await this.prisma.oAuthPendingAuthorization
      .deleteMany({ where: { expiresAt: { lt: now } } })
      .catch(() => undefined);
    return codes.count;
  }
}
