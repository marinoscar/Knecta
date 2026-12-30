/**
 * Access control on the routes of connections, discovery and the catalog
 * (ACC.4, #1378) over real HTTP on a real PostgreSQL: who gets what on each
 * route, that no access is the answer of an unknown id, what each level sees,
 * and who makes and changes connections.
 *
 * Opt-in: runs only with ACCESS_CONTROL_IT=1. The connection to PostgreSQL
 * comes from the AUTH_E2E_PG_* variables (default postgres/postgres on
 * 127.0.0.1:5432); the user needs CREATEDB.
 */
import { randomUUID } from 'crypto';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { describeAccessPg } from './helpers/access-pg.helper';
import { pgSettings } from './helpers/auth-pg.helper';
import { bootConnectionsApp, comparable, connectionNotFound, dropDatabases, prepareDatabase, type ConnectionsApp, type Person } from './helpers/access-connections.helper';

const DB = 'knecta_access_connections';

type Who = 'owner' | 'admin' | 'granted' | 'group' | 'everyone' | 'none';
const WHOS: Who[] = ['owner', 'admin', 'granted', 'group', 'everyone', 'none'];
type Statuses = Record<Who, number>;

/** Anyone with access may; without it the connection is unknown. */
const USE: Statuses = { owner: 200, admin: 200, granted: 200, group: 200, everyone: 200, none: 404 };
/** The owner and administrators may; with "Can use" 403. */
const managed = (status: number): Statuses => ({ owner: status, admin: status, granted: 403, group: 403, everyone: 403, none: 404 });

interface Route {
  /** As the controller declares it. */
  route: string;
  statuses: Statuses;
  send(id: string, database: string): { method: 'get' | 'post' | 'put' | 'patch' | 'delete'; path: string; body?: unknown };
}

const discovery = (route: string, path: (db: string) => string): Route => ({
  route: `GET connections/:id/${route}`,
  statuses: USE,
  send: (id, db) => ({ method: 'get', path: `/api/connections/${id}/${path(db)}` }),
});

const ROUTES: Route[] = [
  { route: 'GET connections/:id', statuses: USE, send: (id) => ({ method: 'get', path: `/api/connections/${id}` }) },
  { route: 'PATCH connections/:id', statuses: managed(200), send: (id) => ({ method: 'patch', path: `/api/connections/${id}`, body: { description: 'Ventas' } }) },
  { route: 'DELETE connections/:id', statuses: managed(204), send: (id) => ({ method: 'delete', path: `/api/connections/${id}` }) },
  { route: 'POST connections/:id/test', statuses: managed(201), send: (id) => ({ method: 'post', path: `/api/connections/${id}/test` }) },
  { route: 'GET connections/:id/query-history', statuses: USE, send: (id) => ({ method: 'get', path: `/api/connections/${id}/query-history` }) },
  // 422: PostgreSQL has none to switch on (test/access-query-history.pg.integration.spec.ts has one)
  { route: 'PUT connections/:id/query-history', statuses: managed(422), send: (id) => ({ method: 'put', path: `/api/connections/${id}/query-history`, body: { enabled: false, days: 30, excludeLogins: [] } }) },
  { route: 'GET catalog/usage', statuses: USE, send: (id) => ({ method: 'get', path: `/api/catalog/usage?connectionId=${id}` }) },
  discovery('databases', () => 'databases'),
  discovery('databases/:db/schemas', (db) => `databases/${db}/schemas`),
  discovery('databases/:db/schemas/:schema/tables', (db) => `databases/${db}/schemas/public/tables`),
  discovery('databases/:db/schemas/:schema/tables/:table/columns', (db) => `databases/${db}/schemas/public/tables/pedidos/columns`),
  { route: 'GET catalog/connections/:id/tree', statuses: USE, send: (id) => ({ method: 'get', path: `/api/catalog/connections/${id}/tree` }) },
  { route: 'GET catalog/tables', statuses: USE, send: (id) => ({ method: 'get', path: `/api/catalog/tables?connectionIds=${id}&q=ped` }) },
  { route: 'POST catalog/tables/resolve', statuses: USE, send: (id) => ({ method: 'post', path: '/api/catalog/tables/resolve', body: { filter: { connectionIds: [id], q: 'ped' } } }) },
  { route: 'GET catalog/tables/columns', statuses: USE, send: (id, db) => ({ method: 'get', path: `/api/catalog/tables/columns?connectionId=${id}&database=${db}&schema=public&table=pedidos` }) },
];

