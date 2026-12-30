/**
 * The application of the access specs of connections, the catalog and data
 * imports (ACC.4, #1378): the real HTTP application on a real PostgreSQL, a
 * second database as the warehouse of the connections, an in-memory object
 * storage, and people who differ only in their access.
 */
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient } from './access-pg.helper';
import { ApiClient, bootRealApp, pgSettings, seedDatabase, useEnvironment, type RealApp } from './auth-pg.helper';

export interface Person {
  id: string;
  name: string;
  token: string;
}

export type Subject = { kind: 'everyone' } | { kind: 'user'; id: string } | { kind: 'group'; id: string };

/** Knecta's own storage, as the configuration names it: nothing is ever sent there. */
export const OWN_STORAGE = { bucket: 'deposito-propio-7q', accessKey: 'AKIAPROPIO7Q', secretKey: 'clave-propia-7q', region: 'us-east-1' };

/** An object storage in memory; every uploaded file and table. */
export function memoryStorage() {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    upload: async (key: string, body: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      objects.set(key, Buffer.concat(chunks));
    },
    download: async (key: string) => Readable.from([objects.get(key)!]),
    delete: async (key: string) => void objects.delete(key),
    deleteByPrefix: async (prefix: string) => {
      const gone = [...objects.keys()].filter((key) => key.startsWith(prefix));
      gone.forEach((key) => objects.delete(key));
      return gone.length;
    },
    getBucket: () => OWN_STORAGE.bucket,
  };
}

export interface ConnectionsApp {
  real: RealApp;
  api: ApiClient;
  prisma: PrismaService;
  storage: ReturnType<typeof memoryStorage>;
  /** The warehouse database: `public.pedidos`, `public.clientes`, `main.salesorderheader`, `main.salesorderdetail`. */
  warehouse: string;
  person(displayName: string, role?: string): Promise<Person>;
  /** A tested PostgreSQL connection on the warehouse, private to its owner. */
  connection(owner: Person | null, name?: string, data?: Record<string, unknown>): Promise<string>;
  /** A grant of `use`, written as the database holds it. */
  grant(connectionId: string, subject: Subject): Promise<string>;
  group(name: string, members: Person[]): Promise<string>;
  /** Takes a new start: the rate limits are per person and minute. */
  close(): Promise<void>;
}

const warehouseOf = (database: string) => `${database}_wh`;

async function createWarehouse(database: string): Promise<void> {
  await createFreshDatabase(warehouseOf(database));
  const client = await openClient(warehouseOf(database));
  try {
    await client.query(`
      CREATE TABLE public.pedidos (id int PRIMARY KEY, cliente_id int, total numeric);
      CREATE TABLE public.clientes (id int PRIMARY KEY, region text);
      CREATE SCHEMA main;
      CREATE TABLE main.salesorderheader (salesorderid int PRIMARY KEY);
      CREATE TABLE main.salesorderdetail (salesorderid int, salesorderdetailid int PRIMARY KEY);
      INSERT INTO public.pedidos VALUES (1, 1, 10);
      INSERT INTO public.clientes VALUES (1, 'norte');
    `);
  } finally {
    await client.end();
  }
}

/** Boots the application on `database`, which `prepareDatabase` made. */
export async function bootConnectionsApp(database: string, storage = memoryStorage()): Promise<ConnectionsApp> {
  useEnvironment(database, {
    OPENAI_API_KEY: undefined,
    ANTHROPIC_API_KEY: undefined,
    AZURE_OPENAI_API_KEY: undefined,
    S3_BUCKET: OWN_STORAGE.bucket,
    S3_REGION: OWN_STORAGE.region,
    AWS_ACCESS_KEY_ID: OWN_STORAGE.accessKey,
    AWS_SECRET_ACCESS_KEY: OWN_STORAGE.secretKey,
  });
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { STORAGE_PROVIDER } = require('../../src/storage/providers/storage-provider.interface');
  const real = await bootRealApp({ providers: [{ provide: STORAGE_PROVIDER, useValue: storage }], multipart: true });
  const prisma: PrismaService = real.module.get(require('../../src/prisma/prisma.service').PrismaService, { strict: false });
  const { encrypt, getEncryptionKey } = require('../../src/common/utils/encryption.util');
  const warehouse = warehouseOf(database);

  const person = async (name: string, role = 'contributor'): Promise<Person> => {
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const email = `${randomUUID()}@example.com`;
    const { id } = await prisma.user.create({ data: { email, displayName: name, userRoles: { create: { roleId } } } });
    return { id, name, token: real.module.get(JwtService, { strict: false }).sign({ sub: id, email, roles: [role] }) };
  };

  return {
    real,
    api: new ApiClient(real.app),
    prisma,
    storage,
    warehouse,
    person,
    connection: async (owner, name = `Conexion-${randomUUID()}`, data = {}) => {
      const { id } = await prisma.dataConnection.create({
        data: {
          name,
          dbType: 'postgresql',
          host: pgSettings.host,
          port: pgSettings.port,
          databaseName: warehouse,
          username: pgSettings.user,
          encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
          useSsl: false,
          lastTestResult: true,
          lastTestMessage: 'Connected',
          ownerUserId: owner?.id ?? null,
          createdByUserId: owner?.id ?? null,
          ...data,
        } as never,
      });
      return id;
    },
    grant: async (connectionId, subject) => {
      const { id } = await prisma.accessGrant.create({
        data: {
          subject: subject.kind,
          level: 'use',
          connectionId,
          userId: subject.kind === 'user' ? subject.id : null,
          groupId: subject.kind === 'group' ? subject.id : null,
        },
      });
      return id;
    },
    group: async (name, members) => {
      const { id } = await prisma.userGroup.create({ data: { name: `${name}-${randomUUID().slice(0, 8)}`, members: { create: members.map(({ id: userId }) => ({ userId })) } } });
      return id;
    },
    close: () => real.close(),
  };
}

export async function prepareDatabase(database: string): Promise<void> {
  await createFreshDatabase(database);
  migrateDatabase(database);
  seedDatabase(database);
  await createWarehouse(database);
}

export async function dropDatabases(database: string): Promise<void> {
  await dropDatabase(database);
  await dropDatabase(warehouseOf(database));
}

/** An answer without the time, and with `id` and every other UUID replaced: what two refusals are compared by. */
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

export const connectionNotFound = (id: string) => `Connection with ID ${id} not found`;
