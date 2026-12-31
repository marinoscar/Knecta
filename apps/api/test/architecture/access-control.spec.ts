/**
 * Epic #1372 (ACC.3, #1377): every route on a connection, a semantic model or
 * an ontology, and the Share API of an LLM model (#1392), says who may call it (docs/specs/ACCESS-CONTROL.md, "Route
 * declaration and architecture test"). A route that says nothing fails here,
 * so it cannot be forgotten. When this spec fails, the design is wrong, not
 * the spec: declare `access` in `@Auth()`.
 */
import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ACCESS_KEY, AccessGuard, type AccessDeclaration } from '../../src/access/access.guard';
import type { AccessItemType } from '../../src/access/access-items';
import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../src/auth/guards/permissions.guard';
import { WebSessionOnlyGuard } from '../../src/auth/guards/web-session-only.guard';
import { routesReaching } from '../helpers/route-reach';

/** The first word of every path that reaches one of the three items. */
const PROTECTED = ['connections', 'catalog', 'data-imports', 'semantic-models', 'ontologies', 'data-agent'] as const;

/** Routes that reach no item, or that have a check of their own. They declare no `access`. */
const NO_ITEM: Readonly<Record<string, string>> = {
  'POST /connections': 'a new connection: ConnectionCreationGuard',
  'POST /connections/test': 'settings that are not saved: ConnectionCreationGuard',
  // An import has no grants: its creator and administrators, in DataImportsService (`importsOf`)
  'POST /data-imports/upload': 'a new import of the caller',
  'GET /data-imports': 'the imports of the caller',
  'GET /data-imports/:id': 'an own import',
  'PATCH /data-imports/:id': 'an own import',
  'DELETE /data-imports/:id': 'an own import',
  'GET /data-imports/:id/preview': 'an own import',
  'POST /data-imports/:id/preview': 'an own import',
  'GET /data-imports/:id/runs': 'the runs of an own import',
  'POST /data-imports/runs': 'a run of an own import',
  'GET /data-imports/runs/:runId': 'a run of an own import',
  'DELETE /data-imports/runs/:runId': 'a run of an own import',
  'POST /data-imports/runs/:runId/cancel': 'a run of an own import',
  'POST /data-imports/runs/:runId/stream': 'a run of an own import',
  // OSL.11 (#1514): a package makes new items; only its uploader reaches it, and `use` on each chosen connection is asked in the service
  'POST /ontologies/packages': 'a new package of the caller',
  'GET /ontologies/packages/:packageId': 'an own package',
  'POST /ontologies/packages/:packageId/check': 'an own package; use on each chosen connection, else 404',
  'POST /ontologies/packages/:packageId/import': 'an own checked package; the job asks use on its connections again',
  'POST /ontologies/packages/:packageId/continue': 'an own stopped import; the job asks use on its connections again',
  'POST /ontologies/packages/:packageId/cancel': 'an own package',
  'DELETE /ontologies/packages/:packageId': 'an own package',
  'GET /semantic-models/excel/template': 'a blank workbook',
  // A draft and a job of a model that does not exist yet have no grants: only the person who made them reaches them
  'DELETE /semantic-models/drafts/:id': 'an own draft',
  'GET /semantic-models/drafts/:id/context': 'the context of an own draft',
  'PUT /semantic-models/drafts/:id/context': 'the context of an own draft',
  'POST /semantic-models/drafts/:id/context/files': 'a file of an own draft',
  'GET /semantic-models/drafts/:id/context/files/:fileId': 'a file of an own draft',
  'DELETE /semantic-models/drafts/:id/context/files/:fileId': 'a file of an own draft',
  'POST /semantic-models/validate': 'checks the document of the request',
  'GET /semantic-models/excel/jobs/latest': 'the own jobs of a new model',
  'GET /semantic-models/excel/jobs/:jobId': 'an own job of a new model',
  'POST /semantic-models/excel/jobs/:jobId/cancel': 'an own job of a new model',
  'GET /semantic-models/document/jobs/latest': 'the own file jobs of a new model',
  'GET /semantic-models/document/jobs/:jobId': 'an own file job of a new model',
  'POST /semantic-models/document/jobs/:jobId/cancel': 'an own file job of a new model',
  'GET /ontologies/excel/template': 'a blank workbook',
  'GET /ontologies/business/template': 'a starter file with made-up examples',
  'POST /semantic-models/context/measure': 'measures the text of the request',
  'GET /data-agent/features': 'the switches of the chat',
  // An own chat is its owner's, also without access to its ontology: read, export, rename, rate, stop and delete
  'GET /data-agent/chats': 'the chats of the caller',
  'PATCH /data-agent/chats/:id': 'the name of an own chat',
  'DELETE /data-agent/chats/:id': 'an own chat',
  'GET /data-agent/chats/:chatId/messages/:messageId/traces': 'an answer of an own chat',
  'POST /data-agent/chats/:chatId/messages/:messageId/stop': 'an answer of an own chat',
  'POST /data-agent/chats/:chatId/messages/:messageId/answer-now': 'an answer of an own chat; it ends the work, and starts none',
  'PUT /data-agent/chats/:chatId/messages/:messageId/feedback': 'the rating of an answer of an own chat',
  'DELETE /data-agent/chats/:chatId/messages/:messageId/feedback': 'the rating of an answer of an own chat',
  'GET /data-agent/chats/:id/share': 'the public link of an own chat',
  'DELETE /data-agent/chats/:id/share': 'the public link of an own chat',
  'GET /data-agent/preferences': 'the preferences of the caller: their own words',
  'DELETE /data-agent/preferences': 'the preferences of the caller',
  'DELETE /data-agent/preferences/:id': 'a preference of the caller',
  'GET /data-agent/answers/export': 'every ontology: data_agent:diagnostics, which only administrators have',
  'GET /data-agent/share/:shareToken': 'the public shared chat: the token is the access',
  'POST /data-agent/mcp': 'McpAuthGuard; each tool checks the ontology it is asked for',
  'GET /data-agent/mcp': 'McpAuthGuard; always 405',
  'DELETE /data-agent/mcp': 'McpAuthGuard; closes a session of the caller',
};

