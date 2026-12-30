/**
 * SCE.21 (#1430): two instances of the API on one PostgreSQL. Each is a whole
 * application with its own Prisma client, caches, file readers and job runner,
 * so nothing passes between them but the database. A request is sent to `a` or
 * to `b` as a load balancer might. And the version before this one beside the
 * new one: the statements its Prisma client sends, written as SQL (a CI
 * checkout has no `origin/main` to generate that client from).
 *
 * Opt-in with the context file specs (same variables as
 * semantic-model-context-files.pg): it drops, creates and drops
 * `<CONTEXT_FILES_IT_DATABASE>_servers`, which is also the warehouse.
 *   CONTEXT_FILES_IT_DATABASE=context_files npx jest --config ./test/jest.config.js 'semantic-model-context-files\.pg'
 */
import { PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { aggregateClaims } from '../src/semantic-models/evidence/aggregate';
import { shopVocabulary, statement } from '../src/semantic-models/evidence/__tests__/fixtures';

const database = process.env.CONTEXT_FILES_IT_DATABASE && `${process.env.CONTEXT_FILES_IT_DATABASE}_servers`;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(180_000);

const WAREHOUSE_SCHEMA = 'almacen';
const DRAFTS = '/semantic-models/drafts';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Who = { id: string; token: string };

/** One instance, with what a test holds or looks into. */
interface Server {
  real: RealApp;
  documents: any;
  files: any;
  task: any;
  evidence: any;
  workerFile: string;
  get: <T = any>(path: string, name: string) => T;
}

describeIfDb('Two servers on one database (PostgreSQL, #1430)', () => {
  let a: Server;
  let b: Server;
  let db: PrismaClient;
  let sql: Client;
  let ana: Who;
  let luis: Who;
  let admin: Who;
  let connectionId: string;
  let folder: string;
  const errors: unknown[] = [];

  const api = (server: Server, who: Who, method: Method, path: string) =>
    request(server.real.app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${who.token}`);

  const files = (modelId: string) => `/semantic-models/${modelId}/context/files`;
  const upload = (server: Server, who: Who, base: string, name: string, bytes = 'El año fiscal empieza en julio.', query = '') =>
    api(server, who, 'post', `${base}${query}`).attach('file', Buffer.from(bytes), name);
  const fileOf = async (server: Server, who: Who, base: string, fileId: string) => (await api(server, who, 'get', `${base}/${fileId}`).expect(200)).body.data;
  async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 60_000): Promise<T> {
    let value = await read();
    for (const end = Date.now() + ms; !done(value) && Date.now() < end; value = await read()) await sleep(100);
    return value;
  }
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const read = (server: Server, who: Who, base: string, fileId: string) =>
    until(() => fileOf(server, who, base, fileId), (file) => file.progress?.status !== 'running');
  async function added(server: Server, who: Who, base: string, name: string, bytes?: string, query = '') {
    const { fileId } = (await upload(server, who, base, name, bytes, query).expect(202)).body.data;
    return read(server, who, base, fileId);
  }

  const context = async (server: Server, modelId: string) => (await api(server, ana, 'get', `/semantic-models/${modelId}/context`).expect(200)).body.data;
  const put = async (server: Server, who: Who, modelId: string, parts: object[]) =>
    api(server, who, 'put', `/semantic-models/${modelId}/context`).set('If-Match', String((await context(server, modelId)).modelVersion)).send({ parts });
  const ofModel = (id: string) => ({ OR: [{ semanticModelId: id }, { stagedModelId: id }] });

  async function makeModel(): Promise<string> {
    const id = randomUUID();
    await db.semanticModel.create({
      data: {
        id,
        name: `dos-${id}`,
        status: 'ready',
        ownerUserId: ana.id,
        grants: { create: { subject: 'everyone', level: 'edit' } },
        connectionId,
        databaseName: database!,
        sources: { create: [{ connectionId, databaseName: database!, key: 'ventas', position: 0 }] },
        model: { version: '0.1.1', semantic_model: [{ name: 'ventas', datasets: [{ name: 'pedidos', source: `${database}.${WAREHOUSE_SCHEMA}.pedidos_a` }] }] },
      },
    });
    return id;
  }

  /** `count` saved files, as they are in the context of an owner. */
  const fill = (owner: { semanticModelId: string } | { draftId: string }, count: number, from = 0) =>
    db.semanticModelContextPart.createMany({
      data: Array.from({ length: count }, (_, i) => ({ ...owner, position: from + i, kind: 'file' as const, title: `f${from + i}`, text: 'x', addedById: ana.id })),
    });

  /** A connection to the test database, read as a warehouse. */
  async function warehouseConnection(): Promise<string> {
    const id = randomUUID();
    await db.dataConnection.create({
      data: {
        id, name: `w-${id}`, dbType: 'postgresql', host: pgSettings.host, port: pgSettings.port, databaseName: database!, useSsl: false, lastTestResult: true,
        username: pgSettings.user, encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
      },
    });
    return id;
  }

  /** The reader of one server waits for `release`, then reads the text. */
  function gate(server: Server) {
    let release!: () => void;
    const open = new Promise<void>((resolve) => (release = resolve));
    let signal: AbortSignal | undefined;
    let started = false;
    const spy = jest.spyOn(server.documents, 'read').mockImplementationOnce(async (...args: any[]) => {
      signal = args[1].signal;
      started = true;
      await open;
      return { text: 'Un pedido anulado no cuenta.', pages: null, pageStarts: null, pagesWithoutText: null };
    });
    return { release, started: () => started, stopped: () => signal?.aborted === true, restore: () => spy.mockRestore() };
  }
  /** Every read of a server from now on waits until it is stopped. */
  const hold = (server: Server) => (server.documents.workerFile = join(folder, 'held.js'));

  async function userWith(role: string, email: string): Promise<Who> {
    const { id: roleId } = await db.role.findUniqueOrThrow({ where: { name: role } });
    const { id } = await db.user.create({ data: { email, displayName: email.split('@')[0], userRoles: { create: { roleId } } } });
    // Signed by A, taken by both
    return { id, token: a.get('@nestjs/jwt', 'JwtService').sign({ sub: id, email, roles: [role] }) };
  }

  async function boot(): Promise<Server> {
    const real = await bootRealApp({ multipart: true });
    // Listening once: supertest would otherwise start and stop the server around requests made at the same time
    await real.app.listen(0, '127.0.0.1');
    const get = <T = any>(path: string, name: string): T => real.module.get(require(path)[name], { strict: false });
    const documents = get('../src/common/documents/document-process', 'DocumentProcess');
    return {
      real,
      get,
      documents,
      workerFile: documents.workerFile,
      files: get('../src/semantic-models/context/context-files.service', 'ContextFilesService'),
      task: get('../src/semantic-models/context/context-file-retention.task', 'ContextFileRetentionTask'),
      evidence: get('../src/semantic-models/evidence/evidence-store', 'EvidenceStore'),
    };
  }

  beforeAll(async () => {
    // A run starts only with a provider; no model is called
    useEnvironment(database!, { OPENAI_API_KEY: randomBytes(32).toString('base64') });
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    a = await boot();
    b = await boot();
    db = prismaFor(database!);
    sql = await openClient(database!);
    await sql.query(`CREATE SCHEMA ${WAREHOUSE_SCHEMA}`);
    for (const table of ['pedidos_a', 'pedidos_c', 'pedidos_e']) await sql.query(`CREATE TABLE ${WAREHOUSE_SCHEMA}.${table} (id int)`);
    ana = await userWith('contributor', 'ana.morales@example.com');
    luis = await userWith('contributor', 'luis.herrera@example.com');
    admin = await userWith('admin', 'jorge.diaz@example.com');
    connectionId = await warehouseConnection();
    await db.accessGrant.create({ data: { subject: 'everyone', level: 'use', connectionId } });
    folder = mkdtempSync(join(tmpdir(), 'two-servers-it-'));
    writeFileSync(join(folder, 'held.js'), `process.on('message', () => setInterval(() => {}, 1000));`);
    const { Logger } = require('@nestjs/common') as typeof import('@nestjs/common');
    jest.spyOn(Logger.prototype, 'error').mockImplementation((...args: unknown[]) => void errors.push(args));
  });

  beforeEach(async () => {
    await a.files.uploadLimiter.reset();
    for (const server of [a, b]) {
      server.documents.workerFile = server.workerFile;
      // A run that started stays at its first step: no model and no warehouse here
      const { AgentService } = require('../src/semantic-models/agent/agent.service');
      jest.spyOn(server.real.module.get(AgentService, { strict: false }) as any, 'createAgentGraph').mockReturnValue(new Promise(() => undefined));
    }
    await db.semanticModelDraft.deleteMany();
    errors.length = 0;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await sql?.end();
    await db?.$disconnect();
    // In the order opposite to their start: each took over the output of the one before
    await b?.real.close();
    await a?.real.close();
    if (folder) rmSync(folder, { recursive: true, force: true });
    if (database) await dropDatabase(database);
  });

  it('is two applications with a Prisma client each', () => {
    const { PrismaService } = require('../src/prisma/prisma.service');
    expect(a.real.module.get(PrismaService)).not.toBe(b.real.module.get(PrismaService));
    expect(a.files).not.toBe(b.files);
  });

  describe('the catalog', () => {
    const search = (server: Server, id: string, query: Record<string, string | number | boolean> = {}) =>
      api(server, admin, 'get', '/catalog/tables').query({ connectionIds: id, q: 'pedidos', pageSize: 2, ...query });
    const names = (body: any) => body.data.items.map((t: any) => t.name);
    const resolve = async (server: Server, id: string, query: object = {}) =>
      (await api(server, admin, 'post', '/catalog/tables/resolve').query(query).send({ filter: { connectionIds: [id], q: 'pedidos' } }).expect(200)).body.data.items.map((t: any) => t.table);

    it('a table list refreshed on A: the next page and "Select all" on B are read again with notBefore', async () => {
      const id = await warehouseConnection();
      // B holds the listing of before
      expect(names((await search(b, id, { page: 2 }).expect(200)).body)).toEqual(['pedidos_e']);
      expect(await resolve(b, id)).toHaveLength(3);
      await sql.query(`CREATE TABLE ${WAREHOUSE_SCHEMA}.pedidos_b (id int)`);
      try {
        await sleep(5);
        const first = (await search(a, id, { refresh: true }).expect(200)).body;
        expect(names(first)).toEqual(['pedidos_a', 'pedidos_b']);
        const notBefore = first.data.readAt;
        expect(Date.parse(notBefore)).not.toBeNaN();

        // Without it B answers from its memory, for five minutes at most
        expect(names((await search(b, id, { page: 2 }).expect(200)).body)).toEqual(['pedidos_e']);
        expect(names((await search(b, id, { page: 2, notBefore }).expect(200)).body)).toEqual(['pedidos_c', 'pedidos_e']);
        expect(await resolve(b, id, { notBefore })).toEqual(['pedidos_a', 'pedidos_b', 'pedidos_c', 'pedidos_e']);
      } finally {
        await sql.query(`DROP TABLE ${WAREHOUSE_SCHEMA}.pedidos_b`);
      }
    });

    it('a connection changed, then deleted on A: B answers from neither the old listing nor the old login', async () => {
      const id = await warehouseConnection();
      expect(names((await search(b, id).expect(200)).body)).toEqual(['pedidos_a', 'pedidos_c']);

      await api(a, admin, 'patch', `/connections/${id}`).send({ username: `nadie_${randomUUID().slice(0, 8)}` }).expect(200);

      const after = (await search(b, id).expect(200)).body.data;
      expect(after.items).toEqual([]);
      expect(after.partial).toEqual([expect.objectContaining({ connectionId: id })]);

      await api(a, admin, 'delete', `/connections/${id}`).expect(204);

      await search(b, id).expect(404);
      await api(b, admin, 'post', '/catalog/tables/resolve').send({ filter: { connectionIds: [id], q: 'pedidos' } }).expect(404);
    });
  });

  describe('context files', () => {
    it('a file removed on A while B reads it: B stops, and nothing joins the context', async () => {
      const id = await makeModel();
      const reading = gate(b);
      const { fileId, jobId } = (await upload(b, ana, files(id), 'lento.md').expect(202)).body.data;
      await until(async () => reading.started(), Boolean);

      await api(a, ana, 'delete', `${files(id)}/${fileId}`).expect(204);
      // B learns it from the row, at its next sign of life
      expect(await until(async () => reading.stopped(), Boolean, 30_000)).toBe(true);
      reading.release();

      const job = await until(
        () => db.semanticModelContextFileJob.findUniqueOrThrow({ where: { id: jobId } }),
        (row) => row.status !== 'running',
      );
      expect(job).toMatchObject({ status: 'cancelled', partId: null });
      expect(await db.semanticModelContextPart.count({ where: ofModel(id) })).toBe(0);
      expect((await context(a, id)).parts).toEqual([]);
      reading.restore();
    });

    it('a file uploaded on A to be saved is read, saved and removed on B, by its person only', async () => {
      const id = await makeModel();
      const file = await added(a, ana, files(id), 'notas.md', undefined, '?staged=true');
      expect(await fileOf(b, ana, files(id), file.fileId)).toMatchObject({ staged: true, readStatus: 'read' });
      await api(b, luis, 'get', `${files(id)}/${file.fileId}`).expect(404);
      expect((await put(b, luis, id, [{ id: file.fileId }])).status).toBe(404);

      expect((await put(b, ana, id, [{ id: file.fileId }])).status).toBe(200);

      expect((await context(a, id)).parts.map((p: any) => [p.id, p.text])).toEqual([[file.fileId, 'El año fiscal empieza en julio.']]);
      await api(a, luis, 'delete', `${files(id)}/${file.fileId}`).expect(204);
      expect((await context(b, id)).parts).toEqual([]);
    });

    it('a section of a SQL file uploaded on A is opened on B as kind sql, though stored as a file', async () => {
      const modelId = await makeModel();
      const { fileId } = await added(a, ana, files(modelId), 'vistas.sql', 'CREATE VIEW pedidos_abiertos AS SELECT id FROM pedidos_a;');
      expect(await db.semanticModelContextPart.findUniqueOrThrow({ where: { id: fileId }, select: { kind: true, isSql: true } })).toEqual({ kind: 'file', isSql: true });
      // Made by the first read that needs them
      await context(b, modelId);
      const stored = await db.semanticModelContextSection.findFirstOrThrow({ where: { partId: fileId } });
      const res = await api(b, ana, 'get', `/semantic-models/${modelId}/context/sections/${stored.id}`).expect(200);
      expect(res.body.data).toMatchObject({ partId: fileId, kind: 'sql', fileName: 'vistas.sql' });
    });

    it('two people at the limit of 50 on A and B at once: one file is taken, the other is 409', async () => {
      hold(a);
      hold(b);
      for (let round = 0; round < 5; round++) {
        const id = await makeModel();
        await fill({ semanticModelId: id }, 49);

        const answers = await Promise.all([upload(a, ana, files(id), 'a.md'), upload(b, luis, files(id), 'b.md')]);

        expect(answers.map((r) => r.status).sort()).toEqual([202, 409]);
        expect(answers.find((r) => r.status === 409)!.body).toMatchObject({ code: 'CONTEXT_FILE_LIMIT', details: { maxFiles: 50 } });
        expect(await db.semanticModelContextPart.count({ where: ofModel(id) })).toBe(50);
        const [server, who, taken] = answers[0].status === 202 ? [a, ana, answers[0]] : [b, luis, answers[1]];
        await api(server, who, 'delete', `${files(id)}/${taken.body.data.fileId}`).expect(204);
      }
    });

    it('the same for the draft of a person who uploads on both', async () => {
      hold(a);
      hold(b);
      for (let round = 0; round < 5; round++) {
        const draft = (await api(a, ana, 'post', DRAFTS).send({}).expect(201)).body.data.id;
        const base = `${DRAFTS}/${draft}/context/files`;
        await fill({ draftId: draft }, 49);

        const answers = await Promise.all([upload(a, ana, base, 'a.md'), upload(b, ana, base, 'b.md')]);

        expect(answers.map((r) => r.status).sort()).toEqual([202, 409]);
        expect(await db.semanticModelContextPart.count({ where: { draftId: draft } })).toBe(50);
        await api(a, ana, 'delete', `${DRAFTS}/${draft}`).expect(204);
      }
    });

    it('a file that finds the context full waits for its person, with the code context_file_limit', async () => {
      const id = await makeModel();
      await fill({ semanticModelId: id }, 49);
      const reading = gate(b);
      const { fileId } = (await upload(b, luis, files(id), 'tarde.md').expect(202)).body.data;
      await until(async () => reading.started(), Boolean);
      // What knows no limit for a file that is still read: a restore, or the version before this one
      await fill({ semanticModelId: id }, 1, 49);

      reading.release();
      const file = await read(a, luis, files(id), fileId);
      reading.restore();

      expect(file).toMatchObject({ staged: true, readStatus: 'read', progress: { status: 'failed' } });
      expect(file.progress.steps.find((s: any) => s.key === 'save_text')).toMatchObject({ state: 'failed', errorCode: 'context_file_limit' });
      expect((await db.semanticModelContextFileJob.findFirstOrThrow({ where: { partId: fileId } })).errorCode).toBe('context_file_limit');
      await api(a, ana, 'get', `${files(id)}/${fileId}`).expect(404);
      const saved = (await context(a, id)).parts.map((p: any) => ({ id: p.id }));
      expect(saved).toHaveLength(50);
      expect((await put(a, luis, id, [...saved, { id: fileId }])).body.code).toBe('CONTEXT_FILE_LIMIT');
      expect((await put(a, luis, id, [...saved.slice(1), { id: fileId }])).status).toBe(200);
      expect((await context(b, id)).parts.map((p: any) => p.id)).toContain(fileId);
    });

    it('a model deleted on B takes the upload that waits on it, uploaded on A', async () => {
      const id = await makeModel();
      const { fileId } = await added(a, ana, files(id), 'espera.md', undefined, '?staged=true');

      await api(b, admin, 'delete', `/semantic-models/${id}`).expect(202);

      expect(await until(async () => (await api(a, admin, 'get', `/semantic-models/${id}`)).status, (status) => status === 404)).toBe(404);
      expect(await db.semanticModelContextPart.count({ where: { id: fileId } })).toBe(0);
    });
  });

  it('the limits of requests are counted over both servers (#1401)', async () => {
    const unknown = randomUUID();
    const modelId = await makeModel();
    const alternate = async (times: number, send: (server: Server) => PromiseLike<{ status: number }>) => {
      const statuses: number[] = [];
      for (let i = 0; i < times; i++) statuses.push((await send(i % 2 ? b : a)).status);
      return statuses;
    };
    const cases: Array<[string, number, (server: Server) => PromiseLike<{ status: number }>, number?]> = [
      ['semantic-model.context-files', 60, (server) => api(server, ana, 'post', files(modelId)), 400],
      ['semantic-model.context-impact', 30, (server) => api(server, ana, 'post', `/semantic-models/${modelId}/context/impact`).send({ parts: [] }), 200],
      ['semantic-model.draft-document-tables', 30, (server) => api(server, ana, 'get', `${DRAFTS}/${unknown}/tables-in-documents`)],
      // An unknown connection is refused before it is counted, and so is an unknown model above
      ['catalog.usage', 10, (server) => api(server, admin, 'get', '/catalog/usage').query({ connectionId }), 200],
    ];
    for (const [limiter, limit, send, status = 404] of cases) {
      await db.rateLimitWindow.deleteMany({ where: { limiter } });
      expect([limiter, await alternate(limit, send)]).toEqual([limiter, Array(limit).fill(status)]);
      expect([limiter, await alternate(2, send)]).toEqual([limiter, [429, 429]]);
      expect(await db.rateLimitWindow.findMany({ where: { limiter }, select: { hits: true } })).toEqual([{ hits: limit + 2 }]);
    }
  });

  describe('drafts', () => {
    it('two starts of one draft make one run', async () => {
      for (let round = 0; round < 3; round++) {
        const name = `Ventas ${randomUUID().slice(0, 8)}`;
        const draft = (
          await api(a, ana, 'post', DRAFTS)
            .send({ name, connectionIds: [connectionId], selection: [{ connectionId, database, schema: WAREHOUSE_SCHEMA, table: 'pedidos_a' }] })
            .expect(201)
        ).body.data.id;

        const answers = await Promise.all([a, b].map((server) => api(server, ana, 'post', '/semantic-models/runs').send({ draftId: draft })));

        const [won, lost] = answers.map((r) => r.status).sort();
        expect(won).toBe(201);
        expect([404, 409]).toContain(lost);
        expect(await db.semanticModelRun.count({ where: { name } })).toBe(1);
        expect(await db.semanticModelDraft.count({ where: { id: draft } })).toBe(0);
      }
    });

    // A run reads the query history of each of its connections once (#1349): one run is one read
    it('two regenerations of one model started at once make one run', async () => {
      const modelId = await makeModel();
      const start = (server: Server) => api(server, ana, 'post', `/semantic-models/${modelId}/runs`).send({ scope: 'datasets', datasets: ['pedidos'] });
      const answers = await Promise.all([start(a), start(b)]);
      expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(answers.find((r) => r.status === 409)!.body.code).toBe('RUN_IN_PROGRESS');
      expect(await db.semanticModelRun.count({ where: { semanticModelId: modelId } })).toBe(1);
      await db.semanticModelRun.updateMany({ where: { semanticModelId: modelId }, data: { status: 'cancelled' } });
    });

    it('an 11th draft is refused, also when the last two places are asked for on both servers at once', async () => {
      for (let round = 0; round < 3; round++) {
        await db.semanticModelDraft.deleteMany();
        for (let i = 0; i < 9; i++) await api(i % 2 ? a : b, ana, 'post', DRAFTS).send({}).expect(201);

        const answers = await Promise.all([a, b, a, b, a, b].map((server) => api(server, ana, 'post', DRAFTS).send({})));

        expect(answers.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
        expect(await db.semanticModelDraft.count({ where: { ownerId: ana.id } })).toBe(10);
        expect((await api(b, ana, 'post', DRAFTS).send({}).expect(409)).body.code).toBe('DRAFT_LIMIT');
      }
    });
  });

  describe('evidence of a run', () => {
    const scope = { sourceKind: 'query_history' as const };
    const readRecord = { sourceKind: 'query_history' as const, status: 'read' as const, sourceKey: 'shop', durationMs: 5 };
    const found = () =>
      aggregateClaims([statement('SELECT o.order_id FROM orders o JOIN customers c ON c.customer_id = o.customer_id', { sourceKind: 'query_history' })], shopVocabulary()).claims;
    const failedRun = async () =>
      (await db.semanticModelRun.create({ data: { connectionId, databaseName: database!, status: 'failed', createdByUserId: ana.id }, select: { id: true } })).id;
    const rowsOf = async (where: { runId?: string | null; semanticModelId?: null }) =>
      (await db.semanticModelEvidenceClaim.count({ where })) + (await db.semanticModelEvidenceRead.count({ where }));
    const ownerless = () => rowsOf({ runId: null, semanticModelId: null });
    const deleteRun = (runId: string) => api(a, ana, 'delete', `/semantic-models/runs/${runId}`).then((r) => r.status);
    /** Whether it has settled after a while: one that waits for a lock has not. */
    async function settled(work: Promise<unknown>): Promise<boolean> {
      let done = false;
      void work.then(() => (done = true), () => (done = true));
      await sleep(700);
      return done;
    }

    it('a run deleted on A while B is storing: the deletion waits, and takes what was stored', async () => {
      const runId = await failedRun();
      let release!: () => void;
      let waiting = false;
      const open = new Promise<void>((resolve) => (release = resolve));
      const addRead = b.evidence.addRead.bind(b.evidence);
      const spy = jest.spyOn(b.evidence, 'addRead').mockImplementationOnce(async (...args: unknown[]) => {
        waiting = true;
        await open;
        return addRead(...args);
      });

      const stored = b.evidence.replaceClaims({ runId }, scope, found(), readRecord);
      await until(async () => waiting, Boolean);
      const deleted = deleteRun(runId);
      expect(await settled(deleted)).toBe(false);
      release();
      await stored;

      expect(await deleted).toBeLessThan(300);
      expect(await rowsOf({ runId })).toBe(0);
      expect(await ownerless()).toBe(0);
      spy.mockRestore();
    });

    it('B stores while A is deleting: it waits, finds no run and leaves no row without an owner', async () => {
      const runId = await failedRun();
      await b.evidence.recordRead({ runId }, readRecord);
      const holder = await openClient(database!);
      try {
        // Holds the deletion on A in its middle, under the lock of the run
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM semantic_model_evidence_reads WHERE run_id = $1 FOR UPDATE', [runId]);
        const deleted = deleteRun(runId);
        expect(await settled(deleted)).toBe(false);
        const stored: Promise<string> = b.evidence.replaceClaims({ runId }, scope, found(), readRecord).then(
          () => 'stored',
          () => 'refused',
        );
        const stoodStill = !(await settled(stored));
        await holder.query('COMMIT');

        expect(await deleted).toBeLessThan(300);
        expect([stoodStill, await stored, await ownerless()]).toEqual([true, 'refused', 0]);
      } finally {
        await holder.end();
      }
    });

    it('the hourly clean-up on both at once deletes what has no owner and the files nobody saved, without an error', async () => {
      const runId = await failedRun();
      await a.evidence.replaceClaims({ runId }, scope, found(), readRecord);
      // As the version before this one deletes a run: its evidence loses its owner
      await sql.query('DELETE FROM semantic_model_runs WHERE id = $1', [runId]);
      expect(await ownerless()).toBeGreaterThan(1);
      const id = await makeModel();
      const { fileId } = await added(a, ana, files(id), 'olvidado.md', undefined, '?staged=true');
      await db.semanticModelContextPart.update({ where: { id: fileId }, data: { stagedAt: new Date(Date.now() - 25 * 3_600_000) } });

      await Promise.all([a.task.handleCron(), b.task.handleCron()]);

      expect(await ownerless()).toBe(0);
      expect(await db.semanticModelContextPart.count({ where: { id: fileId } })).toBe(0);
      expect(errors).toEqual([]);
    });
  });

  describe('the version before this one, beside this one', () => {
    /** `contextParts` as its Prisma client selects them, on every read of a model, element edits included. */
    const oldParts = async (modelId: string) =>
      (
        await sql.query(
          `SELECT id, kind::text AS kind, title, text, added_by_id, added_at FROM semantic_model_context_parts
           WHERE semantic_model_id = $1 ORDER BY position`,
          [modelId],
        )
      ).rows;

    /** Its `PUT` of the context: every part of the model deleted, the list inserted again with the columns it knows. */
    async function oldReplace(modelId: string, parts: Awaited<ReturnType<typeof oldParts>>) {
      await sql.query('BEGIN');
      await sql.query('UPDATE semantic_models SET model_version = model_version + 1 WHERE id = $1', [modelId]);
      await sql.query('DELETE FROM semantic_model_context_parts WHERE semantic_model_id = $1', [modelId]);
      for (const [position, p] of parts.entries()) {
        await sql.query(
          `INSERT INTO semantic_model_context_parts (id, semantic_model_id, position, kind, title, text, added_by_id, added_at)
           VALUES ($1, $2, $3, $4::"SemanticContextPartKind", $5, $6, $7, $8)`,
          [p.id, modelId, position, p.kind, p.title, p.text, p.added_by_id, p.added_at],
        );
      }
      await sql.query('COMMIT');
    }

    it('knows every kind a row can hold, does not see a waiting upload and leaves it alone when it replaces the context', async () => {
      // Its client fails on a value of the enum it does not know
      const { rows } = await sql.query(`SELECT unnest(enum_range(NULL::"SemanticContextPartKind"))::text AS kind`);
      expect(rows.map((r) => r.kind)).toEqual(['text', 'file']);

      const id = await makeModel();
      expect((await put(a, ana, id, [{ kind: 'text', title: '', text: 'nota' }])).status).toBe(200);
      const view = await added(a, ana, files(id), 'vistas.sql', 'select 1');
      expect(view.kind).toBe('sql');
      const waiting = await added(a, ana, files(id), 'espera.sql', 'select 2', '?staged=true');

      const seen = await oldParts(id);

      expect(seen.map((p) => [p.kind, p.text])).toEqual([['text', 'nota'], ['file', 'select 1']]);
      await oldReplace(id, seen);
      expect((await context(b, id)).parts.map((p: any) => p.text)).toEqual(['nota', 'select 1']);
      expect(await fileOf(b, ana, files(id), waiting.fileId)).toMatchObject({ staged: true, kind: 'sql', readStatus: 'read' });
      // Also when it clears the context
      await oldReplace(id, []);
      expect(await fileOf(b, ana, files(id), waiting.fileId)).toMatchObject({ staged: true, readStatus: 'read' });
      expect((await put(b, ana, id, [{ id: waiting.fileId }])).status).toBe(200);
      expect((await context(a, id)).parts.map((p: any) => [p.kind, p.text])).toEqual([['sql', 'select 2']]);
    });
  });
});
