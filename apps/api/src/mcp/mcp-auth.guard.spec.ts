import { JwtService } from '@nestjs/jwt';
import { ExecutionContext } from '@nestjs/common';
import { McpAuthGuard, scopesNeededFor, prefersToolLevelStepUp } from './mcp-auth.guard';
import { RawBodyHttpException } from '../common/exceptions/raw-body-http.exception';

const SECRET = 'unit-test-secret-at-least-32-characters!!';
const APP = 'https://knecta.example';
const RESOURCE = `${APP}/api/data-agent/mcp`;

function userWith(permissions: string[], extra: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'u@example.com',
    isActive: true,
    userRoles: [{ role: { name: 'r', rolePermissions: permissions.map((name) => ({ permission: { name } })) } }],
    ...extra,
  };
}

describe('McpAuthGuard', () => {
  const jwt = new JwtService({ secret: SECRET });
  let prisma: any;
  let authService: any;
  let systemSettings: any;
  let guard: McpAuthGuard;
  let grant: any;

  const config: any = {
    get: (key: string) => ({ 'jwt.secret': SECRET, appUrl: `${APP}/` } as any)[key],
  };

  function ctx(headers: Record<string, string>, body?: unknown) {
    const request: any = { headers, body };
    const response: any = { headers: {} as Record<string, string>, header(k: string, v: string) { this.headers[k] = v; } };
    const context = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    } as unknown as ExecutionContext;
    return { request, response, context };
  }

  const sign = (claims: Record<string, unknown> = {}, opts: Record<string, unknown> = {}) =>
    jwt.signAsync(
      { sub: 'user-1', token_use: 'mcp', scope: 'ontologies:read data_agent:read', client_id: 'kn_c', gid: 'g-1', ...claims },
      { audience: RESOURCE, issuer: APP, expiresIn: 900, ...opts },
    );

  beforeEach(() => {
    grant = {
      id: 'g-1',
      userId: 'user-1',
      revokedAt: null,
      lastUsedAt: new Date(),
      client: { id: 'c-1', clientId: 'kn_c', name: 'Claude', disabledAt: null, redirectUris: ['https://claude.ai/api/mcp/auth_callback'] },
    };
    prisma = {
      oAuthGrant: { findUnique: jest.fn(async () => grant), update: jest.fn(async () => grant) },
    };
    authService = { validateJwtPayload: jest.fn(async () => userWith(['ontologies:read', 'data_agent:read', 'data_agent:write'])) };
    systemSettings = { getSettings: jest.fn(async () => ({ mcp: { enabled: true } })) };
    guard = new McpAuthGuard(jwt, authService, config, prisma, systemSettings);
  });

  async function expectStatus(p: Promise<unknown>, status: number) {
    try {
      await p;
      throw new Error('expected a rejection');
    } catch (e) {
      expect(e).toBeInstanceOf(RawBodyHttpException);
      expect((e as RawBodyHttpException).getStatus()).toBe(status);
      return e as RawBodyHttpException;
    }
  }

  it('sets request.mcpAuth with effective permissions = token scopes ∩ RBAC', async () => {
    authService.validateJwtPayload.mockResolvedValue(userWith(['ontologies:read', 'users:read']));
    const { request, context } = ctx({ authorization: `Bearer ${await sign()}` });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.mcpAuth).toMatchObject({
      userId: 'user-1',
      clientId: 'kn_c',
      oauthClientId: 'c-1',
      clientName: 'Claude',
      grantId: 'g-1',
      scopes: ['ontologies:read', 'data_agent:read'],
      permissions: ['ontologies:read'],
    });
    expect(request.mcpUser).toBe(request.mcpAuth.user);
  });

  it('401 without a token, with the discovery challenge', async () => {
    const { response, context } = ctx({});
    const e = await expectStatus(guard.canActivate(context), 401);
    expect(e.rawBody.error).toBe('unauthorized');
    expect(response.headers['WWW-Authenticate']).toBe(
      `Bearer resource_metadata="${APP}/.well-known/oauth-protected-resource/api/data-agent/mcp", scope="ontologies:read data_agent:read data_agent:write"`,
    );
  });

  it('401 for a web token (no aud / no token_use)', async () => {
    const web = await jwt.signAsync({ sub: 'user-1', email: 'u', roles: [] });
    await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${web}` }).context), 401);
  });

  it('401 for a personal access token (pat_), never resolved as a user', async () => {
    const pat = `pat_${'ab'.repeat(32)}`;
    await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${pat}` }).context), 401);
    expect(authService.validateJwtPayload).not.toHaveBeenCalled();
  });

  it('401 for a right-audience token without token_use mcp', async () => {
    const t = await sign({ token_use: 'web' });
    await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${t}` }).context), 401);
  });

  it('401 for a wrong issuer or expired token', async () => {
    const wrongIss = await sign({}, { issuer: 'https://evil.example' });
    await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${wrongIss}` }).context), 401);
    const expired = await sign({}, { expiresIn: -10 });
    await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${expired}` }).context), 401);
  });

  it.each([
    ['revoked grant', () => (grant.revokedAt = new Date())],
    ['disabled client', () => (grant.client.disabledAt = new Date())],
    ['grant of another user', () => (grant.userId = 'user-2')],
    ['client id mismatch', () => (grant.client.clientId = 'kn_other')],
    ['missing grant', () => (grant = null)],
  ])('401 for a %s', async (_l, mutate) => {
    mutate();
    await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${await sign()}` }).context), 401);
  });

  it('401 for an inactive user', async () => {
    authService.validateJwtPayload.mockResolvedValue(null);
    await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${await sign()}` }).context), 401);
  });

  it('503 when MCP is disabled', async () => {
    systemSettings.getSettings.mockResolvedValue({ mcp: { enabled: false } });
    const e = await expectStatus(guard.canActivate(ctx({ authorization: `Bearer ${await sign()}` }).context), 503);
    expect(e.rawBody.error).toBe('mcp_disabled');
  });

  it('403 insufficient_scope for ask_question without data_agent:write; scope lists granted + needed', async () => {
    const { response, context } = ctx(
      { authorization: `Bearer ${await sign()}` },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_question' } },
    );
    const e = await expectStatus(guard.canActivate(context), 403);
    expect(e.rawBody.error).toBe('insufficient_scope');
    expect(response.headers['WWW-Authenticate']).toContain(
      'error="insufficient_scope", scope="ontologies:read data_agent:read data_agent:write"',
    );
  });

  it('ChatGPT clients pass the guard so the tool can answer with the tool-level form', async () => {
    grant.client.redirectUris = ['https://chatgpt.com/connector_platform_oauth_redirect'];
    const { request, context } = ctx(
      { authorization: `Bearer ${await sign()}` },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_question' } },
    );
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.mcpAuth.permissions).not.toContain('data_agent:write');
  });

  it('403 forbidden when the scope is granted but the role lost the permission', async () => {
    authService.validateJwtPayload.mockResolvedValue(userWith(['ontologies:read', 'data_agent:read']));
    const t = await sign({ scope: 'ontologies:read data_agent:read data_agent:write' });
    const { context } = ctx(
      { authorization: `Bearer ${t}` },
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ask_question' } },
    );
    const e = await expectStatus(guard.canActivate(context), 403);
    expect(e.rawBody.error).toBe('forbidden');
  });

  it.each(['list_concepts', 'get_concept'])(
    '%s: final 403 forbidden, with no step-up challenge, when the role lacks ontologies:read (BO.14)',
    async (name) => {
      authService.validateJwtPayload.mockResolvedValue(userWith(['data_agent:read']));
      const { response, context } = ctx(
        { authorization: `Bearer ${await sign()}` },
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } },
      );
      const e = await expectStatus(guard.canActivate(context), 403);
      expect(e.rawBody.error).toBe('forbidden');
      expect(response.headers['WWW-Authenticate']).toBeUndefined();
    },
  );
});

describe('scopesNeededFor', () => {
  it('maps tools and resources, including batches', () => {
    expect(scopesNeededFor({ method: 'initialize' })).toEqual([]);
    expect(scopesNeededFor({ method: 'tools/list' })).toEqual([]);
    expect(scopesNeededFor({ method: 'tools/call', params: { name: 'list_ontologies' } })).toEqual(['ontologies:read']);
    expect(scopesNeededFor({ method: 'tools/call', params: { name: 'list_concepts' } })).toEqual(['ontologies:read']);
    expect(scopesNeededFor({ method: 'tools/call', params: { name: 'get_concept' } })).toEqual(['ontologies:read']);
    expect(scopesNeededFor({ method: 'tools/call', params: { name: 'unknown_tool' } })).toEqual([]);
    expect(
      scopesNeededFor([
        { method: 'resources/read' },
        { method: 'tools/call', params: { name: 'ask_question' } },
      ]).sort(),
    ).toEqual(['data_agent:write', 'ontologies:read']);
    expect(scopesNeededFor(undefined)).toEqual([]);
  });
});

describe('prefersToolLevelStepUp', () => {
  it('detects ChatGPT by client or redirect host', () => {
    expect(prefersToolLevelStepUp({ clientId: 'kn_x', redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'] })).toBe(true);
    expect(prefersToolLevelStepUp({ clientId: 'https://chatgpt.com/oauth/client.json', redirectUris: [] })).toBe(true);
    expect(prefersToolLevelStepUp({ clientId: 'kn_x', redirectUris: ['https://claude.ai/api/mcp/auth_callback'] })).toBe(false);
    expect(prefersToolLevelStepUp({ clientId: 'kn_x', redirectUris: ['https://notchatgpt.com/cb'] })).toBe(false);
  });
});
