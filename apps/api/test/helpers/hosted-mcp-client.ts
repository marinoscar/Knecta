import request from 'supertest';
import { createHash, randomBytes, randomInt, randomUUID } from 'crypto';
import { SignJWT, exportJWK, generateKeyPair, KeyLike } from 'jose';
import { authHeader, TestUser } from './auth-mock.helper';
import { FakeFetchTransport } from './fake-fetch-transport';
import {
  initializeRpc,
  initializedNotification,
  mcpPost,
  McpRpcResponse,
  toolCallRpc,
  toolsListRpc,
} from './mcp-rpc.helper';

export const ALL_SCOPES = ['ontologies:read', 'data_agent:read', 'data_agent:write'];
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

export type ProfileName = 'claude' | 'claude-code' | 'chatgpt' | 'copilot-studio' | 'm365-copilot';
export type AuthMethod = 'none' | 'client_secret_post' | 'client_secret_basic' | 'private_key_jwt';
export type StepUpStyle = 'http-403' | 'tool-result';

/** What a product does that the server can tell apart. */
export interface HostedClientProfile {
  name: ProfileName;
  displayName: string;
  authMethod: AuthMethod;
  stepUp: StepUpStyle;
  /** Reads per-tool `_meta.securitySchemes` from tools/list (ChatGPT). */
  readsSecuritySchemes: boolean;
  /** Return address for one connection (loopback clients pick a new port each time). */
  redirectUri(): string;
  /** How the client gets its client_id. */
  registration: 'metadata_document' | 'dynamic' | 'admin';
  /** Document URL for metadata_document clients. */
  documentUrl?: string;
}

export const PROFILES: Record<ProfileName, HostedClientProfile> = {
  claude: {
    name: 'claude',
    displayName: 'Claude',
    authMethod: 'none',
    stepUp: 'http-403',
    readsSecuritySchemes: false,
    registration: 'metadata_document',
    documentUrl: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    redirectUri: () => 'https://claude.ai/api/mcp/auth_callback',
  },
  'claude-code': {
    name: 'claude-code',
    displayName: 'Claude Code',
    authMethod: 'none',
    stepUp: 'http-403',
    readsSecuritySchemes: false,
    registration: 'dynamic',
    redirectUri: () => `http://127.0.0.1:${randomInt(20000, 60000)}/callback`,
  },
  chatgpt: {
    name: 'chatgpt',
    displayName: 'ChatGPT',
    authMethod: 'private_key_jwt',
    stepUp: 'tool-result',
    readsSecuritySchemes: true,
    registration: 'metadata_document',
    documentUrl: 'https://chatgpt.com/oauth/client.json',
    redirectUri: () => 'https://chatgpt.com/connector_platform_oauth_redirect',
  },
  'copilot-studio': {
    name: 'copilot-studio',
    displayName: 'Copilot Studio',
    authMethod: 'client_secret_post',
    stepUp: 'http-403',
    readsSecuritySchemes: false,
    registration: 'admin',
    redirectUri: () => 'https://global.consent.azure-apim.net/redirect/test-connector',
  },
  'm365-copilot': {
    name: 'm365-copilot',
    displayName: 'Microsoft 365 Copilot',
    authMethod: 'client_secret_basic',
    stepUp: 'http-403',
    readsSecuritySchemes: false,
    registration: 'dynamic',
    redirectUri: () => 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect',
  },
};

export interface Timing {
  label: string;
  ms: number;
}

export interface TokenSet {
  access_token: string;
  refresh_token: string;
  scope: string;
  expires_in: number;
  token_type: string;
}

export interface AuthorizationOutcome {
  /** Set when the server sent the browser to the consent page. */
  requestId?: string;
  /** Set when the server sent the browser to the error page. */
  errorCode?: string;
  /** Set when the server redirected to the client with an error. */
  clientError?: { error: string; description?: string; iss: string | null; state: string | null };
  location: string;
}

export interface HostedClientDeps {
  server: any;
  appUrl: string;
  /** Maps a vendor document or JWKS URL to a body, served through the SSRF-checked fetcher. */
  fake: FakeFetchTransport;
  /** The signed-in test user (web token). */
  user: TestUser;
  /** Admin web token, used only by the `admin` registration (Copilot Studio). */
  admin?: TestUser;
}

/**
 * A scripted MCP client that knows only the MCP URL and discovers everything
 * else, like a hosted product: 401 challenge → protected-resource metadata →
 * authorization-server metadata → registration (or document, or given
 * credentials) → authorize → consent → code → token. HTTP goes through
 * supertest; the SSRF fetcher is stood in for by the fake transport.
 */
