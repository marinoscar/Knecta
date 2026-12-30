/**
 * ACC.5 (#1379; docs/specs/ACCESS-CONTROL.md, "Semantic models"): the access
 * check on every route under `/api/semantic-models`, through the real HTTP
 * application on a real PostgreSQL. The list of routes comes from the
 * controllers, so a new route without a case here fails the spec. The level of
 * each route is written here from the table of the spec, never read from the
 * metadata of the route. Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { describeAccessPg, dropDatabase } from './helpers/access-pg.helper';
import { bootModelAccess, comparable, type ModelAccessApp, type Person } from './helpers/access-semantic-models.helper';

const DB = 'knecta_access_sm_routes';

type Level = 'use' | 'edit' | 'owner';
type Who = 'nobody' | 'user' | 'editor' | 'editorWithConnection' | 'owner' | 'admin';

const REACHES: Record<Who, readonly Level[]> = {
  nobody: [],
  user: ['use'],
  editor: ['use', 'edit'],
  editorWithConnection: ['use', 'edit'],
  owner: ['use', 'edit', 'owner'],
  admin: ['use', 'edit', 'owner'],
};
const HELD: Partial<Record<Who, Level>> = { user: 'use', editor: 'edit', editorWithConnection: 'edit' };
const WHOS = Object.keys(REACHES) as Who[];

const lines = (routes: string) =>
  routes
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/) as [string, string?]);

/** `/semantic-models/:id` + each path, by method. */
const under = (level: Level, routes: string): Record<string, Level> =>
  Object.fromEntries(lines(routes).map(([method, path = '']) => [`${method} /semantic-models/:id${path}`, level]));

/** A run is its model's: the path has no model. */
const runs = (level: Level, routes: string): Record<string, Level> =>
  Object.fromEntries(lines(routes).map(([method, path = '']) => [`${method} /semantic-models/runs/:runId${path}`, level]));

const MODEL_ROUTES: Record<string, Level> = {
  ...under(
    'use',
    `GET
     GET /access
     GET /yaml
     GET /export
     GET /runs
     GET /context
     GET /context/files/:fileId
     GET /context/sections/:sectionId
     GET /evidence/summary
     GET /elements
     GET /elements/summary
     GET /elements/:elementId
     GET /elements/:elementId/history
     GET /domains
     GET /history
     GET /history/authors
     GET /history/compare
     GET /history/elements/:lineageId
     GET /history/:version
     GET /drift
     GET /suggestions/synonyms/latest
     GET /suggestions/synonyms/:jobId
     POST /suggestions/synonyms/:jobId/cancel
     POST /excel/export
     GET /excel/jobs/latest
     GET /excel/jobs/:jobId
     GET /excel/jobs/:jobId/file
     POST /excel/jobs/:jobId/cancel`,
  ),
  ...under(
    'edit',
    `PATCH
     POST /import
     POST /validate
     PUT /context
     POST /context/impact
     POST /context/files
     DELETE /context/files/:fileId
     POST /elements
     POST /elements/from-query
     POST /elements/from-table
     POST /elements/check
     POST /elements/draft
     POST /elements/bulk
     PUT /elements/:elementId
     PATCH /elements/:elementId
     POST /elements/:elementId/proposal
     POST /elements/:elementId/recheck
     POST /elements/:elementId/remap
     GET /elements/:elementId/columns
     POST /elements/:elementId/suggestions
     POST /suggestions/synonyms
     POST /dataset-queries/test
     POST /dataset-queries/draft
     GET /tables/available
     PUT /domains
     POST /domains/suggest
     POST /runs
     PUT /history/:version/pin
     DELETE /history/:version/pin
     POST /history/:version/restore
     POST /history/:version/elements/:lineageId/restore
     POST /excel/check
     POST /excel/import`,
  ),
  ...under(
    'owner',
    `DELETE
     POST /deletion/continue
     PUT /access
     PUT /access/owner
     DELETE /access/:grantId`,
  ),
};

const RUN_ROUTES: Record<string, Level> = {
  ...runs('use', 'GET'),
  ...runs(
    'edit',
    `GET /traces
     POST /cancel
     DELETE
     POST /stream`,
  ),
};

