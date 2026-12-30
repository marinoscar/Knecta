/**
 * SCE.6 (#1340): the drafts of the wizard for a new semantic model through the
 * real API and a real PostgreSQL: the routes, who sees a draft, the context and
 * files of one, a run started from it (parts moving from the draft to the run
 * and to the model), the races between them, data imports, the cleanup, and
 * that no log or audit row holds a name, a description or a text.
 *
 * Opt-in with the context file specs (same variables as
 * semantic-model-context-files.pg): it drops, creates and drops
 * `<CONTEXT_FILES_IT_DATABASE>_drafts`.
 *   CONTEXT_FILES_IT_DATABASE=context_files npx jest --config ./test/jest.config.js 'semantic-model-context-files\.pg'
 */
import { PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';
import { pdfOf } from './helpers/pdf.fixture';

const database = process.env.CONTEXT_FILES_IT_DATABASE && `${process.env.CONTEXT_FILES_IT_DATABASE}_drafts`;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(180_000);

/** Planted in every name, description, file name and text, and looked for in logs and audit rows. */
const MARK = 'zzBorradorSecreto';

describeIfDb('Drafts of the wizard (PostgreSQL, #1340)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let ana: { id: string; token: string };
  let luis: { id: string; token: string };
  let viewer: { id: string; token: string };
  let connectionId: string;
  let folder: string;
  let workerFile: string;
  let documents: any;
  let service: any;
  let drafts: any;
  let graph: jest.SpyInstance;
  const logged: unknown[] = [];

  const server = () => real.app.getHttpServer();
  const api = (who: { token: string } | null, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string) => {
    const req = request(server())[method](`/api${path}`);
    return who ? req.set('Authorization', `Bearer ${who.token}`) : req;
  };
  const DRAFTS = '/semantic-models/drafts';
  const ref = (connection = connectionId, table = 'pedidos') => ({ connectionId: connection, database: 'ventas', schema: 'public', table });
  const name = () => `${MARK} ${randomUUID().slice(0, 8)}`;

  const create = async (who: { token: string }, body: object = {}) => (await api(who, 'post', DRAFTS).send(body).expect(201)).body.data;
  /** A draft a run can start from. */
  const ready = (who: { token: string } = ana, extra: object = {}, connection = connectionId) =>
    create(who, { name: name(), description: `${MARK} desc`, connectionIds: [connection], selection: [ref(connection)], ...extra });
  const start = (who: { token: string }, draftId: string) => api(who, 'post', '/semantic-models/runs').send({ draftId });
  const contextOf = async (who: { token: string }, id: string) => (await api(who, 'get', `${DRAFTS}/${id}/context`).expect(200)).body.data;
  const putContext = (who: { token: string }, id: string, parts: object[]) => api(who, 'put', `${DRAFTS}/${id}/context`).send({ parts });
  const upload = (who: { token: string }, id: string, fileName: string, bytes: Buffer | string, query = '') =>
    api(who, 'post', `${DRAFTS}/${id}/context/files${query}`).attach('file', Buffer.from(bytes as any), fileName);
  async function read(who: { token: string }, id: string, fileId: string) {
    let file: any;
    for (let i = 0; i < 600; i++) {
      file = (await api(who, 'get', `${DRAFTS}/${id}/context/files/${fileId}`).expect(200)).body.data;
      if (file.progress?.status !== 'running') return file;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return file;
  }
  const added = async (who: { token: string }, id: string, fileName: string, bytes: Buffer | string) =>
    read(who, id, (await upload(who, id, fileName, bytes).expect(202)).body.data.fileId);
  /** Every read from now on waits until it is stopped. */
  const hold = () => (documents.workerFile = join(folder, 'held.js'));
  const orphans = async () =>
    (await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM semantic_model_context_parts WHERE num_nonnulls(semantic_model_id, draft_id, run_id) <> 1`)[0].n;
  /** The sections of the parts of an owner, as rows: the same ids mean that they were not made again. */
  const sectionsOf = async (part: object) =>
    (await db.semanticModelContextSection.findMany({ where: { part }, orderBy: [{ partId: 'asc' }, { position: 'asc' }] })).map((s) => [s.id, s.partId, s.text]);
  const auditOf = async (runId: string) =>
    (await db.auditEvent.findFirstOrThrow({ where: { targetId: runId, action: 'semantic_models:run:create' } })).meta as Record<string, unknown>;
  const partsOf = (where: object) => db.semanticModelContextPart.findMany({ where, orderBy: { position: 'asc' } });

  async function userWith(role: string, email: string) {
    const { id: roleId } = await db.role.findUniqueOrThrow({ where: { name: role } });
    const { id } = await db.user.create({ data: { email, displayName: email.split('@')[0], userRoles: { create: { roleId } } } });
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    return { id, token: real.module.get(JwtService, { strict: false }).sign({ sub: id, email, roles: [role] }) };
  }

  async function makeConnection(lastTestResult: boolean | null = true): Promise<string> {
    const id = randomUUID();
    await db.dataConnection.create({ data: { id, name: `c-${id}`, dbType: 'postgresql', host: 'localhost', port: 5432, lastTestResult } });
    return id;
  }

  beforeAll(async () => {
    // A run starts only with a provider (#1370); no model is called
    useEnvironment(database!, { OPENAI_API_KEY: randomBytes(32).toString('base64') });
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp({ multipart: true });
    // Listening once: supertest would otherwise start and stop the server around requests made at the same time
    await real.app.listen(0, '127.0.0.1');
    db = prismaFor(database!);
    ana = await userWith('contributor', 'ana.morales@example.com');
    luis = await userWith('contributor', 'luis.herrera@example.com');
    viewer = await userWith('viewer', 'eva.rojas@example.com');
    connectionId = await makeConnection();
    folder = mkdtempSync(join(tmpdir(), 'drafts-it-'));
    writeFileSync(join(folder, 'held.js'), `process.on('message', () => setInterval(() => {}, 1000));`);
    documents = real.module.get(require('../src/common/documents/document-process').DocumentProcess, { strict: false });
    service = real.module.get(require('../src/semantic-models/context/context-files.service').ContextFilesService, { strict: false });
    drafts = real.module.get(require('../src/semantic-models/model-drafts/model-drafts.service').ModelDraftsService, { strict: false });
    workerFile = documents.workerFile;
    const { Logger } = require('@nestjs/common') as typeof import('@nestjs/common');
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args));
    }
  });

  beforeEach(async () => {
    const { InMemoryRateLimiter } = require('../src/oauth/rate-limiter');
    service.uploads = new InMemoryRateLimiter(60, 60_000);
    documents.workerFile = workerFile;
    // A run that started stays at its first step: no model and no warehouse here
    const { AgentService } = require('../src/semantic-models/agent/agent.service');
    graph = jest.spyOn(real.module.get(AgentService, { strict: false }) as any, 'createAgentGraph').mockReturnValue(new Promise(() => undefined));
    await db.semanticModelDraft.deleteMany();
  });

  afterEach(() => graph.mockRestore());

  afterAll(async () => {
    jest.restoreAllMocks();
    await real?.close();
    await db?.$disconnect();
    if (folder) rmSync(folder, { recursive: true, force: true });
    if (database) await dropDatabase(database);
  });

  describe('the routes of a draft', () => {
    it('create, read, change, list and delete; each change moves the time of expiry', async () => {
      const empty = await create(ana);
      expect(empty).toMatchObject({ name: '', description: '', step: 'name', connectionIds: [], selection: [] });
      expect(Date.parse(empty.expiresAt) - Date.parse(empty.updatedAt)).toBe(7 * 24 * 3_600_000);

      const changed = (
        await api(ana, 'patch', `${DRAFTS}/${empty.id}`)
          .send({ name: 'Ventas', step: 'tables', connectionIds: [connectionId.toUpperCase()], selection: [ref(), ref()] })
          .expect(200)
      ).body.data;
      expect(changed).toMatchObject({ name: 'Ventas', step: 'tables', connectionIds: [connectionId], selection: [ref()] });
      expect(Date.parse(changed.updatedAt)).toBeGreaterThan(Date.parse(empty.updatedAt));
      expect((await api(ana, 'get', `${DRAFTS}/${empty.id}`).expect(200)).body.data).toEqual(changed);

      await putContext(ana, empty.id, [{ kind: 'text', title: '', text: 'nota' }]).expect(200);
      const second = await create(ana, { name: 'Compras' });
      const list = (await api(ana, 'get', DRAFTS).expect(200)).body.data;
      expect(list.max).toBe(10);
      expect(list.items.map((d: any) => d.id)).toEqual([second.id, empty.id]);
      expect(list.items[1]).toMatchObject({ tables: 1, contextParts: 1, files: 0 });
      expect(list.items[1]).not.toHaveProperty('selection');

      await api(ana, 'delete', `${DRAFTS}/${empty.id}`).expect(204);
      await api(ana, 'get', `${DRAFTS}/${empty.id}`).expect(404);
      expect(await db.semanticModelContextPart.count({ where: { draftId: empty.id } })).toBe(0);
    });

    const routes = (id: string): [('get' | 'post' | 'patch' | 'put' | 'delete'), string][] => [
      ['get', `${DRAFTS}/${id}`],
      ['patch', `${DRAFTS}/${id}`],
      ['delete', `${DRAFTS}/${id}`],
      ['get', `${DRAFTS}/${id}/context`],
      ['put', `${DRAFTS}/${id}/context`],
      ['post', `${DRAFTS}/${id}/context/files`],
      ['get', `${DRAFTS}/${id}/context/files/${randomUUID()}`],
      ['delete', `${DRAFTS}/${id}/context/files/${randomUUID()}`],
    ];
    const bodyOf = (method: string) => (method === 'put' ? { parts: [] } : {});

    it('404 DRAFT_NOT_FOUND for the draft of another person on every route, and for a run from it', async () => {
      const draft = await ready();

      for (const [method, path] of routes(draft.id)) {
        const response = await api(luis, method, path).send(bodyOf(method));
        expect([method, path, response.status, response.body.code]).toEqual([method, path, 404, 'DRAFT_NOT_FOUND']);
      }
      const run = await start(luis, draft.id).expect(404);
      expect(run.body.code).toBe('DRAFT_NOT_FOUND');
      expect((await api(luis, 'get', DRAFTS).expect(200)).body.data.items).toEqual([]);
      expect((await api(ana, 'get', `${DRAFTS}/${draft.id}`).expect(200)).body.data).toMatchObject({ name: draft.name });
    });

    it('401 without a token, 403 without semantic_models:generate, on every route', async () => {
      const draft = await ready();
      const all: [('get' | 'post' | 'patch' | 'put' | 'delete'), string][] = [['get', DRAFTS], ['post', DRAFTS], ...routes(draft.id)];

      for (const [method, path] of all) {
        expect([path, (await api(null, method, path).send(bodyOf(method))).status]).toEqual([path, 401]);
        expect([method, path, (await api(viewer, method, path).send(bodyOf(method))).status]).toEqual([method, path, 403]);
      }
    });

    it('takes a personal access token of the person, as the other routes of the web API', async () => {
      const made = await api(ana, 'post', '/pat').send({ name: 'drafts', durationValue: 1, durationUnit: 'days' }).expect(201);
      const pat = { token: made.body.data.token as string };

      const draft = await create(pat, { name: 'Con token' });
      await api(pat, 'get', `${DRAFTS}/${draft.id}`).expect(200);
      await putContext(pat, draft.id, [{ kind: 'text', title: '', text: 'x' }]).expect(200);
      await api(pat, 'delete', `${DRAFTS}/${draft.id}`).expect(204);
    });

    it('400 CONNECTION_NOT_CHOSEN, 422 SELECTION_TOO_LARGE, 400 for unknown fields; nothing changes', async () => {
      const draft = await ready();
      const other = randomUUID();

      const refused = await api(ana, 'patch', `${DRAFTS}/${draft.id}`).send({ selection: [ref(other)] }).expect(400);
      expect(refused.body).toMatchObject({ code: 'CONNECTION_NOT_CHOSEN', details: { connectionIds: [other] } });
      // Removing a connection without its tables
      expect((await api(ana, 'patch', `${DRAFTS}/${draft.id}`).send({ connectionIds: [] }).expect(400)).body.code).toBe('CONNECTION_NOT_CHOSEN');
      const tables = Array.from({ length: 2001 }, (_, i) => ref(connectionId, `t${i}`));
      const large = await api(ana, 'patch', `${DRAFTS}/${draft.id}`).send({ selection: tables }).expect(422);
      expect(large.body).toMatchObject({ code: 'SELECTION_TOO_LARGE', details: { limit: 'tables', max: 2000 } });
      const many = await api(ana, 'post', DRAFTS).send({ connectionIds: Array.from({ length: 21 }, () => randomUUID()) }).expect(422);
      expect(many.body.details).toEqual({ limit: 'connections', max: 20 });
      await api(ana, 'patch', `${DRAFTS}/${draft.id}`).send({ ownerId: luis.id }).expect(400);
      await api(ana, 'patch', `${DRAFTS}/${draft.id}`).send({ step: 'done' }).expect(400);
      expect((await api(ana, 'get', `${DRAFTS}/${draft.id}`).expect(200)).body.data).toEqual(draft);
    });

    it('gives a person 10 drafts, also to 14 requests at the same time: 409 DRAFT_LIMIT names the oldest', async () => {
      const answers = await Promise.all(Array.from({ length: 14 }, () => api(ana, 'post', DRAFTS).send({})));

      expect(answers.map((a) => a.status).sort()).toEqual([...Array(10).fill(201), ...Array(4).fill(409)]);
      expect(await db.semanticModelDraft.count({ where: { ownerId: ana.id } })).toBe(10);
      const oldest = (await db.semanticModelDraft.findFirstOrThrow({ where: { ownerId: ana.id }, orderBy: { updatedAt: 'asc' } })).id;
      const refused = await api(ana, 'post', DRAFTS).send({}).expect(409);
      expect(refused.body).toMatchObject({ code: 'DRAFT_LIMIT', details: { maxDrafts: 10, oldest: { id: oldest, name: '' } } });
      // Another person has their own 10
      await create(luis);
    });
  });

  describe('the context and files of a draft', () => {
    it('reads the files at once into the draft, with limits, and lists what is read', async () => {
      const draft = await ready();
      await putContext(ana, draft.id, [{ kind: 'text', title: '', text: `${MARK} nota` }]).expect(200);

      const file = await added(ana, draft.id, `${MARK}.md`, `${MARK} texto`);

      expect(file).toMatchObject({ staged: false, readStatus: 'read', kind: 'file' });
      const context = await contextOf(ana, draft.id);
      expect(context).toMatchObject({ draftId: draft.id, semanticModelId: null, limits: { maxPdfMb: 50, maxPages: 1000, maxFiles: 50 } });
      expect(context).not.toHaveProperty('modelVersion');
      expect(context.parts.map((p: any) => [p.kind, p.readStatus, p.progress?.status ?? null])).toEqual([['text', null, null], ['file', 'read', 'completed']]);
      expect((await upload(ana, draft.id, 'a.md', 'x', '?staged=true').expect(400)).body.message).toContain('staged');
      await api(ana, 'delete', `${DRAFTS}/${draft.id}/context/files/${file.fileId}`).expect(204);
      expect((await contextOf(ana, draft.id)).parts).toHaveLength(1);
      await api(ana, 'delete', `${DRAFTS}/${draft.id}/context/files/${file.fileId}`).expect(404);
    });

    it('splits a file whose draft was saved while it was read', async () => {
      const draft = await ready();
      let release = () => undefined as void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const reading = jest.spyOn(documents, 'read').mockImplementationOnce(async () => {
        await gate;
        return { text: 'Un pedido anulado no cuenta.', pages: null, pageStarts: null, pagesWithoutText: null };
      });
      const { fileId } = (await upload(ana, draft.id, 'reglas.md', 'x').expect(202)).body.data;
      await putContext(ana, draft.id, [{ kind: 'text', title: '', text: 'nota' }, { id: fileId }]).expect(200);

      release();
      await read(ana, draft.id, fileId);

      expect((await sectionsOf({ id: fileId })).map(([, , text]) => text)).toEqual(['Un pedido anulado no cuenta.']);
      reading.mockRestore();
    });

    it('lists a file of a draft among the work in progress, without a model id', async () => {
      const draft = await ready();
      hold();
      const { fileId, jobId } = (await upload(ana, draft.id, 'lento.md', 'x').expect(202)).body.data;

      const jobs = (await api(ana, 'get', '/jobs/mine').expect(200)).body.data.items;

      expect(jobs.filter((job: any) => job.id === jobId)).toEqual([
        expect.objectContaining({
          type: 'context_file',
          subject: { kind: 'semantic_model', id: null, name: draft.name },
          href: `/semantic-models/new?draft=${draft.id}`,
        }),
      ]);
      expect((await api(luis, 'get', '/jobs/mine').expect(200)).body.data.items.map((j: any) => j.id)).not.toContain(jobId);
      await api(ana, 'delete', `${DRAFTS}/${draft.id}/context/files/${fileId}`).expect(204);
    });

    it('holds 50 files under parallel uploads: 409 CONTEXT_FILE_LIMIT, also by the list', async () => {
      const draft = await ready();
      await db.semanticModelContextPart.createMany({
        data: Array.from({ length: 48 }, (_, position) => ({ draftId: draft.id, position, kind: 'file' as const, title: `f${position}`, text: 'x', addedById: ana.id })),
      });
      hold();

      const answers = await Promise.all(Array.from({ length: 5 }, (_, i) => upload(ana, draft.id, `p${i}.md`, 'x')));

      expect(answers.map((a) => a.status).sort()).toEqual([202, 202, 409, 409, 409]);
      expect(answers.find((a) => a.status === 409)!.body).toMatchObject({ code: 'CONTEXT_FILE_LIMIT', details: { maxFiles: 50 } });
      const stored = (await contextOf(ana, draft.id)).parts.map((p: any) => ({ id: p.id }));
      expect(stored).toHaveLength(50);
      const over = await putContext(ana, draft.id, [...stored, { kind: 'file', title: 'uno-mas', text: 'x' }]).expect(409);
      expect(over.body.code).toBe('CONTEXT_FILE_LIMIT');
      for (const answer of answers.filter((a) => a.status === 202)) {
        await api(ana, 'delete', `${DRAFTS}/${draft.id}/context/files/${answer.body.data.fileId}`).expect(204);
      }
    });

    it('409 CONTEXT_FILE_READING for a run while a file is read, and the draft stays whole', async () => {
      const draft = await ready();
      await putContext(ana, draft.id, [{ kind: 'text', title: '', text: 'nota' }]).expect(200);
      hold();
      const { fileId } = (await upload(ana, draft.id, 'lento.md', 'x').expect(202)).body.data;
      const runs = await db.semanticModelRun.count();

      const refused = await start(ana, draft.id).expect(409);

      expect(refused.body.code).toBe('CONTEXT_FILE_READING');
      expect(await db.semanticModelRun.count()).toBe(runs);
      expect((await contextOf(ana, draft.id)).parts).toHaveLength(2);
      await api(ana, 'delete', `${DRAFTS}/${draft.id}/context/files/${fileId}`).expect(204);
      await start(ana, draft.id).expect(201);
    });
  });

  describe('a run from a draft', () => {
    it('takes the name, tables and context, keeps the part ids to the model, and the draft is gone', async () => {
      const draft = await ready();
      await putContext(ana, draft.id, [{ kind: 'text', title: '', text: `${MARK} nota` }]).expect(200);
      const pdf = await added(ana, draft.id, `${MARK}.pdf`, pdfOf([['Las devoluciones restan'], null, ['Fin']]));
      const scan = await added(ana, draft.id, 'escaneo.pdf', pdfOf([null]));
      const sql = await added(ana, draft.id, 'ventas.sql', 'select count(*) from pedidos;');
      const before = await partsOf({ draftId: draft.id });
      const sections = await sectionsOf({ draftId: draft.id });
      expect(new Set(sections.map(([, partId]) => partId))).toEqual(new Set([before[0].id, pdf.fileId, sql.fileId]));
      expect((await contextOf(ana, draft.id)).parts.map((p: any) => p.sections)).toEqual([
        { total: 1, general: 1, targeted: 0 }, { total: 1, general: 1, targeted: 0 }, { total: 0, general: 0, targeted: 0 }, { total: 1, general: 1, targeted: 0 },
      ]);

      const run = (await start(ana, draft.id).expect(201)).body.data;

      expect(run).toMatchObject({ name: draft.name, description: `${MARK} desc`, selection: [ref()] });
      expect(run.instructions).toContain('Las devoluciones restan');
      await api(ana, 'get', `${DRAFTS}/${draft.id}`).expect(404);
      expect((await api(ana, 'get', `${DRAFTS}/${draft.id}/context`).expect(404)).body.code).toBe('DRAFT_NOT_FOUND');
      expect((await start(ana, draft.id).expect(404)).body.code).toBe('DRAFT_NOT_FOUND');
      const owned = await partsOf({ runId: run.id });
      expect(owned.map((p) => [p.id, p.draftId, p.pageStarts])).toEqual(before.map((p) => [p.id, null, p.pageStarts]));
      expect(before.map((p) => p.id)).toContain(pdf.fileId);
      const read = (await api(ana, 'get', `/semantic-models/runs/${run.id}`).expect(200)).body.data;
      expect(read.contextParts.map((p: any) => [p.id, p.fileName, p.readStatus, p.readCode])).toEqual([
        [before[0].id, null, null, null],
        [pdf.fileId, `${MARK}.pdf`, 'partial', null],
        [scan.fileId, 'escaneo.pdf', 'unreadable', 'NO_TEXT'],
        [sql.fileId, 'ventas.sql', 'read', null],
      ]);
      expect(read.contextSummary).toMatchObject({ parts: 3, files: 2 });
      expect(await sectionsOf({ runId: run.id })).toEqual(sections);
      // What the evidence of a run reads: the ids of the parts, without the file nobody could read
      const { RunContextService } = require('../src/semantic-models/context/run-context.service');
      const reader = real.module.get(RunContextService, { strict: false });
      const readable = [before[0].id, pdf.fileId, sql.fileId];
      expect((await reader.partsOfRun(run.id)).map((p: any) => p.id)).toEqual(readable);

      const { createPersistNode } = require('../src/semantic-models/agent/nodes/persist-model');
      const { PrismaService } = require('../src/prisma/prisma.service');
      const { EvidenceStore } = require('../src/semantic-models/evidence/evidence-store');
      const claim = await db.semanticModelEvidenceClaim.create({
        data: { runId: run.id, kind: 'table_use', subject: {}, sourceKind: 'sql_file', sourceRef: sql.fileId, subjectHash: 'h', parserVersion: 1 },
      });
      const out = await createPersistNode(real.module.get(PrismaService, { strict: false }), real.module.get(EvidenceStore, { strict: false }))({
        runId: run.id,
        userId: ana.id,
        instructions: run.instructions,
        sources: [{ key: 'ventas', connectionId, databaseName: 'ventas', dbType: 'postgresql' }],
        selectedTables: ['public.pedidos'],
        semanticModel: { semantic_model: [{ name: 'ventas', datasets: [{ name: 'pedidos', source: 'ventas.public.pedidos' }] }] },
        datasets: [],
        failedTables: [],
        failedTableDetails: [],
        phases: [],
      });

      expect(out.semanticModelId).toEqual(expect.any(String));
      const saved = await partsOf({ semanticModelId: out.semanticModelId });
      expect(saved.map((p) => [p.id, p.runId, p.fileName, p.readStatus, p.pageStarts, p.text])).toEqual(
        owned.map((p) => [p.id, null, p.fileName, p.readStatus, p.pageStarts, p.text]),
      );
      const model = (await api(ana, 'get', `/semantic-models/${out.semanticModelId}/context`).expect(200)).body.data;
      expect(model.parts.map((p: any) => p.id)).toEqual(before.map((p) => p.id));
      // Matched with the tables of the model, not made again
      expect(model.parts.at(-1).sections).toEqual({ total: 1, general: 0, targeted: 1 });
      expect(await sectionsOf({ semanticModelId: out.semanticModelId })).toEqual(sections);
      expect(await db.semanticModelEvidenceClaim.findUniqueOrThrow({ where: { id: claim.id } })).toMatchObject({ semanticModelId: out.semanticModelId, sourceRef: sql.fileId });
      expect((await reader.partsOfRun(run.id)).map((p: any) => p.id)).toEqual(readable);
      expect(await orphans()).toBe(0);
      // Read again after the model exists
      expect((await api(ana, 'get', `/semantic-models/runs/${run.id}`).expect(200)).body.data.contextSummary).toMatchObject({ parts: 3, files: 2 });
    });

    it('starts without a context ("Skip for now")', async () => {
      const draft = await ready();

      const run = (await start(ana, draft.id).expect(201)).body.data;

      expect(run.instructions).toBeNull();
      expect((await api(ana, 'get', `/semantic-models/runs/${run.id}`).expect(200)).body.data.contextParts).toBeNull();
    });

    it('400 DRAFT_INCOMPLETE and 400 for another field with draftId; the old bodies still work', async () => {
      const empty = await create(ana);
      const refused = await start(ana, empty.id).expect(400);
      expect(refused.body).toMatchObject({ code: 'DRAFT_INCOMPLETE', details: { missing: ['name', 'selection'] } });
      const draft = await ready();
      await api(ana, 'post', '/semantic-models/runs').send({ draftId: draft.id, name: 'otro' }).expect(400);
      await api(ana, 'post', '/semantic-models/runs').send({ draftId: 'x' }).expect(400);

      const bySelection = await api(ana, 'post', '/semantic-models/runs')
        .send({ name: name(), selection: [ref()], contextParts: [{ kind: 'sql', title: 'vistas.sql', text: 'select 1' }] })
        .expect(201);
      const byLegacy = await api(ana, 'post', '/semantic-models/runs')
        .send({ name: name(), connectionId, databaseName: 'ventas', selectedSchemas: ['public'], selectedTables: ['public.pedidos'], instructions: 'vieja' })
        .expect(201);
      for (const [response, kind] of [[bySelection, 'sql'], [byLegacy, 'text']] as const) {
        const parts = await partsOf({ runId: response.body.data.id });
        expect(parts.map((p) => p.kind)).toEqual([kind]);
        const row = await db.semanticModelRun.findUniqueOrThrow({ where: { id: response.body.data.id } });
        expect(row.contextParts).toBeNull();
      }
    });

    it('reads the context of a run from before the parts were rows from its column', async () => {
      const contextParts = [{ kind: 'text', title: '', text: 'antigua' }];
      const run = await db.semanticModelRun.create({
        data: { connectionId, databaseName: 'ventas', selectedSchemas: ['public'], selectedTables: ['public.pedidos'], name: name(), status: 'failed', contextParts, instructions: 'antigua', createdByUserId: ana.id },
      });

      const read = (await api(ana, 'get', `/semantic-models/runs/${run.id}`).expect(200)).body.data;
      expect(read.contextParts).toEqual([expect.objectContaining({ id: null, kind: 'text', text: 'antigua', fileName: null })]);
      const retried = await create(ana, { fromRunId: run.id });
      expect((await contextOf(ana, retried.id)).parts.map((p: any) => p.text)).toEqual(['antigua']);
      expect(retried).toMatchObject({ name: run.name, selection: [ref()], connectionIds: [connectionId], step: 'generate' });
    });

    it('a refused run leaves the draft whole: a taken name, an untested connection, an unknown one', async () => {
      const taken = name();
      await db.semanticModel.create({ data: { name: taken, status: 'ready', connectionId, databaseName: 'ventas' } });
      const untested = await makeConnection(null);
      const unknown = randomUUID();
      const cases: [object, number, string | undefined][] = [
        [{ name: `  ${taken.toUpperCase()} ` }, 409, 'SEMANTIC_MODEL_NAME_TAKEN'],
        [{ connectionIds: [untested], selection: [ref(untested)] }, 422, 'SOURCE_NOT_DISCOVERABLE'],
        [{ connectionIds: [unknown], selection: [ref(unknown)] }, 404, undefined],
      ];

      for (const [extra, status, code] of cases) {
        const draft = await ready(ana, extra);
        await putContext(ana, draft.id, [{ kind: 'text', title: '', text: 'nota' }]).expect(200);
        const runs = await db.semanticModelRun.count();
        const refused = await start(ana, draft.id);
        expect([refused.status, code && refused.body.code]).toEqual([status, code]);
        expect(await db.semanticModelRun.count()).toBe(runs);
        expect((await contextOf(ana, draft.id)).parts).toHaveLength(1);
      }
      expect(await orphans()).toBe(0);
    });

    it('409 LLM_NOT_CONFIGURED without an AI provider: no run and no audit row, and the draft stays whole (#1370)', async () => {
      const { LlmService } = require('../src/llm/llm.service');
      const { BadRequestException } = require('@nestjs/common') as typeof import('@nestjs/common');
      const draft = await ready(ana);
      await putContext(ana, draft.id, [{ kind: 'text', title: '', text: 'nota' }]).expect(200);
      const [runs, audits] = [await db.semanticModelRun.count(), await db.auditEvent.count()];
      // What LlmService throws for a provider that is missing
      const none = jest
        .spyOn(real.module.get(LlmService, { strict: false }) as any, 'getSemanticModelPhaseModels')
        .mockRejectedValue(new BadRequestException('OpenAI API key not configured'));
      try {
        const refused = await start(ana, draft.id);
        expect([refused.status, refused.body.code]).toEqual([409, 'LLM_NOT_CONFIGURED']);
      } finally {
        none.mockRestore();
      }
      expect([await db.semanticModelRun.count(), await db.auditEvent.count()]).toEqual([runs, audits]);
      expect((await contextOf(ana, draft.id)).parts).toHaveLength(1);
      expect(await orphans()).toBe(0);
      // Once there is a provider, the same draft starts
      await start(ana, draft.id).expect(201);
    });

    it('makes one run of two requests for one draft at the same time', async () => {
      const draft = await ready();
      await putContext(ana, draft.id, [{ kind: 'text', title: '', text: 'nota' }]).expect(200);
      const runs = await db.semanticModelRun.count();

      const answers = await Promise.all([start(ana, draft.id), start(ana, draft.id)]);

      const statuses = answers.map((a) => a.status).sort();
      expect(statuses[0]).toBe(201);
      expect([404, 409]).toContain(statuses[1]);
      expect(await db.semanticModelRun.count()).toBe(runs + 1);
      const run = answers.find((a) => a.status === 201)!.body.data;
      expect(await partsOf({ runId: run.id })).toHaveLength(1);
      expect(await db.semanticModelDraft.count({ where: { id: draft.id } })).toBe(0);
      expect(await orphans()).toBe(0);
    });

    it('takes a file that finishes while the run is being checked, by checking again', async () => {
      const draft = await ready();
      const original = drafts.forRun.bind(drafts);
      const forRun = jest.spyOn(drafts, 'forRun').mockImplementationOnce(async (...args: unknown[]) => {
        const result = await original(...args);
        await added(ana, draft.id, 'tarde.md', 'llego tarde');
        return result;
      });

      const run = (await start(ana, draft.id).expect(201)).body.data;

      expect(forRun).toHaveBeenCalledTimes(2);
      expect(run.instructions).toContain('llego tarde');
      expect((await partsOf({ runId: run.id })).map((p) => p.fileName)).toEqual(['tarde.md']);
      forRun.mockRestore();
    });

    it('409 DRAFT_CHANGED when the draft changes under every check', async () => {
      const draft = await ready();
      const original = drafts.forRun.bind(drafts);
      const forRun = jest.spyOn(drafts, 'forRun').mockImplementation(async (...args: unknown[]) => {
        const result = await original(...args);
        await api(ana, 'patch', `${DRAFTS}/${draft.id}`).send({ description: 'otra' }).expect(200);
        return result;
      });
      const runs = await db.semanticModelRun.count();

      const refused = await start(ana, draft.id).expect(409);

      expect(refused.body.code).toBe('DRAFT_CHANGED');
      expect(forRun).toHaveBeenCalledTimes(3);
      expect(await db.semanticModelRun.count()).toBe(runs);
      forRun.mockRestore();
    });

    it('a file whose reading was lost goes to the run as unreadable', async () => {
      const draft = await ready();
      const part = await db.semanticModelContextPart.create({
        data: { draftId: draft.id, position: 0, kind: 'file', title: 'x.md', fileName: 'x.md', text: '', addedById: ana.id },
      });

      const run = (await start(ana, draft.id).expect(201)).body.data;

      expect(await db.semanticModelContextPart.findUniqueOrThrow({ where: { id: part.id } })).toMatchObject({ runId: run.id, readStatus: 'unreadable', readCode: 'READER_STOPPED' });
    });

    it('copies a failed run into a new draft, with its files; a run that is live or made a model is not retried', async () => {
      const draft = await ready();
      await putContext(ana, draft.id, [{ kind: 'text', title: '', text: 'nota' }]).expect(200);
      const pdf = await added(ana, draft.id, 'manual.pdf', pdfOf([['Uno'], ['Dos']]));
      const run = (await start(ana, draft.id).expect(201)).body.data;

      expect((await api(ana, 'post', DRAFTS).send({ fromRunId: run.id }).expect(409)).body.code).toBe('RUN_NOT_RETRYABLE');
      await api(ana, 'post', DRAFTS).send({ fromRunId: randomUUID() }).expect(404);
      await db.semanticModelRun.update({ where: { id: run.id }, data: { status: 'failed' } });

      const copy = await create(ana, { fromRunId: run.id, name: 'Otro nombre' });

      expect(copy).toMatchObject({ name: 'Otro nombre', description: `${MARK} desc`, selection: [ref()], step: 'generate' });
      const parts = await partsOf({ draftId: copy.id });
      const source = await partsOf({ runId: run.id });
      expect(parts.map((p) => [p.kind, p.fileName, p.text, p.pageStarts])).toEqual(source.map((p) => [p.kind, p.fileName, p.text, p.pageStarts]));
      expect(parts.map((p) => p.id)).not.toContain(pdf.fileId);
    });
  });

  describe('data imports (the connection of an import is never tested)', () => {
    const imports = new Map<string, string>();
    async function importConnection(status: 'ready' | 'partial' | 'importing' | 'failed' | 'pending', connected = true) {
      const id = await makeConnection(null);
      const made = await db.dataImport.create({
        data: { name: 'ventas csv', sourceFileName: 'v.csv', sourceFileType: 'csv', sourceFileSizeBytes: 1, sourceStoragePath: 'x/v.csv', status, connectionId: connected ? id : null },
      });
      imports.set(id, made.id);
      return id;
    }
    const over = (ids: string[]) => ready(ana, { connectionIds: ids, selection: ids.map((id) => ref(id)) });

    it('starts from a draft over one import, over two, and over an import with a tested warehouse', async () => {
      const first = await importConnection('ready');
      const second = await importConnection('ready');

      // The audit row names the import when there is exactly one
      for (const [ids, named] of [[[first], imports.get(first)], [[first, second], undefined], [[second, connectionId], imports.get(second)], [[connectionId], undefined]] as const) {
        const run = (await start(ana, (await over([...ids])).id).expect(201)).body.data;
        expect((await auditOf(run.id)).dataImportId).toBe(named);
      }
    });

    it('trusts the connection an import already has while it imports again', async () => {
      // The files of the last good run stay until a new one ends well
      for (const status of ['importing', 'failed', 'partial'] as const) {
        await start(ana, (await over([await importConnection(status)])).id).expect(201);
      }
    });

    it('422 for an untested connection that no import has, also next to one; an import without a connection trusts nothing', async () => {
      const untested = await makeConnection(null);
      await importConnection('failed', false);
      const mine = await importConnection('ready');

      for (const ids of [[untested], [mine, untested]]) {
        const refused = await start(ana, (await over(ids)).id).expect(422);
        expect(refused.body).toMatchObject({ code: 'SOURCE_NOT_DISCOVERABLE', details: { connectionId: untested, reason: 'not_tested' } });
      }
    });
  });

  describe('cleanup', () => {
    it('deletes drafts nobody changed for 7 days, with their parts, but none with a file that is being read', async () => {
      const old = new Date(Date.now() - 7 * 24 * 3_600_000 - 60_000);
      const stale = await ready();
      await putContext(ana, stale.id, [{ kind: 'text', title: '', text: 'nota' }]).expect(200);
      const fresh = await ready();
      const reading = await ready();
      hold();
      const { fileId } = (await upload(ana, reading.id, 'lento.md', 'x').expect(202)).body.data;
      await db.semanticModelDraft.updateMany({ where: { id: { in: [stale.id, reading.id] } }, data: { updatedAt: old } });
      const { ModelDraftRetentionTask } = require('../src/semantic-models/model-drafts/model-draft-retention.task');

      await real.module.get(ModelDraftRetentionTask, { strict: false }).handleCron();

      expect((await db.semanticModelDraft.findMany({ select: { id: true } })).map((d) => d.id).sort()).toEqual([fresh.id, reading.id].sort());
      expect(await db.semanticModelContextPart.count({ where: { draftId: stale.id } })).toBe(0);
      expect(await orphans()).toBe(0);
      await api(ana, 'delete', `${DRAFTS}/${reading.id}/context/files/${fileId}`).expect(204);
    });

    it('a deleted user, run or draft leaves no part behind', async () => {
      const person = await userWith('contributor', 'rosa.quintana@example.com');
      const draft = await ready(person);
      await added(person, draft.id, 'a.md', 'x');
      const run = (await start(ana, (await ready()).id).expect(201)).body.data;
      await db.semanticModelContextPart.create({ data: { runId: run.id, position: 0, kind: 'text', title: '', text: 'x' } });

      await db.user.delete({ where: { id: person.id } });
      await db.semanticModelRun.delete({ where: { id: run.id } });

      expect(await db.semanticModelDraft.count({ where: { id: draft.id } })).toBe(0);
      expect(await db.semanticModelContextPart.count({ where: { OR: [{ draftId: draft.id }, { runId: run.id }] } })).toBe(0);
      expect(await db.semanticModelContextFileJob.count({ where: { draftId: draft.id } })).toBe(0);
      expect(await orphans()).toBe(0);
    });
  });

  it('no name, description, file name or text is in a log or an audit row', async () => {
    const draft = await ready();
    await putContext(ana, draft.id, [{ kind: 'text', title: MARK, text: MARK }]).expect(200);
    await added(ana, draft.id, `${MARK}.md`, MARK);
    await start(ana, draft.id).expect(201);
    const gone = await ready();
    await api(ana, 'delete', `${DRAFTS}/${gone.id}`).expect(204);

    const audits = await db.auditEvent.findMany();
    const logs = JSON.stringify(logged) + real.output.text;

    expect(logs).toContain(`draft ${gone.id} deleted`);
    expect(audits.map((a) => a.action)).not.toContain('semantic_model.draft_created');
    expect(audits.map((a) => a.action)).not.toContain('semantic_model.draft_deleted');
    expect(JSON.stringify(audits)).not.toContain(MARK);
    expect(logs).not.toContain(MARK);
  });
});
