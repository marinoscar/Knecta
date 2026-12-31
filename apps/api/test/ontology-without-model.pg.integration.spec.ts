/**
 * BF.1 (#1228): an ontology without a semantic model, through the real HTTP
 * application on a real PostgreSQL. Every route of an ontology is called on
 * one; the list of routes comes from the controllers, so a new route without a
 * case here fails the spec. Then what reads all ontologies: home, MCP,
 * benchmarks, check-ups, chats, the backfills. And the change history of a
 * business layer that has no model: who, when, before and after.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with all
 * migrations applied. With NEO4J_HOST the graph is a real Neo4j; without it
 * every read of the graph finds nothing and every write is lost.
 */
import { randomUUID } from 'crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import type { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { toRequestUser } from '../src/auth/interfaces/authenticated-user.interface';
import { storedMcpAuth } from './helpers/mcp-test-utils';
import { ResponseSchemas } from './helpers/response-schema.helper';
import { bootRealApp, seedDatabase, useEnvironment, type BootOptions, type RealApp } from './helpers/auth-pg.helper';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const NO_MODEL = 'ONTOLOGY_NO_SEMANTIC_MODEL';
const FINGERPRINT = 'a'.repeat(64);
const VERSION = '0.3.0.dev0';
/** A second person, who may change ontologies: the one an ontology is given to. */
const COLLEAGUE = randomUUID();

interface Fixture {
  id: string;
  /** Lineage of the concept `Cliente`. */
  lineage: string;
}
interface RouteCase {
  status: number;
  code?: string;
  /** Values of the path parameters that are not an id nobody has; may first store what the route needs. */
  params?: (f: Fixture, db: PrismaClient) => Record<string, string> | Promise<Record<string, string>>;
  query?: Record<string, string>;
  body?: object;
  ifMatch?: string;
  /** What a successful answer holds. */
  holds?: (data: any) => void;
}

const cliente = { params: () => ({ name: 'Cliente' }) };
const ok = (more: Partial<RouteCase> = {}): RouteCase => ({ status: 200, ...more });
const unknown = (more: Partial<RouteCase> = {}): RouteCase => ({ status: 404, ...more });
const refused = (more: Partial<RouteCase> = {}): RouteCase => ({ status: 409, code: NO_MODEL, ...more });
const isEmptyPage = (data: any) => expect(data).toMatchObject({ items: [], total: 0 });

