/**
 * #818, #823: a data import starts by itself and needs no connection, Cancel
 * stops it, one run is live at a time, a new run leaves the result of the one
 * before alone until it ends well, and a failure has one shape. #948: a run
 * whose file read passes its limit fails. Real PostgreSQL,
 * real HTTP server, real reading (in its process) and Parquet writing; only the
 * object storage is fake.
 *
 * Opt-in: runs only when DATA_IMPORT_RUNS_IT_DATABASE names a database with all
 * migrations applied (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD). It deletes what it creates.
 *   DATA_IMPORT_RUNS_IT_DATABASE=appdb POSTGRES_PORT=5432 \
 *     npx jest --config ./test/jest.config.js 'data-imports-runs\.pg'
 */
import 'reflect-metadata';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { access, readdir, rm, writeFile } from 'fs/promises';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';
import { Readable } from 'stream';
import * as XLSX from 'xlsx';
import { asAdmin } from './helpers/people';
import { importConnections } from '../src/connections/connection-settings';
import { ConnectionsService } from '../src/connections/connections.service';
import { JobRecorder } from '../src/common/jobs/job-recorder';
import type { JobStep } from '../src/common/jobs/job-steps';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { DataImportsStreamController } from '../src/data-imports/data-imports-stream.controller';
import { DataImportsController } from '../src/data-imports/data-imports.controller';
import { DataImportsService } from '../src/data-imports/data-imports.service';
import { ImportFileReader, ImportFileReadError } from '../src/data-imports/import-file-reader.service';
import { LiveImportRunsService } from '../src/data-imports/live-import-runs.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.DATA_IMPORT_RUNS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(60000);

type Phase = 'parsing' | 'converting' | 'uploading' | 'connecting';

const ventas = { buffer: Buffer.from('id,nombre\n1,Sofía\n'), filename: 'ventas.csv', mimetype: 'text/csv' };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

async function until<T>(read: () => Promise<T> | T): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    await sleep(25);
  }
  throw new Error('timed out');
}

