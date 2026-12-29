import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { ModulesContainer, Reflector } from '@nestjs/core';
import type { OpenAPIObject } from '@nestjs/swagger';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { ACCESS_KEY, AccessGuard, type RequiredAccess } from '../../src/access/access.guard';
import { IS_PUBLIC_KEY } from '../../src/auth/decorators/public.decorator';
import { PERMISSIONS_KEY } from '../../src/auth/decorators/permissions.decorator';
import { ROLES_KEY } from '../../src/auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../src/auth/guards/permissions.guard';
import { WebSessionOnlyGuard } from '../../src/auth/guards/web-session-only.guard';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';

const BOTH = [{ 'personal-access-token': [] }, { 'web-session': [] }];
const WEB_SESSION = [{ 'web-session': [] }];

/** Every signed-in request reaches the handler with this when a personal access token was used */
const PAT_REQUEST = {
  authCredential: { kind: 'pat', tokenId: 'token' },
  user: { id: 'user', permissions: [], roles: [] },
  headers: {},
  cookies: {},
  body: {},
};

/**
 * Runs the handler as Nest would for a request with a personal access token,
 * without its services: any use of `this` stops it. A handler that refuses a
 * token does so before it does anything else.
 */
async function refusesToken(controller: Function, method: string): Promise<boolean> {
  const args: unknown[] = [];
  for (const [key, arg] of Object.entries<{ index: number }>(Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, method) ?? {})) {
    args[arg.index] = parseInt(key, 10) === RouteParamtypes.REQUEST ? PAT_REQUEST : {};
  }
  const services = new Proxy({}, { get: () => { throw new Error('the handler went on'); } });
  try {
    await controller.prototype[method].apply(services, args);
    return false;
  } catch (error) {
    return error instanceof ForbiddenException;
  }
}

interface Route {
  id: string;
  signedIn: boolean;
  refusedByGuard: boolean;
  refusedInHandler: boolean;
  mentionsToken: boolean;
  permissions: string[];
  roles: string[];
  access?: RequiredAccess;
}

/** What the guards and handlers of every documented route do, read without any Swagger metadata but the exclusions */
async function routesOf(context: TestContext): Promise<Route[]> {
  const reflector = new Reflector();
  const routes = new Map<string, Route>();
  for (const module of context.app.get(ModulesContainer).values()) {
    for (const { metatype } of module.controllers.values()) {
      const controller = metatype as Function;
      if (Reflect.getMetadata(DECORATORS.API_EXCLUDE_CONTROLLER, controller)?.[0]) continue;
      for (const method of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = controller.prototype[method];
        if (method === 'constructor' || typeof handler !== 'function') continue;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        if (Reflect.getMetadata(DECORATORS.API_EXCLUDE_ENDPOINT, handler)?.disable) continue;
        const id = `${controller.name}_${method}`;
        if (routes.has(id)) continue;
        const guards = [controller, handler].flatMap((t) => Reflect.getMetadata(GUARDS_METADATA, t) ?? []);
        const read = <T>(key: string) => reflector.getAllAndOverride<T | undefined>(key, [handler, controller] as any);
        const signedIn = guards.includes(JwtAuthGuard) && !read<boolean>(IS_PUBLIC_KEY);
        routes.set(id, {
          id,
          signedIn,
          refusedByGuard: guards.includes(WebSessionOnlyGuard),
          refusedInHandler: signedIn && (await refusesToken(controller, method)),
          mentionsToken: /authCredential|assertWebSession/.test(handler.toString()),
          permissions: guards.includes(PermissionsGuard) ? (read<string[]>(PERMISSIONS_KEY) ?? []) : [],
          roles: read<string[]>(ROLES_KEY) ?? [],
          access: guards.includes(AccessGuard) ? read<RequiredAccess>(ACCESS_KEY) : undefined,
        });
      }
    }
  }
  return [...routes.values()];
}

