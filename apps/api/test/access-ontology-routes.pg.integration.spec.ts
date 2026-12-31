/**
 * ACC.6 (#1380): the access check on every route of an ontology, through the
 * real HTTP application on a real PostgreSQL. The list of routes comes from
 * the controllers, so a new route without a case here fails the spec. The level
 * of each route is written here from the table of the issue, never read from
 * the metadata of the route. Opt-in: ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { describeAccessPg, dropDatabase } from './helpers/access-pg.helper';
import { bootOntologyAccess, type OntologyAccessApp, type Person } from './helpers/access-ontologies.helper';

const DB = 'knecta_access_ontology_routes';

/** `none`: the route names no ontology and is open to anyone with its permission. */
type Level = 'use' | 'edit' | 'owner' | 'none';
type Who = 'nobody' | 'user' | 'editor' | 'owner' | 'admin';

const REACHES: Record<Who, readonly Level[]> = {
  nobody: ['none'],
  user: ['none', 'use'],
  editor: ['none', 'use', 'edit'],
  owner: ['none', 'use', 'edit', 'owner'],
  admin: ['none', 'use', 'edit', 'owner'],
};
const HELD: Partial<Record<Who, string>> = { user: 'use', editor: 'edit' };

/** `/ontologies/:id` + each path, by method. */
const under = (level: Level, routes: string): Record<string, Level> =>
  Object.fromEntries(
    routes
      .trim()
      .split('\n')
      .map((line) => {
        const [method, path = ''] = line.trim().split(/\s+/);
        return [`${method} /ontologies/:id${path}`, level];
      }),
  );

const LEVELS: Record<string, Level> = {
  'GET /data-agent/ontologies/:id/starter-questions': 'use',
  'GET /ontologies/excel/template': 'none',
  'GET /ontologies/business/template': 'none',

  ...under(
    'use',
    `GET
     GET /access
     GET /data-link
     GET /graph
     GET /graph/overview
     GET /graph/datasets/:name
     GET /graph/search
     GET /rdf
     GET /values
     GET /verified-queries
     GET /business
     GET /business/attributes
     GET /business/concepts
     GET /business/concepts/:name
     GET /business/concepts/:name/compose
     GET /business/concepts/:name/export
     GET /business/concepts/:name/history
     GET /business/concepts/:name/mapping
     GET /business/concepts/:name/neighbourhood
     GET /business/domains
     GET /business/excel/jobs/latest
     GET /business/excel/jobs/:jobId
     GET /business/excel/jobs/:jobId/file
     POST /business/excel/jobs/:jobId/cancel
     GET /business/document/jobs/latest
     GET /business/document/jobs/:jobId
     POST /business/document/jobs/:jobId/cancel
     POST /business/excel/export
     GET /business/export
     POST /package/export
     GET /package/jobs/latest
     GET /package/jobs/:jobId
     GET /package/jobs/:jobId/file
     POST /package/jobs/:jobId/cancel
     GET /business/hierarchy
     GET /business/history
     GET /business/history/authors
     GET /business/history/compare
     GET /business/history/elements/:lineageId
     GET /business/history/:version
     GET /business/overview
     GET /business/search
     GET /business/summary
     GET /data-gaps
     GET /data-gaps/export
     GET /doctor
     GET /doctor/schedule
     GET /doctor/runs
     GET /doctor/runs/:runId
     GET /doctor/runs/:runId/export
     GET /doctor/runs/:runId/findings
     GET /doctor/runs/:runId/findings/:findingId
     GET /answers
     GET /answers/export
     GET /answers/insights
     GET /answers/summary
     GET /answers/suggestions
     GET /answers/suggestions/dismissed
     GET /answers/usage/elements
     GET /answers/usage/export
     GET /answers/usage/patterns
     GET /answers/usage/summary
     GET /answers/usage/rebuild/latest
     GET /answers/usage/rebuild/:jobId
     POST /answers/usage/rebuild
     POST /answers/usage/rebuild/:jobId/cancel
     GET /diagnostics
     GET /diagnostics/export
     GET /diagnostics/:messageId`,
  ),

  ...under(
    'edit',
    `PATCH
     POST /rebuild
     POST /build/retry
     PUT /semantic-model
     POST /values/refresh
     POST /verified-queries
     PATCH /verified-queries/:queryId
     DELETE /verified-queries/:queryId
     POST /verified-queries/:queryId/validate
     POST /business/concepts
     POST /business/concepts/compose
     PUT /business/concepts/:name
     DELETE /business/concepts/:name
     PUT /business/concepts/:name/compose
     PUT /business/concepts/:name/mapping
     POST /business/domains
     POST /business/domains/assign
     POST /business/domains/describe
     POST /business/domains/remove
     POST /business/domains/rename
     POST /business/domains/suggest
     POST /business/excel/check
     POST /business/excel/import
     POST /business/document/check
     POST /business/document/import
     PUT /business/history/:version/pin
     DELETE /business/history/:version/pin
     POST /business/history/:version/elements/:lineageId/restore
     POST /business/history/:version/restore
     POST /business/import
     POST /business/mapping-suggestions
     POST /business/mappings/apply
     POST /business/seed
     POST /business/validate
     POST /doctor/runs
     POST /doctor/runs/:runId/cancel
     PUT /doctor/schedule
     PUT /doctor/acknowledgements/:fingerprint
     DELETE /doctor/acknowledgements/:fingerprint
     GET /answers/:messageId
     PUT /answers/suggestions/:patternKey/dismissal
     DELETE /answers/suggestions/:patternKey/dismissal
     GET /answer-feedback
     PATCH /answer-feedback/:feedbackId
     GET /answer-reviews/:messageId
     PUT /answer-reviews/:messageId
     DELETE /answer-reviews/:messageId`,
  ),

  ...under(
    'owner',
    `DELETE
     GET /deletion/preview
     POST /deletion/continue
     PUT /access
     PUT /access/owner
     DELETE /access/:grantId`,
  ),
};