/** What each route of an ontology answers for one without a semantic model that has two concepts. */
const ROUTES: Record<string, RouteCase> = {
  'GET /ontologies': ok({ holds: (d) => expect(d.items.some((o: any) => o.semanticModelId === null && o.semanticModel === null)).toBe(true) }),
  'POST /ontologies': {
    status: 201,
    body: { name: 'Compras' },
    holds: (d) => expect(d).toMatchObject({ status: 'ready', semanticModelId: null, semanticModel: null, build: null, dataAgentEnabled: true, nodeCount: 0, relationshipCount: 0, sourceModelVersion: null }),
  },
  'GET /ontologies/:id': ok({ holds: (d) => expect(d).toMatchObject({ status: 'ready', semanticModelId: null, semanticModel: null, build: null, deletion: null }) }),
  'PATCH /ontologies/:id': ok({ body: { dataAgentEnabled: true }, holds: (d) => expect(d.dataAgentEnabled).toBe(true) }),
  'DELETE /ontologies/:id': { status: 202, holds: (d) => expect(d.status).toBe('deleting') },
  // Shared like any other ontology (#1377)
  'GET /ontologies/:id/access': ok({ holds: (d) => expect(d).toMatchObject({ owner: { displayName: 'Lucía Herrera' }, myLevel: 'owner', canShare: true, everyone: null, grants: [] }) }),
  'PUT /ontologies/:id/access': ok({ body: { subject: { kind: 'everyone' }, level: 'use' }, holds: (d) => expect(d.everyone).toBe('use') }),
  'PUT /ontologies/:id/access/owner': ok({ body: { userId: COLLEAGUE }, holds: (d) => expect(d.owner).toEqual({ id: COLLEAGUE, displayName: 'Mateo Rojas' }) }),
  'DELETE /ontologies/:id/access/:grantId': {
    status: 204,
    params: async (f, db) => ({ grantId: (await db.accessGrant.create({ data: { ontologyId: f.id, subject: 'everyone', level: 'use' } })).id }),
  },
  'POST /ontologies/:id/deletion/continue': unknown(),
  'GET /ontologies/:id/deletion/preview': ok({
    holds: (d) => expect(d).toMatchObject({ semanticModel: null, graph: null, blockedBy: null, verifiedQueries: 0, checkups: 0, concepts: { count: 2, byPeople: 2 }, chats: { count: 0 } }),
  }),
  'POST /ontologies/:id/rebuild': refused(),
  'POST /ontologies/:id/build/retry': refused(),
  'PUT /ontologies/:id/semantic-model': unknown({ body: { semanticModelId: '7b0c1f9e-3a58-4d0c-9c55-0a6f1f3f1236' } }),
  'GET /ontologies/:id/values': ok({ holds: (d) => expect(d).toMatchObject({ refresh: null, fields: [] }) }),
  'POST /ontologies/:id/values/refresh': refused(),

  'GET /ontologies/:id/graph': ok({ holds: (d) => expect(d).toMatchObject({ nodes: [], edges: [] }) }),
  'GET /ontologies/:id/rdf': ok(),
  'GET /ontologies/:id/graph/overview': ok({ holds: (d) => expect(d).toMatchObject({ datasets: [], relationships: [], metrics: [] }) }),
  'GET /ontologies/:id/graph/datasets/:name': unknown({ code: 'DATASET_NOT_FOUND', params: () => ({ name: 'pedidos' }) }),
  'GET /ontologies/:id/graph/search': ok({ query: { q: 'pedido' } }),
  'GET /ontologies/:id/data-link': ok({ holds: (d) => expect(d).toMatchObject({ semanticModel: null, tables: [] }) }),
  // Listed because its path names ontologies; the id is a semantic model's, so the id of an ontology is unknown (#1504).
  'GET /semantic-models/:id/ontologies': unknown(),

  'GET /ontologies/:id/verified-queries': ok({ holds: isEmptyPage }),
  'POST /ontologies/:id/verified-queries': refused({ body: { question: '¿Cuántos pedidos hay?', sql: 'SELECT 1' } }),
  'PATCH /ontologies/:id/verified-queries/:queryId': refused({ body: { notes: 'Nota' } }),
  'DELETE /ontologies/:id/verified-queries/:queryId': unknown(),
  'POST /ontologies/:id/verified-queries/:queryId/validate': refused({ body: {} }),

  'GET /ontologies/:id/doctor': ok({ holds: (d) => expect(d).toMatchObject({ latest: null, live: null, nextRunAt: null }) }),
  'GET /ontologies/:id/doctor/schedule': ok({ holds: (d) => expect(d).toMatchObject({ nextQuickAt: null, nextFullAt: null }) }),
  'PUT /ontologies/:id/doctor/schedule': ok({
    body: { quickEnabled: true, fullEnabled: true, onChangeEnabled: true, emailEnabled: false },
    holds: (d) => expect(d).toMatchObject({ nextQuickAt: null, nextFullAt: null }),
  }),
  'POST /ontologies/:id/doctor/runs': refused({ body: { tier: 'full' } }),
  'GET /ontologies/:id/doctor/runs': ok({ holds: isEmptyPage }),
  'GET /ontologies/:id/doctor/runs/:runId': unknown(),
  'POST /ontologies/:id/doctor/runs/:runId/cancel': unknown(),
  'GET /ontologies/:id/doctor/runs/:runId/findings': unknown(),
  'GET /ontologies/:id/doctor/runs/:runId/findings/:findingId': unknown(),
  'GET /ontologies/:id/doctor/runs/:runId/export': unknown(),
  'PUT /ontologies/:id/doctor/acknowledgements/:fingerprint': unknown({ params: () => ({ fingerprint: FINGERPRINT }), body: { days: 3 } }),
  'DELETE /ontologies/:id/doctor/acknowledgements/:fingerprint': { status: 204, params: () => ({ fingerprint: FINGERPRINT }) },

  'GET /ontologies/:id/business': ok(),
  'POST /ontologies/:id/business/concepts': { status: 201, body: { name: 'Tienda', type: 'EntityType' } },
  'GET /ontologies/:id/business/concepts/:name': ok(cliente),
  'PUT /ontologies/:id/business/concepts/:name': ok({ ...cliente, ifMatch: '"1"', body: { name: 'Cliente', type: 'EntityType', description: 'Quien paga' } }),
  'DELETE /ontologies/:id/business/concepts/:name': { status: 204, params: () => ({ name: 'Pedido' }) },
  'POST /ontologies/:id/business/concepts/compose': { status: 201, ifMatch: '"2"', body: { displayName: 'Bodega', synonyms: [], attributes: [{ displayName: 'Ciudad', valueKind: 'text' }], relationships: [] } },
  'GET /ontologies/:id/business/concepts/:name/compose': ok({ ...cliente, holds: (d) => expect(d.attributes).toEqual([]) }),
  'PUT /ontologies/:id/business/concepts/:name/compose': ok({ ...cliente, ifMatch: '"2"', body: { displayName: 'Cliente', synonyms: ['Comprador'], attributes: [], relationships: [] } }),
  'GET /ontologies/:id/business/concepts/:name/mapping': ok({ ...cliente, holds: (d) => expect(d.mapping).toBeNull() }),
  'PUT /ontologies/:id/business/concepts/:name/mapping': refused({ ...cliente, body: { object_mappings: [{ expression: 'clientes.id' }] } }),
  'GET /ontologies/:id/business/concepts/:name/export': ok(cliente),
  'GET /ontologies/:id/business/concepts/:name/history': ok(cliente),
  // Read from the graph, where a concept is only when there is a Neo4j
  'GET /ontologies/:id/business/concepts/:name/neighbourhood': process.env.NEO4J_HOST ? ok(cliente) : unknown(cliente),
  'POST /ontologies/:id/business/validate': ok({ body: { concept: { name: 'Tienda', type: 'EntityType' } }, holds: (d) => expect(d.valid).toBe(true) }),
  'GET /ontologies/:id/business/export': ok(),
  'GET /ontologies/excel/template': ok(),
  'GET /ontologies/business/template': ok(),
  'POST /ontologies/:id/business/excel/export': { status: 202 },
  'GET /ontologies/:id/business/excel/jobs/latest': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'GET /ontologies/:id/business/document/jobs/latest': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'GET /ontologies/:id/business/document/jobs/:jobId': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'POST /ontologies/:id/business/document/jobs/:jobId/cancel': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'POST /ontologies/:id/business/document/check': { status: 400 },
  'POST /ontologies/:id/business/document/import': unknown({ code: 'EXCEL_JOB_NOT_FOUND', body: { checkJobId: '00000000-0000-4000-8000-000000000000' } }),
  'GET /ontologies/:id/business/excel/jobs/:jobId': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'POST /ontologies/:id/business/excel/jobs/:jobId/cancel': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'GET /ontologies/:id/business/excel/jobs/:jobId/file': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  // A workbook brings concepts, so it needs no semantic model; without a multipart body the check is a plain 400
  'POST /ontologies/:id/business/excel/check': { status: 400 },
  'POST /ontologies/:id/business/excel/import': unknown({ code: 'EXCEL_JOB_NOT_FOUND', body: { checkJobId: '00000000-0000-4000-8000-000000000000' } }),
  // The package holds no semantic model then, so it needs none
  'POST /ontologies/:id/package/export': { status: 202 },
  'GET /ontologies/:id/package/jobs/latest': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'GET /ontologies/:id/package/jobs/:jobId': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'GET /ontologies/:id/package/jobs/:jobId/file': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  'POST /ontologies/:id/package/jobs/:jobId/cancel': unknown({ code: 'EXCEL_JOB_NOT_FOUND' }),
  // A package makes its own ontology, so its routes read none: every id is a package's (#1514). Without a multipart body the upload is a plain 400
  'POST /ontologies/packages': { status: 400 },
  'GET /ontologies/packages/:packageId': unknown({ code: 'PACKAGE_NOT_FOUND' }),
  'POST /ontologies/packages/:packageId/check': unknown({ code: 'PACKAGE_NOT_FOUND', body: { ontologyName: 'Compras' } }),
  'POST /ontologies/packages/:packageId/import': unknown({ code: 'PACKAGE_NOT_FOUND' }),
  'POST /ontologies/packages/:packageId/continue': unknown({ code: 'PACKAGE_NOT_FOUND' }),
  'POST /ontologies/packages/:packageId/cancel': unknown({ code: 'PACKAGE_NOT_FOUND' }),
  'DELETE /ontologies/packages/:packageId': unknown({ code: 'PACKAGE_NOT_FOUND' }),
  'POST /ontologies/:id/business/import': ok({ body: { mode: 'merge', ontology: { version: VERSION, name: 'Ventas', concepts: [{ name: 'Tienda', type: 'EntityType' }] } } }),
  'POST /ontologies/:id/business/seed': refused({ body: { mode: 'add_missing' } }),
  'GET /ontologies/:id/business/domains': ok({ holds: (d) => expect(d).toMatchObject({ domains: [], unassigned: 2 }) }),
  'POST /ontologies/:id/business/domains': { status: 201, ifMatch: '"2"', body: { name: 'Ventas', description: 'Lo que vendemos' } },
  'POST /ontologies/:id/business/domains/describe': unknown({ code: 'DOMAIN_NOT_FOUND', ifMatch: '"2"', body: { domain: 'Ventas', description: null } }),
  'POST /ontologies/:id/business/domains/assign': ok({ ifMatch: '"2"', body: { concepts: ['Cliente'], domain: 'Ventas' } }),
  'POST /ontologies/:id/business/domains/rename': unknown({ code: 'DOMAIN_NOT_FOUND', ifMatch: '"2"', body: { from: 'Ventas', to: 'Comercial' } }),
  'POST /ontologies/:id/business/domains/remove': unknown({ code: 'DOMAIN_NOT_FOUND', ifMatch: '"2"', body: { domain: 'Ventas' } }),
  'POST /ontologies/:id/business/mapping-suggestions': refused({ body: {} }),
  'POST /ontologies/:id/business/mappings/apply': refused({ ifMatch: '"2"', body: { items: [{ concept: 'Cliente', dataset: 'clientes' }] } }),
  'POST /ontologies/:id/business/domains/suggest': { status: 409, code: 'LLM_NOT_CONFIGURED', body: {} },
  'GET /ontologies/:id/business/summary': ok(),
  'GET /ontologies/:id/business/overview': ok(),
  'GET /ontologies/:id/business/concepts': ok(),
  'GET /ontologies/:id/business/attributes': ok({ query: { concept: 'Cliente' } }),
  'GET /ontologies/:id/business/hierarchy': ok(),
  'GET /ontologies/:id/business/search': ok({ query: { q: 'cliente' } }),
  'GET /ontologies/:id/business/history': ok({ holds: (d) => expect(d).toMatchObject({ total: 2, currentVersion: 2 }) }),
  'GET /ontologies/:id/business/history/authors': ok(),
  'GET /ontologies/:id/business/history/compare': ok({ query: { from: '1', to: '2' } }),
  'GET /ontologies/:id/business/history/elements/:lineageId': ok({ params: (f) => ({ lineageId: f.lineage }) }),
  'GET /ontologies/:id/business/history/:version': ok(),
  'PUT /ontologies/:id/business/history/:version/pin': ok({ body: { name: 'Primera versión' } }),
  'DELETE /ontologies/:id/business/history/:version/pin': { status: 204 },
  'POST /ontologies/:id/business/history/:version/elements/:lineageId/restore': { status: 409, code: 'RESTORE_NOTHING_TO_CHANGE', params: (f) => ({ lineageId: f.lineage }), ifMatch: '"2"', body: {} },
  'POST /ontologies/:id/business/history/:version/restore': ok({ ifMatch: '"2"', body: {} }),

  'GET /ontologies/:id/data-gaps': ok({
    holds: (d) => {
      expect(d).toMatchObject({ total: 3, summary: { withoutData: 3, allItems: 3, questions: null, people: null }, countsRecorded: false, countsReason: 'nothing_recorded' });
      expect(d.items.map((i: any) => [i.kind, i.name, i.questions])).toEqual([['concept', 'Cliente', null], ['concept', 'Pedido', null], ['relationship', 'Pedido.hecho_por', null]]);
    },
  }),
  'GET /ontologies/:id/data-gaps/export': ok(),

  'GET /data-agent/ontologies/:id/starter-questions': ok({ holds: (d) => expect(d.questions).toEqual([{ text: 'What is a Cliente?', source: 'template' }]) }),
  'GET /ontologies/:id/answers': ok({ holds: isEmptyPage }),
  'GET /ontologies/:id/answers/summary': ok(),
  'GET /ontologies/:id/answers/insights': ok(),
  'GET /ontologies/:id/answers/export': ok(),
  'GET /ontologies/:id/answers/:messageId': unknown(),
  'GET /ontologies/:id/answers/usage/summary': ok(),
  'GET /ontologies/:id/answers/usage/patterns': ok({ holds: isEmptyPage }),
  'GET /ontologies/:id/answers/usage/elements': ok({ query: { kind: 'dataset', used: 'false' }, holds: isEmptyPage }),
  'GET /ontologies/:id/answers/usage/export': ok(),
  'POST /ontologies/:id/answers/usage/rebuild': { status: 202 },
  'GET /ontologies/:id/answers/usage/rebuild/latest': unknown(),
  'GET /ontologies/:id/answers/usage/rebuild/:jobId': unknown(),
  'POST /ontologies/:id/answers/usage/rebuild/:jobId/cancel': unknown(),
  'GET /ontologies/:id/answers/suggestions': ok({ holds: isEmptyPage }),
  'GET /ontologies/:id/answers/suggestions/dismissed': ok({ holds: isEmptyPage }),
  'PUT /ontologies/:id/answers/suggestions/:patternKey/dismissal': unknown({ params: () => ({ patternKey: FINGERPRINT }) }),
  'DELETE /ontologies/:id/answers/suggestions/:patternKey/dismissal': { status: 204, params: () => ({ patternKey: FINGERPRINT }) },
  'GET /ontologies/:id/answer-feedback': ok({ holds: isEmptyPage }),
  'PATCH /ontologies/:id/answer-feedback/:feedbackId': unknown({ body: { reviewStatus: 'resolved' } }),
  'GET /ontologies/:id/answer-reviews/:messageId': unknown(),
  'PUT /ontologies/:id/answer-reviews/:messageId': refused({ body: { rootCause: 'wrong_dataset' } }),
  'DELETE /ontologies/:id/answer-reviews/:messageId': unknown(),
  'GET /ontologies/:id/diagnostics': ok({ holds: isEmptyPage }),
  'GET /ontologies/:id/diagnostics/export': ok(),
  'GET /ontologies/:id/diagnostics/:messageId': unknown(),
};

