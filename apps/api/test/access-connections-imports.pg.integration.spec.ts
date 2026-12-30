/**
 * Data imports and the connections they make under access control (ACC.4,
 * #1378), over real HTTP on a real PostgreSQL with the real reading and
 * writing of files; only the object storage is in memory. Two people import a
 * file with the same content and name.
 *
 * Opt-in: runs only with ACCESS_CONTROL_IT=1. The connection to PostgreSQL
 * comes from the AUTH_E2E_PG_* variables (default postgres/postgres on
 * 127.0.0.1:5432); the user needs CREATEDB.
 */
import { randomUUID } from 'crypto';
import { rm } from 'fs/promises';
import { join } from 'path';
import request from 'supertest';
import { describeAccessPg } from './helpers/access-pg.helper';
import { bootConnectionsApp, comparable, connectionNotFound, dropDatabases, OWN_STORAGE, prepareDatabase, type ConnectionsApp, type Person } from './helpers/access-connections.helper';

const DB = 'knecta_access_imports';
const FILE_NAME = 'nomina-reservada-7k.csv';
const IMPORT_NAME = 'Nomina Reservada 7k';

jest.setTimeout(120_000);

describeAccessPg('Data imports under access control, on PostgreSQL', () => {
  let app: ConnectionsApp;
  let admin: Person;
  let ana: Person;
  let bruno: Person;
  let hers: Imported;
  let his: Imported;

  interface Imported {
    importId: string;
    runId: string;
    connectionId: string;
  }

  const data = (res: { body: any }) => res.body.data ?? res.body;
  const call = (person: Person, method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: unknown) => app.api.send(method, `/api/${path}`, { token: person.token, body });

  async function imported(person: Person): Promise<Imported> {
    const uploaded = await request(app.real.app.getHttpServer())
      .post('/api/data-imports/upload')
      .set('Authorization', `Bearer ${person.token}`)
      .field('name', IMPORT_NAME)
      .attach('file', Buffer.from('id,nombre\n1,Sofia\n'), { filename: FILE_NAME, contentType: 'text/csv' });
    expect(uploaded.status).toBe(201);
    const importId = data(uploaded).id as string;
    const started = await call(person, 'post', 'data-imports/runs', { importId });
    expect(started.status).toBe(201);
    const runId = data(started).id as string;
    for (let i = 0; i < 600; i++) {
      const run = data(await call(person, 'get', `data-imports/runs/${runId}`));
      if (!['pending', 'parsing', 'converting', 'uploading', 'connecting'].includes(run.status)) {
        expect([run.status, run.errorMessage ?? null]).toEqual(['completed', null]);
        const { connectionId } = await app.prisma.dataImport.findUniqueOrThrow({ where: { id: importId } });
        return { importId, runId, connectionId: connectionId! };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('The import did not end');
  }

  beforeAll(async () => {
    await prepareDatabase(DB);
    app = await bootConnectionsApp(DB);
    admin = await app.person('Valentina Cisneros', 'admin');
    ana = await app.person('Ximena Robledo');
    bruno = await app.person('Joaquín Ibáñez');
    hers = await imported(ana);
    his = await imported(bruno);
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    for (const one of [hers, his]) if (one) await rm(join('/tmp', 'data-imports', one.importId), { recursive: true, force: true });
    await dropDatabases(DB);
  }, 60_000);

  const ON_IMPORT: ['get' | 'post' | 'patch' | 'delete', (i: Imported) => string, ((i: Imported) => unknown)?][] = [
    ['get', (i) => `data-imports/${i.importId}`],
    ['get', (i) => `data-imports/${i.importId}/preview`],
    ['post', (i) => `data-imports/${i.importId}/preview`, () => ({ sheetName: 'Sheet1' })],
    ['patch', (i) => `data-imports/${i.importId}`, () => ({ name: 'Otro nombre' })],
    ['delete', (i) => `data-imports/${i.importId}`],
    ['get', (i) => `data-imports/${i.importId}/runs`],
    ['post', () => 'data-imports/runs', (i) => ({ importId: i.importId })],
    ['get', (i) => `data-imports/runs/${i.runId}`],
    ['post', (i) => `data-imports/runs/${i.runId}/cancel`],
    ['delete', (i) => `data-imports/runs/${i.runId}`],
    ['post', (i) => `data-imports/runs/${i.runId}/stream`],
  ];

  it.each(ON_IMPORT.map(([method, path, body], index) => [method, path({ importId: ':id', runId: ':runId', connectionId: '' }), index] as const))(
    '%s %s answers another person as for an id that does not exist, and changes nothing',
    async (_method, _path, index) => {
      const [method, path, body] = ON_IMPORT[index];
      const unknown: Imported = { importId: randomUUID(), runId: randomUUID(), connectionId: '' };
      const before = await app.prisma.dataImport.findUniqueOrThrow({ where: { id: hers.importId }, include: { runs: true } });
      const normal = (res: { status: number; body: unknown }, i: Imported) => comparable({ status: res.status, body: JSON.parse(JSON.stringify(res.body).split(i.importId).join('<import>').split(i.runId).join('<run>')) }, '<none>');

      const refused = await call(bruno, method, path(hers), body?.(hers));
      const missing = await call(bruno, method, path(unknown), body?.(unknown));

      expect(refused.status).toBe(404);
      expect(normal(refused, hers)).toEqual(normal(missing, unknown));
      expect(await app.prisma.dataImport.findUniqueOrThrow({ where: { id: hers.importId }, include: { runs: true } })).toEqual(before);
    },
  );

  it('lists to each person their own import only, and to an administrator both', async () => {
    const listed = async (person: Person) => {
      const res = await call(person, 'get', 'data-imports?pageSize=100');
      const page = data(res);
      return { total: page.total, ids: page.items.map((i: { id: string }) => i.id).sort() };
    };
    expect(await listed(ana)).toEqual({ total: 1, ids: [hers.importId] });
    expect(await listed(bruno)).toEqual({ total: 1, ids: [his.importId] });
    expect(await listed(admin)).toEqual({ total: 2, ids: [hers.importId, his.importId].sort() });
    expect((await call(admin, 'get', `data-imports/${hers.importId}`)).status).toBe(200);
    expect((await call(admin, 'get', `data-imports/runs/${his.runId}`)).status).toBe(200);
  });

  it('gives each import a private connection of its own, unreachable and unlisted for the other person', async () => {
    expect(hers.connectionId).not.toBe(his.connectionId);
    for (const [person, mine, theirs] of [[ana, hers, his], [bruno, his, hers]] as const) {
      expect(await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: mine.connectionId } })).toMatchObject({ ownerUserId: person.id });
      expect(await app.prisma.accessGrant.count({ where: { connectionId: mine.connectionId } })).toBe(0);
      const list = data(await call(person, 'get', 'connections?pageSize=100'));
      expect(list.items.map((i: { id: string }) => i.id)).toEqual([mine.connectionId]);
      const catalog = data(await call(person, 'get', 'catalog/connections'));
      expect(catalog.map((i: { id: string }) => i.id)).toEqual([mine.connectionId]);
      for (const path of [`connections/${theirs.connectionId}`, `connections/${theirs.connectionId}/databases`, `catalog/connections/${theirs.connectionId}/tree`, `catalog/tables?connectionIds=${theirs.connectionId}&q=id`]) {
        const res = await call(person, 'get', path);
        expect([path, res.status, res.body.message]).toEqual([path, 404, connectionNotFound(theirs.connectionId)]);
      }
    }
    const all = data(await call(admin, 'get', 'connections?pageSize=100'));
    expect(all.items.map((i: { id: string }) => i.id).sort()).toEqual([hers.connectionId, his.connectionId].sort());
  });

  it('stores the tables of each import apart from those of the other', () => {
    const keys = [...app.storage.objects.keys()];
    for (const { importId } of [hers, his]) expect(keys.filter((key) => key.includes(importId)).length).toBeGreaterThanOrEqual(2);
    expect(keys.filter((key) => key.includes(hers.importId) && key.includes(his.importId))).toEqual([]);
  });

  it('refuses a generation run that names the import of another person, as an unknown import, and starts no run', async () => {
    const own = await app.connection(bruno);
    const run = (dataImportId: string) =>
      call(bruno, 'post', 'semantic-models/runs', { name: `Corrida-${randomUUID()}`, selection: [{ connectionId: own, database: app.warehouse, schema: 'public', table: 'pedidos' }], dataImportId });
    const before = await app.prisma.semanticModelRun.count();
    const unknown = randomUUID();
    const refused = await run(hers.importId);
    const missing = await run(unknown);
    expect(refused.status).toBe(404);
    expect(comparable(refused, hers.importId)).toEqual(comparable(missing, unknown));
    expect(await app.prisma.semanticModelRun.count()).toBe(before);
  });

  describe('the connection of an import, for its owner', () => {
    it('shows nothing of the storage', async () => {
      const view = data(await call(ana, 'get', `connections/${hers.connectionId}`));
      expect(Object.keys(view).sort()).toEqual(['access', 'capabilities', 'createdAt', 'createdByUserId', 'dbType', 'databaseName', 'description', 'hasCredential', 'id', 'lastTestResult', 'lastTestedAt', 'name', 'updatedAt'].sort());
      const own = data(await call(ana, 'get', `data-imports/${hers.importId}`));
      for (const shown of [view, own, data(await call(ana, 'get', 'connections'))]) {
        const text = JSON.stringify(shown);
        for (const secret of [OWN_STORAGE.accessKey, OWN_STORAGE.secretKey, 'amazonaws.com']) expect({ secret, shown: text.includes(secret) }).toEqual({ secret, shown: false });
      }
      expect(JSON.stringify(view)).not.toContain(OWN_STORAGE.bucket);
      expect(own.connection?.options ?? null).toBeNull();
    });

    it('is never changed by them in its settings, and can be renamed', async () => {
      const before = await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: hers.connectionId } });
      for (const body of [{ host: 'otro.example' }, { databaseName: 'otro-deposito' }, { username: 'otra' }, { password: 'otra' }, { options: { region: 'us-east-1', pathPrefix: '' } }, { useSsl: !before.useSsl }]) {
        const res = await call(ana, 'patch', `connections/${hers.connectionId}`, body);
        expect([Object.keys(body)[0], res.status]).toEqual([Object.keys(body)[0], 403]);
      }
      expect(await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: hers.connectionId } })).toEqual(before);
      expect((await call(ana, 'patch', `connections/${hers.connectionId}`, { description: 'Mi archivo' })).status).toBe(200);
    });

    it('answers a failed test with a sentence that names nothing of the storage, and the administrator with the message', async () => {
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      const { S3Driver } = require('../src/connections/drivers/s3.driver');
      const detail = `Access denied for ${OWN_STORAGE.accessKey} on ${OWN_STORAGE.bucket}.s3.amazonaws.com`;
      jest.spyOn(S3Driver.prototype, 'testConnection').mockResolvedValue({ success: false, message: detail, latencyMs: 1 });
      try {
        const mine = data(await call(ana, 'post', `connections/${hers.connectionId}/test`));
        expect(mine).toMatchObject({ success: false, message: 'The storage of this import could not be reached. Ask an administrator to check the connection' });
        expect(JSON.stringify(mine)).not.toContain(OWN_STORAGE.bucket);
        expect(data(await call(admin, 'post', `connections/${hers.connectionId}/test`))).toMatchObject({ success: false, message: detail });
        // What is stored after either test is not shown to the owner either
        expect(JSON.stringify(data(await call(ana, 'get', `connections/${hers.connectionId}`)))).not.toContain(OWN_STORAGE.bucket);
      } finally {
        jest.restoreAllMocks();
      }
    });
  });

  it('writes no connection name and no file name to the log or the audit of an import', async () => {
    app.real.output.stop();
    app.real.output.start();
    const one = await imported(ana);
    await call(bruno, 'get', `data-imports/${one.importId}`);
    await call(bruno, 'get', `connections/${one.connectionId}`);
    await call(ana, 'post', `data-imports/${one.importId}/preview`, { sheetName: 'Sheet1' });
    await call(ana, 'delete', `data-imports/${one.importId}`);
    app.real.output.stop();
    await rm(join('/tmp', 'data-imports', one.importId), { recursive: true, force: true });

    const log = app.real.output.textWithoutTimings;
    expect(log).toContain(one.importId);
    const audit = JSON.stringify(await app.prisma.auditEvent.findMany());
    for (const secret of [FILE_NAME, IMPORT_NAME, OWN_STORAGE.secretKey]) {
      expect({ secret, inLog: log.includes(secret) }).toEqual({ secret, inLog: false });
      expect({ secret, inAudit: audit.includes(secret) }).toEqual({ secret, inAudit: false });
    }
  });
});
