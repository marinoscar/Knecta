/**
 * The application of the access specs of semantic models (ACC.5, #1379): a
 * database of its own on a real PostgreSQL, a data source that is a socket
 * which only counts who connects to it, and people who differ only in their
 * access to a model and to its connection.
 *
 * Every statement or listing that would reach a warehouse has to open that
 * socket first, so a count that does not move proves that nothing was sent.
 */
import { randomUUID } from 'crypto';
import { createServer, type Server } from 'net';
import { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { authoringDocument } from '../../src/semantic-models/elements/__tests__/authoring-fixtures';
import { createFreshDatabase, migrateDatabase } from './access-pg.helper';
import { ApiClient, bootRealApp, seedDatabase, useEnvironment, type RealApp } from './auth-pg.helper';

export interface Person {
  id: string;
  name: string;
  token: string;
}

/** A data source that is never there: it counts the connections made to it and drops them. */
export interface Trap {
  port: number;
  /** Connections made so far. */
  opened: number;
  close(): Promise<void>;
}

export async function openTrap(): Promise<Trap> {
  let server: Server;
  const trap: Trap = {
    port: 0,
    opened: 0,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
  server = createServer((socket) => {
    trap.opened++;
    socket.on('error', () => undefined);
    socket.destroy();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  trap.port = (server.address() as { port: number }).port;
  return trap;
}

export type Grant = [Person, 'use' | 'edit'];

export interface ModelAccessApp {
  real: RealApp;
  api: ApiClient;
  prisma: PrismaService;
  trap: Trap;
  /** A second application over the same database, as a second copy behind a load balancer. */
  second(): Promise<{ real: RealApp; api: ApiClient }>;
  /** `contributor` unless said; `nothing` is a role without any permission. */
  person(displayName: string, role?: string): Promise<Person>;
  /** A PostgreSQL connection on the trap. */
  connection(owner: Person, users?: Person[]): Promise<string>;
  /** A ready model; each source is `[key, connectionId]`, its database is the key `db`. */
  model(owner: Person, sources: [string, string][], grants?: Grant[], document?: unknown): Promise<string>;
  close(): Promise<void>;
}

export async function bootModelAccess(database: string): Promise<ModelAccessApp> {
  await createFreshDatabase(database);
  migrateDatabase(database);
  seedDatabase(database);
  useEnvironment(database, { OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined });
  const trap = await openTrap();
  const real = await bootRealApp({ multipart: true });
  /* eslint-disable @typescript-eslint/no-var-requires */
  const prisma: PrismaService = real.module.get(require('../../src/prisma/prisma.service').PrismaService, { strict: false });
  const { encrypt, getEncryptionKey } = require('../../src/common/utils/encryption.util');
  /* eslint-enable @typescript-eslint/no-var-requires */
  await prisma.role.create({ data: { name: 'nothing' } });
  const extra: RealApp[] = [];

  const person = async (displayName: string, role = 'contributor'): Promise<Person> => {
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const email = `${randomUUID()}@example.com`;
    const { id } = await prisma.user.create({ data: { email, displayName, userRoles: { create: { roleId } } } });
    return { id, name: displayName, token: real.module.get(JwtService, { strict: false }).sign({ sub: id, email, roles: [role] }) };
  };

  return {
    real,
    api: new ApiClient(real.app),
    prisma,
    trap,
    person,
    second: async () => {
      const other = await bootRealApp({ multipart: true });
      extra.push(other);
      return { real: other, api: new ApiClient(other.app) };
    },
    connection: async (owner, users = []) => {
      const { id } = await prisma.dataConnection.create({
        data: {
          name: `Bodega-${randomUUID()}`,
          dbType: 'postgresql',
          host: '127.0.0.1',
          port: trap.port,
          databaseName: 'db',
          username: 'lector',
          encryptedCredential: encrypt('clave', getEncryptionKey()),
          useSsl: false,
          lastTestResult: true,
          ownerUserId: owner.id,
          createdByUserId: owner.id,
          grants: { create: users.map(({ id: userId }) => ({ subject: 'user' as const, level: 'use' as const, userId })) },
        },
      });
      return id;
    },
    model: async (owner, sources, grants = [], document = authoringDocument()) => {
      const { id } = await prisma.semanticModel.create({
        data: {
          name: `Modelo-${randomUUID()}`,
          status: 'ready',
          model: document as object,
          connectionId: sources[0][1],
          databaseName: 'db',
          ownerUserId: owner.id,
          createdByUserId: owner.id,
          sources: { create: sources.map(([key, connectionId], position) => ({ key, connectionId, databaseName: position === 0 ? 'db' : key, position })) },
          grants: { create: grants.map(([who, level]) => ({ subject: 'user' as const, level, userId: who.id })) },
        },
      });
      return id;
    },
    close: async () => {
      // The last application opened is the first closed: each restores the output streams it wrapped
      for (const other of extra.reverse()) await other.close();
      await real.close();
      await trap.close();
    },
  };
}

/** An answer without the time, the ids of the path and of the item: what two refusals are compared by. */
export function comparable(res: { status: number; body: unknown }, id: string) {
  return {
    status: res.status,
    body: JSON.parse(
      JSON.stringify({ ...(res.body as object), timestamp: '-' })
        .split(id)
        .join('<id>')
        .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<uuid>'),
    ),
  };
}
