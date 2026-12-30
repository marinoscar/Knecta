/**
 * SCE.3 (#1337): the context files of a semantic model through the real API
 * and a real PostgreSQL, with the files read in real processes: upload, what
 * is read, who sees a file that is not saved, saving, removal, the limits,
 * jobs that stopped, the hourly purge, history and restore, and that no log,
 * audit row or job row holds a file name or a text.
 *
 * Opt-in: runs only when CONTEXT_FILES_IT_DATABASE names a database this spec
 * may drop, create, migrate and drop again, on the server of the AUTH_E2E_PG_*
 * variables (default postgres/postgres on 127.0.0.1:5432, CREATEDB needed).
 *   CONTEXT_FILES_IT_DATABASE=context_files npx jest --config ./test/jest.config.js 'semantic-model-context-files\.pg'
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { mkdtemp, readdir, rm, utimes } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import { bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { prismaFor } from './helpers/semantic-sources-pg.helper';
import { pdfOf } from './helpers/pdf.fixture';

const database = process.env.CONTEXT_FILES_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(180_000);

/** Planted in every file name and text, and looked for in logs, audit rows and job rows. */
const NAME_MARK = 'zzNombreSecreto';
const TEXT_MARK = 'zzTextoSecreto';

describeIfDb('Context files of a semantic model (PostgreSQL, #1337)', () => {
  let real: RealApp;
  let db: PrismaClient;
  let ana: { id: string; token: string };
  let luis: { id: string; token: string };
  let viewer: { id: string; token: string };
  let admin: { id: string; token: string };
  let connectionId: string;
  let folder: string;
  /** The temporary folder of the API under test: other specs write their uploads to the shared one. */
  let ownTmp: jest.SpyInstance;
  let workerFile: string;
  /** The reader of the API, which a test replaces to hold a file in the reading. */
  let documents: any;
  let service: any;

  const server = () => real.app.getHttpServer();
  const api = (who: { token: string } | null, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string) => {
    const req = request(server())[method](`/api${path}`);
    return who ? req.set('Authorization', `Bearer ${who.token}`) : req;
  };
  const files = (modelId: string) => `/semantic-models/${modelId}/context/files`;
  const upload = (who: { token: string } | null, modelId: string, name: string, bytes: Buffer | string, query = '') =>
    api(who, 'post', `${files(modelId)}${query}`).attach('file', Buffer.from(bytes as any), name);

  async function makeModel(): Promise<string> {
    const id = randomUUID();
    await db.semanticModel.create({
      data: {
        id,
        name: `ctx-${id}`,
        status: 'ready',
        connectionId,
        databaseName: 'ventas',
        ownerUserId: ana.id,
        grants: { create: [{ subject: 'user', userId: luis.id, level: 'edit' }, { subject: 'user', userId: viewer.id, level: 'use' }] },
        sources: { create: [{ connectionId, databaseName: 'ventas', key: 'ventas', position: 0 }] },
        model: { version: '0.1.1', semantic_model: [{ name: 'ventas', datasets: [{ name: 'pedidos', source: 'ventas.public.pedidos' }] }] },
      },
    });
    return id;
  }

  /** The file once its job has ended. */
  async function read(who: { token: string }, modelId: string, fileId: string) {
    let file: any;
    for (let i = 0; i < 600; i++) {
      file = (await api(who, 'get', `${files(modelId)}/${fileId}`).expect(200)).body.data;
      if (file.progress?.status !== 'running') return file;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return file;
  }
  async function added(who: { token: string }, modelId: string, name: string, bytes: Buffer | string, query = '') {
    const started = (await upload(who, modelId, name, bytes, query).expect(202)).body.data;
    return read(who, modelId, started.fileId);
  }
  const context = async (modelId: string) => (await api(ana, 'get', `/semantic-models/${modelId}/context`).expect(200)).body.data;
  const put = async (who: { token: string }, modelId: string, parts: object[]) =>
    api(who, 'put', `/semantic-models/${modelId}/context`)
      .set('If-Match', String((await context(modelId)).modelVersion))
      .send({ parts });
  const versionOf = async (modelId: string) => (await db.semanticModel.findUniqueOrThrow({ where: { id: modelId } })).modelVersion;
  /** The parts of the context and the uploads that wait to be saved. */
  const ofModel = (id: string) => ({ OR: [{ semanticModelId: id }, { stagedModelId: id }] });
  const partsOf = (id: string) => db.semanticModelContextPart.findMany({ where: ofModel(id), orderBy: [{ position: 'asc' }, { addedAt: 'asc' }] });
  const audits = (targetId: string, action: string) =>
    db.auditEvent.findMany({ where: { targetId, action: `semantic_model.${action}` }, orderBy: { createdAt: 'asc' } });
  const jobOf = (id: string) => db.semanticModelContextFileJob.findUniqueOrThrow({ where: { id } });

  /** Every read from now on waits until it is stopped. */
  const hold = () => (documents.workerFile = join(folder, 'held.js'));

  async function userWith(role: string, email: string) {
    const { id: roleId } = await db.role.findUniqueOrThrow({ where: { name: role } });
    const { id } = await db.user.create({ data: { email, displayName: email.split('@')[0], userRoles: { create: { roleId } } } });
    const { JwtService } = require('@nestjs/jwt') as typeof import('@nestjs/jwt');
    return { id, token: real.module.get(JwtService, { strict: false }).sign({ sub: id, email, roles: [role] }) };
  }

  const temporary = async () => (await readdir(tmpdir())).filter((n) => n.startsWith('knecta-document-')).length;

  beforeAll(async () => {
    const os = require('os') as typeof import('os');
    const own = mkdtempSync(join(os.tmpdir(), 'ctx-files-tmp-'));
    ownTmp = jest.spyOn(os, 'tmpdir').mockReturnValue(own);
    useEnvironment(database!, {});
    await createFreshDatabase(database!);
    migrateDatabase(database!);
    seedDatabase(database!);
    real = await bootRealApp({ multipart: true });
    db = prismaFor(database!);
    ana = await userWith('contributor', 'ana.morales@example.com');
    luis = await userWith('contributor', 'luis.herrera@example.com');
    viewer = await userWith('viewer', 'eva.rojas@example.com');
    admin = await userWith('admin', 'jorge.diaz@example.com');
    connectionId = randomUUID();
    await db.dataConnection.create({ data: { id: connectionId, name: 'ctx-files', dbType: 'postgresql', host: 'localhost', port: 5432 } });
    folder = mkdtempSync(join(tmpdir(), 'ctx-files-it-'));
    writeFileSync(join(folder, 'held.js'), `process.on('message', () => setInterval(() => {}, 1000));`);
    const { DocumentProcess } = require('../src/common/documents/document-process');
    const { ContextFilesService } = require('../src/semantic-models/context/context-files.service');
    documents = real.module.get(DocumentProcess, { strict: false });
    service = real.module.get(ContextFilesService, { strict: false });
    workerFile = documents.workerFile;
  });

  // Uploads are limited per person and minute: every test starts anew
  beforeEach(async () => {
    await service.uploadLimiter.reset();
    documents.workerFile = workerFile;
  });

  afterAll(async () => {
    await real?.close();
    await db?.$disconnect();
    if (folder) rmSync(folder, { recursive: true, force: true });
    if (database) await dropDatabase(database);
    const own = tmpdir();
    ownTmp?.mockRestore();
    if (own !== tmpdir()) rmSync(own, { recursive: true, force: true });
  });

  describe('an upload that joins the context', () => {
    it('is read in the background, raises the version and is audited with ids and counts', async () => {
      const id = await makeModel();
      const text = `El año fiscal empieza en julio. ${TEXT_MARK}`;

      const started = (await upload(ana, id, `${NAME_MARK}-notas.md`, text).expect(202)).body.data;
      expect(started).toMatchObject({ fileId: expect.any(String), jobId: expect.any(String), progress: { status: 'running' } });
      const file = await read(ana, id, started.fileId);

      expect(file).toMatchObject({
        fileId: started.fileId,
        jobId: started.jobId,
        staged: false,
        kind: 'file',
        fileName: `${NAME_MARK}-notas.md`,
        mime: 'text/markdown',
        bytes: Buffer.byteLength(text),
        pages: null,
        pagesWithoutText: null,
        chars: text.length,
        words: 7,
        readStatus: 'read',
        readCode: null,
        progress: { status: 'completed' },
      });
      const after = await context(id);
      expect(after.modelVersion).toBe(2);
      expect(after.context).toBe(`### File: ${NAME_MARK}-notas.md\n${text}`);
      expect(after.parts).toEqual([
        expect.objectContaining({ id: started.fileId, kind: 'file', title: `${NAME_MARK}-notas.md`, text, words: 7, readStatus: 'read', addedBy: { id: ana.id, name: 'ana.morales' } }),
      ]);
      const [audit] = await audits(id, 'context_file_added');
      expect(audit.meta).toMatchObject({ fileId: started.fileId, kind: 'file', readStatus: 'read', parts: 1, modelVersion: 2 });
      const listed = (await api(ana, 'get', '/jobs/mine').expect(200)).body.data.items.filter((job: any) => job.id === started.jobId);
      expect(listed).toEqual([expect.objectContaining({ type: 'context_file', subject: expect.objectContaining({ kind: 'semantic_model', id }) })]);
    });

    it('reads a PDF with its pages, and a file of SQL as sql', async () => {
      const id = await makeModel();

      const pdf = await added(ana, id, 'manual.pdf', pdfOf([['Las devoluciones restan'], null, ['Fin del manual']]));
      expect(pdf).toMatchObject({ readStatus: 'partial', pages: 3, pagesRead: 3, pagesWithoutText: 1, words: 6 });
      const sql = await added(ana, id, 'vistas.sql', 'select 1');
      expect(sql).toMatchObject({ kind: 'sql', readStatus: 'read' });

      const rows = await partsOf(id);
      expect(rows.map((r) => [r.kind, r.isSql, r.position, r.stagedAt])).toEqual([['file', false, 0, null], ['file', true, 1, null]]);
      const second = rows[0].text.indexOf('Fin del manual');
      expect(rows[0].pageStarts).toEqual([0, second, second]);
      expect(rows[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it.each([
      ['NO_TEXT', 'escaneo.pdf', 2, () => pdfOf([null, null])],
      ['ENCRYPTED', 'cerrado.pdf', null, () => pdfOf([['x']], { encrypted: true })],
      ['NOT_TEXT', 'binario.txt', null, () => Buffer.from([0xff, 0x00, 0xc3, 0x28])],
      ['READER_STOPPED', 'roto.pdf', null, () => Buffer.from('%PDF-1.7 and nothing else')],
    ])('keeps a file that cannot be read in the list, %s, and out of what the AI reads', async (code, name, pages, bytes) => {
      const id = await makeModel();

      const file = await added(ana, id, name, bytes());

      expect(file).toMatchObject({ readStatus: 'unreadable', readCode: code, pages, chars: 0, words: null, progress: { status: 'failed', errorCode: code.toLowerCase() } });
      const after = await context(id);
      expect([after.context, after.modelVersion, after.parts.length]).toEqual([null, 2, 1]);
      expect(after.parts[0]).toMatchObject({ readStatus: 'unreadable', readCode: code, pages, text: '' });
    });

    it('takes the page limit of the settings (TOO_MANY_PAGES, with the count) and their size limit (413)', async () => {
      const id = await makeModel();
      await api(admin, 'patch', '/system-settings').send({ semanticModel: { context: { files: { maxPages: 10, maxPdfMb: 1 } } } }).expect(200);
      try {
        const many = await added(ana, id, 'largo.pdf', pdfOf(Array.from({ length: 11 }, () => ['x'])));
        expect(many).toMatchObject({ readStatus: 'unreadable', readCode: 'TOO_MANY_PAGES', pages: 11, pagesRead: null });
        expect((await context(id)).parts[0]).toMatchObject({ pages: 11 });

        const large = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1024 * 1024)]);
        const refused = await upload(ana, id, 'grande.pdf', large).expect(413);
        expect(refused.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', details: { maxMb: 1 } });
        expect(await partsOf(id)).toHaveLength(1);
      } finally {
        await api(admin, 'patch', '/system-settings').send({ semanticModel: { context: { files: { maxPages: 1000, maxPdfMb: 50 } } } }).expect(200);
      }
    });

    it('422 for a type that is not read, 400 without a file; nothing is stored or left behind', async () => {
      const id = await makeModel();
      const before = await temporary();

      for (const [name, body] of [['a.docx', 'PK'], ['no-es.pdf', 'plain text']]) {
        expect((await upload(ana, id, name, body).expect(422)).body.code).toBe('UNSUPPORTED_TYPE');
      }
      await api(ana, 'post', files(id)).send({}).expect(400);
      await api(ana, 'post', files(id)).attach('other', Buffer.from('x'), 'a.md').expect(400);
      await upload(ana, id, 'a.md', 'x', '?staged=maybe').expect(400);

      expect(await partsOf(id)).toEqual([]);
      expect(await temporary()).toBe(before);
    });
  });

  describe('a staged upload', () => {
    it('is seen by its uploader alone until the context is saved with its id', async () => {
      const id = await makeModel();
      const file = await added(ana, id, 'borrador.md', 'texto del borrador', '?staged=true');
      expect(file).toMatchObject({ staged: true, readStatus: 'read' });

      expect((await context(id)).parts).toEqual([]);
      expect(await versionOf(id)).toBe(1);
      for (const other of [luis, viewer, admin]) {
        expect((await api(other, 'get', `${files(id)}/${file.fileId}`).expect(404)).body.code).toBe('CONTEXT_FILE_NOT_FOUND');
      }
      await api(luis, 'delete', `${files(id)}/${file.fileId}`).expect(404);
      expect((await put(luis, id, [{ id: file.fileId }])).body.code).toBe('CONTEXT_FILE_NOT_FOUND');
      // Another save of the context leaves it waiting
      expect((await put(luis, id, [{ kind: 'text', text: 'nota' }])).status).toBe(200);
      const typed = (await context(id)).parts[0];

      const saved = await put(ana, id, [{ id: typed.id }, { id: file.fileId }]);

      expect(saved.status).toBe(200);
      expect(saved.body.data.parts.map((p: any) => [p.id, p.text, p.fileName])).toEqual([
        [typed.id, 'nota', null],
        [file.fileId, 'texto del borrador', 'borrador.md'],
      ]);
      expect((await read(viewer, id, file.fileId)).staged).toBe(false);
      const [, save] = await audits(id, 'context_updated');
      expect(save.meta).toMatchObject({ filesAdded: 1, parts: 2 });
    });

    it('409 CONTEXT_FILE_READING while it is read; removing it then stops the reading', async () => {
      const id = await makeModel();
      hold();
      const { fileId, jobId } = (await upload(ana, id, 'lento.md', 'x', '?staged=true').expect(202)).body.data;

      const file = (await api(ana, 'get', `${files(id)}/${fileId}`).expect(200)).body.data;
      expect(file).toMatchObject({ readStatus: null, readCode: null, progress: { status: 'running' } });
      const refused = await put(ana, id, [{ id: fileId }]);
      expect([refused.status, refused.body.code]).toEqual([409, 'CONTEXT_FILE_READING']);

      await api(ana, 'delete', `${files(id)}/${fileId}`).expect(204);

      expect(await partsOf(id)).toEqual([]);
      for (let i = 0; i < 100 && (await jobOf(jobId)).status === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 100));
      expect((await jobOf(jobId)).status).toBe('cancelled');
      expect(await versionOf(id)).toBe(1);
    });

    it('keeps the files of a person waiting while one of theirs is read', async () => {
      const id = await makeModel();
      hold();
      const first = (await upload(ana, id, 'uno.md', 'x').expect(202)).body.data;
      await new Promise((resolve) => setTimeout(resolve, 500));
      const second = (await upload(ana, id, 'dos.md', 'x').expect(202)).body.data;
      await new Promise((resolve) => setTimeout(resolve, 500));
      const waiting = (await api(ana, 'get', `${files(id)}/${second.fileId}`).expect(200)).body.data;
      // Taken back first: a held read of one test must not hold the next
      for (const { fileId } of [second, first]) await api(ana, 'delete', `${files(id)}/${fileId}`).expect(204);
      expect(waiting.progress.steps.map((s: any) => s.state)).toEqual(['waiting', 'waiting', 'waiting']);
    });
  });

  describe('removal', () => {
    it('takes a file out of the context: version + 1, audited with ids', async () => {
      const id = await makeModel();
      await put(ana, id, [{ kind: 'text', text: 'nota' }]);
      const file = await added(ana, id, 'fuera.md', 'sobra');

      await api(ana, 'delete', `${files(id)}/${file.fileId}`).expect(204);

      const after = await context(id);
      expect([after.context, after.modelVersion]).toEqual(['nota', 4]);
      const [audit] = await audits(id, 'context_file_removed');
      expect(audit.meta).toMatchObject({ fileId: file.fileId, parts: 1, modelVersion: 4 });
      await api(ana, 'delete', `${files(id)}/${file.fileId}`).expect(404);
      // A typed part is no file
      await api(ana, 'delete', `${files(id)}/${after.parts[0].id}`).expect(404);
      await api(ana, 'get', `${files(id)}/${after.parts[0].id}`).expect(404);
    });
  });

  describe('limits and permissions', () => {
    const fill = (semanticModelId: string, count: number) =>
      db.semanticModelContextPart.createMany({
        data: Array.from({ length: count }, (_, position) => ({ semanticModelId, position, kind: 'file' as const, title: `f${position}`, text: 'x', addedById: ana.id })),
      });

    it('holds 50 files under parallel uploads: 409 CONTEXT_FILE_LIMIT', async () => {
      const id = await makeModel();
      await fill(id, 48);
      hold();

      const answers = await Promise.all(Array.from({ length: 5 }, (_, i) => upload(ana, id, `p${i}.md`, 'x', '?staged=true')));

      expect(answers.map((a) => a.status).sort()).toEqual([202, 202, 409, 409, 409]);
      expect(answers.find((a) => a.status === 409)!.body).toMatchObject({ code: 'CONTEXT_FILE_LIMIT', details: { maxFiles: 50 } });
      expect(await db.semanticModelContextPart.count({ where: ofModel(id) })).toBe(50);
      for (const answer of answers.filter((a) => a.status === 202)) await api(ana, 'delete', `${files(id)}/${answer.body.data.fileId}`).expect(204);
    });

    it('counts a file of another person that is on its way into the context, not their staged one', async () => {
      const id = await makeModel();
      await fill(id, 49);
      hold();
      const staged = (await upload(luis, id, 'de-luis.md', 'x', '?staged=true').expect(202)).body.data;
      const mine = (await upload(ana, id, 'de-ana.md', 'x', '?staged=true').expect(202)).body.data;
      await api(ana, 'delete', `${files(id)}/${mine.fileId}`).expect(204);
      await api(luis, 'delete', `${files(id)}/${staged.fileId}`).expect(204);

      const joining = (await upload(luis, id, 'de-luis.md', 'x').expect(202)).body.data;
      await upload(ana, id, 'de-ana.md', 'x').expect(409);
      await api(luis, 'delete', `${files(id)}/${joining.fileId}`).expect(204);
    });

    it('saves uploaded files into a list that stays within the limit, also when it leaves others out', async () => {
      const id = await makeModel();
      await fill(id, 49);
      const file = await added(ana, id, 'ultimo.md', 'x', '?staged=true');
      // Another person fills the last place meanwhile
      await db.semanticModelContextPart.create({ data: { semanticModelId: id, position: 49, kind: 'file', title: 'f49', text: 'x', addedById: luis.id } });
      const saved = (await context(id)).parts.map((p: any) => ({ id: p.id }));

      const over = await put(ana, id, [...saved, { id: file.fileId }]);
      expect([over.status, over.body.code]).toEqual([409, 'CONTEXT_FILE_LIMIT']);
      const swapped = await put(ana, id, [...saved.slice(1), { id: file.fileId }]);
      expect(swapped.status).toBe(200);
      expect(swapped.body.data.parts).toHaveLength(50);
    });

    it('429 after 60 uploads of one person in a minute, not for another person', async () => {
      // A model the person does not reach is 404 before the limit counts: these requests lack the file
      const id = await makeModel();
      for (let i = 0; i < 60; i++) await api(ana, 'post', files(id)).expect(400);

      const limited = await api(ana, 'post', files(id)).expect(429);

      expect(limited.body).toMatchObject({ code: 'RATE_LIMITED', details: { retryAfterSeconds: expect.any(Number) } });
      await api(luis, 'post', files(id)).expect(400);
    });

    it('401 without a token; a viewer reads and does not write', async () => {
      const id = await makeModel();
      const file = await added(ana, id, 'a.md', 'x');

      await api(null, 'get', `${files(id)}/${file.fileId}`).expect(401);
      await api(null, 'post', files(id)).expect(401);
      await api(null, 'delete', `${files(id)}/${file.fileId}`).expect(401);
      await api(viewer, 'get', `${files(id)}/${file.fileId}`).expect(200);
      await upload(viewer, id, 'b.md', 'x').expect(403);
      await api(viewer, 'delete', `${files(id)}/${file.fileId}`).expect(403);
      // A file of another model is not found through this one
      await api(ana, 'get', `${files(await makeModel())}/${file.fileId}`).expect(404);
    });

    it('409 SEMANTIC_MODEL_DELETING for an upload and a removal', async () => {
      const id = await makeModel();
      const file = await added(ana, id, 'a.md', 'x');
      await db.semanticModel.update({ where: { id }, data: { status: 'deleting' } });

      for (const refused of [await upload(ana, id, 'b.md', 'x'), await api(ana, 'delete', `${files(id)}/${file.fileId}`)]) {
        expect([refused.status, refused.body.code]).toEqual([409, 'SEMANTIC_MODEL_DELETING']);
      }
      expect(await partsOf(id)).toHaveLength(1);
    });
  });

  describe('a job whose process stopped', () => {
    async function abandonedJob(staged: boolean) {
      const id = await makeModel();
      const part = await db.semanticModelContextPart.create({
        data: { stagedModelId: id, position: 0, kind: 'file', title: 'x.md', fileName: 'x.md', text: '', addedById: ana.id, stagedAt: new Date() },
      });
      const job = await db.semanticModelContextFileJob.create({
        data: {
          semanticModelId: id,
          partId: part.id,
          staged,
          userId: ana.id,
          steps: [
            { key: 'read_file', state: 'running', done: null, total: null, errorCode: null },
            { key: 'save_text', state: 'pending', done: null, total: null, errorCode: null },
          ],
          heartbeatAt: new Date(Date.now() - 3_600_000),
        },
      });
      return { id, part, job };
    }

    it.each([true, false])('ends interrupted and leaves the file unreadable (staged: %s)', async (staged) => {
      const { id, part, job } = await abandonedJob(staged);
      const { JobRunner } = require('../src/common/jobs/job-runner');

      await real.module.get(JobRunner, { strict: false }).sweep('context_file');

      expect(await jobOf(job.id)).toMatchObject({ status: 'failed', errorCode: 'interrupted', claimToken: null });
      const file = (await api(ana, 'get', `${files(id)}/${part.id}`).expect(200)).body.data;
      expect(file).toMatchObject({ readStatus: 'unreadable', readCode: 'READER_STOPPED', staged });
      expect(await versionOf(id)).toBe(staged ? 1 : 2);
    });
  });

  describe('the hourly purge', () => {
    it('deletes staged files and ended jobs after 24 hours and temporary files left behind, and nothing newer', async () => {
      const id = await makeModel();
      const old = new Date(Date.now() - 25 * 3_600_000);
      const stale = await added(ana, id, 'viejo.md', 'x', '?staged=true');
      const fresh = await added(ana, id, 'nuevo.md', 'x', '?staged=true');
      const saved = await added(ana, id, 'guardado.md', 'x');
      await db.semanticModelContextPart.update({ where: { id: stale.fileId }, data: { stagedAt: old } });
      await db.semanticModelContextFileJob.updateMany({ where: { id: { in: [stale.jobId, saved.jobId] } }, data: { finishedAt: old } });
      hold();
      const running = (await upload(ana, id, 'leyendo.md', 'x', '?staged=true').expect(202)).body.data;
      await db.semanticModelContextPart.update({ where: { id: running.fileId }, data: { stagedAt: old } });
      // The file being read is in the folder that the other tests count in
      expect(await temporary()).toBeGreaterThan(0);
      const leftover = await mkdtemp(join(tmpdir(), 'knecta-document-'));
      await utimes(leftover, old, old);

      await service.purgeExpired();

      expect((await partsOf(id)).map((p) => p.id).sort()).toEqual([fresh.fileId, saved.fileId, running.fileId].sort());
      const jobs = await db.semanticModelContextFileJob.findMany({ where: { semanticModelId: id }, select: { id: true } });
      expect(jobs.map((j) => j.id).sort()).toEqual([fresh.jobId, running.jobId].sort());
      await expect(readdir(leftover)).rejects.toThrow();
      // The job of a saved file is gone; the file stays
      expect((await api(ana, 'get', `${files(id)}/${saved.fileId}`).expect(200)).body.data).toMatchObject({ jobId: null, progress: null, readStatus: 'read' });
      await api(ana, 'delete', `${files(id)}/${running.fileId}`).expect(204);
      await rm(leftover, { recursive: true, force: true });
    });
  });

  describe('history and restore', () => {
    it('keep what was read of a file: a removed file comes back with it', async () => {
      const id = await makeModel();
      const pdf = await added(ana, id, 'historia.pdf', pdfOf([['Primera'], null]));
      const scanned = await added(ana, id, 'escaneo.pdf', pdfOf([null]));
      const withFiles = await versionOf(id);
      const columns = async () =>
        (await partsOf(id)).map(({ kind, isSql, title, text, fileName, mime, bytes, sha256, readStatus, readCode, pages, pagesWithoutText, chars, pageStarts }) => ({
          kind, isSql, title, text, fileName, mime, bytes, sha256, readStatus, readCode, pages, pagesWithoutText, chars, pageStarts,
        }));
      const before = await columns();
      await api(ana, 'delete', `${files(id)}/${pdf.fileId}`).expect(204);
      await api(ana, 'delete', `${files(id)}/${scanned.fileId}`).expect(204);
      expect(await partsOf(id)).toEqual([]);

      const version = (await api(ana, 'get', `/semantic-models/${id}/history/${withFiles}`).expect(200)).body.data;
      // The version that added the scanned file: restoring its part brings the whole context of then
      const item = version.items.find((element: any) => element.kind === 'context');
      expect(item.after.fragment.file).toMatchObject({ fileName: 'escaneo.pdf', readStatus: 'unreadable', pages: 1 });

      await api(ana, 'post', `/semantic-models/${id}/history/${withFiles}/elements/${item.lineageId}/restore`)
        .set('If-Match', String(await versionOf(id)))
        .send({})
        .expect(200);

      expect(await columns()).toEqual(before);
    });
  });

  describe('sections (#1338)', () => {
    const FILE = `## Pedidos\n\nUna fila de pedidos por venta. ${TEXT_MARK}\n\n## Calendario\n\nEl año empieza en julio.\n`;
    const rowsOf = (semanticModelId: string) =>
      db.semanticModelContextSection.findMany({ where: { part: { semanticModelId } }, orderBy: [{ partId: 'asc' }, { position: 'asc' }] });
    const countsOf = async (modelId: string) => (await context(modelId)).parts.map((p: any) => p.sections);
    /** The part as it was stored before sections existed. */
    const unsplit = async (partId: string) => {
      await db.semanticModelContextSection.deleteMany({ where: { partId } });
      await db.semanticModelContextPart.update({ where: { id: partId }, data: { sectionsSplitterVersion: null } });
    };

    it('are made by the reading job, matched by the next read and counted in the context', async () => {
      const id = await makeModel();

      const file = await added(ana, id, 'manual.md', FILE);

      expect(file.progress.steps.map((s: any) => [s.key, s.state])).toEqual([['read_file', 'done'], ['save_text', 'done'], ['split_sections', 'done']]);
      const before = await rowsOf(id);
      expect(before.map((s) => [s.heading, s.matchedAtModelVersion])).toEqual([['Pedidos', null], ['Calendario', null]]);
      expect(before.map((s) => s.text).join('')).toBe(FILE);
      expect(await countsOf(id)).toEqual([{ total: 2, general: 1, targeted: 1 }]);
      const after = await rowsOf(id);
      expect(after.map((s) => s.matchedAtModelVersion)).toEqual([2, 2]);
      expect(after[0].targets).toEqual([{ sourceKey: 'ventas', schema: 'public', table: 'pedidos', matches: 2 }]);
    });

    it('leave the file read when the split fails: the step is skipped and the next read makes them', async () => {
      const id = await makeModel();
      const { ContextSectionsService } = require('../src/semantic-models/context/sections/context-sections.service');
      const failing = jest.spyOn(real.module.get(ContextSectionsService, { strict: false }) as any, 'splitPart').mockRejectedValueOnce(new Error('boom'));

      const file = await added(ana, id, 'manual.md', FILE);
      failing.mockRestore();

      expect(file).toMatchObject({ readStatus: 'read', progress: { errorCode: null } });
      expect(file.progress.steps.find((s: any) => s.key === 'split_sections')).toMatchObject({ state: 'skipped' });
      expect(await rowsOf(id)).toEqual([]);
      expect(await countsOf(id)).toEqual([{ total: 2, general: 1, targeted: 1 }]);
    });

    it('are made once when three readers find a part without them', async () => {
      const id = await makeModel();
      const long = Array.from({ length: 400 }, (_, i) => `## Parte ${i}\n\npedidos ${'x'.repeat(200)}\n`).join('\n');
      const file = await added(ana, id, 'largo.md', long);
      await unsplit(file.fileId);

      const answers = await Promise.all([countsOf(id), countsOf(id), countsOf(id)]);

      for (const counts of answers) expect(counts).toEqual([{ total: 400, general: 0, targeted: 400 }]);
      const rows = await rowsOf(id);
      expect(rows.map((r) => r.position)).toEqual(Array.from({ length: 400 }, (_, i) => i));
      expect(rows.map((r) => r.text).join('')).toBe(long);
    });

    it('are matched again after a dataset is renamed, and again after it is removed', async () => {
      const id = await makeModel();
      await added(ana, id, 'manual.md', FILE);
      expect(await countsOf(id)).toEqual([{ total: 2, general: 1, targeted: 1 }]);
      const texts = (await rowsOf(id)).map((r) => [r.id, r.text]);
      const datasets = async (list: object[]) =>
        db.semanticModel.update({ where: { id }, data: { model: { version: '0.1.1', semantic_model: [{ name: 'ventas', datasets: list as any }] }, modelVersion: { increment: 1 } } });

      // Another table under another name
      await datasets([{ name: 'ordenes', source: 'ventas.public.ordenes' }]);
      expect(await countsOf(id)).toEqual([{ total: 2, general: 2, targeted: 0 }]);
      await datasets([]);
      expect(await countsOf(id)).toEqual([{ total: 2, general: 2, targeted: 0 }]);
      await datasets([{ name: 'calendario', source: 'ventas.public.calendario' }]);
      expect(await countsOf(id)).toEqual([{ total: 2, general: 1, targeted: 1 }]);

      expect((await rowsOf(id)).map((r) => [r.id, r.text])).toEqual(texts);
      expect((await rowsOf(id)).map((r) => r.scope)).toEqual(['general', 'targeted']);
    });

    it('keep a typed note as one general section, and are made again when a text is replaced', async () => {
      const id = await makeModel();
      const file = await added(ana, id, 'manual.md', FILE);
      expect((await put(ana, id, [{ id: file.fileId }, { kind: 'text', text: `pedidos\n\n## Más\n\n${'y '.repeat(5_000)}` }])).status).toBe(200);
      expect(await countsOf(id)).toEqual([{ total: 2, general: 1, targeted: 1 }, { total: 1, general: 1, targeted: 0 }]);
      const before = (await rowsOf(id)).filter((r) => r.partId === file.fileId).map((r) => r.id);

      expect((await put(ana, id, [{ id: file.fileId, kind: 'file', title: 'manual.md', text: 'Solo pedidos.' }])).status).toBe(200);

      const rows = await rowsOf(id);
      expect(rows.map((r) => [r.partId, r.text])).toEqual([[file.fileId, 'Solo pedidos.']]);
      expect(before).not.toContain(rows[0].id);
    });

    it('are read one at a time by the id a run gives them: only of the saved context of the model (#1348)', async () => {
      const [id, other] = [await makeModel(), await makeModel()];
      const file = await added(ana, id, 'manual.pdf', pdfOf([['Tabla de pedidos']]));
      const staged = await added(ana, id, 'espera.md', 'Texto sin guardar', '?staged=true');
      const path = (modelId: string, sectionId: string) => `/semantic-models/${modelId}/context/sections/${sectionId}`;
      // As a run splits it, in memory
      const { contextContent, matchedSections } = require('../src/semantic-models/context/context-content');
      const { RunContextService } = require('../src/semantic-models/context/run-context.service');
      const sources = await real.module.get(RunContextService, { strict: false }).sourcesOfModel(id);
      const { general } = await matchedSections(contextContent(sources).documents, []);
      const [{ id: sectionId }] = general;

      const section = (await api(viewer, 'get', path(id, sectionId)).expect(200)).body.data;
      expect(section).toEqual({
        id: sectionId, partId: file.fileId, title: 'manual.pdf', fileName: 'manual.pdf', kind: 'file', heading: null, pageFrom: 1, pageTo: 1, text: 'Tabla de pedidos',
      });
      expect((await rowsOf(id)).map((r) => r.id)).toContain(sectionId);

      const { contentId } = require('../src/semantic-models/context/content-id');
      const [waiting] = await db.semanticModelContextSection.findMany({ where: { partId: staged.fileId } });
      expect(waiting).toBeDefined();
      for (const wrong of [path(other, sectionId), path(id, waiting.id), path(id, contentId('none'))]) {
        expect((await api(ana, 'get', wrong).expect(404)).body.code).toBe('CONTEXT_SECTION_NOT_FOUND');
      }
      await api(ana, 'get', path(randomUUID(), sectionId)).expect(404);
      await api(ana, 'get', path(id, 'x')).expect(400);
      await api(null, 'get', path(id, sectionId)).expect(401);

      await api(ana, 'delete', `${files(id)}/${file.fileId}`);
      expect((await api(ana, 'get', path(id, sectionId)).expect(404)).body.code).toBe('CONTEXT_SECTION_NOT_FOUND');
    });

    it('go with their part, and with the model', async () => {
      const id = await makeModel();
      const first = await added(ana, id, 'uno.md', FILE);
      const second = await added(ana, id, 'dos.md', FILE);
      const ids = [first.fileId, second.fileId];
      const count = () => db.semanticModelContextSection.count({ where: { partId: { in: ids } } });

      await api(ana, 'delete', `${files(id)}/${first.fileId}`).expect(204);
      expect(await count()).toBe(2);
      await db.semanticModel.delete({ where: { id } });
      expect(await count()).toBe(0);
    });
  });

  it('no file name, text, heading or table name is in a log, an audit row or a job row', async () => {
    // The testing module writes no application log of its own: the calls are what it would have written
    const { Logger } = require('@nestjs/common') as typeof import('@nestjs/common');
    const logged: unknown[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args)),
    );
    const id = await makeModel();
    const HEADING_MARK = 'zzTituloSecreto';
    const file = await added(ana, id, `${NAME_MARK}.md`, `## ${HEADING_MARK}\n\n${TEXT_MARK} zz_tabla_secreta`);
    await db.semanticModel.update({ where: { id }, data: { model: { version: '0.1.1', semantic_model: [{ name: 'v', datasets: [{ name: 'zz_tabla_secreta', source: 'ventas.public.zz_tabla_secreta' }] }] }, modelVersion: { increment: 1 } } });
    expect((await context(id)).parts[0].sections).toEqual({ total: 1, general: 0, targeted: 1 });
    await added(ana, id, `${NAME_MARK}-roto.pdf`, `%PDF-1.7 ${TEXT_MARK}`);
    await upload(ana, id, `${NAME_MARK}.docx`, TEXT_MARK).expect(422);
    await api(ana, 'delete', `${files(id)}/${file.fileId}`).expect(204);
    await service.purgeExpired();

    const rows = JSON.stringify([await db.auditEvent.findMany(), await db.semanticModelContextFileJob.findMany()]);

    spies.forEach((spy) => spy.mockRestore());
    const logs = JSON.stringify(logged) + real.output.text;
    expect(logs).toContain(`Context file ${file.fileId}`);
    expect(logs).toContain('/context/files');
    for (const mark of [NAME_MARK, TEXT_MARK, HEADING_MARK, 'zz_tabla_secreta']) {
      expect(rows).not.toContain(mark);
      expect(logs).not.toContain(mark);
    }
  });
});