/** Routes that name no model and no run: what they answer is checked in the service, or holds nothing of a model. */
const NO_ITEM = [
  'GET /semantic-models',
  'GET /semantic-models/runs',
  'POST /semantic-models/runs',
  'POST /semantic-models/import',
  'POST /semantic-models/validate',
  'POST /semantic-models/context/measure',
  'GET /semantic-models/excel/template',
  'POST /semantic-models/excel/check',
  'POST /semantic-models/excel/import',
  'GET /semantic-models/excel/jobs/latest',
  'GET /semantic-models/excel/jobs/:jobId',
  'POST /semantic-models/excel/jobs/:jobId/cancel',
];

/** A draft of the wizard is its person's only: below. */
const DRAFT_ROUTES = [
  'GET /semantic-models/drafts',
  'POST /semantic-models/drafts',
  'GET /semantic-models/drafts/:id',
  'PATCH /semantic-models/drafts/:id',
  'DELETE /semantic-models/drafts/:id',
  'GET /semantic-models/drafts/:id/context',
  'PUT /semantic-models/drafts/:id/context',
  'GET /semantic-models/drafts/:id/tables-in-documents',
  'POST /semantic-models/drafts/:id/context/files',
  'GET /semantic-models/drafts/:id/context/files/:fileId',
  'DELETE /semantic-models/drafts/:id/context/files/:fileId',
];

const QUERY: Record<string, Record<string, string>> = {
  'GET /semantic-models/:id/history/compare': { from: '1', to: '2' },
};

