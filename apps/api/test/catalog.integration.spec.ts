/**
 * #640: the `/api/catalog` routes over HTTP, with a mocked database and a stub
 * in the place of the discovery calls: access, validation, the rate limit, the
 * error bodies, what reaches the logs, and that changing a connection drops
 * what is in memory of it.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { CatalogService } from '../src/catalog/catalog.service';
import { CatalogListingCache } from '../src/connections/catalog-cache/catalog-listing-cache.service';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { createMockConnection } from './fixtures/test-data.factory';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockContributorUser, createMockViewerUser } from './helpers/auth-mock.helper';
import { TestContext, closeTestApp, createTestApp } from './helpers/test-app.helper';
import { mockPrismaTransaction, resetPrismaMock } from './mocks/prisma.mock';

const DRIVER_TEXT = 'FATAL: password authentication failed for user "warehouse_login_secret"';
const SECRET = 'zz_secret_search_text';

describe('Catalog (Integration)', () => {
  let context: TestContext;
  let service: CatalogService;
  let cache: CatalogListingCache;
  let discovery: DiscoveryService;
  let connections: any[];
  let token: string;

  const spies: Record<'databases' | 'schemas' | 'tables' | 'columns' | 'search' | 'counts', jest.SpyInstance> = {} as any;

  /** The tables of the one schema, as the listing and the search of the engine both know them. */
  const TABLES = [
    { name: 'order_view', schema: 'public', database: 'db', type: 'VIEW' as const },
    { name: 'orders', schema: 'public', database: 'db', type: 'TABLE' as const, rowCountEstimate: 3, columnCount: 2, comment: 'Orders' },
  ];

  const connection = (options: Record<string, unknown> = {}) => {
    const c = createMockConnection({ id: randomUUID(), name: 'Warehouse', databaseName: 'db', ...options } as any);
    connections.push(c);
    return c;
  };

  const get = (url: string) => request(context.app.getHttpServer()).get(url).set(authHeader(token));
  const post = (url: string, body: unknown) =>
    request(context.app.getHttpServer()).post(url).set(authHeader(token)).send(body as object);

  const tablesUrl = (ids: string[], rest = 'q=ord') => `/api/catalog/tables?${ids.map((i) => `connectionIds=${i}`).join('&')}&${rest}`;

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
    service = context.module.get(CatalogService, { strict: false });
    cache = context.module.get(CatalogListingCache, { strict: false });
    discovery = context.module.get(DiscoveryService, { strict: false });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    mockPrismaTransaction();
    await service.limiter.reset();
    connections = [];
    const prisma = context.prismaMock;
    prisma.dataConnection.findMany.mockImplementation(async (args: any) =>
      args?.where?.id?.in ? connections.filter((c) => args.where.id.in.map((i: string) => i.toLowerCase()).includes(c.id)) : connections,
    );
    prisma.dataConnection.findUnique.mockImplementation(async ({ where }: any) => connections.find((c) => c.id === where.id) ?? null);
    prisma.semanticModel.findMany.mockResolvedValue([]);
    prisma.semanticModelRun.count.mockResolvedValue(0);
    prisma.auditEvent.create.mockResolvedValue({});

    spies.databases = jest.spyOn(discovery, 'listDatabases').mockResolvedValue({ data: [{ name: 'db' }, { name: 'other' }] } as any);
    spies.schemas = jest.spyOn(discovery, 'listSchemas').mockResolvedValue({ data: [{ name: 'public', database: 'db' }] } as any);
    spies.tables = jest.spyOn(discovery, 'listTables').mockResolvedValue({ data: TABLES } as any);
    // A PostgreSQL search is run by the warehouse (#1342): the stub matches as the driver does
    spies.search = jest.spyOn(discovery, 'searchTables').mockImplementation(async (_id, { q, database, schema, types }) => {
      const items = TABLES.filter(
        (t) => (!q || t.name.includes(q.toLowerCase())) && (!schema || t.schema === schema) && (!types || types.includes(t.type)),
      ).map((t) => ({ ...t, database: database! }));
      return { data: { items, next: null, total: items.length } };
    });
    spies.counts = jest.spyOn(discovery, 'countTables').mockResolvedValue({ data: { schemas: [{ schema: 'public', tables: 2 }] } });
    spies.columns = jest.spyOn(discovery, 'listColumns').mockResolvedValue({ data: [{ name: 'id', dataType: 'integer' }] } as any);

    token = (await createMockContributorUser(context)).accessToken;
  });

  afterEach(() => jest.restoreAllMocks());

  const ROUTES: [string, (id: string) => { method: 'get' | 'post'; url: string; body?: object }][] = [
    ['connections', () => ({ method: 'get', url: '/api/catalog/connections' })],
    ['tree', (id) => ({ method: 'get', url: `/api/catalog/connections/${id}/tree` })],
    ['tables', (id) => ({ method: 'get', url: tablesUrl([id]) })],
    ['resolve', (id) => ({ method: 'post', url: '/api/catalog/tables/resolve', body: { filter: { connectionIds: [id], q: 'ord' } } })],
    ['columns', (id) => ({ method: 'get', url: `/api/catalog/tables/columns?connectionId=${id}&database=db&schema=public&table=orders` })],
  ];

  describe.each(ROUTES)('access to %s', (_name, route) => {
    const send = (id: string, headers: Record<string, string> = {}) => {
      const { method, url, body } = route(id);
      const call = request(context.app.getHttpServer())[method](url).set(headers);
      return body ? call.send(body) : call;
    };

    it('is 401 without a token', async () => {
      await send(connection().id).expect(401);
    });

    it('is 403 for a role without connections:read', async () => {
      // The mocked Viewer of this suite has no connections:read (the seeded one does)
      const viewer = await createMockViewerUser(context);

      await send(connection().id, authHeader(viewer.accessToken)).expect(403);
      expect(spies.tables).not.toHaveBeenCalled();
      expect(spies.search).not.toHaveBeenCalled();
      expect(spies.counts).not.toHaveBeenCalled();
    });
  });

  describe('results', () => {
    it('lists connections without reading a data source', async () => {
      const a = connection({ name: 'A', lastTestedAt: new Date('2026-01-02T00:00:00Z') });
      connection({ name: 'B', dbType: 'mysql' });

      const res = await get('/api/catalog/connections').expect(200);

      expect(res.body.data).toEqual([
        {
          id: a.id,
          name: 'A',
          dbType: 'postgresql',
          kind: 'warehouse',
          databaseName: 'db',
          capabilities: { discovery: true },
          lastTestedAt: '2026-01-02T00:00:00.000Z',
        },
        expect.objectContaining({ name: 'B', capabilities: { discovery: false } }),
      ]);
      expect(spies.databases).not.toHaveBeenCalled();
    });

    it('gives the tree, the tables, the selection and the columns', async () => {
      const c = connection();

      const databases = [{ name: 'db', default: true }, { name: 'other' }];
      expect((await get(`/api/catalog/connections/${c.id}/tree`).expect(200)).body.data).toEqual({
        items: databases,
        databases,
        total: 2,
        page: 1,
        pageSize: 50,
        totalPages: 1,
        listing: { status: 'complete' },
      });
      const schemas = [{ name: 'public', tableCount: 2 }];
      expect((await get(`/api/catalog/connections/${c.id}/tree?database=db`).expect(200)).body.data).toEqual({
        database: 'db',
        items: schemas,
        schemas,
        total: 1,
        page: 1,
        pageSize: 50,
        totalPages: 1,
      });
      expect(spies.counts).toHaveBeenCalledWith(c.id, 'db');
      expect(spies.tables).not.toHaveBeenCalled();
      expect((await get(tablesUrl([c.id], 'q=orders')).expect(200)).body.data).toEqual({
        items: [
          {
            connectionId: c.id,
            connectionName: 'Warehouse',
            dbType: 'postgresql',
            database: 'db',
            schema: 'public',
            name: 'orders',
            type: 'table',
            rowCountEstimate: 3,
            columnCount: 2,
            comment: 'Orders',
          },
        ],
        total: 1,
        totalIsExact: true,
        page: 1,
        pageSize: 50,
        totalPages: 1,
        hasMore: false,
        partial: [],
        scope: [{ connectionId: c.id, searched: 'saved_database' }],
      });
      const resolved = await post('/api/catalog/tables/resolve', { filter: { connectionIds: [c.id], schema: 'public', type: 'view' } }).expect(200);
      expect(resolved.body.data).toEqual({
        items: [{ connectionId: c.id, database: 'db', schema: 'public', table: 'order_view', type: 'view' }],
        total: 1,
        partial: [],
      });
      const columns = await get(`/api/catalog/tables/columns?connectionId=${c.id}&database=db&schema=public&table=orders`).expect(200);
      expect(columns.body.data).toEqual([{ name: 'id', dataType: 'integer' }]);
      expect(spies.columns).toHaveBeenCalledWith(c.id, 'db', 'public', 'orders');
    });

    it('pages and filters the databases of the tree', async () => {
      spies.databases.mockResolvedValue({ data: [{ name: 'db' }, { name: 'ventas' }, { name: 'ventas_2025' }] } as any);
      const { id } = connection();

      expect((await get(`/api/catalog/connections/${id}/tree?q=VENT&pageSize=1&page=2`).expect(200)).body.data).toMatchObject({
        items: [{ name: 'ventas_2025' }],
        total: 2,
        page: 2,
        pageSize: 1,
        totalPages: 2,
      });
      await get(`/api/catalog/connections/${id}/tree?pageSize=101`).expect(400);
      await get(`/api/catalog/connections/${id}/tree?page=0`).expect(400);
    });

    it('reads a database other than the saved one', async () => {
      const { id } = connection();

      expect((await get(`/api/catalog/connections/${id}/tree?database=other`).expect(200)).body.data.database).toBe('other');
      expect((await get(tablesUrl([id], 'database=other&q=orders')).expect(200)).body.data.items).toMatchObject([{ database: 'other' }]);
      await get(`/api/catalog/tables/columns?connectionId=${id}&database=other&schema=public&table=orders`).expect(200);
      expect(spies.columns).toHaveBeenCalledWith(id, 'other', 'public', 'orders');
    });

    it('gives the saved database alone, with the reason and not the text of the driver, when the databases cannot be listed', async () => {
      spies.databases.mockRejectedValue(new Error(DRIVER_TEXT));

      const res = await get(`/api/catalog/connections/${connection().id}/tree`).expect(200);

      expect(res.body.data).toEqual({
        items: [{ name: 'db', default: true }],
        databases: [{ name: 'db', default: true }],
        total: 1,
        page: 1,
        pageSize: 50,
        totalPages: 1,
        listing: { status: 'saved_only', reason: 'discovery_failed' },
      });
    });

    it('returns one list over two connections and names the one that failed', async () => {
      const a = connection({ name: 'A' });
      const b = connection({ name: 'B' });
      const c = connection({ name: 'C' });
      const answer = spies.search.getMockImplementation()!;
      spies.search.mockImplementation(async (id: string, ...rest: unknown[]) => {
        if (id === c.id) throw new Error(DRIVER_TEXT);
        return answer(id, ...rest);
      });
      spies.tables.mockRejectedValue(new Error(DRIVER_TEXT));

      const res = await get(tablesUrl([a.id, b.id, c.id], 'q=orders')).expect(200);

      expect(res.body.data.items.map((i: any) => i.connectionName)).toEqual(['A', 'B']);
      expect(res.body.data.partial).toEqual([{ connectionId: c.id, reason: 'discovery_failed' }]);
      expect(JSON.stringify(res.body)).not.toContain('warehouse_login_secret');
    });
  });

  describe('unknown and unusable connections', () => {
    it.each(ROUTES.slice(1))('is 404 on %s for an unknown connection', async (_name, route) => {
      const { method, url, body } = route(randomUUID());

      await (body ? post(url, body) : request(context.app.getHttpServer())[method](url).set(authHeader(token))).expect(404);
    });

    it('is 404 DATABASE_NOT_FOUND on every route for a database the login cannot read', async () => {
      const { id } = connection();
      const answers = [
        await get(`/api/catalog/connections/${id}/tree?database=nope`),
        await get(tablesUrl([id], 'database=nope')),
        await post('/api/catalog/tables/resolve', { filter: { connectionIds: [id], database: 'nope' } }),
        await get(`/api/catalog/tables/columns?connectionId=${id}&database=nope&schema=public&table=orders`),
      ];

      expect(answers.map((res) => [res.status, res.body.code])).toEqual(Array(4).fill([404, 'DATABASE_NOT_FOUND']));
      expect(spies.columns).not.toHaveBeenCalled();
    });

    // Databricks has a driver that is switched off (SCE.10)
    const NOT_LISTABLE = ['mysql', 'databricks'].flatMap((dbType) => ROUTES.slice(1).map(([name, route]) => [name, dbType, route] as const));

    it.each(NOT_LISTABLE)('is 422 SOURCE_NOT_DISCOVERABLE on %s for %s', async (_name, dbType, route) => {
      const mysql = connection({ dbType });
      const { url, body } = route(mysql.id);

      const res = await (body ? post(url, body) : get(url)).expect(422);

      expect(res.body).toMatchObject({ code: 'SOURCE_NOT_DISCOVERABLE', details: { connectionId: mysql.id, reason: 'no_discovery' } });
    });

    it('is 422 when one of several connections cannot list tables, and reads none', async () => {
      const a = connection();
      const mysql = connection({ dbType: 'mysql' });

      const res = await get(tablesUrl([a.id, mysql.id])).expect(422);

      expect(res.body.details.connectionId).toBe(mysql.id);
      expect(spies.schemas).not.toHaveBeenCalled();
      expect(spies.search).not.toHaveBeenCalled();
    });
  });

  describe('validation', () => {
    it('takes one connection, or several, and counts a repeated one once', async () => {
      const a = connection({ name: 'A' });
      const b = connection({ name: 'B' });

      expect((await get(tablesUrl([a.id], 'q=orders')).expect(200)).body.data.total).toBe(1);
      expect((await get(tablesUrl([a.id, b.id], 'q=orders')).expect(200)).body.data.total).toBe(2);
      expect((await get(tablesUrl([a.id, a.id.toUpperCase(), a.id], 'q=orders')).expect(200)).body.data.total).toBe(1);
      const resolved = await post('/api/catalog/tables/resolve', {
        filter: { connectionIds: [a.id.toUpperCase(), a.id], q: 'orders' },
      }).expect(200);
      expect(resolved.body.data.total).toBe(1);
    });

    it('takes 20 connections and not 21', async () => {
      const ids = Array.from({ length: 21 }, () => connection().id);

      await get(tablesUrl(ids.slice(0, 20))).expect(200);
      await get(tablesUrl(ids)).expect(400);
      await post('/api/catalog/tables/resolve', { filter: { connectionIds: ids, q: 'a' } }).expect(400);
    });

    it.each([
      ['no connection', () => '/api/catalog/tables?q=a'],
      ['an id that is no UUID', () => '/api/catalog/tables?connectionIds=abc&q=a'],
      ['no search text, database or schema', (id: string) => tablesUrl([id], 'sort=name')],
      ['a blank search text alone', (id: string) => tablesUrl([id], 'q=%20%20')],
      ['pageSize 101', (id: string) => tablesUrl([id], 'q=a&pageSize=101')],
      ['page 0', (id: string) => tablesUrl([id], 'q=a&page=0')],
      ['an unknown sort', (id: string) => tablesUrl([id], 'q=a&sort=size')],
      ['an unknown type', (id: string) => tablesUrl([id], 'q=a&type=folder')],
      ['a tree id that is no UUID', () => '/api/catalog/connections/abc/tree'],
      ['columns without a table', (id: string) => `/api/catalog/tables/columns?connectionId=${id}&database=db&schema=public`],
      ['an unknown kind', () => '/api/catalog/connections?kind=other'],
    ])('is 400 for %s', async (_label, url) => {
      await get(url(connection().id)).expect(400);
      expect(spies.schemas).not.toHaveBeenCalled();
      expect(spies.search).not.toHaveBeenCalled();
    });

    it.each([
      ['no filter', () => ({})],
      ['an unknown key in the body', (id: string) => ({ filter: { connectionIds: [id], q: 'a' }, extra: 1 })],
      ['an unknown key in the filter', (id: string) => ({ filter: { connectionIds: [id], q: 'a', page: 1 } })],
      ['no search text, database or schema', (id: string) => ({ filter: { connectionIds: [id] } })],
      ['a blank search text alone', (id: string) => ({ filter: { connectionIds: [id], q: '  ' } })],
    ])('resolve is 400 for %s', async (_label, body) => {
      await post('/api/catalog/tables/resolve', body(connection().id)).expect(400);
    });

    it.each(['database=db', 'schema=public', 'q=ord'])('accepts %s alone', async (query) => {
      await get(tablesUrl([connection().id], query)).expect(200);
    });
  });

  it('allows 120 requests per user and minute over all routes, then 429', async () => {
    const c = connection();
    for (let i = 0; i < 120; i++) {
      const { url, body } = ROUTES[i % ROUTES.length][1](c.id);
      await (body ? post(url, body) : get(url)).expect(200);
    }

    for (const [, route] of ROUTES) {
      const { url, body } = route(c.id);
      const res = await (body ? post(url, body) : get(url)).expect(429);
      expect(res.body.code).toBe('TOO_MANY_REQUESTS');
      expect(res.body.details.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(res.body.details.retryAfterSeconds).toBeLessThanOrEqual(60);
    }

    // Another user has their own count
    token = (await createMockContributorUser(context)).accessToken;
    await get('/api/catalog/connections').expect(200);
  });

  describe('a data source that cannot be read', () => {
    it.each([
      ['the database list', 'databases', (id: string) => `/api/catalog/connections/${id}/tree`, { databaseName: null }],
      ['the schema list', 'schemas', (id: string) => `/api/catalog/connections/${id}/tree?database=db`, {}],
      [
        'the columns',
        'columns',
        (id: string) => `/api/catalog/tables/columns?connectionId=${id}&database=db&schema=public&table=orders`,
        {},
      ],
    ])('is 503 CATALOG_UNAVAILABLE for %s, without the text of the driver', async (_label, spy, url, options) => {
      spies[spy as keyof typeof spies].mockRejectedValue(new Error(DRIVER_TEXT));

      const res = await get(url(connection(options).id)).expect(503);

      expect(res.body.code).toBe('CATALOG_UNAVAILABLE');
      expect(res.body.details).toEqual({ reason: 'discovery_failed' });
      expect(JSON.stringify(res.body)).not.toContain('warehouse_login_secret');
      expect(JSON.stringify(res.body)).not.toContain('FATAL');
    });
  });

  describe('logs', () => {
    let lines: string[];

    beforeEach(() => {
      lines = [];
      const keep = (...args: unknown[]) => {
        lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      };
      for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
        jest.spyOn(Logger.prototype, level).mockImplementation(keep);
      }
      for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        jest.spyOn(console, level).mockImplementation(keep);
      }
    });

    it('never holds the search text or the connection search text, on 200, 400, 422 and 429', async () => {
      const a = connection({ name: 'A' });
      const failing = connection({ name: 'B' });
      const mysql = connection({ dbType: 'mysql' });
      const answer = spies.search.getMockImplementation()!;
      spies.search.mockImplementation(async (id: string, ...rest: unknown[]) => {
        if (id === failing.id) throw new Error(DRIVER_TEXT);
        return answer(id, ...rest);
      });
      spies.tables.mockRejectedValue(new Error(DRIVER_TEXT));

      await get(tablesUrl([a.id, failing.id], `q=${SECRET}`)).expect(200);
      await post('/api/catalog/tables/resolve', { filter: { connectionIds: [a.id], q: SECRET } }).expect(200);
      await get(`/api/catalog/connections?q=${SECRET}`).expect(200);
      await get(`/api/catalog/connections/${a.id}/tree?q=${SECRET}`).expect(200);
      await get(`/api/catalog/connections/${a.id}/tree?database=db&q=${SECRET}`).expect(200);
      await get(`/api/catalog/connections/${a.id}/tree?q=${SECRET}&pageSize=101`).expect(400);
      await get(tablesUrl([a.id], `q=${SECRET}&pageSize=101`)).expect(400);
      await get(`/api/catalog/connections?q=${SECRET}&kind=nope`).expect(400);
      await post('/api/catalog/tables/resolve', { filter: { connectionIds: [a.id], q: SECRET }, extra: SECRET }).expect(400);
      await get(tablesUrl([mysql.id], `q=${SECRET}`)).expect(422);
      // Use up what is left of the minute
      while ((await service.limiter.hit(userId())).allowed);
      await get(tablesUrl([a.id], `q=${SECRET}`)).expect(429);
      await get(`/api/catalog/connections?q=${SECRET}`).expect(429);

      // The lines were captured, with the text replaced
      expect(lines.some((l) => l.includes('/api/catalog/tables?') && l.includes('q=[redacted]'))).toBe(true);
      expect(lines.some((l) => l.includes('/api/catalog/connections?q=[redacted]'))).toBe(true);
      expect(lines.some((l) => l.includes(`/api/catalog/connections/${a.id}/tree?q=[redacted]`))).toBe(true);
      expect(lines.some((l) => l.includes('Catalog search over'))).toBe(true);
      expect(lines.filter((l) => l.includes(SECRET))).toEqual([]);
      expect(lines.filter((l) => l.includes('warehouse_login_secret'))).toEqual([]);
    });

    /** The id of the signed-in test user. */
    function userId(): string {
      return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
    }
  });

  describe('a changed connection', () => {
    const warm = async () => {
      const c = connection();
      const other = connection({ name: 'Other' });
      await get(tablesUrl([c.id, other.id])).expect(200);
      expect(cache.stats(c.id).listings).toBeGreaterThan(0);
      return { c, other };
    };

    it('drops its listings when it is updated', async () => {
      const { c, other } = await warm();
      context.prismaMock.dataConnection.update.mockResolvedValue({ ...c, name: 'Renamed' });
      context.prismaMock.dataImport.findMany.mockResolvedValue([]);

      await request(context.app.getHttpServer())
        .patch(`/api/connections/${c.id}`)
        .set(authHeader(token))
        .send({ name: 'Renamed' })
        .expect(200);

      expect(cache.stats(c.id).listings).toBe(0);
      expect(cache.stats(other.id).listings).toBeGreaterThan(0);
    });

    it('drops its listings when it is deleted', async () => {
      const { c, other } = await warm();
      context.prismaMock.dataConnection.delete.mockResolvedValue(c);

      await request(context.app.getHttpServer()).delete(`/api/connections/${c.id}`).set(authHeader(token)).expect(204);

      expect(cache.stats(c.id).listings).toBe(0);
      expect(cache.stats(other.id).listings).toBeGreaterThan(0);
    });
  });
});