/**
 * Routes with no ontology in the path, or many ontologies: `access-ontologies.pg.integration.spec.ts`,
 * and `data-link.pg.integration.spec.ts` for the ontologies of a semantic model (its level on the
 * model is in `access-semantic-model-routes.pg.integration.spec.ts`).
 */
const IN_SERVICE = ['GET /ontologies', 'POST /ontologies', 'GET /semantic-models/:id/ontologies'];

/** A package import is its uploader's only: `access-matrix.pg.integration.spec.ts` and `ontology-package-import.pg.integration.spec.ts`. */
const OWN_PACKAGE = [
  'POST /ontologies/packages',
  'GET /ontologies/packages/:packageId',
  'DELETE /ontologies/packages/:packageId',
  ...['check', 'import', 'continue', 'cancel'].map((action) => `POST /ontologies/packages/:packageId/${action}`),
];

/** Only so that the route gets as far as it can; the access check comes before any of it is read. */
const QUERY: Record<string, Record<string, string>> = {
  'GET /ontologies/:id/graph/search': { q: 'pedido' },
  'GET /ontologies/:id/business/search': { q: 'cliente' },
  'GET /ontologies/:id/business/history/compare': { from: '1', to: '2' },
  'GET /ontologies/:id/business/attributes': { concept: 'Cliente' },
};

/** What a slice, a search or an export reads the graph or an embedding for. */
const READS_GRAPH = [
  'GET /ontologies/:id/graph',
  'GET /ontologies/:id/graph/overview',
  'GET /ontologies/:id/graph/datasets/:name',
  'GET /ontologies/:id/graph/search',
  'GET /ontologies/:id/rdf',
  'GET /ontologies/:id/business/search',
  'GET /ontologies/:id/business/concepts/:name/neighbourhood',
];
const ALSO_REFUSED_FIRST = Object.keys(LEVELS).filter((route) => /\/(export|overview|summary|hierarchy)$/.test(route));

