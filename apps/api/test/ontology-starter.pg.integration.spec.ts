/**
 * #1294: the starter files of a new ontology, downloaded from the real API and
 * imported into an empty ontology of a real PostgreSQL. No Neo4j: the graph is
 * stubbed.
 *
 * Opt-in, with EXCEL_IMPORT_IT_DATABASE as `ontology-excel-import.pg...` has it:
 * this spec drops, creates, migrates and drops `<that name>_starter`.
 *   EXCEL_IMPORT_IT_DATABASE=excel_import npx jest --config ./test/jest.config.js -w 1 'ontology-starter\.pg'
 */
import type { PrismaClient } from '@prisma/client';
import { load } from 'js-yaml';
import request from 'supertest';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type BootOptions, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';

const database = process.env.EXCEL_IMPORT_IT_DATABASE ? `${process.env.EXCEL_IMPORT_IT_DATABASE}_starter` : undefined;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(600_000);

/** A graph in which nothing is stored. */
function emptyGraph(): BootOptions['providers'] {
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
}

describeIfDb('Ontology starter files (PostgreSQL, #1294)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let token: string;
  let userId: string;

  const send = (method: 'get' | 'post', path: string, body?: object) => {
    const sent = request(real.app.getHttpServer())[method](`/api/ontologies${path}`).set('Authorization', `Bearer ${token}`);
    return body ? sent.send(body) : sent;
  };

  beforeAll(async () => {
    useEnvironment(database!, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp({ providers: emptyGraph() });
    db = prismaFor(database!);
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    userId = (
      await db.user.create({ data: { email: 'ana.morales@example.test', displayName: 'Ana Morales', userRoles: { create: { roleId: role.id } } } })
    ).id;
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    token = real.module.get(JwtService, { strict: false }).sign({ sub: userId, email: 'ana.morales@example.test', roles: ['admin'] });
  });

  afterAll(async () => {
    await real?.app.close();
    await db?.$disconnect();
    await dropDatabase(database!);
  });

  it.each([
    ['yaml', 'merge'],
    ['json', 'merge'],
    ['yaml', 'replace'],
    ['json', 'replace'],
  ])('imports the %s file into an empty ontology (%s) with no problem and no warning', async (format, mode) => {
    const name = `Ventas ${format} ${mode}`;
    const id = (await db.ontology.create({ data: { name, status: 'ready', createdByUserId: userId } })).id;
    const file = (await send('get', `/business/template?format=${format}`).buffer(true).parse((res, done) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => done(null, text));
    }).expect(200)).body as string;

    const validated = (await send('post', `/${id}/business/validate`, { ontology: file }).expect(200)).body.data;
    expect(validated).toEqual({ valid: true, problems: [] });

    for (const dryRun of [true, false]) {
      const res = await send('post', `/${id}/business/import`, { mode, dryRun, ontology: file });
      expect([200, 201]).toContain(res.status);
      expect([res.body.data.valid, res.body.data.problems, res.body.data.dryRun]).toEqual([true, [], dryRun]);
      expect(res.body.data.domains.added).toEqual(['Sales']);
    }

    const document = load(file) as any;
    const model = await db.ontologyBusinessModel.findUniqueOrThrow({ where: { ontologyId: id } });
    expect(model.description).toBe(document.description);
    expect(model.annotations).toEqual(document.annotations);
    // A Merge keeps the ontology's own name; "Example" is never the name of the ontology
    expect((await db.ontology.findUniqueOrThrow({ where: { id } })).name).toBe(name);
    // The business record takes the file's name only when the whole layer is replaced
    expect(model.name).toBe(mode === 'merge' ? name : 'Example');
    const concepts = await db.ontologyConcept.findMany({ where: { ontologyId: id, type: 'entity' } });
    expect(concepts.map((c) => c.name).sort()).toEqual(['Customer', 'Product', 'SalesOrder']);
  });
});
