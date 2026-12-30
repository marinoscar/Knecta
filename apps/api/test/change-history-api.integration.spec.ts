import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { copy, itemByKey, read, rowsFor, salesDocument, type Stored } from '../src/change-history/__tests__/fixtures';
import { ensureBusinessHistory } from '../src/change-history/business-history';
import type { HistoryState } from '../src/change-history/change-types';
import { ensureModelHistory } from '../src/change-history/model-history';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser, createMockContributorUser } from './helpers/auth-mock.helper';
import { historyTables } from './helpers/change-history-mock';
import { closeTestApp, createTestApp, type TestContext } from './helpers/test-app.helper';
import { mockPrismaTransaction, resetPrismaMock } from './mocks/prisma.mock';

jest.mock('../src/change-history/model-history', () => ({
  ...jest.requireActual('../src/change-history/model-history'),
  ensureModelHistory: jest.fn(),
}));
jest.mock('../src/change-history/business-history', () => ({
  ...jest.requireActual('../src/change-history/business-history'),
  ensureBusinessHistory: jest.fn(),
}));

/**
 * CH.5 (#1166): the change history routes over HTTP, on a mocked database. What
 * the queries find is checked on PostgreSQL (`change-history-reads.pg`).
 */
describe('Change history routes (Integration)', () => {
  let context: TestContext;
  let db: any;
  const requestLog: string[] = [];
  const id = '55555555-5555-4555-8555-555555555555';
  const lineageId = '66666666-6666-4666-8666-666666666666';

  const layers = [
    {
      name: 'semantic model',
      base: `/api/semantic-models/${id}/history`,
      byName: `/api/semantic-models/${id}/elements/${lineageId}/history`,
      permission: 'semantic_models:read',
      write: 'semantic_models:write',
      target: { targetType: 'semantic_model', action: 'semantic_model.version' },
      deleting: 'SEMANTIC_MODEL_DELETING',
      subject: { semanticModelId: id },
      ensure: ensureModelHistory as jest.Mock,
      exists: (version: number, status = 'ready') => db.semanticModel.findUnique.mockResolvedValue({ modelVersion: version, status, model: {}, sources: [] }),
      gone: () => db.semanticModel.findUnique.mockResolvedValue(null),
    },
    {
      name: 'business layer',
      base: `/api/ontologies/${id}/business/history`,
      byName: `/api/ontologies/${id}/business/concepts/Client/history`,
      permission: 'ontologies:read',
      write: 'ontologies:write',
      target: { targetType: 'ontology', action: 'ontology.business_version' },
      deleting: 'ONTOLOGY_DELETING',
      subject: { ontologyId: id },
      ensure: ensureBusinessHistory as jest.Mock,
      exists: (version: number, status = 'ready') => db.ontology.findUnique.mockResolvedValue({ status, businessModel: version ? { version } : null }),
      gone: () => db.ontology.findUnique.mockResolvedValue(null),
    },
  ];

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomUUID().replace(/-/g, '');
    context = await createTestApp({ useMockDatabase: true, requestLog: (line) => requestLog.push(line) });
    db = context.prismaMock;
  });

  afterAll(() => closeTestApp(context));

  let headers: Record<string, string>;
  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    mockPrismaTransaction();
    jest.mocked(ensureModelHistory).mockReset();
    jest.mocked(ensureBusinessHistory).mockReset();
    requestLog.length = 0;
    // A person of its own for each test, and so its own limits
    headers = authHeader((await createMockContributorUser(context)).accessToken);
    db.$queryRaw.mockResolvedValue([]);
    db.ontology.findMany.mockResolvedValue([]);
    db.ontologyConcept.findMany.mockResolvedValue([]);
    db.ontologyConcept.findFirst.mockResolvedValue(null);
    db.semanticModelElement.findMany.mockResolvedValue([]);
    db.semanticModelElement.findFirst.mockResolvedValue(null);
  });

  const get = (path: string) => request(context.app.getHttpServer()).get(path).set(headers);

  describe.each(layers)('of a $name', ({ base, byName, permission, subject, ensure, exists, gone }) => {
    const routes = [base, `${base}/authors`, `${base}/1`, `${base}/compare?from=1&to=2`, `${base}/elements/${lineageId}`, byName];

    it('needs a sign-in and the permission to read', async () => {
      for (const path of routes) await request(context.app.getHttpServer()).get(path).expect(401);
      const reader = await createMockContributorUser(context);
      const user: any = await db.user.findUnique({ where: { id: reader.id } });
      for (const { role } of user.userRoles) role.rolePermissions = role.rolePermissions.filter((rp: any) => rp.permission.name !== permission);
      for (const path of routes) await request(context.app.getHttpServer()).get(path).set(authHeader(reader.accessToken)).expect(403);
      expect(db.changeVersion.findFirst).not.toHaveBeenCalled();
    });

    it('answers 404 for a subject that does not exist', async () => {
      gone();
      for (const path of routes) await get(path).expect(404);
      expect(ensure).not.toHaveBeenCalled();
    });

    it('records the first version once, inside a transaction', async () => {
      exists(4);
      const tables = historyTables(db, subject);
      ensure.mockImplementation(async () => void (await tables.record({ items: new Map(), order: {} }, null)));
      const { data } = (await get(base).expect(200)).body;
      expect(data).toMatchObject({ total: 1, currentVersion: 4, retentionDays: 365 });
      expect(data.historyStartsAt).toEqual(expect.any(String));
      expect(ensure).toHaveBeenCalledTimes(1);
      // The client of the transaction, which the mock makes the same one
      expect([ensure.mock.calls[0][0] === db, ensure.mock.calls[0][1]]).toEqual([true, id]);
      expect(db.$transaction).toHaveBeenCalledTimes(1);
      await get(`${base}/authors`).expect(200);
      expect(ensure).toHaveBeenCalledTimes(1);
    });

    it('says so when the first version takes too long to record', async () => {
      exists(4);
      historyTables(db, subject);
      ensure.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Transaction already closed', { code: 'P2028', clientVersion: 'test' }));
      const { body } = await get(base).expect(503);
      expect(body).toMatchObject({ code: 'BULK_TIMEOUT', message: expect.stringContaining('The first version of this history took too long') });
    });

    it('records nothing for one that is being deleted', async () => {
      exists(4, 'deleting');
      historyTables(db, subject);
      expect((await get(base).expect(200)).body.data).toMatchObject({ items: [], total: 0, totalPages: 0, currentVersion: 4, historyStartsAt: null });
      expect(ensure).not.toHaveBeenCalled();
    });

    it('answers 404 with a code for a version or an element that is not there', async () => {
      exists(1);
      await historyTables(db, subject).record({ items: new Map(), order: {} }, null);
      for (const path of [`${base}/2`, `${base}/compare?from=1&to=2`]) {
        expect((await get(path).expect(404)).body).toMatchObject({ code: 'HISTORY_VERSION_NOT_FOUND', details: { version: 2 } });
      }
      for (const path of [`${base}/elements/${lineageId}`, byName]) {
        expect((await get(path).expect(404)).body.code).toBe('HISTORY_ELEMENT_NOT_FOUND');
      }
    });

    it('answers 409 for a version that cannot be read back', async () => {
      exists(1);
      const tables = historyTables(db, subject);
      await tables.record({ items: new Map(), order: {} }, null);
      tables.versions[0].stateHash = 'sha256:other';
      expect((await get(`${base}/compare?from=1&to=1`).expect(409)).body).toMatchObject({ code: 'HISTORY_UNREADABLE', details: { reason: 'hash_differs', version: 1 } });
    });

    it.each([
      'page=0', 'pageSize=101', 'type=other', 'userId=me', 'from=yesterday', 'from=2026-12-01', 'q=%20', `q=${'a'.repeat(201)}`,
      'from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z',
    ])('refuses the list query %s', async (query) => {
      exists(1);
      await get(`${base}?${query}`).expect(400);
      expect(db.changeVersion.findMany).not.toHaveBeenCalled();
    });

    it.each(['0', '-1', '1.5', 'latest', '2147483648'])('refuses the version %s', async (version) => {
      exists(1);
      await get(`${base}/${version}`).expect(400);
    });

    it('refuses other queries and ids that are wrong', async () => {
      exists(1);
      for (const path of [`${base}/compare`, `${base}/compare?from=1`, `${base}/compare?from=a&to=2`, `${base}/1?pageSize=201`, `${base}/elements/abc`, base.replace(id, 'abc')]) {
        await get(path).expect(400);
      }
    });

    it('turns the filters into one query on this subject', async () => {
      exists(1);
      await historyTables(db, subject).record({ items: new Map(), order: {} }, null);
      db.changeVersion.findMany.mockClear();
      const query = `userId=${lineageId}&type=check&from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00%2B01:00&q=net_&page=3&pageSize=10`;
      await get(`${base}?${query}`).expect(200);
      const name = { contains: 'net\\_', mode: 'insensitive' };
      expect(db.changeVersion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            ...subject,
            actorUserId: lineageId,
            action: { in: ['relationship_checked', 'metric_checked'] },
            createdAt: { gte: new Date('2026-12-01T00:00:00Z'), lt: new Date('2026-12-01T23:00:00Z') },
            items: { some: { OR: [{ key: name }, { previousKey: name }] } },
          },
          skip: 20,
          take: 10,
        }),
      );
      await get(`${base}?type=pinned&q=&userId=`).expect(200);
      expect(db.changeVersion.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: { ...subject, pinnedAt: { not: null } } }));
    });

    it('limits the requests of a person, each route on its own', async () => {
      exists(1);
      await historyTables(db, subject).record({ items: new Map(), order: {} }, null);
      for (let i = 0; i < 60; i++) await get(`${base}/compare?from=1&to=1`).expect(200);
      expect((await get(`${base}/compare?from=1&to=1`).expect(429)).body).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: expect.any(Number) } });
      for (let i = 0; i < 120; i++) await get(base).expect(200);
      await get(base).expect(429);
      await get(`${base}/1`).expect(200);
      headers = authHeader((await createMockContributorUser(context)).accessToken);
      await get(base).expect(200);
    });
  });

  describe.each(layers)('pins of a $name (CH.9, #1170)', ({ base, permission, write, subject, target, deleting, ensure, exists }) => {
    const pin = `${base}/1/pin`;
    const send = (method: 'put' | 'delete', path: string, body?: object, as = headers) => request(context.app.getHttpServer())[method](path).set(as).send(body);
    const audited = () => db.auditEvent.create.mock.calls.map(([{ data }]: any) => data);
    let me: string;

    /** Two versions; the second has no full copy. */
    async function recorded() {
      exists(2);
      const tables = historyTables(db, subject);
      const document = salesDocument();
      const stored: Stored = { document, rows: rowsFor(document), parts: [] };
      const before = read(stored);
      const next = copy(stored) as Stored;
      next.document.semantic_model[0].metrics[0].description = 'Without refunds';
      await tables.record(before, null);
      await tables.record(read(next, before), before);
      expect(tables.versions[1].snapshot).toBeNull();
      return tables;
    }

    beforeEach(async () => {
      const person = await createMockContributorUser(context);
      [me, headers] = [person.id, authHeader(person.accessToken)];
      db.$queryRaw.mockResolvedValue([{ status: 'ready' }]);
    });

    it('needs a sign-in and the permission to write, which the one to read does not give', async () => {
      const tables = await recorded();
      await request(context.app.getHttpServer()).put(pin).send({ name: 'Before the audit' }).expect(401);
      await request(context.app.getHttpServer()).delete(pin).expect(401);
      const user: any = await db.user.findUnique({ where: { id: me } });
      for (const { role } of user.userRoles) role.rolePermissions = role.rolePermissions.filter((rp: any) => rp.permission.name !== write);
      await send('put', pin, { name: 'Before the audit' }).expect(403);
      await send('delete', pin).expect(403);
      expect(user.userRoles.flatMap((r: any) => r.role.rolePermissions).map((rp: any) => rp.permission.name)).toContain(permission);
      await get(base).expect(200);
      expect(tables.versions[0].pinnedAt).toBeNull();
      expect(db.changeVersion.updateMany).not.toHaveBeenCalled();
    });

    it('names a version, names it anew and takes the name away', async () => {
      const tables = await recorded();
      const path = `${base}/2/pin`;
      const { data } = (await send('put', path, { name: '  Before the audit ' }).expect(200)).body;
      expect(data).toEqual({ version: 2, pin: { name: 'Before the audit', by: { id: me, displayName: 'Lucía Herrera' }, at: expect.any(String) } });
      // Its full copy, which it did not have
      expect(tables.versions[1].snapshot).not.toBeNull();
      expect((await get(`${base}/2`).expect(200)).body.data.pin).toEqual(data.pin);

      expect((await send('put', path, { name: 'Audit 2026' }).expect(200)).body.data.pin.name).toBe('Audit 2026');
      expect(tables.versions.map((v) => v.pinName)).toEqual([null, 'Audit 2026']);

      expect((await send('delete', path).expect(204)).text).toBe('');
      expect(tables.versions[1]).toMatchObject({ pinName: null, pinnedAt: null, pinnedByUserId: null });
      await send('delete', path).expect(204);
      const event = (what: string) => ({ actorUserId: me, action: `${target.action}_${what}`, targetType: target.targetType, targetId: id, meta: { version: 2 } });
      // Nothing for the second time
      expect(audited()).toEqual([event('pinned'), event('pinned'), event('unpinned')]);
      // Each in its transaction, with the first version made when there is none
      expect(ensure).toHaveBeenCalledTimes(4);
      expect(db.$transaction).toHaveBeenCalledTimes(4);
    });

    it.each([
      ['no text', { name: ' \n ' }],
      ['more than 120 characters', { name: 'a'.repeat(121) }],
      ['a line break', { name: 'Before\nthe audit' }],
      ['a NUL', { name: 'Before\u0000the audit' }],
      ['half of a pair', { name: 'Audit \ud83d' }],
    ])('refuses a name with %s', async (_, body) => {
      await recorded();
      expect((await send('put', pin, body).expect(422)).body.code).toBe('PIN_NAME_INVALID');
      expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('takes 120 characters, and refuses a body or a version that is none', async () => {
      await recorded();
      await send('put', pin, { name: ` ${'\u{1f4cc}'.repeat(120)} ` }).expect(200);
      for (const body of [{}, { name: 7 }, { name: 'a', at: 'now' }]) await send('put', pin, body).expect(400);
      for (const method of ['put', 'delete'] as const) await send(method, `${base}/latest/pin`, { name: 'a' }).expect(400);
    });

    it('answers 404 for a version or a subject that is not there', async () => {
      await recorded();
      for (const method of ['put', 'delete'] as const) {
        expect((await send(method, `${base}/3/pin`, { name: 'a' }).expect(404)).body).toMatchObject({ code: 'HISTORY_VERSION_NOT_FOUND', details: { version: 3 } });
      }
      db.$queryRaw.mockResolvedValue([]);
      for (const method of ['put', 'delete'] as const) await send(method, pin, { name: 'a' }).expect(404);
      expect(audited()).toEqual([]);
    });

    it('answers 409 for a version that cannot be read back, and for a subject that is being deleted', async () => {
      const tables = await recorded();
      tables.versions[1].stateHash = 'sha256:other';
      expect((await send('put', `${base}/2/pin`, { name: 'a' }).expect(409)).body.code).toBe('HISTORY_UNREADABLE');
      expect(tables.versions[1]).toMatchObject({ snapshot: null, pinnedAt: null });
      db.$queryRaw.mockResolvedValue([{ status: 'deleting' }]);
      for (const method of ['put', 'delete'] as const) expect((await send(method, pin, { name: 'a' }).expect(409)).body.code).toBe(deleting);
      expect(audited()).toEqual([]);
    });

    it('logs and audits no name', async () => {
      await recorded();
      const logged: unknown[] = [];
      const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((method) =>
        jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(args)),
      );
      try {
        await send('put', pin, { name: 'SECRET pin' }).expect(200);
        await send('put', pin, { name: `SECRET ${'a'.repeat(120)}` }).expect(422);
        await send('delete', pin).expect(204);
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
      expect(requestLog.length).toBeGreaterThan(0);
      expect(JSON.stringify([logged, requestLog, audited()])).not.toContain('SECRET');
    });
  });

  it('answers the days of the setting', async () => {
    layers[0].exists(1);
    await historyTables(db, layers[0].subject).record({ items: new Map(), order: {} }, null);
    db.systemSettings.findUnique.mockResolvedValue({ value: { changeHistory: { retentionDays: 0 } } });
    expect((await get(layers[0].base).expect(200)).body.data).toMatchObject({ total: 1, retentionDays: 0 });
  });

  it('tells how much is stored to someone who may read the system settings (#1171)', async () => {
    const path = '/api/change-history/stats';
    const stats = { versions: 1284, semanticModels: 6, ontologies: 4, bytes: 48234496, pinnedVersions: 9 };
    await request(context.app.getHttpServer()).get(path).expect(401);
    await get(path).expect(403);
    // Only the statistics statement: the application's own timers send raw statements too (#1459)
    expect(db.$queryRaw.mock.calls.filter(([sql]: any[]) => String(sql.strings ?? sql).includes('FROM change_versions'))).toHaveLength(0);
    db.$queryRaw.mockResolvedValue([stats]);
    const { accessToken } = await createMockAdminUser(context);
    const { body } = await request(context.app.getHttpServer()).get(path).set(authHeader(accessToken)).expect(200);
    expect(body.data).toEqual(stats);
  });

  it('logs and audits no text of an element, a reason, a pin or a search', async () => {
    const document = salesDocument();
    const stored: Stored = { document, rows: rowsFor(document), parts: [] };
    const before = read(stored);
    const next = copy(stored) as Stored;
    next.document.semantic_model[0].metrics.find((m: any) => m.name === 'net_revenue').description = 'SECRET description';
    const after: HistoryState = read(next, before);
    layers[0].exists(2);
    const tables = historyTables(db, { semanticModelId: id });
    await tables.record(before, null);
    await tables.record(after, before, { reason: 'SECRET reason' }, { pinName: 'SECRET pin', pinnedAt: new Date() });
    // What uses the elements cannot be read, and the error quotes one
    const shop = { key: 'shop', position: 0, connectionId: id, databaseName: 'ventas', connection: { name: 'Shop', dbType: 'postgresql' } };
    db.ontology.findMany.mockRejectedValue(new Error('SECRET expression'));
    db.semanticModel.findUnique.mockResolvedValue({ modelVersion: 2, status: 'ready', model: next.document, sources: [shop] });

    const logged: unknown[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((method) =>
      jest.spyOn(Logger.prototype, method).mockImplementation((...args: unknown[]) => void logged.push(args)),
    );
    const { lineageId: metric } = itemByKey(after, 'metric', 'net_revenue');
    const { base } = layers[0];
    try {
      const detail = (await get(`${base}/2`).expect(200)).body.data;
      expect(detail).toMatchObject({ reason: 'SECRET reason', pin: { name: 'SECRET pin', by: null } });
      expect(detail.items[0]).toMatchObject({ after: { fragment: { description: 'SECRET description' } }, usedBy: { verifiedQueries: null, concepts: null, metrics: null } });
      await get(`${base}?q=SECRET`).expect(200);
      await get(`${base}/compare?from=1&to=2`).expect(200);
      await get(`${base}/elements/${metric}`).expect(200);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(requestLog.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).toContain('could not be read (Error)');
    expect(JSON.stringify(logged) + requestLog.join('\n')).not.toContain('SECRET');
    expect(db.auditEvent.create).not.toHaveBeenCalled();
  });
});
