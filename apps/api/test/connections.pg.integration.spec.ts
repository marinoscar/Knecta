/**
 * #637 against a real PostgreSQL: a cleared database lists every database, one
 * query lists 500 never-analysed tables without a negative estimate, and a
 * connection in use cannot be deleted (service 409 and the RESTRICT keys).
 *
 * Opt-in: runs only when CONNECTIONS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It creates and drops its own schema in that
 * database, and deletes its own user, connections, models and runs.
 *   CONNECTIONS_IT_DATABASE=smc637_it POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js connections.pg
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { PrismaClient } from '@prisma/client';
import { HttpException } from '@nestjs/common';
import { ConnectionsService } from '../src/connections/connections.service';
import { removeConnection } from '../src/connections/connection-removal';
import { DiscoveryService } from '../src/discovery/discovery.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.CONNECTIONS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
};
const SCHEMA = 'smc637_fixture';
const TABLES = 500;

async function sql(text: string): Promise<void> {
  const client = new Client({ ...pg, database });
  await client.connect();
  try {
    await client.query(text);
  } finally {
    await client.end();
  }
}

async function refusal(promise: Promise<unknown>): Promise<any> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  expect((error as HttpException).getStatus()).toBe(409);
  return (error as HttpException).getResponse();
}

describeIfDb('Connections (PostgreSQL integration, #637)', () => {
  jest.setTimeout(120_000);

  let prisma: PrismaClient;
  let service: ConnectionsService;
  let discovery: DiscoveryService;
  let userId: string;
  const connectionIds: string[] = [];

  async function newConnection(): Promise<string> {
    const connection = await service.create(
      {
        name: `smc637-${randomUUID()}`,
        description: 'fixture',
        dbType: 'postgresql',
        host: pg.host,
        port: pg.port,
        databaseName: database,
        username: pg.user,
        password: pg.password,
        useSsl: false,
      },
      userId,
    );
    connectionIds.push(connection.id);
    return connection.id;
  }

  const addModel = (connectionId: string, name: string) =>
    prisma.semanticModel.create({ data: { name, connectionId, databaseName: database! } });
  const addRun = (connectionId: string, data: Record<string, unknown> = {}) =>
    prisma.semanticModelRun.create({
      data: { connectionId, databaseName: database!, selectedSchemas: [], selectedTables: [], status: 'completed', ...data } as any,
    });

  beforeAll(async () => {
    if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    const url = `postgresql://${encodeURIComponent(pg.user)}:${encodeURIComponent(pg.password)}@${pg.host}:${pg.port}/${database}`;
    prisma = new PrismaClient({ datasources: { db: { url } } });
    service = new ConnectionsService(prisma as unknown as PrismaService, {} as any);
    discovery = new DiscoveryService(prisma as unknown as PrismaService);
    userId = (await prisma.user.create({ data: { email: `smc637-${randomUUID()}@example.com` } })).id;

    await sql(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await sql(`CREATE SCHEMA ${SCHEMA}`);
    // In batches: one transaction for 500 tables can exhaust the lock table
    for (let start = 0; start < TABLES; start += 100) {
      await sql(
        `DO $$ BEGIN FOR i IN ${start}..${start + 99} LOOP
           EXECUTE format('CREATE TABLE ${SCHEMA}.%I (id int)', 't' || i);
         END LOOP; END $$`,
      );
    }
    await sql(`CREATE VIEW ${SCHEMA}.v AS SELECT 1 AS one`);
  });

  afterAll(async () => {
    if (!prisma) return;
    const where = { connectionId: { in: connectionIds } };
    await prisma.semanticModelRun.deleteMany({ where });
    await prisma.semanticModel.deleteMany({ where });
    await prisma.dataConnection.deleteMany({ where: { id: { in: connectionIds } } });
    await prisma.auditEvent.deleteMany({ where: { actorUserId: userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    for (let start = 0; start < TABLES; start += 100) {
      const names = Array.from({ length: 100 }, (_, i) => `${SCHEMA}.t${start + i}`).join(', ');
      await sql(`DROP TABLE IF EXISTS ${names} CASCADE`);
    }
    await sql(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  });

  it('clearing the database stores null, and the connection then lists every database', async () => {
    const id = await newConnection();

    const updated = await service.update(id, { databaseName: null, description: null }, { id: userId, roles: ['admin'] });

    expect(updated.databaseName).toBeNull();
    expect(updated.description).toBeNull();
    expect(updated.username).toBe(pg.user);
    const stored = await prisma.dataConnection.findUniqueOrThrow({ where: { id } });
    expect(stored.databaseName).toBeNull();

    const listed = (await discovery.listDatabases(id)).data.map((d) => d.name);
    expect(listed).toEqual(expect.arrayContaining([database!, 'postgres']));
    await expect(service.testExisting(id, { id: userId, roles: ['admin'] })).resolves.toMatchObject({ success: true, database: expect.any(String) });
  });

  it('two servers that change the same connection follow each other: the check holds for what is written over (#1443)', async () => {
    const id = await newConnection();
    const url = `postgresql://${encodeURIComponent(pg.user)}:${encodeURIComponent(pg.password)}@${pg.host}:${pg.port}/${database}`;
    const other = new PrismaClient({ datasources: { db: { url } } });
    try {
      const second = new ConnectionsService(other as unknown as PrismaService, { get: () => undefined } as any);
      let sent: Promise<unknown> | undefined;
      let settled = false;
      // An administrator's change is written and not committed when the other request comes
      await prisma.$transaction(async (tx) => {
        await tx.dataConnection.update({ where: { id }, data: { host: 'new.example.com' } });
        sent = second.update(id, { host: pg.host, name: 'renamed' }, { id: userId, roles: ['contributor'] }).finally(() => (settled = true));
        sent.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(settled).toBe(false);
      });
      // The address it sends was the stored one when it asked; now it is another one
      await expect(sent).rejects.toMatchObject({ status: 400, response: { code: 'CONNECTION_PASSWORD_REQUIRED' } });
      expect(await prisma.dataConnection.findUniqueOrThrow({ where: { id } })).toMatchObject({ host: 'new.example.com', name: expect.stringMatching(/^smc637-/) });
    } finally {
      await other.$disconnect();
    }
  });

  it('lists 500 never-analysed tables with one query and no negative estimate', async () => {
    const id = await newConnection();
    const query = jest.spyOn(Client.prototype, 'query');

    const tables = (await discovery.listTables(id, database!, SCHEMA)).data;

    expect(query).toHaveBeenCalledTimes(1);
    query.mockRestore();
    expect(tables).toHaveLength(TABLES + 1);
    expect(tables.filter((t) => t.type === 'VIEW')).toHaveLength(1);
    expect(tables.filter((t) => t.rowCountEstimate !== undefined && t.rowCountEstimate < 0)).toEqual([]);
  });

  it('refuses to delete a connection in use with 409 and deletes nothing', async () => {
    const id = await newConnection();
    const model = await addModel(id, 'smc637 model');
    const orphan = await addRun(id);

    const body = await refusal(service.delete(id, userId));

    expect(body.code).toBe('CONNECTION_IN_USE');
    expect(body.details.semanticModels).toEqual([{ id: model.id, name: 'smc637 model' }]);
    expect(await prisma.dataConnection.count({ where: { id } })).toBe(1);
    expect(await prisma.semanticModelRun.count({ where: { id: orphan.id } })).toBe(1);

    // The database holds the line too (no cascade)
    await expect(prisma.dataConnection.delete({ where: { id } })).rejects.toThrow();
    expect(await prisma.semanticModel.count({ where: { id: model.id } })).toBe(1);
  });

  it('answers the same 409 when a model appears between the check and the delete', async () => {
    const id = await newConnection();
    const model = await addModel(id, 'smc637 late');
    let checks = 0;
    // The first check sees no model; the foreign key then refuses the delete
    const racing = {
      semanticModel: {
        findMany: (args: any) => (checks++ === 0 ? Promise.resolve([]) : prisma.semanticModel.findMany(args)),
      },
      semanticModelRun: prisma.semanticModelRun,
      semanticModelEvidenceClaim: prisma.semanticModelEvidenceClaim,
      semanticModelEvidenceRead: prisma.semanticModelEvidenceRead,
      dataConnection: prisma.dataConnection,
      $transaction: prisma.$transaction.bind(prisma),
    } as unknown as PrismaService;

    const body = await refusal(removeConnection(racing, id));

    expect(body.details.semanticModels).toEqual([{ id: model.id, name: 'smc637 late' }]);
    expect(await prisma.dataConnection.count({ where: { id } })).toBe(1);
  });

  it('runs left without a model do not block; a live one does', async () => {
    const id = await newConnection();
    const model = await addModel(id, 'smc637 gone');
    await addRun(id, { semanticModelId: model.id });
    await prisma.semanticModel.delete({ where: { id: model.id } });
    const live = await addRun(id, { status: 'executing' });

    const body = await refusal(service.delete(id, userId));
    expect(body.details).toEqual({ semanticModels: [], hidden: 0, activeRuns: 1 });

    await prisma.semanticModelRun.update({ where: { id: live.id }, data: { status: 'cancelled' } });
    await service.delete(id, userId);

    expect(await prisma.dataConnection.count({ where: { id } })).toBe(0);
    expect(await prisma.semanticModelRun.count({ where: { connectionId: id } })).toBe(0);
  });
});