/** Files that work without a person (docs/specs/ACCESS-CONTROL.md, section 3), each with its reason. */
const SYSTEM_ACTOR: Readonly<Record<string, string>> = {};

/** The path word before the id of an item. */
const WORD: Readonly<Record<AccessItemType, string>> = { connection: 'connections', semantic_model: 'semantic-models', ontology: 'ontologies', ai_model: 'llm/models' };

const SHARE_ROUTE = /^[A-Z]+ \/(connections|semantic-models|ontologies|llm\/models)\/:id\/access(\/|$)/;

const SRC = resolve(__dirname, '../../src');

interface Handler {
  /** `METHOD /path`, without the `/api` prefix. */
  route: string;
  access?: AccessDeclaration;
  guards: unknown[];
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return /\.ts$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : [];
  });

const asList = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** The handlers of a controller, inherited ones included, as Nest reads them. */
function handlersOf(controller: { prototype: object }): Handler[] {
  const names = new Set<string>();
  for (let proto = controller.prototype; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    Object.getOwnPropertyNames(proto).forEach((name) => names.add(name));
  }
  return [...names].flatMap((name) => {
    const handler = (controller.prototype as Record<string, unknown>)[name];
    if (name === 'constructor' || typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) return [];
    const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)];
    const access = Reflect.getMetadata(ACCESS_KEY, handler) ?? Reflect.getMetadata(ACCESS_KEY, controller);
    const guards = [...asList(Reflect.getMetadata(GUARDS_METADATA, controller)), ...asList(Reflect.getMetadata(GUARDS_METADATA, handler))];
    return asList<string>(Reflect.getMetadata(PATH_METADATA, controller)).flatMap((base) =>
      asList<string>(Reflect.getMetadata(PATH_METADATA, handler)).map((path) => ({
        route: `${method} ${`/${base}/${path}`.replace(/\/+/g, '/').replace(/(?<=.)\/$/, '')}`,
        access,
        guards,
      })),
    );
  });
}

const files = sourceFiles(SRC);
/** Every handler of the API, by its metadata. */
const all = files
  .filter((path) => path.endsWith('.controller.ts'))
  .flatMap((path) => Object.values(require(path) as Record<string, unknown>))
  .filter((exported): exported is { prototype: object } => typeof exported === 'function' && Reflect.hasMetadata(PATH_METADATA, exported))
  .flatMap(handlersOf);

