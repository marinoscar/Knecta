import { Injectable, CanActivate, ExecutionContext, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { resolveMcpSettings } from '../common/schemas/settings.schema';
import { RawBodyHttpException } from '../common/exceptions/raw-body-http.exception';
import { toRequestUser } from '../auth/interfaces/authenticated-user.interface';
import {
  MCP_RESOURCE_SCOPE,
  MCP_TOKEN_USE,
  MCP_TOOL_SCOPES,
  SCOPES_SUPPORTED,
  buildInsufficientScopeChallenge,
  buildUnauthorizedChallenge,
  mcpResourceUri,
  normalizeAppUrl,
  sortScopes,
  splitScopes,
} from '../oauth/oauth.constants';
import { McpAuthContext } from './mcp-auth.types';

/** Client hosts that get the tool-level step-up form instead of HTTP 403 (ChatGPT). */
const TOOL_LEVEL_STEP_UP_HOSTS = ['chatgpt.com', 'openai.com'];

const GRANT_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Scopes a JSON-RPC request (or batch) needs, from the contract §6 table.
 * Unknown methods and tools need nothing here (the MCP server decides).
 */
export function scopesNeededFor(body: unknown): string[] {
  const messages = Array.isArray(body) ? body : [body];
  const needed = new Set<string>();
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const method = (msg as any).method;
    if (method === 'tools/call') {
      const name = (msg as any).params?.name;
      if (typeof name === 'string' && MCP_TOOL_SCOPES[name]) needed.add(MCP_TOOL_SCOPES[name]);
    } else if (
      method === 'resources/read' ||
      method === 'resources/list' ||
      method === 'resources/templates/list'
    ) {
      needed.add(MCP_RESOURCE_SCOPE);
    }
  }
  return [...needed];
}

function hostMatches(host: string, suffixes: string[]): boolean {
  const h = host.toLowerCase();
  return suffixes.some((s) => h === s || h.endsWith(`.${s}`));
}

/** ChatGPT does not act on an HTTP 403 step-up; it reads the tool-level form. */
export function prefersToolLevelStepUp(client: { clientId: string; redirectUris: string[] }): boolean {
  const urls = [client.clientId, ...(client.redirectUris ?? [])];
  return urls.some((u) => {
    try {
      return hostMatches(new URL(u).hostname, TOOL_LEVEL_STEP_UP_HOSTS);
    } catch {
      return false;
    }
  });
}

/**
 * MCP Authentication Guard (MCP.4, #96)
 *
 * Accepts only MCP access tokens (`token_use: "mcp"`, `aud` = the MCP resource,
 * `iss` = APP_URL). Checks that MCP is enabled, the grant is live, the client
 * is enabled and the user is active. Effective permissions are the token's
 * scopes ∩ the user's current RBAC permissions, recomputed on every request.
 *
 * Sets `request.mcpAuth` (McpAuthContext) and, for compatibility, `request.mcpUser`.
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  private readonly logger = new Logger(McpAuthGuard.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  private get appUrl(): string {
    return normalizeAppUrl(this.configService.get<string>('appUrl'));
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();

    if (!(await this.isMcpEnabled())) {
      throw new RawBodyHttpException(
        { error: 'mcp_disabled', message: 'MCP access is turned off by the administrator' },
        503,
      );
    }

    const token = this.extractToken(request);
    if (!token) this.unauthorized(response, 'Authentication required');

    let payload: any;
    try {
      payload = await this.jwtService.verifyAsync(token!, {
        secret: this.configService.get<string>('jwt.secret'),
        audience: mcpResourceUri(this.appUrl),
        issuer: this.appUrl,
      });
    } catch {
      this.unauthorized(response, 'Invalid or expired token', true);
    }

    if (
      payload?.token_use !== MCP_TOKEN_USE ||
      typeof payload.sub !== 'string' ||
      typeof payload.gid !== 'string' ||
      typeof payload.client_id !== 'string'
    ) {
      this.unauthorized(response, 'Invalid token', true);
    }

    const grant: any = await this.prisma.oAuthGrant.findUnique({
      where: { id: payload.gid },
      include: { client: true },
    });
    if (
      !grant ||
      grant.revokedAt ||
      grant.userId !== payload.sub ||
      !grant.client ||
      grant.client.disabledAt ||
      grant.client.clientId !== payload.client_id
    ) {
      this.unauthorized(response, 'The connection was revoked', true);
    }

    const user = await this.authService.validateJwtPayload({ sub: payload.sub } as any);
    if (!user) this.unauthorized(response, 'User not found or inactive', true);

    const tokenScopes = sortScopes(
      splitScopes(payload.scope).filter((s) => (SCOPES_SUPPORTED as readonly string[]).includes(s)),
    );
    const rbac = new Set(toRequestUser(user!).permissions);
    const permissions = tokenScopes.filter((s) => rbac.has(s));

    // Per-request scope check for tool calls and resources (step-up).
    const needed = scopesNeededFor(request.body);
    const missingFromToken = needed.filter((s) => !tokenScopes.includes(s));
    if (missingFromToken.length > 0 && !prefersToolLevelStepUp(grant.client)) {
      response.header(
        'WWW-Authenticate',
        buildInsufficientScopeChallenge(this.appUrl, [...tokenScopes, ...needed]),
      );
      throw new RawBodyHttpException(
        {
          error: 'insufficient_scope',
          message: `insufficient_scope: needs ${missingFromToken.join(' ')}`,
        },
        403,
      );
    }
    const missingFromRole = needed.filter((s) => tokenScopes.includes(s) && !rbac.has(s));
    if (missingFromRole.length > 0) {
      throw new RawBodyHttpException(
        { error: 'forbidden', message: 'Your role no longer allows this action' },
        403,
      );
    }

    const mcpAuth: McpAuthContext = {
      user: user!,
      userId: user!.id,
      clientId: grant.client.clientId,
      oauthClientId: grant.client.id,
      clientName: grant.client.name,
      grantId: grant.id,
      scopes: tokenScopes,
      permissions,
    };
    request.mcpAuth = mcpAuth;
    request.mcpUser = user;

    this.touchGrant(grant);
    return true;
  }

  private async isMcpEnabled(): Promise<boolean> {
    try {
      const settings: any = await this.systemSettings.getSettings();
      return resolveMcpSettings(settings?.mcp).enabled;
    } catch {
      return resolveMcpSettings(undefined).enabled;
    }
  }

  private unauthorized(response: any, message: string, invalidToken = false): never {
    const challenge = buildUnauthorizedChallenge(this.appUrl);
    response.header(
      'WWW-Authenticate',
      invalidToken ? challenge.replace(/^Bearer /, 'Bearer error="invalid_token", ') : challenge,
    );
    throw new RawBodyHttpException(
      { error: invalidToken ? 'invalid_token' : 'unauthorized', message },
      401,
    );
  }

  private touchGrant(grant: { id: string; lastUsedAt: Date | null }): void {
    const last = grant.lastUsedAt ? new Date(grant.lastUsedAt).getTime() : 0;
    if (Date.now() - last < GRANT_TOUCH_INTERVAL_MS) return;
    Promise.resolve(
      this.prisma.oAuthGrant.update({ where: { id: grant.id }, data: { lastUsedAt: new Date() } }),
    ).catch(() => this.logger.debug(`Could not update lastUsedAt for grant ${grant.id}`));
  }

  private extractToken(request: any): string | null {
    const auth = request.headers?.authorization;
    if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
      return auth.replace(/^Bearer\s+/i, '').trim() || null;
    }
    return null;
  }
}