export class HostedMcpClient {
  readonly timings: Timing[] = [];
  readonly mcpUrl: string;
  clientId!: string;
  clientSecret?: string;
  asMetadata!: Record<string, any>;
  protectedResource!: Record<string, any>;
  challenge!: string;
  sessionId?: string;
  tokens?: TokenSet;
  lastConsentView?: Awaited<ReturnType<HostedMcpClient['consentView']>>;
  lastRedirectUri?: string;
  private registeredRedirect?: string;
  private keyPair?: { publicKey: KeyLike; privateKey: KeyLike };

  constructor(
    readonly profile: HostedClientProfile,
    private readonly deps: HostedClientDeps,
  ) {
    this.mcpUrl = `${deps.appUrl}/api/data-agent/mcp`;
  }

  private http() {
    return request(this.deps.server);
  }

  /** Path for a URL on this app; `/.well-known/*` is routed like nginx does. */
  private path(url: string): string {
    const u = new URL(url);
    expectSame(u.origin, this.deps.appUrl, `URL ${url} is not on the app origin`);
    const p = u.pathname + u.search;
    return p.startsWith('/.well-known/') ? `/api/oauth${p}` : p;
  }

  private async timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
    const start = Date.now();
    try {
      return await fn();
    } finally {
      this.timings.push({ label, ms: Date.now() - start });
    }
  }

  // ---- discovery ----------------------------------------------------------

  async discover(): Promise<void> {
    const res = await this.timed('mcp 401', () => this.http().post('/api/data-agent/mcp').send({}));
    expectSame(res.status, 401, 'MCP without a token must answer 401');
    this.challenge = res.headers['www-authenticate'];
    const match = /resource_metadata="([^"]+)"/.exec(this.challenge);
    if (!match) throw new Error(`No resource_metadata in challenge: ${this.challenge}`);
    const prm = await this.timed('protected-resource metadata', () => this.http().get(this.path(match[1])));
    expectSame(prm.status, 200, 'protected-resource metadata');
    this.protectedResource = prm.body;
    expectSame(prm.body.resource, this.mcpUrl, 'protected resource id');
    const issuer: string = prm.body.authorization_servers[0];
    const metaUrl = `${issuer.replace(/\/+$/, '')}/.well-known/oauth-authorization-server`;
    const as = await this.timed('authorization-server metadata', () => this.http().get(this.path(metaUrl)));
    expectSame(as.status, 200, 'authorization-server metadata');
    this.asMetadata = as.body;
    expectSame(as.body.issuer, issuer, 'issuer in metadata equals the issuer used to build the URL');
    if (!as.body.code_challenge_methods_supported?.includes('S256')) throw new Error('S256 not advertised');
  }

  // ---- registration -------------------------------------------------------

  /** Registers or resolves the client and returns its client_id. */
  async registerClient(): Promise<string> {
    const p = this.profile;
    if (p.registration === 'metadata_document') {
      await this.serveDocument();
      this.clientId = p.documentUrl!;
      this.registeredRedirect = p.redirectUri();
    } else if (p.registration === 'dynamic') {
      const redirect = p.redirectUri();
      this.registeredRedirect = redirect;
      const endpoint: string = this.asMetadata.registration_endpoint;
      if (!endpoint) throw new Error('No registration_endpoint advertised');
      const res = await this.timed('register', () =>
        this.http()
          .post(this.path(endpoint))
          .send({
            client_name: p.displayName,
            redirect_uris: [redirect],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: p.authMethod,
          }),
      );
      expectSame(res.status, 201, `registration: ${JSON.stringify(res.body)}`);
      this.clientId = res.body.client_id;
      this.clientSecret = res.body.client_secret;
      if (p.authMethod !== 'none' && !this.clientSecret) throw new Error('No client_secret issued');
    } else {
      if (!this.deps.admin) throw new Error('admin token needed for an admin client');
      const redirect = p.redirectUri();
      this.registeredRedirect = redirect;
      const res = await this.http()
        .post('/api/oauth/clients')
        .set(authHeader(this.deps.admin.accessToken))
        .send({ name: p.displayName, redirectUris: [redirect], type: 'confidential' });
      expectSame(res.status, 201, `admin client: ${JSON.stringify(res.body)}`);
      this.clientId = res.body.data.client.clientId;
      this.clientSecret = res.body.data.clientSecret;
    }
    return this.clientId;
  }

  /** Serves the vendor's client metadata document (and JWKS) through the fake transport. */
  async serveDocument(overrides: Record<string, unknown> = {}): Promise<void> {
    const p = this.profile;
    const doc: Record<string, unknown> = {
      client_id: p.documentUrl,
      client_name: p.displayName,
      redirect_uris: [p.redirectUri()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: p.authMethod,
    };
    if (p.authMethod === 'private_key_jwt') {
      const jwksUri = 'https://chatgpt.com/oauth/jwks.json';
      this.keyPair ??= await generateKeyPair('RS256');
      doc.jwks_uri = jwksUri;
      doc.token_endpoint_auth_signing_alg = 'RS256';
      this.deps.fake.json(jwksUri, {
        keys: [{ ...(await exportJWK(this.keyPair.publicKey)), kid: 'cimd-1', alg: 'RS256', use: 'sig' }],
      });
    }
    this.deps.fake.json(p.documentUrl!, { ...doc, ...overrides });
  }

  // ---- authorize + consent -------------------------------------------------

  /** A fresh PKCE pair. */
  pkce() {
    const codeVerifier = randomBytes(32).toString('base64url');
    return { codeVerifier, codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url') };
  }

  /** GET authorize; returns where the server sent the browser. */
  async authorize(args: {
    scopes: string[];
    state?: string;
    redirectUri?: string;
    codeChallenge: string;
  }): Promise<AuthorizationOutcome> {
    const redirectUri = args.redirectUri ?? this.profile.redirectUri();
    this.lastRedirectUri = redirectUri;
    const res = await this.timed('authorize', () =>
      this.http()
        .get(this.path(this.asMetadata.authorization_endpoint))
        .query({
          response_type: 'code',
          client_id: this.clientId,
          redirect_uri: redirectUri,
          code_challenge: args.codeChallenge,
          code_challenge_method: 'S256',
          scope: args.scopes.join(' '),
          state: args.state ?? 'state-' + randomUUID(),
          resource: this.protectedResource.resource,
        })
        .redirects(0),
    );
    expectSame(res.status, 302, 'authorize must redirect');
    const location: string = res.headers.location;
    const url = new URL(location);
    if (url.origin === this.deps.appUrl && url.pathname === '/oauth/consent') {
      return { requestId: url.searchParams.get('request')!, location };
    }
    if (url.origin === this.deps.appUrl && url.pathname === '/oauth/error') {
      return { errorCode: url.searchParams.get('code')!, location };
    }
    return {
      clientError: {
        error: url.searchParams.get('error') ?? '',
        description: url.searchParams.get('error_description') ?? undefined,
        iss: url.searchParams.get('iss'),
        state: url.searchParams.get('state'),
      },
      location,
    };
  }

  /** The consent API's view of a request. */
  async consentView(requestId: string) {
    const res = await this.http().get(`/api/oauth/requests/${requestId}`).set(authHeader(this.deps.user.accessToken));
    expectSame(res.status, 200, `consent view: ${JSON.stringify(res.body)}`);
    return res.body.data as {
      client: { name: string; clientId: string; source: string; redirectHost: string };
      scopes: Array<{ scope: string; label: string; previouslyGranted: boolean }>;
      coveredByExistingGrant: boolean;
    };
  }

  /** The user's decision on the consent page; returns the address the page sends the browser to. */
  async decide(requestId: string, approve: boolean, scopes?: string[]): Promise<string> {
    const res = await this.timed('consent decision', () =>
      this.http()
        .post(`/api/oauth/requests/${requestId}/decision`)
        .set(authHeader(this.deps.user.accessToken))
        .send(approve ? { approve, ...(scopes ? { scopes } : {}) } : { approve }),
    );
    expectSame(res.status, 200, `decision: ${JSON.stringify(res.body)}`);
    return res.body.data.redirectTo;
  }

  // ---- token ---------------------------------------------------------------

  private async clientAuth(): Promise<{ fields: Record<string, string>; basic?: string }> {
    switch (this.profile.authMethod) {
      case 'none':
        return { fields: { client_id: this.clientId } };
      case 'client_secret_post':
        return { fields: { client_id: this.clientId, client_secret: this.clientSecret! } };
      case 'client_secret_basic':
        return {
          fields: {},
          basic: Buffer.from(`${encodeURIComponent(this.clientId)}:${encodeURIComponent(this.clientSecret!)}`).toString(
            'base64',
          ),
        };
      case 'private_key_jwt': {
        const now = Math.floor(Date.now() / 1000);
        const jwt = await new SignJWT({ jti: randomUUID() })
          .setProtectedHeader({ alg: 'RS256', kid: 'cimd-1' })
          .setIssuer(this.clientId)
          .setSubject(this.clientId)
          .setAudience(this.asMetadata.token_endpoint)
          .setIssuedAt(now)
          .setExpirationTime(now + 120)
          .sign(this.keyPair!.privateKey);
        return { fields: { client_id: this.clientId, client_assertion_type: ASSERTION_TYPE, client_assertion: jwt } };
      }
    }
  }

  /** Form-encoded POST to the token endpoint with this client's authentication. */
  async tokenRequest(fields: Record<string, string>) {
    const auth = await this.clientAuth();
    return this.timed(`token (${fields.grant_type})`, async () => {
      const req = this.http().post(this.path(this.asMetadata.token_endpoint)).type('form');
      if (auth.basic) req.set('Authorization', `Basic ${auth.basic}`);
      return req.send({ ...auth.fields, ...fields });
    });
  }

  /**
   * authorize → consent (approve the given scopes, or all asked) → follow the
   * redirect back (checks state and `iss`) → exchange the code.
   */
  async connect(args: { scopes: string[]; approveScopes?: string[]; redirectUri?: string }): Promise<TokenSet> {
    const { codeVerifier, codeChallenge } = this.pkce();
    const state = 'state-' + randomUUID();
    const outcome = await this.authorize({ scopes: args.scopes, state, redirectUri: args.redirectUri, codeChallenge });
    if (!outcome.requestId) throw new Error(`authorize did not reach consent: ${outcome.location}`);
    const view = await this.consentView(outcome.requestId);
    this.lastConsentView = view;
    const approve = args.approveScopes ?? view.scopes.filter((s) => !s.previouslyGranted).map((s) => s.scope);
    const redirectTo = await this.decide(outcome.requestId, true, approve.length ? approve : undefined);
    const back = new URL(redirectTo);
    expectSame(`${back.origin}${back.pathname}`, new URL(this.lastRedirectUri!).origin + new URL(this.lastRedirectUri!).pathname, 'returns to the redirect URI');
    expectSame(back.searchParams.get('state'), state, 'state is echoed');
    expectSame(back.searchParams.get('iss'), this.asMetadata.issuer, 'iss equals the issuer (RFC 9207)');
    const code = back.searchParams.get('code');
    if (!code) throw new Error(`no code in ${redirectTo}`);
    const res = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: this.lastRedirectUri!,
      resource: this.protectedResource.resource,
    });
    expectSame(res.status, 200, `token: ${JSON.stringify(res.body)}`);
    expectSame(res.headers['cache-control'], 'no-store', 'token response cache-control');
    this.tokens = res.body;
    this.sessionId = undefined;
    return res.body;
  }

  async refresh(refreshToken = this.tokens!.refresh_token) {
    return this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  // ---- MCP -----------------------------------------------------------------

  async initialize(token = this.tokens!.access_token): Promise<McpRpcResponse> {
    const res = await mcpPost(this.deps.server, token, initializeRpc());
    if (res.status === 200) {
      this.sessionId = res.headers['mcp-session-id'];
      await mcpPost(this.deps.server, token, initializedNotification, this.sessionId);
    }
    return res;
  }

  rpc(body: unknown, token = this.tokens!.access_token, sessionId = this.sessionId) {
    return mcpPost(this.deps.server, token, body, sessionId);
  }

  async listTools() {
    const res = await this.rpc(toolsListRpc());
    return (res.message?.result?.tools ?? []) as Array<any>;
  }

  callTool(name: string, args: Record<string, unknown> = {}, id = 10) {
    return this.rpc(toolCallRpc(name, args, id));
  }

  /**
   * The scope list this product asks for on step-up: from the 403 header
   * (most products) or the tool result's `_meta["mcp/www_authenticate"]`
   * (ChatGPT). Returns null when the call was not a step-up.
   */
  stepUpScopes(res: McpRpcResponse): string[] | null {
    let header: string | undefined;
    if (this.profile.stepUp === 'http-403') {
      if (res.status !== 403) return null;
      header = res.headers['www-authenticate'];
    } else {
      if (res.status !== 200 || res.message?.result?.isError !== true) return null;
      const value = res.message.result._meta?.['mcp/www_authenticate'];
      header = Array.isArray(value) ? value[0] : value;
    }
    if (!header || !header.includes('error="insufficient_scope"')) return null;
    const scope = /scope="([^"]+)"/.exec(header)?.[1];
    return scope ? scope.split(' ') : null;
  }
}

function expectSame(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