/** Routes that name no connection in their request: listed or creation routes, each with a test below. */
const WITHOUT_AN_ID = ['GET connections', 'POST connections', 'POST connections/test', 'GET catalog/connections'];

describeAccessPg('Connections, discovery and catalog under access control, on PostgreSQL', () => {
  let app: ConnectionsApp;
  let admin: Person;
  let owner: Person;

  beforeAll(async () => {
    await prepareDatabase(DB);
    app = await bootConnectionsApp(DB);
    admin = await app.person('Valentina Cisneros', 'admin');
    owner = await app.person('Santiago Peralta');
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await dropDatabases(DB);
  }, 60_000);

  /** A connection of `owner` and one person for each way to reach it, or not to. */
  async function scene(role = 'contributor') {
    const connection = await app.connection(owner, `Bodega-${randomUUID()}`);
    const granted = await app.person('Ximena Robledo', role);
    const member = await app.person('Joaquín Ibáñez', role);
    const everyone = await app.person('Renata Olmedo', role);
    const none = await app.person('Emiliano Zárate', role);
    await app.grant(connection, { kind: 'user', id: granted.id });
    await app.grant(connection, { kind: 'group', id: await app.group('Finanzas', [member]) });
    return { connection, people: { owner, admin, granted, group: member, everyone, none } as Record<Who, Person> };
  }

  /** The grant to everyone would let `none` in: it is given to a connection of its own for that column. */
  async function personFor(who: Who) {
    const built = await scene();
    if (who === 'everyone') await app.grant(built.connection, { kind: 'everyone' });
    return { connection: built.connection, person: built.people[who] };
  }

  const ask = (route: Route, id: string, who: Person) => {
    const { method, path, body } = route.send(id, app.warehouse);
    return app.api.send(method, path, { token: who.token, body });
  };

  it('lists every mounted route of connections, discovery and the catalog in the table of this spec', () => {
    const container = app.real.module.get(ModulesContainer, { strict: false });
    const mounted: string[] = [];
    for (const module of container.values()) {
      for (const { metatype } of module.controllers.values()) {
        if (!metatype) continue;
        const prefix = String(Reflect.getMetadata(PATH_METADATA, metatype) ?? '');
        for (const name of Object.getOwnPropertyNames(metatype.prototype)) {
          const handler = metatype.prototype[name];
          const method = Reflect.getMetadata(METHOD_METADATA, handler);
          if (method === undefined) continue;
          const path = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
          const full = [prefix, path].filter((p) => p && p !== '/').join('/').replace(/\/+/g, '/').replace(/:database\b/g, ':db').replace(/:schemaName\b/g, ':schema').replace(/:tableName\b/g, ':table');
          if (/^(connections|catalog)(\/|$)/.test(full) && !full.startsWith('connections/:id/access')) mounted.push(`${RequestMethod[method]} ${full}`);
        }
      }
    }
    expect(mounted.sort()).toEqual([...ROUTES.map((r) => r.route), ...WITHOUT_AN_ID].sort());
  });

  describe.each(ROUTES)('$route', (route) => {
    it.each(WHOS)(`answers %s with the status of the table`, async (who) => {
      const { connection, person } = await personFor(who);
      const res = await ask(route, connection, person);
      expect([who, res.status]).toEqual([who, route.statuses[who]]);
      if (res.status === 403) expect(res.body.code).toBe('ACCESS_LEVEL_REQUIRED');
    });

    it('answers a person without access as for an id that does not exist, and changes nothing', async () => {
      const { connection, people } = await scene();
      const before = await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } });
      const unknown = randomUUID();

      const refused = await ask(route, connection, people.none);
      const missing = await ask(route, unknown, people.none);

      expect(refused.status).toBe(404);
      expect(comparable(refused, connection)).toEqual(comparable(missing, unknown));
      expect(JSON.stringify(refused.body)).not.toContain(before.name);
      expect(await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } })).toEqual(before);
    });
  });

  it('refuses a catalog request that names one connection without access among several, saying which and nothing more', async () => {
    const reachable = await app.connection(owner);
    const hidden = await app.connection(owner, 'Nómina reservada');
    const person = await app.person('Ximena Robledo');
    await app.grant(reachable, { kind: 'user', id: person.id });
    const unknown = randomUUID();
    const list = (ids: string[]) => app.api.send('get', `/api/catalog/tables?${ids.map((id) => `connectionIds=${id}`).join('&')}&q=ped`, { token: person.token });
    const resolve = (ids: string[]) => app.api.send('post', '/api/catalog/tables/resolve', { token: person.token, body: { filter: { connectionIds: ids, q: 'ped' } } });

    for (const send of [list, resolve]) {
      const refused = await send([reachable, hidden]);
      expect(refused.status).toBe(404);
      expect(refused.body.message).toBe(connectionNotFound(hidden));
      expect(comparable(refused, hidden)).toEqual(comparable(await send([reachable, unknown]), unknown));
    }
  });

  describe('what each level sees', () => {
    const USE_FIELDS = ['access', 'capabilities', 'databaseName', 'dbType', 'description', 'id', 'name'];

    it('gives "Can use" the name, type, database, description and capabilities, and nothing else', async () => {
      const { connection, people } = await scene();
      for (const who of [people.granted, people.group]) {
        const res = await app.api.send('get', `/api/connections/${connection}`, { token: who.token });
        const view = res.body.data ?? res.body;
        expect(Object.keys(view).sort()).toEqual(USE_FIELDS);
        expect(view.access).toEqual({ level: 'use', owner: { id: owner.id, displayName: owner.name } });
        expect(JSON.stringify(view)).not.toContain(pgSettings.host);

        const list = await app.api.send('get', '/api/connections?pageSize=100', { token: who.token });
        const items = (list.body.data ?? list.body).items;
        const mine = items.filter((i: { id: string }) => i.id === connection);
        expect(mine.map((i: object) => Object.keys(i).sort())).toEqual([USE_FIELDS]);
      }
    });

    it('gives the owner and administrators the settings and the test message, never the password', async () => {
      const { connection, people } = await scene();
      for (const who of [people.owner, people.admin]) {
        const res = await app.api.send('get', `/api/connections/${connection}`, { token: who.token });
        const view = res.body.data ?? res.body;
        expect(view).toMatchObject({ host: pgSettings.host, port: pgSettings.port, username: pgSettings.user, lastTestMessage: 'Connected', hasCredential: true, access: { level: 'owner', shared: 'some' } });
        expect(Object.keys(view).join(' ')).not.toMatch(/password|encryptedCredential/i);
      }
    });

    it('still asks the permission of the role: a Viewer with access can read and browse, not test, change or delete', async () => {
      const connection = await app.connection(owner);
      const viewer = await app.person('Regina Salcedo', 'viewer');
      await app.grant(connection, { kind: 'user', id: viewer.id });
      const at = (route: string) => ROUTES.find((r) => r.route === route)!;

      expect((await ask(at('GET connections/:id'), connection, viewer)).status).toBe(200);
      expect((await ask(at('GET catalog/connections/:id/tree'), connection, viewer)).status).toBe(200);
      for (const route of ['PATCH connections/:id', 'DELETE connections/:id', 'POST connections/:id/test', 'PUT connections/:id/query-history']) {
        expect([route, (await ask(at(route), connection, viewer)).status]).toEqual([route, 403]);
      }
      // Owning it gives nothing the role does not
      await app.prisma.dataConnection.update({ where: { id: connection }, data: { ownerUserId: viewer.id } });
      expect((await ask(at('PATCH connections/:id'), connection, viewer)).status).toBe(403);
    });
  });

  describe('lists and counts', () => {
    const list = async (who: Person, query = '') => {
      const res = await app.api.send('get', `/api/connections?pageSize=100${query}`, { token: who.token });
      expect(res.status).toBe(200);
      return res.body.data ?? res.body;
    };
    const catalog = async (who: Person) => {
      const res = await app.api.send('get', '/api/catalog/connections', { token: who.token });
      expect(res.status).toBe(200);
      return res.body.data ?? res.body;
    };

    it('lists and counts for each person the connections of their kinds of access, on every page', async () => {
      await app.prisma.accessGrant.deleteMany({ where: { subject: 'everyone' } });
      const nora = await app.person('Ivanna Quiroga');
      const [own, direct, byGroup, forAll, hidden] = await Promise.all(
        ['propia', 'directa', 'grupo', 'todos', 'oculta'].map((name) => app.connection(name === 'propia' ? nora : owner, `lista-${name}-${nora.id}`)),
      );
      await app.grant(direct, { kind: 'user', id: nora.id });
      await app.grant(byGroup, { kind: 'group', id: await app.group('Compras', [nora]) });
      await app.grant(forAll, { kind: 'everyone' });
      const expected = [own, direct, byGroup, forAll].sort();
      const ids = (page: { items: { id: string }[] }) => page.items.map((i) => i.id).sort();

      const all = await list(nora);
      expect(ids(all)).toEqual(expected);
      expect(all).toMatchObject({ total: 4, totalPages: 1 });
      const second = await app.api.send('get', `/api/connections?pageSize=3&page=2`, { token: nora.token });
      expect(second.body.data ?? second.body).toMatchObject({ total: 4, page: 2, totalPages: 2 });
      expect((await list(nora, `&search=lista-oculta`)).total).toBe(0);
      expect(ids({ items: await catalog(nora) })).toEqual(expected);
      const home = await app.api.send('get', '/api/home/summary', { token: nora.token });
      expect((home.body.data ?? home.body).counts.connections).toBe(4);

      const stranger = await app.person('Matías Arriaga');
      expect(ids(await list(stranger))).toEqual([forAll]);
      expect(ids({ items: await catalog(stranger) })).toEqual([forAll]);
      expect((await list(admin, `&search=${nora.id}`)).total).toBe(5);
      expect(ids({ items: await catalog(admin) })).toContain(hidden);
      await app.prisma.accessGrant.deleteMany({ where: { subject: 'everyone' } });
    });
  });

  describe('making connections and changing their settings', () => {
    const settings = () => ({ name: `Nueva-${randomUUID()}`, dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName: app.warehouse, username: pgSettings.user, password: pgSettings.password, useSsl: false });

    it.each(['contributor', 'viewer'])('lets no %s create a connection or test unsaved settings', async (role) => {
      const person = await app.person('Camila Ordóñez', role);
      const count = await app.prisma.dataConnection.count();
      const { name, ...unsaved } = settings();
      for (const [path, body] of [['/api/connections', { name, ...unsaved }], ['/api/connections/test', unsaved]] as const) {
        const res = await app.api.send('post', path, { token: person.token, body });
        expect([path, res.status]).toEqual([path, 403]);
        if (role === 'contributor') expect(res.body.code).toBe('CONNECTION_CREATION_RESTRICTED');
      }
      expect(await app.prisma.dataConnection.count()).toBe(count);
    });

    it('lets an administrator create and test, and makes them the owner', async () => {
      const { name, ...unsaved } = settings();
      expect((await app.api.send('post', '/api/connections/test', { token: admin.token, body: unsaved })).status).toBe(201);
      const created = await app.api.send('post', '/api/connections', { token: admin.token, body: { name, ...unsaved } });
      expect(created.status).toBe(201);
      const { id } = created.body.data ?? created.body;
      expect(await app.prisma.dataConnection.findUniqueOrThrow({ where: { id } })).toMatchObject({ ownerUserId: admin.id, createdByUserId: admin.id });
    });

    it.each<[string, unknown]>([
      ['host', 'otro.interno.example'],
      ['port', 6543],
      ['databaseName', 'otra_base'],
      ['databaseName', null],
      ['username', 'otro_usuario'],
      ['password', 'otra-clave'],
      ['useSsl', true],
      ['dbType', 'mysql'],
      ['options', { schema: 'x' }],
    ])('refuses a non-administrator owner a change of %s (%p), writing nothing, not even the name sent with it', async (field, value) => {
      const connection = await app.connection(owner);
      const before = await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } });

      const res = await app.api.send('patch', `/api/connections/${connection}`, { token: owner.token, body: { name: `Renombrada-${randomUUID()}`, [field]: value } });

      expect([res.status, res.body.code]).toEqual([403, 'CONNECTION_CREATION_RESTRICTED']);
      expect(await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } })).toEqual(before);
    });

    it('lets the owner rename and describe it, also when the settings are sent unchanged', async () => {
      const connection = await app.connection(owner);
      const before = await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } });
      const name = `Renombrada-${randomUUID()}`;

      const res = await app.api.send('patch', `/api/connections/${connection}`, {
        token: owner.token,
        body: { name, description: 'Pedidos del norte', dbType: before.dbType, host: before.host, port: before.port, databaseName: before.databaseName, username: before.username, useSsl: before.useSsl },
      });

      expect(res.status).toBe(200);
      const after = await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } });
      expect(after).toMatchObject({ name, description: 'Pedidos del norte', host: before.host, encryptedCredential: before.encryptedCredential });
    });

    it('lets an administrator change the settings of a connection of someone else', async () => {
      const connection = await app.connection(owner);
      const res = await app.api.send('patch', `/api/connections/${connection}`, { token: admin.token, body: { useSsl: true } });
      expect(res.status).toBe(200);
      expect((await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: connection } })).ownerUserId).toBe(owner.id);
    });
  });

  describe('a connection in use', () => {
    const model = (connectionId: string, name: string, ownerUserId: string) =>
      app.prisma.semanticModel.create({ data: { name, connectionId, databaseName: app.warehouse, status: 'ready', ownerUserId, sources: { create: { connectionId, databaseName: app.warehouse, key: 'bodega', position: 0 } } } as never });

    it('names to its owner the models they may use and only counts the others', async () => {
      const connection = await app.connection(owner);
      const other = await app.person('Fernanda Lizárraga');
      const own = await model(connection, 'Modelo de ventas', owner.id);
      const hidden = await model(connection, 'Modelo de sueldos confidencial', other.id);

      const res = await app.api.send('delete', `/api/connections/${connection}`, { token: owner.token });

      expect([res.status, res.body.code]).toEqual([409, 'CONNECTION_IN_USE']);
      expect(res.body.details).toEqual({ semanticModels: [{ id: own.id, name: 'Modelo de ventas' }], hidden: 1, activeRuns: 0 });
      expect(res.body.message).toContain('2 semantic models');
      expect(JSON.stringify(res.body)).not.toContain(hidden.id);
      expect(JSON.stringify(res.body)).not.toContain('sueldos');
      expect(await app.prisma.dataConnection.count({ where: { id: connection } })).toBe(1);

      const asAdministrator = await app.api.send('delete', `/api/connections/${connection}`, { token: admin.token });
      expect(asAdministrator.body.details).toMatchObject({ hidden: 0 });
      expect(asAdministrator.body.details.semanticModels).toHaveLength(2);
    });
  });

  it('writes no connection name, host or user name of a connection to the log or the audit', async () => {
    const secrets = ['Nombre-Que-No-Se-Registra', 'servidor-oculto-9q.example', 'usuario_oculto_9q', 'Renombre-Que-No-Se-Registra'];
    const [name, host, username, renamed] = secrets;
    const connection = await app.connection(owner, name, { host, username });
    const person = await app.person('Emiliano Zárate');
    const granted = await app.person('Ximena Robledo');
    await app.grant(connection, { kind: 'user', id: granted.id });
    app.real.output.stop();
    app.real.output.start();

    for (const who of [person, granted, owner, admin]) {
      await app.api.send('get', `/api/connections/${connection}`, { token: who.token });
      await app.api.send('get', `/api/catalog/connections/${connection}/tree`, { token: who.token });
      await app.api.send('get', `/api/catalog/tables?connectionIds=${connection}&q=ped`, { token: who.token });
    }
    await app.api.send('post', `/api/connections/${connection}/test`, { token: owner.token });
    await app.api.send('patch', `/api/connections/${connection}`, { token: owner.token, body: { name: renamed } });
    await app.api.send('patch', `/api/connections/${connection}`, { token: owner.token, body: { host: 'x.example' } });
    await app.api.send('delete', `/api/connections/${connection}`, { token: granted.token });
    await app.api.send('delete', `/api/connections/${connection}`, { token: owner.token });
    app.real.output.stop();

    const log = app.real.output.textWithoutTimings;
    expect(log).toContain(connection);
    const audit = JSON.stringify(await app.prisma.auditEvent.findMany({ where: { targetId: connection } }));
    expect(audit).toContain('delete');
    for (const secret of secrets) {
      expect({ secret, inLog: log.includes(secret) }).toEqual({ secret, inLog: false });
      expect({ secret, inAudit: audit.includes(secret) }).toEqual({ secret, inAudit: false });
    }
  });

  describe('a data source that does not answer', () => {
    const BROKEN: [string, Record<string, unknown>, string][] = [
      ['an unreachable server', { host: 'servidor-oculto-9q.example' }, 'servidor-oculto-9q.example'],
      ['a refused login', { username: 'usuario_oculto_9q' }, 'usuario_oculto_9q'],
    ];
    const READS = ['databases', 'databases/:db/schemas', 'databases/:db/schemas/:schema/tables', 'databases/:db/schemas/:schema/tables/:table/columns'];

    it.each(BROKEN)('tells "Can use" nothing of the settings and logs none of them, with %s', async (_name, data, secret) => {
      const connection = await app.connection(owner, `Caida-${randomUUID()}`, data);
      const person = await app.person('Ximena Robledo');
      await app.grant(connection, { kind: 'user', id: person.id });
      app.real.output.stop();
      app.real.output.start();

      const answers: [string, number, boolean][] = [];
      for (const route of [...READS, 'catalog/tree', 'catalog/tables', 'catalog/columns']) {
        const { method, path } = ROUTES.find((r) => r.route === (route.startsWith('catalog/') ? { 'catalog/tree': 'GET catalog/connections/:id/tree', 'catalog/tables': 'GET catalog/tables', 'catalog/columns': 'GET catalog/tables/columns' }[route]! : `GET connections/:id/${route}`))!.send(connection, app.warehouse);
        const res = await app.api.send(method, path, { token: person.token });
        answers.push([route, res.status, JSON.stringify(res.body).includes(secret)]);
      }
      app.real.output.stop();

      expect(answers.filter(([, , told]) => told)).toEqual([]);
      expect(app.real.output.textWithoutTimings.includes(secret)).toBe(false);
    }, 90_000);
  });
});