describe('Credentials in the OpenAPI document', () => {
  let context: TestContext;
  let document: OpenAPIObject;
  let routes: Route[];
  let operations: Map<string, { where: string; op: any }>;

  const webSessionOnly = () => routes.filter((r) => r.refusedByGuard || r.refusedInHandler);
  const op = (route: Route) => operations.get(route.id)!.op;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    document = buildOpenApiDocument(context.app);
    routes = await routesOf(context);
    const methods = Object.keys(RequestMethod).map((m) => m.toLowerCase());
    operations = new Map(
      Object.entries(document.paths).flatMap(([path, item]) =>
        Object.entries<any>(item)
          .filter(([method]) => methods.includes(method))
          .map(([method, o]): [string, { where: string; op: any }] => [
            o.operationId,
            { where: `${method.toUpperCase()} ${path}`, op: o },
          ]),
      ),
    );
  }, 60000);

  afterAll(() => closeTestApp(context));

  it('compares every operation of the document', () => {
    expect(routes.map((r) => r.id).sort()).toEqual([...operations.keys()].sort());
  });

  it('gives each route the credentials its guards and handler accept', () => {
    const problems = routes.flatMap((r) => {
      const expected = !r.signedIn ? undefined : r.refusedByGuard || r.refusedInHandler ? WEB_SESSION : BOTH;
      const actual = op(r).security;
      return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [`${r.id}: ${JSON.stringify(actual)}`];
    });
    expect(problems).toEqual([]);
    expect(routes.filter((r) => r.refusedByGuard).length).toBeGreaterThan(0);
    expect(routes.filter((r) => !r.signedIn).length).toBeGreaterThan(0);
  });

  it('finds the handlers that refuse a token', () => {
    const refused = routes.filter((r) => r.refusedInHandler).map((r) => r.id);
    expect(refused).toEqual(expect.arrayContaining(['AuthController_logoutOthers', 'OAuthController_decide']));
    // A handler that reads the credential without refusing at once would escape the comparison above
    expect(refused).toEqual(routes.filter((r) => r.mentionsToken).map((r) => r.id));
  });

  it('documents the 403 of each route that refuses a token', () => {
    const texts = webSessionOnly().map((r) => [r.id, op(r).responses['403']?.description ?? ''] as const);
    // Consent answers the general FORBIDDEN code, not WEB_SESSION_REQUIRED
    expect(texts.filter(([, text]) => !/WEB_SESSION_REQUIRED/.test(text)).map(([id]) => id)).toEqual(['OAuthController_decide']);
    expect(texts.filter(([, text]) => !/personal access token/i.test(text) && !/WEB_SESSION_REQUIRED/.test(text))).toEqual([]);
  });

  it('lists the permissions PermissionsGuard checks, as data and as text', () => {
    const problems = routes.flatMap((r) => {
      const { 'x-required-permissions': listed = [], description = '' } = op(r);
      const line = description.split('\n').filter((l: string) => l.startsWith('**Required permissions:**'));
      const written = line.flatMap((l: string) => [...l.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
      const expected = JSON.stringify(r.permissions);
      return JSON.stringify(listed) === expected && JSON.stringify(written) === expected && line.length <= 1
        ? []
        : [`${r.id}: ${expected}, listed ${JSON.stringify(listed)}, written ${JSON.stringify(written)}`];
    });
    expect(problems).toEqual([]);
    expect(routes.filter((r) => r.permissions.length > 0).length).toBeGreaterThan(150);
  });

  it('states the level AccessGuard checks, with its 404 and 403', () => {
    const problems = routes.flatMap((r) => {
      const { 'x-required-access': listed, description = '', responses } = op(r);
      const line = description.split('\n').filter((l: string) => l.startsWith('**Required access:**')).join('\n');
      if (!r.access) return listed || line ? [`${r.id}: states a level that nothing checks`] : [];
      const { type, level } = r.access;
      const said = line.includes(`level \`${level}\``) && line.includes('404') && line.includes('ACCESS_LEVEL_REQUIRED') === (level !== 'use');
      return JSON.stringify(listed) === JSON.stringify({ type, level }) && said && responses['404'] ? [] : [`${r.id}: ${JSON.stringify(listed)}, ${line}`];
    });
    expect(problems).toEqual([]);
    expect(routes.filter((r) => r.access).length).toBeGreaterThanOrEqual(12);
  });

  it('keeps the description of a route next to its permissions', () => {
    const text = operations.get('UsersController_createUser')!.op.description;
    expect(text).toMatch(/^Adds the email to the allowlist[\s\S]+\n\n\*\*Required permissions:\*\* `users:write`$/);
  });

  it('has no route that needs a role, which the document would not say', () => {
    expect(routes.filter((r) => r.roles.length > 0).map((r) => r.id)).toEqual([]);
  });

  it('offers the personal access token first, both as plain bearer schemes', () => {
    const schemes = document.components!.securitySchemes as Record<string, any>;
    expect(Object.keys(schemes)).toEqual(['personal-access-token', 'web-session']);
    for (const scheme of Object.values(schemes)) {
      expect(scheme).toMatchObject({ type: 'http', scheme: 'bearer' });
      expect(scheme.description).toContain('without `Bearer`');
    }
    expect(schemes['personal-access-token'].description).toContain('Settings, Access tokens');
  });

  it('introduces the token, with every operation it cannot call and a placeholder only', () => {
    const intro = document.info.description!;
    expect(intro).toContain('curl -H "Authorization: Bearer $KNECTA_PAT"');
    for (const topic of ['/settings/tokens', 'Expiry and revocation', '/api/data-agent/mcp', 'PASSWORD_CHANGE_REQUIRED']) {
      expect(intro).toContain(topic);
    }
    const listed = [...intro.matchAll(/^- `([A-Z]+ \/\S+)`$/gm)].map((m) => m[1]);
    expect(listed.sort()).toEqual(webSessionOnly().map((r) => operations.get(r.id)!.where).sort());
    expect(intro).not.toMatch(/pat_[0-9a-f]{8}/);
  });
});
