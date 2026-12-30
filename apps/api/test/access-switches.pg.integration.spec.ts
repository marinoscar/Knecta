/**
 * The access switches (ACC.8, #1382) over real HTTP with two API processes on
 * one PostgreSQL: public links to chats, and connections made by Contributors.
 * A switch changed through one process holds on the other at once.
 *
 * Opt-in: runs only with ACCESS_CONTROL_IT=1 (test/helpers/access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import { rm } from 'fs/promises';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { describeAccessPg, openClient } from './helpers/access-pg.helper';
import { pgSettings } from './helpers/auth-pg.helper';
import { bootConnectionsApp, dropDatabases, memoryStorage, prepareDatabase, type ConnectionsApp, type Person } from './helpers/access-connections.helper';

const DB = 'knecta_access_switches';
const GONE = 'This shared conversation is no longer available';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

jest.setTimeout(120_000);

describeAccessPg('Access switches with two API processes, on PostgreSQL (#1382)', () => {
  let one: ConnectionsApp;
  let two: ConnectionsApp;
  let admin: Person;
  let owner: Person;
  const imports: string[] = [];

  beforeAll(async () => {
    await prepareDatabase(DB);
    const storage = memoryStorage();
    one = await bootConnectionsApp(DB, storage);
    two = await bootConnectionsApp(DB, storage);
    admin = await one.person('Valentina Cisneros', 'admin');
    owner = await one.person('Santiago Peralta');
  }, 300_000);

  afterAll(async () => {
    // In the reverse order of the start: each captures the output
    await two?.close();
    await one?.close();
    for (const id of imports) await rm(join('/tmp', 'data-imports', id), { recursive: true, force: true });
    await dropDatabases(DB);
  }, 60_000);

  const data = (res: { body: any }) => res.body.data ?? res.body;
  const refusal = (res: { status: number; body: any }) => [res.status, res.body.code];
  const call = (person: Person, method: Method, path: string, body?: unknown, server = one) => server.api.send(method, `/api/${path}`, { token: person.token, body });
  const patchAccess = async (access: object, server = one) => {
    const res = await call(admin, 'patch', 'system-settings', { access }, server);
    expect(res.status).toBe(200);
    return data(res).access;
  };
  const links = (enabled: boolean, server = one) => patchAccess({ publicChatLinks: { enabled } }, server);
  const connections = (contributorsCreateConnections: boolean, server = one) => patchAccess({ contributorsCreateConnections }, server);
  const lastAudit = async () => (await one.prisma.auditEvent.findFirstOrThrow({ where: { targetType: 'system_settings' }, orderBy: { createdAt: 'desc' } })).meta as Record<string, unknown>;

  it('the seed of a new installation leaves both off', async () => {
    expect(data(await call(admin, 'get', 'system-settings')).access).toEqual({ publicChatLinks: { enabled: false }, contributorsCreateConnections: false });
  });

  it('audits each change with from and to, and a replace without the block keeps both', async () => {
    await links(true);
    expect(await lastAudit()).toMatchObject({ publicChatLinks: { from: false, to: true } });
    await connections(true);
    expect(await lastAudit()).toMatchObject({ contributorsCreateConnections: { from: false, to: true } });
    expect(await lastAudit()).not.toHaveProperty('publicChatLinks');

    const { ui, features } = data(await call(admin, 'get', 'system-settings'));
    const replaced = await call(admin, 'put', 'system-settings', { ui, features });
    expect([replaced.status, data(replaced).access]).toEqual([200, { publicChatLinks: { enabled: true }, contributorsCreateConnections: true }]);
    await connections(false);
    expect(await lastAudit()).toMatchObject({ contributorsCreateConnections: { from: true, to: false } });
    await links(false);
  });

  describe('public links', () => {
    beforeEach(() => links(true));

    const ontology = async (of: Person) => (await one.prisma.ontology.create({ data: { name: `Ventas ${randomUUID()}`, status: 'ready', ownerUserId: of.id } })).id;
    const chatOf = async (person: Person, ontologyId: string) =>
      (
        await one.prisma.dataChat.create({
          data: { name: 'Pedidos del norte', ontologyId, ownerId: person.id, messages: { create: [{ role: 'user', content: '¿Cuántos pedidos?', status: 'complete' }] } },
        })
      ).id;
    const make = (person: Person, chatId: string, server = one) => call(person, 'post', `data-agent/chats/${chatId}/share`, {}, server);
    const linked = async (person: Person, ontologyId: string) => {
      const chatId = await chatOf(person, ontologyId);
      const made = await make(person, chatId);
      expect(made.status).toBe(201);
      return { chatId, token: data(made).shareToken as string };
    };
    const open = (token: string, server = one) => server.api.send('get', `/api/data-agent/share/${token}`);
    const views = async (token: string) => (await one.prisma.dataChatShare.findFirstOrThrow({ where: { shareToken: token } })).viewCount;
    const gone = async (token: string) => {
      const before = await views(token);
      for (const server of [one, two]) {
        const res = await open(token, server);
        expect([res.status, res.body.message]).toEqual([410, GONE]);
      }
      expect(await views(token)).toBe(before);
    };

    it('turned off on one process, a link is 410 on both at once, and opens again when on', async () => {
      const { chatId, token } = await linked(owner, await ontology(owner));
      expect([(await open(token)).status, (await open(token, two)).status, await views(token)]).toEqual([200, 200, 2]);

      await links(false, two);
      await gone(token);
      for (const server of [one, two]) expect(refusal(await make(owner, chatId, server))).toEqual([403, 'PUBLIC_LINKS_DISABLED']);
      // The link itself is still there, to read and to revoke
      expect(data(await call(owner, 'get', `data-agent/chats/${chatId}/share`)).shareToken).toBe(token);

      await links(true);
      expect([(await open(token, two)).status, await views(token)]).toEqual([200, 3]);

      await links(false);
      expect((await call(owner, 'delete', `data-agent/chats/${chatId}/share`)).status).toBe(204);
      await links(true);
      await gone(token);
    });

    it('closes when its person loses the ontology, who can still revoke it, and opens again with the access', async () => {
      const ontologyId = await ontology(owner);
      const ximena = await one.person('Ximena Robledo');
      const grant = () => one.prisma.accessGrant.create({ data: { ontologyId, subject: 'user', userId: ximena.id, level: 'use' } });
      const { id } = await grant();
      const { chatId, token } = await linked(ximena, ontologyId);
      expect((await open(token)).status).toBe(200);

      await one.prisma.accessGrant.delete({ where: { id } });
      await gone(token);
      expect(refusal(await make(ximena, chatId))).toEqual([403, 'ONTOLOGY_ACCESS_REMOVED']);
      expect((await call(ximena, 'get', `data-agent/chats/${chatId}/share`)).status).toBe(200);

      await grant();
      expect((await open(token)).status).toBe(200);
      expect((await call(ximena, 'delete', `data-agent/chats/${chatId}/share`)).status).toBe(204);
    });

    it('is 410 for an expired link and for a disabled account, and 404 for an unknown token', async () => {
      const joaquin = await one.person('Joaquín Ibáñez');
      const ontologyId = await ontology(joaquin);
      const expired = await linked(joaquin, ontologyId);
      await one.prisma.dataChatShare.updateMany({ where: { shareToken: expired.token }, data: { expiresAt: new Date(Date.now() - 1000) } });
      await gone(expired.token);

      const { token } = await linked(joaquin, ontologyId);
      await one.prisma.user.update({ where: { id: joaquin.id }, data: { isActive: false } });
      await gone(token);

      const unknown = await open(randomUUID());
      expect([unknown.status, unknown.body.message]).toEqual([404, 'Share not found']);
      await links(false);
      expect((await open(randomUUID())).status).toBe(404);
    });

    it('refuses in order: permission, own chat, switch, access; and tells each person what they can do', async () => {
      const ontologyId = await ontology(owner);
      const viewer = await one.person('Camila Ordóñez', 'viewer');
      await one.prisma.accessGrant.create({ data: { ontologyId, subject: 'user', userId: viewer.id, level: 'use' } });
      const other = await one.person('Emiliano Zárate');
      const publicLinks = async (person: Person, server = one) => data(await call(person, 'get', 'data-agent/features', undefined, server)).publicLinks.enabled;

      const viewers = await make(viewer, await chatOf(viewer, ontologyId));
      expect(viewers.status).toBe(403);
      expect(['PUBLIC_LINKS_DISABLED', 'ONTOLOGY_ACCESS_REMOVED']).not.toContain(viewers.body.code);
      expect([await publicLinks(viewer), await publicLinks(owner), await publicLinks(admin)]).toEqual([false, true, true]);

      // A chat of Emiliano on an ontology he does not reach
      const chatId = await chatOf(other, ontologyId);
      await links(false);
      expect([await publicLinks(owner), await publicLinks(owner, two)]).toEqual([false, false]);
      expect((await make(owner, chatId)).status).toBe(404);
      expect(refusal(await make(other, chatId))).toEqual([403, 'PUBLIC_LINKS_DISABLED']);
      await links(true);
      expect(refusal(await make(other, chatId))).toEqual([403, 'ONTOLOGY_ACCESS_REMOVED']);
      expect(await one.prisma.dataChatShare.count({ where: { chatId } })).toBe(0);
    });
  });

  describe('connections made by Contributors', () => {
    const settings = () => ({ dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName: one.warehouse, username: pgSettings.user, password: pgSettings.password, useSsl: false });
    const create = (person: Person, server = one) => call(person, 'post', 'connections', { name: `Bodega-${randomUUID()}`, ...settings() }, server);
    const canCreate = async (person: Person, server = one) => data(await call(person, 'get', 'connections', undefined, server)).canCreate;

    afterEach(() => connections(false));

    it('lets a Contributor create and test only while the switch is on, on both processes at once; a Viewer never', async () => {
      const viewer = await one.person('Camila Ordóñez', 'viewer');
      const attempt = async (person: Person, server: ConnectionsApp) => [
        refusal(await create(person, server)),
        refusal(await call(person, 'post', 'connections/test', settings(), server)),
        await canCreate(person, server),
      ];
      const closed = [[403, 'CONNECTION_CREATION_RESTRICTED'], [403, 'CONNECTION_CREATION_RESTRICTED'], false];
      const opened = [[201, undefined], [201, undefined], true];

      expect(await attempt(owner, one)).toEqual(closed);
      expect(await attempt(admin, one)).toEqual(opened);
      await connections(true);
      expect(await attempt(owner, two)).toEqual(opened);
      expect(await attempt(owner, one)).toEqual(opened);
      const refused = await attempt(viewer, two);
      expect(refused.map((answer) => (Array.isArray(answer) ? answer[0] : answer))).toEqual([403, 403, false]);
      await connections(false, two);
      expect(await attempt(owner, one)).toEqual(closed);

      expect(await one.prisma.dataConnection.count({ where: { ownerUserId: owner.id } })).toBe(2);
    });

    it('its owner changes a setting while it is on, and sends the password again for another address', async () => {
      const connection = await one.connection(owner);
      const patch = (body: object) => call(owner, 'patch', `connections/${connection}`, body);
      const stored = () => one.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } });
      const before = await stored();

      expect(refusal(await patch({ host: 'otra.example' }))).toEqual([403, 'CONNECTION_CREATION_RESTRICTED']);
      await connections(true, two);
      for (const change of [{ host: 'otra.example' }, { port: 6543 }]) {
        expect(refusal(await patch(change))).toEqual([400, 'CONNECTION_PASSWORD_REQUIRED']);
      }
      expect(await stored()).toEqual(before);
      expect((await patch({ host: 'otra.example', password: 'otra-clave' })).status).toBe(200);
      expect((await stored()).host).toBe('otra.example');
    });

    it('a switch turned off while a change waits for the row refuses it', async () => {
      const connection = await one.connection(owner);
      const before = await one.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } });
      await connections(true);
      const other = await openClient(DB);
      try {
        await other.query('BEGIN');
        await other.query('SELECT 1 FROM data_connections WHERE id = $1 FOR UPDATE', [connection]);
        const waiting = call(owner, 'patch', `connections/${connection}`, { host: 'otra.example', password: 'otra-clave' }).then((res) => res);
        const blocked = async () =>
          (await other.query("SELECT 1 FROM pg_locks l JOIN pg_stat_activity a USING (pid) WHERE NOT l.granted AND a.datname = $1", [DB])).rowCount;
        for (let i = 0; i < 100 && !(await blocked()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
        expect(await blocked()).toBeGreaterThan(0);
        await connections(false, two);
        await other.query('COMMIT');
        expect(refusal(await waiting)).toEqual([403, 'CONNECTION_CREATION_RESTRICTED']);
      } finally {
        await other.end();
      }
      expect(await one.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } })).toEqual(before);
    });

    it('a change of settings needs one database connection only', async () => {
      const connection = await one.connection(owner);
      await connections(true);
      const url = `postgresql://${pgSettings.user}:${pgSettings.password}@${pgSettings.host}:${pgSettings.port}/${DB}?connection_limit=1&pool_timeout=3`;
      const single = new PrismaClient({ datasources: { db: { url } } });
      try {
        /* eslint-disable-next-line @typescript-eslint/no-var-requires */
        const { ConnectionsService } = require('../src/connections/connections.service');
        const service = new ConnectionsService(single, { get: () => undefined });
        const person = { id: owner.id, roles: ['contributor'], permissions: ['connections:write'] };
        expect(await service.update(connection, { port: 6543, password: 'otra-clave' }, person)).toMatchObject({ port: 6543 });
      } finally {
        await single.$disconnect();
      }
    });

    it('a switch that cannot be read refuses a change of settings, and the name can still be changed', async () => {
      const connection = await one.connection(owner);
      await connections(true);
      const stored = () => one.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } });
      const before = await stored();
      const patch = (body: object) => call(owner, 'patch', `connections/${connection}`, body);
      await one.prisma.$executeRaw`ALTER TABLE system_settings RENAME TO system_settings_away`;
      try {
        expect((await patch({ host: 'otra.example', password: 'otra-clave' })).status).toBe(500);
        expect(await stored()).toEqual(before);
        expect((await patch({ name: 'Bodega norte' })).status).toBe(200);
      } finally {
        await one.prisma.$executeRaw`ALTER TABLE system_settings_away RENAME TO system_settings`;
      }
      expect(await stored()).toMatchObject({ name: 'Bodega norte', host: before.host });
    });

    it('a file is imported with the switch off, and the settings of its connection stay closed with it on', async () => {
      const lucia = await one.person('Lucía Herrera');
      const uploaded = await request(one.real.app.getHttpServer())
        .post('/api/data-imports/upload')
        .set('Authorization', `Bearer ${lucia.token}`)
        .field('name', 'Clientes')
        .attach('file', Buffer.from('id,nombre\n1,Sofia\n'), { filename: 'clientes.csv', contentType: 'text/csv' });
      expect(uploaded.status).toBe(201);
      const importId = data(uploaded).id as string;
      imports.push(importId);
      const runId = data(await call(lucia, 'post', 'data-imports/runs', { importId })).id;
      const live = ['pending', 'parsing', 'converting', 'uploading', 'connecting'];
      let status = 'pending';
      for (let i = 0; i < 600 && live.includes(status); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        status = data(await call(lucia, 'get', `data-imports/runs/${runId}`)).status;
      }
      expect(status).toBe('completed');
      const { connectionId } = await one.prisma.dataImport.findUniqueOrThrow({ where: { id: importId } });
      const stored = () => one.prisma.dataConnection.findUniqueOrThrow({ where: { id: connectionId! } });
      const before = await stored();

      await connections(true);
      for (const change of [{ host: 'otra.example' }, { host: 'otra.example', username: 'x', password: 'otra-clave' }, { options: { bucket: 'otro' } }]) {
        expect(refusal(await call(lucia, 'patch', `connections/${connectionId}`, change))).toEqual([403, 'CONNECTION_CREATION_RESTRICTED']);
      }
      expect(await stored()).toEqual(before);
    });
  });
});