const areaOf = (route: string) => route.replace(/^[A-Z]+ \//, '').split('/')[0];
const handlers = all.filter(({ route }) => (PROTECTED as readonly string[]).includes(areaOf(route)));

/** Every way to the code that decides, for the routes that declare `in-service`. */
const CHECKS = new Set(['assert', 'levelOf', 'levelsOf', 'where', 'sqlWhere'].map((name) => `AccessService.${name}`));

/** What is wrong with the declaration of a route; nothing for a route that is as it should be. */
function problemsOf({ route, access, guards }: Handler, reachesCheck: (route: string) => boolean): string[] {
  if (access === undefined) {
    const open = !SHARE_ROUTE.test(route) && route in NO_ITEM;
    return open ? [] : [`${route} declares no access`];
  }
  const problems: string[] = [];
  const say = (text: string) => problems.push(`${route} ${text}`);
  if (route in NO_ITEM) say('declares access and is listed as a route without an item');
  if (guards[0] !== JwtAuthGuard) say('looks at an item before the person is signed in');
  if (access === 'in-service') {
    if (SHARE_ROUTE.test(route)) say('is a Share route: its guard checks the level');
    if (!reachesCheck(route)) say('declares in-service and reaches no check of AccessService');
    return problems;
  }
  const path = `${route}/`;
  if (!path.includes(`/:${access.param}/`)) say(`has no path parameter ${access.param}`);
  // Also refuses the id of something else, such as a run, and a type of another area
  else if (!path.includes(`/${WORD[access.type]}/:${access.param}/`)) say(`does not have the id of a ${access.type} in ${access.param}`);
  if (guards[guards.length - 1] !== AccessGuard) say('does not run AccessGuard last');
  if (!guards.includes(PermissionsGuard)) say('does not check permissions');
  return problems;
}

/** Without comments. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`])\/\/.*$/gm, '');
const texts = files.map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: code(readFileSync(path, 'utf8')) }));
const outside = (pattern: RegExp, list = texts) => list.filter(({ path, text }) => !path.startsWith('access/') && pattern.test(text)).map(({ path }) => path);

/** The table and its Prisma model, the relations of a person, and `grants` of an item or a group in a query. */
const GRANTS = /\baccessGrants?\b|\baccessGrantsCreated\b|\baccess_grants\b|\bgrants\s*:\s*(?:true\b|\{)/;

describe('access control (architecture)', () => {
  const checking = new Set(routesReaching(CHECKS).filter((r) => r.via).map((r) => r.route));

  it('reads every route of the protected areas, whatever folder it is in', () => {
    const bySource = routesReaching(new Set()).map((r) => r.route).filter((route) => (PROTECTED as readonly string[]).includes(areaOf(route)));
    expect(handlers.map((h) => h.route).sort()).toEqual(bySource.sort());
    expect(new Set(handlers.map((h) => areaOf(h.route)))).toEqual(new Set(PROTECTED));
    expect(handlers.length).toBeGreaterThan(200);
  });

  it('every route declares what it needs on the item', () => {
    expect(handlers.flatMap((h) => problemsOf(h, (route) => checking.has(route)))).toEqual([]);
  });

  it('no route elsewhere in the API declares access that is not checked here', () => {
    expect(all.filter((h) => (h.access !== undefined || SHARE_ROUTE.test(h.route)) && !handlers.includes(h)).flatMap((h) => problemsOf(h, (route) => checking.has(route)))).toEqual([]);
  });

  it('the list of models a person may use asks AccessService, and nothing keeps its answer', () => {
    expect(all.find((h) => h.route === 'GET /llm/models')?.access).toBe('in-service');
    const { text } = texts.find(({ path }) => path === 'llm/model-access.service.ts')!;
    expect(text).toMatch(/this\.access\.where\(person, 'ai_model'\)/);
    expect(text).not.toMatch(/\bnew Map\b|[cC]ache|Date\.now|getModel\(/);
    // Only the upgrade shares a model without a person who asks for it
    expect(outside(/\bshareUpgradedModel\b/)).toEqual(['llm/provider-models.ts']);
    expect(texts.filter((t) => /\bupgradeProvider\(/.test(t.text)).map((t) => t.path).sort()).toEqual([
      'llm/llm-provider.service.ts', 'llm/model-upgrade.service.ts', 'llm/provider-models.ts',
    ]);
  });

  it('the routes listed without an item exist', () => {
    const routes = handlers.map((h) => h.route);
    expect(Object.keys(NO_ITEM).filter((route) => !routes.includes(route))).toEqual([]);
  });

  it('the Share API is the same for every item: read with use, change with owner in a web session; an LLM model has no owner route', () => {
    const shape = [
      ['GET', '', 'use', false],
      ['PUT', '', 'owner', true],
      ['DELETE', '/:grantId', 'owner', true],
      ['PUT', '/owner', 'owner', true],
    ] as const;
    const expected = (Object.keys(WORD) as AccessItemType[]).flatMap((type) =>
      shape.filter(([, rest]) => type !== 'ai_model' || rest !== '/owner').map(([method, rest, level, web]) => ({ route: `${method} /${WORD[type]}/:id/access${rest}`, access: { type, level, param: 'id' }, web })),
    );
    const actual = all.filter((h) => SHARE_ROUTE.test(h.route)).map(({ route, access, guards }) => ({ route, access, web: guards.includes(WebSessionOnlyGuard) }));
    const byRoute = (a: { route: string }, b: { route: string }) => a.route.localeCompare(b.route);
    expect(actual.sort(byRoute)).toEqual(expected.sort(byRoute));
  });

  it('only access/ reads or writes a grant', () => {
    // The `grants` of an OAuth client are the apps a person connected, another table
    const oauth = 'oauth/oauth-admin-clients.service.ts';
    expect(outside(GRANTS)).toEqual([oauth]);
    expect(outside(/\baccessGrant|\baccess_grants\b/)).toEqual([]);
    expect(texts.some(({ path, text }) => path.startsWith('access/') && GRANTS.test(text))).toBe(true);
  });

  it('only the listed files work without a person', () => {
    expect(outside(/\bsystemActor\b/).sort()).toEqual(Object.keys(SYSTEM_ACTOR).sort());
  });

  describe('finds a mistake (self-test)', () => {
    const guards = [JwtAuthGuard, PermissionsGuard, AccessGuard];
    const ontology = (param: string): AccessDeclaration => ({ type: 'ontology', level: 'use', param });
    const problems = (route: string, access?: AccessDeclaration, own: unknown[] = guards, reaches = false) => problemsOf({ route, access, guards: own }, () => reaches);

    it.each([
      ['a Share route that declares nothing', problems('PUT /ontologies/:id/access'), 'declares no access'],
      ['a Share route of an LLM model that declares nothing', problems('PUT /llm/models/:id/access'), 'declares no access'],
      ['a parameter that is not in the path', problems('GET /ontologies/:ontologyId/graph', ontology('id')), 'has no path parameter id'],
      ['the id of something else', problems('GET /semantic-models/runs/:runId', { type: 'semantic_model', level: 'use', param: 'runId' }), 'does not have the id of a semantic_model in runId'],
      ['a type of another area', problems('GET /semantic-models/:id/yaml', ontology('id')), 'does not have the id of a ontology in id'],
      ['a guard after the check', problems('GET /ontologies/:id', ontology('id'), [JwtAuthGuard, AccessGuard, PermissionsGuard]), 'does not run AccessGuard last'],
      ['in-service without a check', problems('GET /catalog/tables', 'in-service'), 'declares in-service and reaches no check of AccessService'],
      ['a listed route that declares access', problems('GET /data-agent/features', 'in-service', guards, true), 'declares access and is listed as a route without an item'],
    ])('%s', (_name, found, text) => {
      expect(found).toEqual([expect.stringContaining(text)]);
    });

    it('accepts a good declaration', () => {
      expect(problems('GET /ontologies/:id/graph', ontology('id'))).toEqual([]);
      expect(problems('GET /data-agent/ontologies/:id/starter-questions', ontology('id'))).toEqual([]);
      expect(problems('GET /catalog/tables', 'in-service', [JwtAuthGuard, PermissionsGuard], true)).toEqual([]);
    });

    it.each([
      'await this.prisma.accessGrant.findMany({ where });',
      'this.prisma.ontology.findMany({ include: { grants: true } });',
      'this.prisma.ontology.findMany({ where: { grants: { some: { userId } } } });',
      'this.prisma.user.findMany({ include: { accessGrants: true } });',
      'this.prisma.$queryRaw`SELECT 1 FROM access_grants`;',
    ])('a grant read elsewhere: %s', (text) => {
      expect(outside(GRANTS, [{ path: 'ontologies/new.service.ts', text }])).toEqual(['ontologies/new.service.ts']);
    });
  });
});
