/**
 * The application of the access specs of the ontology routes (ACC.6, #1380): a
 * database of its own on a real PostgreSQL, a graph that stores nothing and
 * counts its calls, and people who differ only in their access to an item.
 */
import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { createFreshDatabase, migrateDatabase } from './access-pg.helper';
import { ApiClient, bootRealApp, seedDatabase, useEnvironment, type RealApp } from './auth-pg.helper';
import { fakeGraphFence } from './graph-fence';

export interface Person {
  id: string;
  token: string;
}

export interface OntologyAccessApp {
  real: RealApp;
  api: ApiClient;
  prisma: PrismaService;
  /** Sessions the graph was asked for: every read and write of Neo4j goes through one of them. */
  graph: { calls: number };
  /** `role` `everything`: every permission, without being an administrator. */
  person(displayName: string, role?: string): Promise<Person>;
}

/** A graph in which nothing is stored. */
function emptyGraph(seen: { calls: number }) {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { NeoGraphService } = require('../../src/neo-graph/neo-graph.service');
  const { NeoOntologyService } = require('../../src/ontologies/neo-ontology.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const tx = { run: async () => ({ records: [], summary: { counters: { updates: () => ({}) } } }) };
  const work = async (fn: (t: typeof tx) => unknown) => {
    seen.calls++;
    return fn(tx);
  };
  const graph = {
    onModuleInit: async () => undefined,
    onModuleDestroy: async () => undefined,
    verifyConnectivity: async () => undefined,
    readTransaction: work,
    writeTransaction: work,
    getSession: () => {
      seen.calls++;
      return { executeRead: work, executeWrite: work, run: tx.run, close: async () => undefined };
    },
  };
  const ontology = new NeoOntologyService(graph, {}, {});
  // A build writes its graph nowhere and succeeds
  Object.assign(ontology, {
    loadGraph: async () => ({ nodeCount: 3, relationshipCount: 1 }),
    embedGraph: async () => ({ total: 3, stored: 3, failed: 0, noProvider: false, errorCode: null }),
    fence: fakeGraphFence(),
    deleteGraph: async () => undefined,
  });
  return [
    { provide: NeoGraphService, useValue: graph },
    { provide: NeoOntologyService, useValue: ontology },
  ];
}

export async function bootOntologyAccess(database: string): Promise<OntologyAccessApp> {
  await createFreshDatabase(database);
  migrateDatabase(database);
  seedDatabase(database);
  useEnvironment(database, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
  const graph = { calls: 0 };
  const real = await bootRealApp({ providers: emptyGraph(graph), multipart: true });
  const prisma: PrismaService = real.module.get(require('../../src/prisma/prisma.service').PrismaService, { strict: false });

  const permissions = await prisma.permission.findMany({ select: { id: true } });
  await prisma.role.create({ data: { name: 'everything', rolePermissions: { create: permissions.map(({ id }) => ({ permissionId: id })) } } });

  const person = async (displayName: string, role = 'everything'): Promise<Person> => {
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const email = `${randomUUID()}@example.com`;
    const { id } = await prisma.user.create({ data: { email, displayName, userRoles: { create: { roleId } } } });
    return { id, token: real.module.get(JwtService).sign({ sub: id, email, roles: [role] }) };
  };

  return { real, api: new ApiClient(real.app), prisma, graph, person };
}