describeIfDb('data import runs (PostgreSQL)', () => {
  let prisma: PrismaClient;
  let app: NestFastifyApplication;
  let service: DataImportsService;
  let userId: string;
  let port: number;
  const fileReader = new ImportFileReader();
  const runReadLimitMs = fileReader.runReadLimitMs;
  const importIds: string[] = [];

  /** The table files in the storage. */
  const files = new Set<string>();
  /** What was stored in each table file. */
  const tableContents = new Map<string, Buffer>();
  const filesOf = (importId: string) => [...files].filter((key) => key.includes(importId)).sort();
  /** The uploaded files in the storage. */
  const sources = new Map<string, Buffer>();
  /** Keys of the Parquet uploads that were started. */
  let tableUploads: string[] = [];
  let uploadGate: Promise<void> | null = null;
  let uploadDelayMs = 0;
  const storage = {
    upload: jest.fn(async (key: string, body: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      if (!key.includes('/tables/')) return void sources.set(key, Buffer.concat(chunks));
      tableUploads.push(key);
      if (uploadDelayMs) await sleep(uploadDelayMs);
      if (uploadGate) await uploadGate;
      files.add(key);
      tableContents.set(key, Buffer.concat(chunks));
    }),
    delete: jest.fn(async (key: string) => {
      files.delete(key);
      sources.delete(key);
    }),
    download: jest.fn(async (key: string) => Readable.from([sources.get(key)!])),
    deleteByPrefix: jest.fn(async (prefix: string) => {
      const gone = [...files].filter((key) => key.startsWith(prefix));
      gone.forEach((key) => files.delete(key));
      return gone.length;
    }),
  };
  /** Opened after every test, so no run is left waiting. */
  let opens: Array<() => void> = [];

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    prisma = new PrismaClient({
      datasourceUrl: `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`,
    });
    userId = (await prisma.user.create({ data: { email: `lucia.ramirez-${randomUUID()}@example.com` } })).id;

    const db = prisma as unknown as PrismaService;
    service = new DataImportsService(db, { get: () => undefined } as never, storage as never, fileReader, new LiveImportRunsService(db));
    const signedIn = {
      canActivate: (context: { switchToHttp(): { getRequest(): { user?: unknown } } }) => {
        context.switchToHttp().getRequest().user = { id: userId, roles: ['contributor'], permissions: [] };
        return true;
      },
    };
    const module = await Test.createTestingModule({
      controllers: [DataImportsController, DataImportsStreamController],
      providers: [{ provide: DataImportsService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard).useValue(signedIn)
      .overrideGuard(RolesGuard).useValue(signedIn)
      .overrideGuard(PermissionsGuard).useValue(signedIn)
      .compile();
    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  beforeEach(() => {
    tableUploads = [];
    uploadGate = null;
    uploadDelayMs = 0;
    fileReader.runReadLimitMs = runReadLimitMs;
  });

  afterEach(async () => {
    opens.forEach((open) => open());
    opens = [];
    await until(async () => (await prisma.dataImportRun.count({ where: { createdByUserId: userId, status: { in: ['parsing', 'converting', 'uploading', 'connecting'] } } })) === 0);
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.close();
    if (userId) {
      await prisma.dataImport.deleteMany({ where: { createdByUserId: userId } });
      await prisma.dataConnection.deleteMany({ where: { createdByUserId: userId } });
      await prisma.user.delete({ where: { id: userId } });
    }
    await prisma?.$disconnect();
    for (const id of importIds) await rm(join('/tmp', 'data-imports', id), { recursive: true, force: true });
  });

  // ─── Helpers ──────────────────────────────────────────────────────────────

  async function newImport(sheets = ['Ventas', 'Costos', 'Clientes']) {
    const book = XLSX.utils.book_new();
    for (const name of sheets) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['id', 'nombre'], [1, 'Sofía'], [2, 'Mateo']]), name);
    const created = await service.upload(
      { buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), filename: 'libro.xlsx', mimetype: 'application/octet-stream' },
      userId,
    );
    importIds.push(created.id);
    return created as { id: string };
  }

  async function call(method: string, path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as any };
  }

  async function newRun(importId: string): Promise<string> {
    const response = await call('POST', '/data-imports/runs', { importId });
    expect(response.status).toBe(201);
    return response.body.data.id;
  }

  /** The event stream of a run, over a socket the test can cut. */
  function stream(runId: string) {
    let text = '';
    let ended!: () => void;
    const done = new Promise<void>((resolve) => (ended = resolve));
    const request = http.request({ port, method: 'POST', path: `/data-imports/runs/${runId}/stream` }, (response) => {
      response.on('data', (chunk) => (text += chunk));
      response.on('error', () => undefined);
      response.on('end', () => ended());
    });
    request.on('error', () => undefined);
    request.end();
    const events = () =>
      text
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => JSON.parse(line.slice(6)) as { type: string; data: any; timestamp: string });
    return { request, done, events };
  }

  const runRow = (id: string) => prisma.dataImportRun.findUniqueOrThrow({ where: { id } });
  const importRow = (id: string) => prisma.dataImport.findUniqueOrThrow({ where: { id } });
  const connections = () => prisma.dataConnection.count({ where: { createdByUserId: userId } });
  const ended = (runId: string) => until(async () => (await runRow(runId)).completedAt && runRow(runId));

  /**
   * Stops the next worker inside a phase until `open`: inside the first upload for
   * `uploading`, just after the phase is written for the others.
   */
  function holdAt(phase: Phase) {
    const held = gate();
    opens.push(held.open);
    let inside = false;
    if (phase === 'uploading') {
      uploadGate = held.opened;
    } else {
      const stepStarted = JobRecorder.prototype.stepStarted;
      jest.spyOn(JobRecorder.prototype, 'stepStarted').mockImplementation(async function (this: JobRecorder, key, total) {
        await stepStarted.call(this, key, total);
        if (key !== phase) return;
        inside = true;
        await held.opened;
      });
    }
    return { open: held.open, reached: () => until(() => (phase === 'uploading' ? tableUploads.length > 0 : inside)) };
  }

  // ─── One live run ─────────────────────────────────────────────────────────

  it('gives one run to six requests at once', async () => {
    const { id: importId } = await newImport();

    const answers = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/data-imports/runs', { importId })));

    expect(answers.map((a) => a.status).sort()).toEqual([201, 409, 409, 409, 409, 409]);
    const runId = answers.find((a) => a.status === 201)!.body.data.id;
    for (const refused of answers.filter((a) => a.status === 409)) {
      expect(refused.body).toMatchObject({ code: 'IMPORT_RUN_IN_PROGRESS', details: { runId } });
    }
    expect(await prisma.dataImportRun.findMany({ where: { importId }, select: { id: true } })).toEqual([{ id: runId }]);
  });

  it('refuses a second run while one works, and keeps its row', async () => {
    const { id: importId } = await newImport();
    const hold = holdAt('uploading');
    const runId = await newRun(importId);
    const first = stream(runId);
    await hold.reached();
    const before = await runRow(runId);

    const second = await call('POST', '/data-imports/runs', { importId });

    expect([second.status, second.body.code]).toEqual([409, 'IMPORT_RUN_IN_PROGRESS']);
    expect(await runRow(runId)).toMatchObject({ status: 'uploading', claimToken: before.claimToken, createdAt: before.createdAt });
    hold.open();
    await first.done;
    expect((await runRow(runId)).status).toBe('completed');
  });

  it('shows the live run on the import and in the list', async () => {
    const { id: importId } = await newImport();
    const hold = holdAt('uploading');
    const runId = await newRun(importId);
    await hold.reached();

    const listed = (await service.list({ page: 1, pageSize: 100, sortBy: 'createdAt', sortOrder: 'desc' } as never, asAdmin())).items.find((i: { id: string }) => i.id === importId);
    for (const shown of [(await call('GET', `/data-imports/${importId}`)).body.data, listed]) {
      expect(shown.status).toBe('importing');
      expect(shown.liveRun).toMatchObject({ id: runId, status: 'uploading', progress: { kind: 'import', status: 'running', stepIndex: 3, canCancel: true } });
      expect(shown.liveRun).not.toHaveProperty('claimToken');
      expect(shown.liveRun).not.toHaveProperty('heartbeatAt');
      expect(shown.liveRun).not.toHaveProperty('createdByUser');
    }
    hold.open();
    await ended(runId);
    expect((await call('GET', `/data-imports/${importId}`)).body.data.liveRun).toBeNull();
  });

  // ─── The live view ────────────────────────────────────────────────────────

  it('sends the run as it is, its events and its end to every client', async () => {
    const { id: importId } = await newImport();
    const hold = holdAt('converting');
    const runId = await newRun(importId);
    await hold.reached();
    const [first, second] = [stream(runId), stream(runId)];
    await until(() => first.events().length > 0 && second.events().length > 0);
    second.request.destroy();
    hold.open();
    await first.done;

    const events = first.events();
    expect(events[0]).toMatchObject({ type: 'progress', data: { id: runId, status: 'converting', progress: { stepIndex: 2 } } });
    expect(events.filter((e) => e.type === 'table_complete')).toHaveLength(3);
    const percents = events.filter((e) => e.type === 'progress').map((e) => e.data.progress.percent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(events.at(-1)).toMatchObject({ type: 'run_complete', data: { runId, importId, status: 'ready', totalTables: 3, totalRows: 6 } });

    // Of a run that ended: only its end
    const late = stream(runId);
    await late.done;
    expect(late.events()).toMatchObject([{ type: 'run_complete', data: { runId } }]);
    expect((await call('POST', `/data-imports/runs/${randomUUID()}/stream`)).status).toBe(404);
  });

  it('shows a run of another process by its row', async () => {
    const { id: importId } = await newImport();
    // Nobody works on it here
    const { id: runId } = await prisma.dataImportRun.create({ data: { importId, status: 'parsing', createdByUserId: userId } });
    const client = stream(runId);
    await until(() => client.events().length > 0);
    await prisma.dataImportRun.update({ where: { id: runId }, data: { status: 'failed', errorMessage: 'x', progress: { code: 'interrupted' }, completedAt: new Date() } });
    await client.done;
    expect(client.events().map((e) => e.type)).toEqual(['progress', 'run_error']);
    expect(client.events()[1].data).toEqual({ code: 'interrupted', message: 'x' });
  });

  // ─── Without a browser ────────────────────────────────────────────────────

  it.each(['converting', 'uploading'] as const)('completes when the client leaves while %s', async (phase) => {
    const { id: importId } = await newImport();
    const hold = holdAt(phase);
    const runId = await newRun(importId);
    const client = stream(runId);
    await hold.reached();

    client.request.destroy();
    // Long enough for the server to see the socket close
    await sleep(200);
    hold.open();

    expect((await ended(runId)).status).toBe('completed');
    expect(await importRow(importId)).toMatchObject({ status: 'ready', errorMessage: null });
    expect(tableUploads).toHaveLength(3);
  });

  it('completes with no stream request at all', async () => {
    const { id: importId } = await newImport();
    const created = await call('POST', '/data-imports/runs', { importId });
    expect(created.body.data).toMatchObject({ status: 'parsing', progress: { status: 'running', stepIndex: 1, stepCount: 4 } });
    const runId = created.body.data.id;
    await ended(runId);

    const shown = (await call('GET', `/data-imports/runs/${runId}`)).body.data;
    expect(shown).toMatchObject({ status: 'completed', progress: { status: 'completed', percent: 100, rowsDone: 6, errorCode: null, canCancel: false, canRetry: false } });
    expect(shown.progress.steps).toEqual([
      { key: 'parsing', state: 'done', done: 3, total: 3, errorCode: null },
      { key: 'converting', state: 'done', done: 3, total: 3, errorCode: null },
      { key: 'uploading', state: 'done', done: 3, total: 3, errorCode: null },
      { key: 'connecting', state: 'done', done: null, total: null, errorCode: null },
    ]);
    expect((await importRow(importId)).status).toBe('ready');
  });

  // ─── A new run over the result of another ─────────────────────────────────

  const connectionOf = async (importId: string) => prisma.dataConnection.findUniqueOrThrow({ where: { id: (await importRow(importId)).connectionId! } });

  it('keeps the files and the connection of the last result until the next run ended well', async () => {
    const { id: importId } = await newImport(['Ventas', 'Costos']);
    const first = await newRun(importId);
    await ended(first);
    const before = await importRow(importId);
    const prefix = (runId: string) => `data-imports/${importId}/tables/${runId}`;
    const filesOfFirst = [`${prefix(first)}/costos.parquet`, `${prefix(first)}/ventas.parquet`];
    expect(filesOf(importId)).toEqual(filesOfFirst);
    expect((await connectionOf(importId)).options).toMatchObject({ pathPrefix: prefix(first) });

    // One that is cancelled in its first upload, and one that fails
    const hold = holdAt('uploading');
    const second = await newRun(importId);
    await hold.reached();
    expect(await importRow(importId)).toMatchObject({ outputTables: before.outputTables, connectionId: before.connectionId });
    await call('POST', `/data-imports/runs/${second}/cancel`);
    hold.open();
    uploadGate = null;
    await prisma.dataImport.update({ where: { id: importId }, data: { config: { sheets: [{ sheetName: 'No existe', hasHeader: true }] } } });
    await ended(await newRun(importId));
    expect(await importRow(importId)).toMatchObject({ status: 'failed', outputTables: before.outputTables, connectionId: before.connectionId });
    await until(() => filesOf(importId).length === 2);
    expect(filesOf(importId)).toEqual(filesOfFirst);
    expect((await connectionOf(importId)).options).toMatchObject({ pathPrefix: prefix(first) });

    await prisma.dataImport.update({ where: { id: importId }, data: { config: {} } });
    const last = await newRun(importId);
    await ended(last);
    await until(() => filesOf(importId).length === 2 && !filesOf(importId).includes(filesOfFirst[0]));
    expect(filesOf(importId)).toEqual([`${prefix(last)}/costos.parquet`, `${prefix(last)}/ventas.parquet`]);
    // The same connection, so what uses it reads the new files
    expect((await importRow(importId)).connectionId).toBe(before.connectionId);
    expect((await connectionOf(importId)).options).toMatchObject({ pathPrefix: prefix(last) });
  });

  it('deletes only its own files when a run fails after it stored some', async () => {
    const { id: importId } = await newImport();
    await ended(await newRun(importId));
    const before = await importRow(importId);
    const filesOfFirst = filesOf(importId);
    const upload = storage.upload.getMockImplementation()!;
    storage.upload.mockImplementation(async (key: string, body: NodeJS.ReadableStream) => {
      if (tableUploads.length === 2 && key.includes('/tables/')) throw new Error('storage is full');
      await upload(key, body);
    });
    tableUploads = [];
    try {
      const second = await newRun(importId);
      await ended(second);

      expect(await runRow(second)).toMatchObject({ status: 'failed', errorMessage: 'The import stopped because of a problem on the server. Try again.' });
      expect(tableUploads).toHaveLength(2);
      await until(() => filesOf(importId).length === filesOfFirst.length);
      expect(filesOf(importId)).toEqual(filesOfFirst);
      expect(await importRow(importId)).toMatchObject({ status: 'failed', outputTables: before.outputTables, connectionId: before.connectionId });
    } finally {
      storage.upload.mockImplementation(upload);
    }
  });

  it('moves a result of the shared folder of older runs to the folder of the new one', async () => {
    const { id: importId } = await newImport(['Ventas']);
    await ended(await newRun(importId));
    const { connectionId, outputTables } = await importRow(importId);
    const shared = `data-imports/${importId}/tables`;
    const oldKey = `${shared}/ventas.parquet`;
    const tables = (outputTables as Array<Record<string, unknown>>).map((table) => ({ ...table, s3Key: oldKey }));
    await prisma.dataImport.update({ where: { id: importId }, data: { outputTables: tables as object[] } });
    const options = (await connectionOf(importId)).options as object;
    await prisma.dataConnection.update({ where: { id: connectionId! }, data: { options: { ...options, pathPrefix: shared } } });
    files.clear();
    files.add(oldKey);

    const next = await newRun(importId);
    await ended(next);

    await until(() => !files.has(oldKey));
    expect(filesOf(importId)).toEqual([`${shared}/${next}/ventas.parquet`]);
    expect((await connectionOf(importId)).options).toMatchObject({ pathPrefix: `${shared}/${next}` });
  });

  it('tells the connection of an import from others: by the import, a table of it, or its folder (#1378)', async () => {
    const { id: importId } = await newImport(['Ventas']);
    await ended(await newRun(importId));
    const { connectionId } = await importRow(importId);
    const make = (name: string, options: object) =>
      prisma.dataConnection.create({ data: { name, dbType: 's3', host: 'h', port: 443, createdByUserId: userId, ownerUserId: userId, options } });
    const [perTable, left, other] = await Promise.all([make('one table', {}), make('left over', { pathPrefix: `data-imports/${randomUUID()}/tables` }), make('other', { pathPrefix: 'exports' })]);
    const old = await prisma.dataImport.create({
      data: { name: 'old', sourceFileName: 'a.csv', sourceFileType: 'csv', sourceFileSizeBytes: 1, sourceStoragePath: 'x', createdByUserId: userId, outputTables: [{ tableName: 't', connectionId: perTable.id }] },
    });
    importIds.push(old.id);
    const byImport = await prisma.dataConnection.update({ where: { id: connectionId! }, data: { options: {} } });

    const found = await importConnections(prisma as unknown as PrismaService, [byImport, perTable, left, other], undefined);
    expect([...found].sort()).toEqual([byImport.id, perTable.id, left.id].sort());

    const connections = new ConnectionsService(prisma as unknown as PrismaService, { get: () => undefined } as never);
    const person = { id: userId, roles: ['contributor'] };
    for (const { id } of [byImport, perTable, left, other]) {
      await expect(connections.update(id, { options: { pathPrefix: 'data-imports' } }, person)).rejects.toMatchObject({ status: 403 });
    }
    expect((await prisma.dataConnection.findUniqueOrThrow({ where: { id: left.id } })).options).toEqual(left.options);
  });

  it('deletes what a run left behind when the next one replaces it', async () => {
    const { id: importId } = await newImport(['Ventas']);
    // Its process stopped before it could delete its own files
    const { id: dead } = await prisma.dataImportRun.create({ data: { importId, status: 'failed', createdByUserId: userId } });
    files.add(`data-imports/${importId}/tables/${dead}/ventas.parquet`);

    const next = await newRun(importId);
    await ended(next);

    await until(() => !filesOf(importId).some((key) => key.includes(dead)));
    expect(filesOf(importId)).toEqual([`data-imports/${importId}/tables/${next}/ventas.parquet`]);
  });

  it('ends partial, with the tables that could be converted, when one could not', async () => {
    const { id: importId } = await newImport(['Ventas', 'Costos']);
    const column = (sourceName: string) => ({ sourceName, outputName: 'dato', outputType: 'VARCHAR', include: true });
    const sheets = [
      { sheetName: 'Ventas', hasHeader: true },
      // Two columns of one name: this table cannot be made
      { sheetName: 'Costos', hasHeader: true, columns: [column('id'), column('nombre')] },
    ];
    await prisma.dataImport.update({ where: { id: importId }, data: { config: { sheets } } });
    const runId = await newRun(importId);
    await ended(runId);

    const { data } = (await call('GET', `/data-imports/runs/${runId}`)).body;
    expect(data).toMatchObject({ status: 'completed', progress: { status: 'partial', errorCode: null, canRetry: true, rowsDone: 2 } });
    expect(data.progress.steps[1]).toEqual({ key: 'converting', state: 'failed', done: 1, total: 2, errorCode: 'tables_failed' });
    expect((await importRow(importId)).status).toBe('partial');
    expect(filesOf(importId)).toEqual([`data-imports/${importId}/tables/${runId}/ventas.parquet`]);
  });

  // ─── Nothing lost without a word (#907) ───────────────────────────────────

  async function uploadWorkbook(sheets: Record<string, unknown[][]>) {
    const book = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
    const created = await service.upload(
      { buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), filename: 'libro.xlsx', mimetype: 'application/octet-stream' },
      userId,
    );
    importIds.push(created.id);
    return created as { id: string; plannedTables: Array<{ sheetName: string; tableName: string }> | null };
  }

  /** The rows of a stored table file, read back with DuckDB. */
  async function parquetRows(key: string, select: string): Promise<Array<Record<string, unknown>>> {
    const path = join('/tmp', 'data-imports', `read-back-${randomUUID()}.parquet`);
    await writeFile(path, tableContents.get(key)!);
    const duckdb = require('duckdb') as typeof import('duckdb');
    const db = new duckdb.Database(':memory:');
    try {
      return await new Promise((resolve, reject) =>
        db.all(`SELECT ${select} FROM read_parquet('${path}')`, (error, rows) => (error ? reject(error) : resolve(rows))),
      );
    } finally {
      await new Promise((resolve) => db.close(resolve));
      await rm(path, { force: true });
    }
  }

  const storedTables = async (importId: string) =>
    (await importRow(importId)).outputTables as unknown as Array<{ sheetName: string; tableName: string; rowCount: number; s3Key: string }>;

  it('imports every row of a sheet of 120,000 rows', async () => {
    const { id: importId } = await uploadWorkbook({ Ventas: [['id'], ...Array.from({ length: 120000 }, (_, i) => [i + 1])] });

    const runId = await newRun(importId);
    await ended(runId);

    expect((await call('GET', `/data-imports/runs/${runId}`)).body.data.progress).toMatchObject({ status: 'completed', rowsDone: 120000 });
    expect(Number((await importRow(importId)).totalRowCount)).toBe(120000);
    const [table] = await storedTables(importId);
    expect(table.rowCount).toBe(120000);
    const [read] = await parquetRows(table.s3Key, 'count(*)::INTEGER AS rows, max(id)::INTEGER AS last');
    expect(read).toEqual({ rows: 120000, last: 120000 });
  });

  it('gives sheets whose names collide the tables it said it would, each with its own rows', async () => {
    const created = await uploadWorkbook({
      'Sales 2025': [['city'], ['Cartago']],
      Sales_2025: [['city'], ['Heredia']],
      sales_2025_2: [['city'], ['Limón']],
    });

    await ended(await newRun(created.id));

    const tables = await storedTables(created.id);
    const cities = await Promise.all(tables.map((table) => parquetRows(table.s3Key, 'city')));
    expect(cities).toEqual([[{ city: 'Cartago' }], [{ city: 'Heredia' }], [{ city: 'Limón' }]]);
    expect(new Set(tables.map((t) => t.s3Key)).size).toBe(3);
    expect(created.plannedTables?.map((t) => t.tableName)).toEqual(['sales_2025', 'sales_2025_3', 'sales_2025_2']);
    expect(tables.map(({ sheetName, tableName }) => ({ sheetName, tableName }))).toEqual(created.plannedTables);
    const shown = (await call('GET', `/data-imports/${created.id}`)).body.data;
    expect(shown.plannedTables).toEqual(created.plannedTables);
  });

  /** A sheet that has a size and no value, as one that was only formatted. */
  function formattedSheet(): XLSX.WorkSheet {
    return { '!ref': 'A1:C500', A1: { t: 'z' }, C500: { t: 'z' } };
  }
  async function uploadSheets(sheets: Record<string, XLSX.WorkSheet>) {
    const book = XLSX.utils.book_new();
    for (const [name, sheet] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, sheet, name);
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx', sheetStubs: true } as XLSX.WritingOptions);
    const created = await service.upload({ buffer, filename: 'libro.xlsx', mimetype: 'application/octet-stream' }, userId);
    importIds.push(created.id);
    return created;
  }

  it.each([
    ['only formatting', formattedSheet],
    ['nothing at all', () => XLSX.utils.aoa_to_sheet([])],
  ])('leaves out a sheet with %s, says so, and completes with the others under the names it said', async (_name, blank) => {
    const created = await uploadSheets({
      'Sales 2025': blank(),
      Sales_2025: XLSX.utils.aoa_to_sheet([['city'], ['Heredia']]),
      Clientes: XLSX.utils.aoa_to_sheet([['id', 'nombre']]),
    });
    expect(created.plannedTables).toEqual([
      { sheetName: 'Sales_2025', tableName: 'sales_2025_2' },
      { sheetName: 'Clientes', tableName: 'clientes' },
    ]);

    const runId = await newRun(created.id);
    await ended(runId);

    const { data } = (await call('GET', `/data-imports/runs/${runId}`)).body;
    expect(data).toMatchObject({ status: 'completed', progress: { status: 'completed', percent: 100, sheetsWithoutData: 1, canRetry: false } });
    expect(data.progress.steps[1]).toEqual({ key: 'converting', state: 'done', done: 2, total: 2, errorCode: null });
    expect((await importRow(created.id)).status).toBe('ready');
    const tables = await storedTables(created.id);
    expect(tables.map(({ sheetName, tableName }) => ({ sheetName, tableName }))).toEqual(created.plannedTables);
    // A header alone is a table without rows
    expect(tables.map((table) => table.rowCount)).toEqual([1, 0]);
  });

  it('says how many values a chosen type could not hold, per column, without a value (#1134)', async () => {
    const created = await uploadSheets({ Ventas: XLSX.utils.aoa_to_sheet([['id', 'monto'], [1, 2], [2, 2.75], [3, 'N/A']]) });
    const columns = [
      { sourceName: 'id', outputName: 'id', outputType: 'BIGINT', include: true },
      { sourceName: 'monto', outputName: 'monto', outputType: 'BIGINT', include: true },
    ];
    await prisma.dataImport.update({ where: { id: created.id }, data: { config: { sheets: [{ sheetName: 'Ventas', hasHeader: true, columns }] } } });

    const runId = await newRun(created.id);
    await ended(runId);

    const { data } = (await call('GET', `/data-imports/runs/${runId}`)).body;
    expect(data).toMatchObject({ status: 'completed', progress: { status: 'completed', unfitValues: 2 } });
    expect(JSON.stringify(data.progress)).not.toContain('monto');
    const shown = (await call('GET', `/data-imports/${created.id}`)).body.data;
    expect(shown.outputTables[0].columns).toEqual([
      { name: 'id', type: 'BIGINT' },
      { name: 'monto', type: 'BIGINT', unfitValues: 2 },
    ]);
    const [table] = await storedTables(created.id);
    expect(await parquetRows(table.s3Key, 'monto::VARCHAR AS monto')).toEqual([{ monto: '2' }, { monto: null }, { monto: null }]);
  });

  it('counts a chosen range without data as a sheet left out', async () => {
    const created = await uploadSheets({ Ventas: XLSX.utils.aoa_to_sheet([['id'], [1]]), Costos: XLSX.utils.aoa_to_sheet([['id'], [2]]) });
    const sheets = [
      { sheetName: 'Ventas', hasHeader: true, range: { startRow: 50, endRow: 60, startCol: 0, endCol: 1 } },
      { sheetName: 'Costos', hasHeader: true },
    ];
    await prisma.dataImport.update({ where: { id: created.id }, data: { config: { sheets } } });

    const runId = await newRun(created.id);
    await ended(runId);

    expect((await call('GET', `/data-imports/runs/${runId}`)).body.data.progress).toMatchObject({ status: 'completed', sheetsWithoutData: 1 });
    expect((await storedTables(created.id)).map((table) => table.tableName)).toEqual(['costos']);
  });

  it.each([
    ['This file has no data to import.', undefined],
    ['The chosen sheets have no data to import.', { sheets: [{ sheetName: 'Ventas', hasHeader: true }] }],
  ])('fails with no_table_converted when there is no data: %s', async (errorMessage, config) => {
    const { id: importId } = await uploadSheets({ Ventas: formattedSheet(), Costos: formattedSheet() });
    if (config) await prisma.dataImport.update({ where: { id: importId }, data: { config } });

    const runId = await newRun(importId);
    await ended(runId);

    const { data } = (await call('GET', `/data-imports/runs/${runId}`)).body;
    expect(data).toMatchObject({ status: 'failed', errorMessage, progress: { status: 'failed', errorCode: 'no_table_converted' } });
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage });
    expect(filesOf(importId)).toEqual([]);
  });

  // ─── Several watchers ─────────────────────────────────────────────────────

  it('tells every watcher how a cancelled run ended, and whoever attaches later only that', async () => {
    const { id: importId } = await newImport();
    const hold = holdAt('uploading');
    const runId = await newRun(importId);
    await hold.reached();
    const watchers = [stream(runId), stream(runId), stream(runId)];
    await until(() => watchers.every((watcher) => watcher.events().length > 0));

    await call('POST', `/data-imports/runs/${runId}/cancel`);
    await Promise.all(watchers.map((watcher) => watcher.done));
    hold.open();

    const late = stream(runId);
    await late.done;
    for (const watcher of [...watchers, late]) {
      expect(watcher.events().at(-1)).toMatchObject({ type: 'run_error', data: { code: 'cancelled' } });
      expect(watcher.events().filter((event) => event.type === 'run_error')).toHaveLength(1);
    }
    expect(late.events()).toHaveLength(1);
  });

  // ─── Cancel ───────────────────────────────────────────────────────────────

  it.each([
    ['converting', 0],
    ['uploading', 1],
    ['connecting', 3],
  ] as const)('stops a run cancelled while %s', async (phase, uploaded) => {
    const { id: importId } = await newImport();
    const connectionsBefore = await connections();
    const hold = holdAt(phase);
    const runId = await newRun(importId);
    const client = stream(runId);
    await hold.reached();

    const cancelled = await call('POST', `/data-imports/runs/${runId}/cancel`);

    expect([cancelled.status, cancelled.body.data.status]).toEqual([202, 'cancelled']);
    // The run and its import end at once, not when the worker notices
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage: 'Cancelled' });
    await client.done;
    hold.open();
    // Long enough for the worker to go on, if it did not stop
    await sleep(300);

    const { progress } = (await call('GET', `/data-imports/runs/${runId}`)).body.data;
    expect(progress).toMatchObject({ status: 'cancelled', phase });
    expect(progress.steps.map((step: { state: string }) => step.state)).not.toContain('running');
    expect(await runRow(runId)).toMatchObject({ status: 'cancelled', claimToken: null });
    expect(filesOf(importId)).toEqual([]);
    expect(tableUploads).toHaveLength(uploaded);
    expect(await connections()).toBe(connectionsBefore);
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage: 'Cancelled', connectionId: null, outputTables: null });
    const events = client.events();
    expect(events.map((e) => e.type)).not.toContain('run_complete');
    expect(events.at(-1)).toEqual({ type: 'run_error', data: { code: 'cancelled', message: 'Cancelled' }, timestamp: expect.any(String) });
  });

  it('cancels a run that no worker took', async () => {
    const { id: importId } = await newImport();
    // As an older version created it
    const { id: runId } = await prisma.dataImportRun.create({ data: { importId, createdByUserId: userId } });

    expect((await call('POST', `/data-imports/runs/${runId}/cancel`)).status).toBe(202);

    expect((await runRow(runId)).status).toBe('cancelled');
    expect(tableUploads).toHaveLength(0);
  });

  it('stops a run at once while it reads the file', async () => {
    const { id: importId } = await newImport();
    const hold = gate();
    opens.push(hold.open);
    jest.spyOn(service as never, 'localSourceFile').mockImplementation((async () => (await hold.opened, 'not read')) as never);
    const runId = await newRun(importId);

    const cancelled = await call('POST', `/data-imports/runs/${runId}/cancel`);

    expect(cancelled.body.data.progress).toMatchObject({ status: 'cancelled', stepIndex: 1, canRetry: true, canCancel: false });
    expect(cancelled.body.data.progress.steps[0].state).toBe('waiting');
  });

  // ─── The source file ──────────────────────────────────────────────────────

  it('downloads the source file when it is not on this machine any more', async () => {
    const { id: importId } = await newImport();
    const folder = join('/tmp', 'data-imports', importId, 'source');
    await rm(folder, { recursive: true });

    await ended(await newRun(importId));

    expect((await importRow(importId)).status).toBe('ready');
    expect(storage.download).toHaveBeenCalledTimes(1);
    expect(await readdir(folder)).toEqual(['libro.xlsx']);
  });

  it('stops reading when the client of a preview leaves', async () => {
    const { id: importId } = await newImport();
    let signal: AbortSignal | undefined;
    jest.spyOn(ImportFileReader.prototype, 'previewRange').mockImplementation(async (_file, _options, given) => {
      signal = given;
      return new Promise((_, reject) => given!.addEventListener('abort', () => reject(given!.reason)));
    });
    const request = http.request({ port, method: 'POST', path: `/data-imports/${importId}/preview`, headers: { 'content-type': 'application/json' } });
    request.on('error', () => undefined);
    request.end(JSON.stringify({ sheetName: 'Ventas' }));
    await until(() => signal !== undefined);
    expect(signal!.aborted).toBe(false);

    request.destroy();

    await until(() => signal!.aborted);
  });

  it('keeps nothing of an upload whose client left before the file was stored', async () => {
    const left = new AbortController();
    const [imports, stored] = [await prisma.dataImport.count({ where: { createdByUserId: userId } }), sources.size];
    const store = storage.upload.getMockImplementation()!;
    let key = '';
    storage.upload.mockImplementationOnce(async (given, body) => {
      key = given;
      left.abort(new Error('the client left'));
      return store(given, body);
    });

    await expect(service.upload(ventas, userId, left.signal)).rejects.toThrow('the client left');

    expect(await prisma.dataImport.count({ where: { createdByUserId: userId } })).toBe(imports);
    expect(sources.size).toBe(stored);
    await expect(access(join('/tmp', 'data-imports', key.split('/')[1]))).rejects.toThrow('ENOENT');
  });

  it('keeps the import of a client that left while the stored file was read, with what was found in it', async () => {
    const left = new AbortController();
    const preview = ImportFileReader.prototype.preview;
    let recorded: unknown;
    jest.spyOn(ImportFileReader.prototype, 'preview').mockImplementation(async function (this: ImportFileReader, file, ...rest) {
      left.abort(new Error('the client left'));
      recorded = await importRow(file.split('/')[3]);
      return preview.call(this, file, ...rest);
    });

    const { id } = await service.upload(ventas, userId, left.signal);
    importIds.push(id);

    // On record before the look, so that a restart of the API in between loses nothing either
    expect(recorded).toMatchObject({ status: 'draft', parseResult: null });
    expect((await importRow(id)).parseResult).toMatchObject({ type: 'csv', columns: [{ name: 'id' }, { name: 'nombre' }] });
  });

  it('gives a look into a file 40 seconds, and keeps an import that runs without it', async () => {
    const timeout = global.setTimeout;
    // The limit, and nothing else, is over at once
    const limits = jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...rest: []) =>
      timeout(run, ms === 40_000 ? 1 : ms, ...rest)) as typeof setTimeout);

    const created = await service.upload(ventas, userId);
    importIds.push(created.id);
    const { id: workbook } = await newImport(['Ventas']);
    const sheet = await call('POST', `/data-imports/${workbook}/preview`, { sheetName: 'Ventas' });
    limits.mockRestore();

    expect(created.parseResult).toEqual({ type: 'csv', error: expect.any(String), errorCode: 'file_read_too_slow' });
    expect([sheet.status, sheet.body.code]).toEqual([422, 'FILE_READ_TOO_SLOW']);
    for (const id of [created.id, workbook]) {
      expect((await importRow(id)).parseResult).toMatchObject({ errorCode: 'file_read_too_slow' });
      const run = await ended(await newRun(id));
      expect(run.status).toBe('completed');
      expect((await importRow(id)).outputTables).toMatchObject([{ rowCount: id === workbook ? 2 : 1 }]);
    }
  });

  it.each([
    ['file_too_complex', new ImportFileReadError('file_too_complex')],
    ['file_unreadable', new Error('Unsupported ZIP encryption')],
  ])('keeps an upload that could not be read, with the reason %s', async (errorCode, failure) => {
    jest.spyOn(ImportFileReader.prototype, 'preview').mockRejectedValue(failure);

    const created = await service.upload(ventas, userId);
    importIds.push(created.id);

    expect((await importRow(created.id)).parseResult).toEqual({ type: 'csv', error: new ImportFileReadError(errorCode as 'file_unreadable').message, errorCode });
  });

  it('answers 409 to a cancel of a run that ended', async () => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);
    await stream(runId).done;

    const completed = await call('POST', `/data-imports/runs/${runId}/cancel`);

    expect([completed.status, completed.body.code]).toEqual([409, 'IMPORT_RUN_NOT_LIVE']);
    expect((await runRow(runId)).status).toBe('completed');
    expect((await importRow(importId)).status).toBe('ready');

    const hold = holdAt('uploading');
    const next = await newRun(importId);
    await hold.reached();
    await call('POST', `/data-imports/runs/${next}/cancel`);
    const twice = await call('POST', `/data-imports/runs/${next}/cancel`);
    expect([twice.status, twice.body.code]).toEqual([409, 'IMPORT_RUN_NOT_LIVE']);
  });

  it('leaves the next run alone while the cancelled worker is still stopping', async () => {
    const { id: importId } = await newImport();
    const hold = holdAt('uploading');
    const runId = await newRun(importId);
    const old = stream(runId);
    await hold.reached();
    await call('POST', `/data-imports/runs/${runId}/cancel`);
    uploadGate = null;
    const next = await newRun(importId);
    await ended(next);

    // Its upload ends after the next run did, in a folder of its own, which it empties
    hold.open();
    await old.done;
    expect(tableUploads.filter((key) => key.includes(runId))).toHaveLength(1);
    await until(() => !filesOf(importId).some((key) => key.includes(runId)));
    expect((await runRow(next)).status).toBe('completed');
    expect((await importRow(importId)).status).toBe('ready');
    expect(filesOf(importId)).toHaveLength(3);
  });

  // ─── Failures ─────────────────────────────────────────────────────────────

  it('fails with no_table_converted when no table could be converted', async () => {
    const { id: importId } = await newImport();
    // Two columns of one name: no table can be made
    const column = (sourceName: string) => ({ sourceName, outputName: 'dato', outputType: 'VARCHAR', include: true });
    const sheets = ['Ventas', 'Costos', 'Clientes'].map((sheetName) => ({ sheetName, hasHeader: true, columns: [column('id'), column('nombre')] }));
    await prisma.dataImport.update({ where: { id: importId }, data: { config: { sheets } } });
    const hold = holdAt('converting');
    const runId = await newRun(importId);
    await hold.reached();
    const client = stream(runId);
    await until(() => client.events().length > 0);
    hold.open();
    await client.done;

    const message = 'None of the tables of this file could be converted.';
    expect(await runRow(runId)).toMatchObject({ status: 'failed', errorMessage: message, progress: expect.objectContaining({ code: 'no_table_converted' }) });
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage: message });
    expect(client.events().filter((e) => e.type === 'table_error')).toHaveLength(3);
    expect(client.events().at(-1)).toEqual({ type: 'run_error', data: { code: 'no_table_converted', message }, timestamp: expect.any(String) });
    expect(tableUploads).toHaveLength(0);
  });

  it('sends any other failure in the same run_error shape', async () => {
    const { id: importId } = await newImport();
    await prisma.dataImport.update({ where: { id: importId }, data: { config: { sheets: [{ sheetName: 'No existe', hasHeader: true }] } } });
    const runId = await newRun(importId);
    const client = stream(runId);
    await client.done;

    expect(client.events().at(-1)).toEqual({ type: 'run_error', data: { code: 'import_failed', message: "Sheet 'No existe' not found in workbook" }, timestamp: expect.any(String) });
    expect(await runRow(runId)).toMatchObject({ status: 'failed', progress: expect.objectContaining({ code: 'import_failed' }) });
  });

  // ─── The time limit of the read (#948) ────────────────────────────────────

  const tooSlow =
    'Reading this file took more than 30 minutes, so the import was stopped. Split it into smaller files and import each one.';

  /**
   * The reader of the next run is over its limit just as it is asked for the
   * first batch of rows, that is, while converting: its second question.
   */
  function overTheLimitWhileConverting() {
    const limit = 987_654;
    fileReader.runReadLimitMs = limit;
    const timeout = global.setTimeout;
    let asked = 0;
    jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...rest: []) => {
      // Only the limit of a question to the reader is this long
      if (ms !== undefined && ms > limit - 60_000 && ms <= limit && ++asked === 2) {
        run();
        return timeout(() => undefined, 0);
      }
      return timeout(run, ms, ...rest);
    }) as typeof setTimeout);
    return () => asked;
  }

  const localFolderOf = (importId: string, runId: string) => join('/tmp', 'data-imports', importId, 'runs', runId);

  it('fails a run whose read is over the limit, and completes the one that waited behind it', async () => {
    const [slow, next] = [await newImport(['Ventas']), await newImport(['Ventas'])];
    const connectionsBefore = await connections();
    const held = gate();
    opens.push(held.open);
    const read = fileReader.read.bind(fileReader);
    // No worker can start and answer within 1 ms; the run behind keeps the usual limit
    jest.spyOn(fileReader, 'read').mockImplementation((file, source, options, use) =>
      read(
        async () => {
          const path = await file();
          const isSlow = path.includes(slow.id);
          if (isSlow) await held.opened;
          fileReader.runReadLimitMs = isSlow ? 1 : runReadLimitMs;
          return path;
        },
        source,
        options,
        use,
      ),
    );
    const first = await newRun(slow.id);
    const client = stream(first);
    await until(() => client.events().length > 0);
    const second = await newRun(next.id);

    held.open();
    await client.done;

    expect(await ended(first)).toMatchObject({ status: 'failed', errorMessage: tooSlow, progress: expect.objectContaining({ code: 'file_read_too_slow' }) });
    expect((await call('GET', `/data-imports/runs/${first}`)).body.data.progress).toMatchObject({
      status: 'failed',
      errorCode: 'file_read_too_slow',
      canRetry: true,
    });
    expect(client.events().at(-1)).toEqual({ type: 'run_error', data: { code: 'file_read_too_slow', message: tooSlow }, timestamp: expect.any(String) });
    expect(await importRow(slow.id)).toMatchObject({ status: 'failed', errorMessage: tooSlow, connectionId: null });
    expect((await ended(second)).status).toBe('completed');
    expect((await importRow(next.id)).status).toBe('ready');
    expect(filesOf(slow.id)).toEqual([]);
    expect(await connections()).toBe(connectionsBefore + 1);
  });

  it('leaves no files when the limit passes while converting', async () => {
    const { id: importId } = await newImport();
    const connectionsBefore = await connections();
    const asked = overTheLimitWhileConverting();

    const runId = await newRun(importId);
    const run = await ended(runId);

    expect(asked()).toBe(2);
    expect(run).toMatchObject({ status: 'failed', errorMessage: tooSlow, progress: expect.objectContaining({ code: 'file_read_too_slow' }) });
    const { progress } = (await call('GET', `/data-imports/runs/${runId}`)).body.data;
    expect(progress).toMatchObject({ status: 'failed', errorCode: 'file_read_too_slow', stepIndex: 2 });
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage: tooSlow, connectionId: null, outputTables: null });
    await until(() => access(localFolderOf(importId, runId)).then(() => false, () => true));
    expect(tableUploads).toEqual([]);
    expect(filesOf(importId)).toEqual([]);
    expect(await connections()).toBe(connectionsBefore);
  });

  it('stays cancelled when the limit passes after a cancel, and leaves no files', async () => {
    const { id: importId } = await newImport();
    const connectionsBefore = await connections();
    const asked = overTheLimitWhileConverting();
    const prove = JobRecorder.prototype.prove;
    let cancelled: number | undefined;
    // After the worker proved that it holds the run, before it asks for rows
    jest.spyOn(JobRecorder.prototype, 'prove').mockImplementationOnce(async function (this: JobRecorder) {
      await prove.call(this);
      cancelled = (await call('POST', `/data-imports/runs/${runId}/cancel`)).status;
    });

    const runId: string = await newRun(importId);
    await until(() => asked() >= 2);
    await until(() => access(localFolderOf(importId, runId)).then(() => false, () => true));

    expect(cancelled).toBe(202);
    expect(await runRow(runId)).toMatchObject({ status: 'cancelled', claimToken: null });
    const { progress } = (await call('GET', `/data-imports/runs/${runId}`)).body.data;
    expect(progress).toMatchObject({ status: 'cancelled', phase: 'converting' });
    expect(progress.errorCode).not.toBe('file_read_too_slow');
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage: 'Cancelled', connectionId: null, outputTables: null });
    expect(tableUploads).toEqual([]);
    expect(filesOf(importId)).toEqual([]);
    expect(await connections()).toBe(connectionsBefore);
  });

  // ─── Progress ─────────────────────────────────────────────────────────────

  it('writes progress at each phase, and inside a phase at most once a second', async () => {
    const sheets = ['Norte', 'Sur', 'Este', 'Oeste', 'Centro', 'Costa'];
    const { id: importId } = await newImport(sheets);
    await prisma.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS it818_writes (n serial, run_id uuid, status text, progress jsonb, at timestamptz)');
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION it818_log() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
         IF NEW.progress IS DISTINCT FROM OLD.progress THEN
           INSERT INTO it818_writes (run_id, status, progress, at) VALUES (NEW.id, NEW.status::text, NEW.progress, clock_timestamp());
         END IF;
         RETURN NEW;
       END $$`,
    );
    await prisma.$executeRawUnsafe('CREATE TRIGGER it818_log AFTER UPDATE ON data_import_runs FOR EACH ROW EXECUTE FUNCTION it818_log()');
    try {
      // Six uploads of 400 ms: well over a second in one phase, each table well under it
      uploadDelayMs = 400;
      const runId = await newRun(importId);
      await ended(runId);
      const rows = await prisma.$queryRaw<Array<{ status: string; progress: { steps: JobStep[]; rowsDone: number }; at: Date }>>`
        SELECT status, progress, at FROM it818_writes WHERE run_id = ${runId}::uuid ORDER BY n`;

      // Keys, states and counts only
      for (const { progress } of rows) expect(Object.keys(progress).sort()).toEqual(['rowsDone', 'steps']);
      expect([...new Set(rows.map((row) => row.status))]).toEqual(['parsing', 'converting', 'uploading', 'connecting']);
      expect(rows.at(-1)!.progress).toMatchObject({ rowsDone: 12, steps: [{ done: 6, total: 6 }, { done: 6, total: 6 }, { done: 6, total: 6 }, { state: 'done' }] });

      // A write inside a phase: a table was done, and the phase neither started nor ended with it
      const inside = rows.map((row, i) => ({ ...row, since: i ? row.at.getTime() - rows[i - 1].at.getTime() : 0 }))
        .filter((row) => row.progress.steps.some((step) => step.state === 'running' && (step.done ?? 0) > 0));
      for (const write of inside) expect(write.since).toBeGreaterThanOrEqual(950);
      const uploading = inside.filter((row) => row.status === 'uploading');
      expect(uploading.length).toBeGreaterThanOrEqual(1);
      expect(uploading.length).toBeLessThan(sheets.length);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS it818_log ON data_import_runs');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS it818_log()');
      await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS it818_writes');
    }
  });
});