describeAccessPg('Access on every ontology route (#1380)', () => {
  let app: OntologyAccessApp;
  const people = {} as Record<Who, Person>;

  beforeAll(async () => {
    app = await bootOntologyAccess(DB);
    people.nobody = await app.person('Nora Nadie');
    people.user = await app.person('Ulises Uso');
    people.editor = await app.person('Elena Edita');
    people.owner = await app.person('Olga Owner');
    people.admin = await app.person('Ada Admin', 'admin');
  }, 180_000);

  afterAll(async () => {
    await app?.real.close();
    await dropDatabase(DB);
  });

  /** An ontology of Olga, shared with `use` and with `edit`. A fresh one per call: a route may change or delete it. */
  const ontology = async (): Promise<string> => {
    const { id } = await app.prisma.ontology.create({
      data: {
        name: randomUUID(),
        status: 'ready',
        ownerUserId: people.owner.id,
        grants: { create: [{ subject: 'user', level: 'use', userId: people.user.id }, { subject: 'user', level: 'edit', userId: people.editor.id }] },
      },
    });
    return id;
  };

  const call = (who: Who, route: string, id: string) => {
    const [method, template] = route.split(' ');
    const params: Record<string, string> = { id, version: '1', patternKey: 'a'.repeat(64), fingerprint: 'a'.repeat(64), name: 'Cliente' };
    const path = template.replace(/:(\w+)/g, (_, name: string) => params[name] ?? randomUUID());
    const query = QUERY[route] ? `?${new URLSearchParams(QUERY[route])}` : '';
    const body = ['POST', 'PUT', 'PATCH'].includes(method) ? {} : undefined;
    return app.api.send(method.toLowerCase() as 'get', `/api${path}${query}`, { token: people[who].token, body });
  };

  /** An answer without the time, the id of the item and the random ids of the rest of the path. */
  const comparable = (res: { status: number; body: unknown }, id: string) => ({
    status: res.status,
    body: JSON.parse(
      JSON.stringify({ ...(res.body as object), timestamp: '-' })
        .split(id)
        .join('<id>')
        .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<sub>'),
    ),
  });
  const notFound = (id: string) => `Ontology with ID ${id} not found`;

  /** Every mounted route under `/ontologies`, or with an ontology in its path. */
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
              if (/\/ontologies(\/|$)/.test(full)) routes.add(`${verb} ${full}`);
            }
          }
        }
      }
    }
    return [...routes].sort();
  };

  it('has a level here for every mounted route, and no route that is not mounted', () => {
    expect(mounted()).toEqual([...Object.keys(LEVELS), ...IN_SERVICE, ...OWN_PACKAGE].sort());
  });

  it.each(Object.entries(LEVELS))('%s needs %s', async (route, level) => {
    const got: Record<string, unknown> = {};
    const want: Record<string, unknown> = {};
    for (const who of Object.keys(REACHES) as Who[]) {
      const id = await ontology();
      const res = await call(who, route, id);
      if (REACHES[who].includes(level)) {
        // Past the check: whatever else the route says, it is not one of the two refusals
        const refused = res.body?.code === 'ACCESS_LEVEL_REQUIRED' || (res.status === 404 && res.body?.message === notFound(id)) || res.status >= 500;
        got[who] = refused ? `${res.status} ${res.text}` : 'let in';
        want[who] = 'let in';
      } else if (!HELD[who]) {
        const unknown = randomUUID();
        got[who] = [comparable(res, id), res.body?.message === notFound(id)];
        want[who] = [comparable(await call(who, route, unknown), unknown), true];
        expect([who, res.status]).toEqual([who, 404]);
      } else {
        got[who] = [res.status, res.body?.code, res.body?.details];
        want[who] = [403, 'ACCESS_LEVEL_REQUIRED', { required: level, level: HELD[who] }];
      }
    }
    expect(got).toEqual(want);
  });

  describe('a refused slice, search, graph or export', () => {
    let spies: jest.SpyInstance[];
    let embeddings: jest.Mock;

    beforeAll(() => {
      const { EmbeddingService } = require('../src/embedding/embedding.service');
      const { LlmService } = require('../src/llm/llm.service');
      const embedding = app.real.module.get(EmbeddingService, { strict: false });
      const llm = app.real.module.get(LlmService, { strict: false });
      embeddings = jest.fn(async () => [0.1, 0.2]);
      spies = [
        jest.spyOn(embedding, 'getEnabledProviders').mockReturnValue([{ name: 'openai' }]),
        jest.spyOn(embedding, 'getProvider').mockReturnValue({ generateEmbedding: embeddings, generateEmbeddings: embeddings }),
        jest.spyOn(llm, 'getChatModel'),
        jest.spyOn(llm, 'getChatModelFromConfig'),
      ];
    });
    afterAll(() => spies.forEach((spy) => spy.mockRestore()));

    const modelCalls = () => embeddings.mock.calls.length + spies[2].mock.calls.length + spies[3].mock.calls.length;

    it.each([...new Set([...READS_GRAPH, ...ALSO_REFUSED_FIRST])].filter((route) => LEVELS[route] !== 'none'))(
      'reads no graph and calls no model: %s',
      async (route) => {
        const id = await ontology();
        const before = [app.graph.calls, modelCalls()];
        expect((await call('nobody', route, id)).status).toBe(404);
        expect([app.graph.calls, modelCalls()]).toEqual(before);
      },
    );

    // The counters are wired: a person with access moves them
    it('reads the graph and embeds the query for a person with access', async () => {
      const id = await ontology();
      const before = app.graph.calls;
      for (const route of READS_GRAPH) await call('user', route, id);
      expect(app.graph.calls).toBeGreaterThan(before);
      expect(embeddings).toHaveBeenCalled();
    });
  });

  describe('a feature that is switched off', () => {
    const route = (path: string, method = 'GET') => `${method} /ontologies/:id${path}`;
    const DIAGNOSTICS = [
      route('/answers'),
      route('/answers/summary'),
      route('/answers/insights'),
      route('/answers/export'),
      route('/diagnostics'),
      route('/diagnostics/export'),
      route('/diagnostics/:messageId'),
    ];
    const USAGE = [
      route('/answers/usage/summary'),
      route('/answers/usage/patterns'),
      route('/answers/usage/elements'),
      route('/answers/usage/export'),
      route('/answers/usage/rebuild', 'POST'),
      route('/answers/usage/rebuild/latest'),
      route('/answers/usage/rebuild/:jobId'),
      route('/answers/usage/rebuild/:jobId/cancel', 'POST'),
      route('/answers/suggestions'),
      route('/answers/suggestions/dismissed'),
      route('/answers/suggestions/:patternKey/dismissal', 'PUT'),
      route('/answers/suggestions/:patternKey/dismissal', 'DELETE'),
    ];

    const switchTo = async (dataAgent: object) => {
      const res = await app.api.send('patch', '/api/system-settings', { token: people.admin.token, body: { dataAgent } });
      expect(res.status).toBe(200);
    };
    afterAll(() => switchTo({ diagnostics: { enabled: true }, usage: { enabled: true } }));

    it.each([
      ['dataAgent.diagnostics.enabled', { diagnostics: { enabled: false } }, [...DIAGNOSTICS, ...USAGE]],
      ['dataAgent.usage.enabled', { diagnostics: { enabled: true }, usage: { enabled: false } }, USAGE],
    ])('%s: 404 with one answer, with access, without and for an unknown id', async (_name, off, routes) => {
      await switchTo(off);
      for (const path of routes) {
        const id = await ontology();
        const unknown = randomUUID();
        const answers = [
          comparable(await call('owner', path, id), id),
          comparable(await call('nobody', path, id), id),
          comparable(await call('nobody', path, unknown), unknown),
        ];
        expect([path, answers]).toEqual([path, Array(3).fill(answers[0])]);
        expect([path, answers[0].status]).toEqual([path, 404]);
      }
    });
  });
});