describeIfDb('An ontology without a semantic model (PostgreSQL integration, #1228)', () => {
  jest.setTimeout(120_000);
  let real: RealApp;
  let db: PrismaClient;
  let reference: ResponseSchemas;
  let token: string;
  let userId: string;
  const created: string[] = [];
  const models: string[] = [];

  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name], { strict: false });

  /** A graph in which nothing is stored. */
  const emptyGraph = (): BootOptions['providers'] => {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { NeoGraphService } = require('../src/neo-graph/neo-graph.service');
    const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
    /* eslint-enable @typescript-eslint/no-var-requires */
    const tx = { run: async () => ({ records: [], summary: { counters: { updates: () => ({}) } } }) };
    const work = async (fn: (t: typeof tx) => unknown) => fn(tx);
    const graph = {
      onModuleInit: async () => undefined,
      onModuleDestroy: async () => undefined,
      verifyConnectivity: async () => undefined,
      readTransaction: work,
      writeTransaction: work,
      getSession: () => ({ executeRead: work, executeWrite: work, run: tx.run, close: async () => undefined }),
    };
    return [
      { provide: NeoGraphService, useValue: graph },
      { provide: NeoOntologyService, useValue: new NeoOntologyService(graph, {}, {}) },
    ];
  };

  const send = (method: string, path: string, { query, body, ifMatch }: Pick<RouteCase, 'query' | 'body' | 'ifMatch'> = {}) => {
    const http = request(real.app.getHttpServer()) as unknown as Record<string, (url: string) => request.Test>;
    let sent = http[method.toLowerCase()](`/api${path}`).set('Authorization', `Bearer ${token}`);
    if (query) sent = sent.query(query);
    if (ifMatch) sent = sent.set('If-Match', ifMatch);
    return body ? sent.send(body) : sent;
  };
  const answered = async (status: number, method: string, path: string, options?: Pick<RouteCase, 'query' | 'body' | 'ifMatch'>) => {
    const res = await send(method, path, options);
    expect({ status: res.status, body: res.status === status ? '' : res.text }).toEqual({ status, body: '' });
    return res.body.data;
  };

  const newOntology = async (name = 'Ventas'): Promise<string> => {
    const { id } = await answered(201, 'POST', '/ontologies', { body: { name, description: 'Lo que vendemos' } });
    created.push(id);
    return id;
  };
  const addConcepts = async (id: string) => {
    await answered(201, 'POST', `/ontologies/${id}/business/concepts`, { body: { name: 'Cliente', type: 'EntityType', description: 'Quien compra' } });
    await answered(201, 'POST', `/ontologies/${id}/business/concepts`, {
      body: { name: 'Pedido', type: 'EntityType', relationships: [{ name: 'hecho_por', roles: [{ concept: 'Cliente' }], verbalizes: ['{Pedido} hecho por {Cliente}'] }] },
    });
  };
  const fixture = async (): Promise<Fixture> => {
    const id = await newOntology();
    await addConcepts(id);
    return { id, lineage: (await db.ontologyConcept.findFirstOrThrow({ where: { ontologyId: id, name: 'Cliente' } })).id };
  };

  /** Every route whose path names an ontology, as `METHOD /path`. */
  const ontologyRoutes = (): string[] => {
    const routes: string[] = [];
    for (const nestModule of real.app.get(ModulesContainer).values()) {
      for (const { metatype } of nestModule.controllers.values()) {
        if (!metatype) continue;
        const prefixes = [Reflect.getMetadata(PATH_METADATA, metatype) ?? ''].flat() as string[];
        const prototype = (metatype as { prototype: Record<string, unknown> }).prototype;
        for (const name of Object.getOwnPropertyNames(prototype)) {
          const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;
          if (typeof handler !== 'function') continue;
          const verb = Reflect.getMetadata(METHOD_METADATA, handler);
          if (verb === undefined) continue;
          for (const prefix of prefixes) {
            for (const path of [Reflect.getMetadata(PATH_METADATA, handler) ?? ''].flat() as string[]) {
              const full = `/${[prefix, path].map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
              if (/\/ontologies(\/|$)/.test(full)) routes.push(`${RequestMethod[verb]} ${full}`);
            }
          }
        }
      }
    }
    return [...new Set(routes)].sort();
  };
  const pathOf = (route: string, f: Fixture, given: Record<string, string> = {}) => {
    const params: Record<string, string> = { id: f.id, version: '1', ...given };
    return route.split(' ')[1].replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? randomUUID()));
  };

  beforeAll(async () => {
    seedDatabase(database!);
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    real = await bootRealApp(process.env.NEO4J_HOST ? { graph: 'neo4j' } : { providers: emptyGraph() });
    reference = new ResponseSchemas(require('../src/openapi/openapi-document').buildOpenApiDocument(real.app));
    db = provider('../src/prisma/prisma.service', 'PrismaService');
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    const user = await db.user.create({
      data: { email: `bf1228-${randomUUID()}@example.test`, displayName: 'Lucía Herrera', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    const contributor = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    await db.user.create({
      data: { id: COLLEAGUE, email: `bf1228-${COLLEAGUE}@example.test`, displayName: 'Mateo Rojas', userRoles: { create: { roleId: contributor.id } } },
    });
    token = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
  });

  afterAll(async () => {
    const projection = provider('../src/ontologies/business/business-projection.service', 'BusinessProjectionService');
    if (process.env.NEO4J_HOST) for (const id of created) await projection.removeAll(id);
    await db.ontology.deleteMany({ where: { OR: [{ id: { in: created } }, { createdByUserId: userId }] } });
    await db.semanticModel.deleteMany({ where: { id: { in: models } } });
    await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await db.user.deleteMany({ where: { id: { in: [userId, COLLEAGUE] } } });
    await real.close();
  });

  describe('every route', () => {
    it('has a case here, and every case is a route', () => {
      expect(ontologyRoutes()).toEqual(Object.keys(ROUTES).sort());
    });

    it.each(Object.entries(ROUTES))('%s', async (route, { params, holds, ...expected }) => {
      const [method] = route.split(' ');
      const f = await fixture();
      const res = await send(method, pathOf(route, f, await params?.(f, db)), expected);
      expect({ status: res.status, code: expected.code && res.body.code, body: res.status === expected.status ? '' : res.text }).toEqual({ status: expected.status, code: expected.code, body: '' });
      if (method === 'POST' && route === 'POST /ontologies') created.push(res.body.data.id);
      const path = `/api${route.split(' ')[1].replace(/:(\w+)/g, '{$1}')}`;
      if (res.status < 300 && res.status !== 204 && /json/.test(res.headers['content-type'] ?? '') && !/attachment/.test(res.headers['content-disposition'] ?? '')) {
        expect(reference.problems(method.toLowerCase(), path, res.status, res.body)).toEqual([]);
        holds?.(res.body.data);
      }
    });

    it('that reads also answers before the first concept', async () => {
      const f = { id: await newOntology(), lineage: randomUUID() };
      const failed: string[] = [];
      for (const [route, { params, query }] of Object.entries(ROUTES)) {
        if (!route.startsWith('GET ')) continue;
        const res = await send('GET', pathOf(route, f, await params?.(f, db)), { query });
        if (res.status >= 500) failed.push(`${route}: ${res.status} ${res.text}`);
      }
      expect(failed).toEqual([]);
    });

    it.each(['initial', 'add_missing', 'fill_domains', 'map_unmapped', 'refresh_descriptions'])('the seed refuses mode %s', async (mode) => {
      const { id } = await fixture();
      expect((await send('POST', `/ontologies/${id}/business/seed`, { body: { mode } })).body).toMatchObject({ code: NO_MODEL });
      expect(await db.ontologyConcept.count({ where: { ontologyId: id } })).toBe(2);
    });
  });

  describe('creation', () => {
    it('is ready at once, with no build, no concept and its audit row', async () => {
      const id = await newOntology('Inventario');
      expect(await db.ontology.findUnique({ where: { id }, include: { build: true, businessModel: true } })).toMatchObject({
        status: 'ready',
        semanticModelId: null,
        dataAgentEnabled: true,
        nodeCount: 0,
        relationshipCount: 0,
        createdByUserId: userId,
        build: null,
        businessModel: null,
      });
      expect(await db.ontologyValueRefresh.count({ where: { ontologyId: id } })).toBe(0);
      const audit = await db.auditEvent.findMany({ where: { targetId: id } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: 'ontology.created', actorUserId: userId, meta: { semanticModelId: null, status: 'ready' } });
      expect(JSON.stringify(audit[0].meta)).not.toContain('Lo que vendemos');
    });

    it('a null semantic model, and one that is no id, are bad requests', async () => {
      for (const semanticModelId of [null, 'x']) await answered(400, 'POST', '/ontologies', { body: { name: 'Ventas', semanticModelId } });
    });

    it('is open to the Data Agent, and can be switched off and on again', async () => {
      const id = await newOntology();
      for (const dataAgentEnabled of [false, true]) {
        expect((await answered(200, 'PATCH', `/ontologies/${id}`, { body: { dataAgentEnabled } })).dataAgentEnabled).toBe(dataAgentEnabled);
        expect((await db.ontology.findUniqueOrThrow({ where: { id } })).dataAgentEnabled).toBe(dataAgentEnabled);
      }
    });

    it('a mapping in an import is listed and left out, and the concept route refuses one (OSL.8)', async () => {
      const { id } = await fixture();
      const ontology = { version: VERSION, name: 'Ventas', concepts: [{ name: 'Tienda', type: 'EntityType' }] };
      const mapping = { version: VERSION, name: 'ventas_mapping', ontology_ref: { name: 'Ventas' }, semantic_model_ref: { name: 'ventas' }, concept_mappings: [{ concept: 'Tienda', object_mappings: [{ expression: 'tiendas.id' }] }] };
      const dry = await send('POST', `/ontologies/${id}/business/import`, { body: { mode: 'merge', ontology, mapping, dryRun: true } });
      expect(dry.body.data.dataLinks).toMatchObject({ state: 'no_model', here: null, fit: 0 });
      expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(2);
      expect((await send('PUT', `/ontologies/${id}/business/concepts/Cliente/mapping`, { body: { object_mappings: [{ expression: 'tiendas.id' }] } })).body.code).toBe(NO_MODEL);
      // Taking a mapping away needs no data
      await answered(200, 'PUT', `/ontologies/${id}/business/concepts/Cliente/mapping`, { body: {} });
    });
  });

  it('is deleted like any other, with its concepts and history', async () => {
    const { id } = await fixture();
    await answered(202, 'DELETE', `/ontologies/${id}`);
    for (let i = 0; i < 100 && (await db.ontology.findUnique({ where: { id } })); i++) await new Promise((r) => setTimeout(r, 100));
    await answered(404, 'GET', `/ontologies/${id}`);
    expect(await db.ontologyConcept.count({ where: { ontologyId: id } })).toBe(0);
    expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(0);
  });

  describe('what reads every ontology', () => {
    const closed = async (id: string) => {
      await answered(200, 'PATCH', `/ontologies/${id}`, { body: { dataAgentEnabled: false } });
      return id;
    };

    it('chats: a new chat, a message and the stream are refused while it is switched off', async () => {
      const id = await closed(await newOntology());
      expect((await send('POST', '/data-agent/chats', { body: { name: 'Ventas', ontologyId: id } })).body.code).toBe('ONTOLOGY_NOT_AVAILABLE');
      const chat = await db.dataChat.create({ data: { name: 'Ventas', ontologyId: id, ownerId: userId } });
      expect((await send('POST', `/data-agent/chats/${chat.id}/messages`, { body: { content: '¿Cuánto vendimos?' } })).body.code).toBe('ONTOLOGY_NOT_AVAILABLE');
      const pending = await db.dataChatMessage.create({ data: { chatId: chat.id, role: 'assistant', content: '', status: 'generating' } });
      expect((await send('POST', `/data-agent/chats/${chat.id}/messages/${pending.id}/stream`)).body.code).toBe('ONTOLOGY_NOT_AVAILABLE');
    });

    it('starter questions: none before the first concept', async () => {
      const id = await newOntology();
      expect((await answered(200, 'GET', `/data-agent/ontologies/${id}/starter-questions`)).questions).toEqual([]);
    });

    it('home: offered for asking, and nothing says it is out of date', async () => {
      const { id } = await fixture();
      // Home shows 20 ontologies at most: those of the other tests are taken out
      await db.ontology.updateMany({ where: { id: { in: created, not: id } }, data: { dataAgentEnabled: false } });
      const summary = await answered(200, 'GET', '/home/summary');
      expect(summary.sectionErrors).toEqual([]);
      expect(summary.state).toBe('ready');
      expect(summary.ontologies.find((o: any) => o.id === id)).toMatchObject({ datasetCount: 0, conceptCount: 2, verifiedAnswerCount: 0, outOfDate: false });
      expect(summary.ontologies.map((o: any) => o.id)).toContain(summary.defaultOntologyId);
      const { user } = await storedMcpAuth(provider('../src/auth/auth.service', 'AuthService'), userId);
      const kinds = await provider('../src/home/home.service', 'HomeService').computeAttention(toRequestUser(user), () => true);
      expect(kinds.filter((i: any) => i.entityId === id && i.kind !== 'draft_concepts')).toEqual([]);
    });

    it('home: not offered while it is switched off', async () => {
      const id = await closed((await fixture()).id);
      expect((await answered(200, 'GET', '/home/summary')).ontologies.map((o: any) => o.id)).not.toContain(id);
    });

    it('MCP: unknown while it is switched off; its lists, counts and concepts can be read when it is on', async () => {
      const mcp = provider('../src/mcp/mcp-tools.service', 'McpToolsService');
      const id = await closed((await fixture()).id);
      const auth = await storedMcpAuth(provider('../src/auth/auth.service', 'AuthService'), userId);
      const listed = async () => (await mcp.listOntologies({ includeAll: true }, auth)).result.structuredContent.ontologies.find((o: any) => o.id === id);
      expect(await listed()).toBeUndefined();
      await expect(mcp.getOntology({ ontologyId: id }, auth)).rejects.toMatchObject({ code: 'not_found' });

      await db.ontology.update({ where: { id }, data: { dataAgentEnabled: true } });
      expect(await listed()).toMatchObject({ datasetCount: 0, relationshipCount: 0 });
      expect((await mcp.getOntology({ ontologyId: id }, auth)).result.structuredContent).toMatchObject({ datasets: [], relationships: [], conceptCount: 2, domains: [] });
      expect((await mcp.listConcepts({ ontologyId: id }, auth)).result.structuredContent).toMatchObject({ total: 2 });
      expect((await mcp.getConcept({ ontologyId: id, name: 'Pedido' }, auth)).result.structuredContent).toMatchObject({ name: 'Pedido' });
    });

    it('benchmarks: not listed, and a benchmark on it is refused', async () => {
      const id = await newOntology();
      const suites = await answered(200, 'GET', '/benchmarks/suites', { query: { kind: 'ontology' } });
      expect(JSON.stringify(suites)).not.toContain(id);
      const own = provider('../src/benchmarks/own-ontology/own-ontology-suite.service', 'OwnOntologySuiteService');
      await expect(own.prepareStart(`ontology:${id}`)).rejects.toMatchObject({ response: { code: 'SUITE_NOT_READY', message: `Ontology ${id} has no semantic model` } });
      await expect(own.questions(`ontology:${id}`)).resolves.toEqual([]);
    });

    it('the Ontology Doctor: neither the schedule nor a change starts a check-up', async () => {
      const id = await newOntology();
      await db.ontologyDoctorSchedule.create({ data: { ontologyId: id, quickEnabled: true, fullEnabled: true, onChangeEnabled: true, emailEnabled: false } });
      const { id: modelId } = await db.semanticModel.create({ data: { name: `bf1228-${randomUUID()}`, status: 'ready' } });
      models.push(modelId);
      const linked = (await db.ontology.create({ data: { name: 'Ventas', semanticModelId: modelId, status: 'ready' } })).id;
      created.push(linked);
      const due = async (ontologyId: string) => {
        const task = provider('../src/ontologies/doctor/doctor-schedule.task', 'DoctorScheduleTask');
        return (await task.dueRuns(ontologyId)).length;
      };
      expect(await due(id)).toBe(0);
      expect(await due(linked)).toBeGreaterThan(0);
      const trigger = provider('../src/ontologies/doctor/doctor-trigger.service', 'DoctorTriggerService');
      expect(await trigger.wanted(id)).toBe(false);
      expect(await trigger.wanted(linked)).toBe(true);
      expect(await db.ontologyDoctorRun.count({ where: { ontologyId: id } })).toBe(0);
      await expect(provider('../src/ontologies/doctor/doctor-inputs.service', 'DoctorInputsService').load(id)).rejects.toMatchObject({ response: { code: NO_MODEL } });
    });

    it('the backfills of the seed leave it out', async () => {
      const { id } = await fixture();
      const empty = await newOntology();
      const seeder = provider('../src/ontologies/business/business-seed.service', 'BusinessSeedService');
      const results = [
        await seeder.backfill({ dryRun: true }),
        await seeder.backfillMappings({ dryRun: true }),
        await seeder.backfillDescriptions({ dryRun: true }),
        await seeder.backfillDomains({ dryRun: true }),
      ];
      expect(JSON.stringify(results)).not.toMatch(new RegExp(`${id}|${empty}`));
    });
  });

  describe('change history of the business layer', () => {
    const business = (id: string) => `/ontologies/${id}/business`;
    const version = async (id: string) => (await answered(200, 'GET', business(id))).version as number;
    const itemsOf = async (id: string, v: number) => (await answered(200, 'GET', `${business(id)}/history/${v}`)).items as any[];

    it('add, change, delete and restore store one version each, with who, when, before and after', async () => {
      const id = await newOntology();
      const step = async (action: string, write: () => Promise<unknown>) => {
        const before = await db.changeVersion.count({ where: { ontologyId: id } });
        const from = Date.now();
        await write();
        const versions = await db.changeVersion.findMany({ where: { ontologyId: id }, orderBy: { version: 'asc' } });
        expect(versions).toHaveLength(before + 1);
        const last = versions.at(-1)!;
        expect(last).toMatchObject({ version: before + 1, action, actorUserId: userId, untrackedBefore: false, semanticModelId: null });
        expect(last.createdAt.getTime()).toBeGreaterThanOrEqual(from - 1000);
        const listed = (await answered(200, 'GET', `${business(id)}/history`)).items[0];
        expect(listed).toMatchObject({ version: last.version, actor: { id: userId, displayName: 'Lucía Herrera' } });
        return (await itemsOf(id, last.version)).filter((i) => i.kind === 'concept');
      };

      const added = await step('concept_added', () => answered(201, 'POST', `${business(id)}/concepts`, { body: { name: 'Cliente', type: 'EntityType', description: 'Quien compra' } }));
      expect(added).toEqual([expect.objectContaining({ change: 'added', key: 'Cliente', before: null, after: expect.objectContaining({ fragment: expect.objectContaining({ description: 'Quien compra' }) }) })]);
      const lineage = added[0].lineageId;

      const changed = await step('concept_edited', () =>
        answered(200, 'PUT', `${business(id)}/concepts/Cliente`, { ifMatch: '"1"', body: { name: 'Cliente', type: 'EntityType', description: 'Quien paga' } }),
      );
      expect(changed).toEqual([
        expect.objectContaining({ change: 'changed', lineageId: lineage, before: expect.objectContaining({ fragment: expect.objectContaining({ description: 'Quien compra' }) }), after: expect.objectContaining({ fragment: expect.objectContaining({ description: 'Quien paga' }) }) }),
      ]);

      const deleted = await step('concept_deleted', () => answered(204, 'DELETE', `${business(id)}/concepts/Cliente`));
      expect(deleted).toEqual([expect.objectContaining({ change: 'removed', lineageId: lineage, before: expect.objectContaining({ fragment: expect.objectContaining({ description: 'Quien paga' }) }), after: null })]);

      const preview = await answered(200, 'POST', `${business(id)}/history/1/elements/${lineage}/restore`, { ifMatch: '"3"', body: { dryRun: true } });
      expect(preview).toMatchObject({ canRestore: true, refusals: [], fromVersion: 1, nextVersion: 4 });
      const restored = await step('restored', () =>
        answered(200, 'POST', `${business(id)}/history/1/elements/${lineage}/restore`, { ifMatch: '"3"', body: { reason: 'Borrado por error' } }),
      );
      expect(restored).toEqual([expect.objectContaining({ change: 'added', lineageId: lineage, after: expect.objectContaining({ fragment: expect.objectContaining({ description: 'Quien compra' }) }) })]);
      expect((await answered(200, 'GET', `${business(id)}/concepts/Cliente`)).document.description).toBe('Quien compra');

      expect((await answered(200, 'GET', `${business(id)}/concepts/Cliente/history`)).total).toBe(4);
      expect((await answered(200, 'GET', `${business(id)}/history/compare`, { query: { from: '1', to: '2' } })).items.map((i: any) => i.key)).toEqual(['Cliente']);
      const audit = await db.auditEvent.findMany({ where: { targetId: id, action: 'ontology.business_restored' } });
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit)).not.toContain('Borrado por error');
    });

    it('the whole layer goes back as one version, and a version can be pinned and unpinned', async () => {
      const { id } = await fixture();
      await answered(200, 'POST', `${business(id)}/history/1/restore`, { ifMatch: '"2"', body: {} });
      expect(await version(id)).toBe(3);
      expect((await db.ontologyConcept.findMany({ where: { ontologyId: id } })).map((c) => c.name)).toEqual(['Cliente']);

      await answered(200, 'PUT', `${business(id)}/history/2/pin`, { body: { name: 'Con pedidos' } });
      const pinned = (await answered(200, 'GET', `${business(id)}/history`, { query: { type: 'pinned' } })).items;
      expect(pinned.map((v: any) => v.version)).toEqual([2]);
      await answered(204, 'DELETE', `${business(id)}/history/2/pin`);
      expect((await answered(200, 'GET', `${business(id)}/history`, { query: { type: 'pinned' } })).items).toEqual([]);
      expect(await db.changeVersion.count({ where: { ontologyId: id } })).toBe(3);
    });
  });
});