describeAccessPg('Access on every semantic model route (#1379)', () => {
  let app: ModelAccessApp;
  const people = {} as Record<Who, Person>;
  let without: Person;
  let connection: string;

  beforeAll(async () => {
    app = await bootModelAccess(DB);
    people.nobody = await app.person('Nora Nadie');
    people.user = await app.person('Ulises Uso');
    people.editor = await app.person('Elena Edita');
    people.editorWithConnection = await app.person('Ernesto Conexión');
    people.owner = await app.person('Olga Dueña');
    people.admin = await app.person('Ada Admin', 'admin');
    without = await app.person('Paco Permisos', 'nothing');
    connection = await app.connection(people.owner, [people.editorWithConnection]);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await dropDatabase(DB);
  });

  /** A model of Olga, shared with `use` and with `edit`. A fresh one per call: a route may change or delete it. */
  const model = () =>
    app.model(
      people.owner,
      [['shop', connection]],
      [
        [people.user, 'use'],
        [people.editor, 'edit'],
        [people.editorWithConnection, 'edit'],
      ],
    );

  const run = async (semanticModelId: string) =>
    (
      await app.prisma.semanticModelRun.create({
        data: { semanticModelId, connectionId: connection, databaseName: 'db', status: 'failed', createdByUserId: people.owner.id },
      })
    ).id;

  const call = (token: string, route: string, id: string, runId: string = randomUUID()) => {
    const [method, template] = route.split(' ');
    const params: Record<string, string> = { id, runId, version: '1' };
    const path = template.replace(/:(\w+)/g, (_, name: string) => params[name] ?? randomUUID());
    const query = QUERY[route] ? `?${new URLSearchParams(QUERY[route])}` : '';
    const body = ['POST', 'PUT', 'PATCH'].includes(method) ? {} : undefined;
    return app.api.send(method.toLowerCase() as 'get', `/api${path}${query}`, { token, body });
  };

  const mounted = (): string[] => {
    const routes = new Set<string>();
    for (const nestModule of app.real.app.get(ModulesContainer).values()) {
      for (const { metatype } of nestModule.controllers.values()) {
        if (!metatype) continue;
        const prototype = (metatype as { prototype: object }).prototype;
        for (const name of Object.getOwnPropertyNames(prototype)) {
          const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;
          if (typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) continue;
          const verb = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)];
          for (const prefix of [Reflect.getMetadata(PATH_METADATA, metatype) ?? ''].flat() as string[]) {
            for (const path of [Reflect.getMetadata(PATH_METADATA, handler) ?? ''].flat() as string[]) {
              const full = `/${[prefix, path].map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
              if (/^\/semantic-models(\/|$)/.test(full)) routes.add(`${verb} ${full}`);
            }
          }
        }
      }
    }
    return [...routes].sort();
  };

  it('classifies every mounted route here, and names no route that is not mounted', () => {
    expect(mounted()).toEqual([...Object.keys(MODEL_ROUTES), ...Object.keys(RUN_ROUTES), ...NO_ITEM, ...DRAFT_ROUTES].sort());
  });

  /** What each kind of person gets on one route of an item, against what the level says. */
  async function matrix(route: string, level: Level, item: () => Promise<{ id: string; runId?: string; named: string; unknown: { id: string; runId?: string; named: string }; notFound: (named: string) => string }>) {
    const got: Record<string, unknown> = {};
    const want: Record<string, unknown> = {};
    for (const who of WHOS) {
      const at = await item();
      const opened = app.trap.opened;
      const res = await call(people[who].token, route, at.id, at.runId);
      if (REACHES[who].includes(level)) {
        // Past the check: whatever else the route says, it is neither refusal of access, and never a crash
        const refused =
          res.body?.code === 'ACCESS_LEVEL_REQUIRED' || (res.status === 404 && res.body?.message === at.notFound(at.named)) || res.status === 500 || res.status === 403;
        // A person without the connection may be told so; a person with it never
        const connectionRefusal = res.body?.code === 'CONNECTION_ACCESS_REQUIRED' && (who === 'user' || who === 'editor');
        got[who] = refused && !connectionRefusal ? `${res.status} ${res.text}` : 'let in';
        want[who] = 'let in';
      } else if (!HELD[who]) {
        const unknown = await call(people[who].token, route, at.unknown.id, at.unknown.runId);
        got[who] = [res.status, comparable(res, at.named), res.body?.message === at.notFound(at.named)];
        want[who] = [404, comparable(unknown, at.unknown.named), true];
      } else {
        got[who] = [res.status, res.body?.code, res.body?.details];
        want[who] = [403, 'ACCESS_LEVEL_REQUIRED', { required: level, level: HELD[who] }];
      }
      // Nothing reaches the data source for a person without the connection
      if (who === 'nobody' || who === 'user' || who === 'editor') {
        got[`${who} opened`] = app.trap.opened - opened;
        want[`${who} opened`] = 0;
      }
    }
    expect(got).toEqual(want);
  }

  it.each(Object.entries(MODEL_ROUTES))('%s needs %s', async (route, level) => {
    await matrix(route, level, async () => {
      const id = await model();
      const unknown = randomUUID();
      return { id, named: id, unknown: { id: unknown, named: unknown }, notFound: (named) => `Semantic model with ID ${named} not found` };
    });
  });

  it.each(Object.entries(RUN_ROUTES))('%s needs %s on the model of the run', async (route, level) => {
    await matrix(route, level, async () => {
      const id = await model();
      const runId = await run(id);
      const unknown = randomUUID();
      return {
        id,
        runId,
        named: runId,
        unknown: { id, runId: unknown, named: unknown },
        notFound: (named) => `Semantic model run with ID ${named} not found`,
      };
    });
  });

  describe('a person whose role lacks the permission', () => {
    it('is refused on every route of an item, although they own it', async () => {
      const id = await app.model(without, [['shop', connection]]);
      const runId = await run(id);
      const got: Record<string, unknown> = {};
      for (const route of [...Object.keys(MODEL_ROUTES), ...Object.keys(RUN_ROUTES), ...NO_ITEM, ...DRAFT_ROUTES]) {
        const res = await call(without.token, route, id, runId);
        if (res.status !== 403 || res.body?.code === 'ACCESS_LEVEL_REQUIRED') got[route] = `${res.status} ${res.body?.code}`;
      }
      expect(got).toEqual({});
      expect(await app.prisma.semanticModel.count({ where: { id } })).toBe(1);
    });

    it('is refused without telling whether the id exists', async () => {
      const id = await model();
      const unknown = randomUUID();
      const known = await call(without.token, 'GET /semantic-models/:id', id);
      const missing = await call(without.token, 'GET /semantic-models/:id', unknown);
      expect(comparable(known, id)).toEqual(comparable(missing, unknown));
    });
  });

  it('answers a draft of another person as an unknown one, to everyone else', async () => {
    const draft = await app.prisma.semanticModelDraft.create({ data: { owner: { connect: { id: people.owner.id } }, name: 'Borrador' } });
    const unknown = randomUUID();
    for (const route of DRAFT_ROUTES.filter((r) => r.includes(':id'))) {
      for (const who of ['nobody', 'editor', 'admin'] as Who[]) {
        const answer = await call(people[who].token, route, draft.id);
        const missing = await call(people[who].token, route, unknown);
        // A body that is not valid is told before the draft is looked for: the same for both
        expect([route, who, comparable(answer, draft.id)]).toEqual([route, who, comparable(missing, unknown)]);
        expect([route, who, answer.status === 404 || answer.status === 400]).toEqual([route, who, true]);
      }
    }
    expect(await app.prisma.semanticModelDraft.count({ where: { id: draft.id } })).toBe(1);
  });
});
