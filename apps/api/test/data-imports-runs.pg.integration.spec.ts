/**
 * #818: a data import outlives its connection, Cancel stops it, one run is live
 * at a time and a failure has one shape. Real PostgreSQL, real HTTP server, real
 * Excel reading and Parquet writing; only the object storage is fake.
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
import { rm } from 'fs/promises';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { join } from 'path';
import * as XLSX from 'xlsx';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../src/auth/guards/permissions.guard';
import { RolesGuard } from '../src/auth/guards/roles.guard';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { DataImportsStreamController } from '../src/data-imports/data-imports-stream.controller';
import { DataImportsController } from '../src/data-imports/data-imports.controller';
import { DataImportsParser } from '../src/data-imports/data-imports.parser';
import { DataImportsService } from '../src/data-imports/data-imports.service';
import { LiveImportRunsService } from '../src/data-imports/live-import-runs.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const database = process.env.DATA_IMPORT_RUNS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

jest.setTimeout(60000);

type Phase = 'parsing' | 'converting' | 'uploading' | 'connecting';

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
  const importIds: string[] = [];

  /** Keys of the Parquet uploads that were started. */
  let tableUploads: string[] = [];
  let uploadGate: Promise<void> | null = null;
  let uploadDelayMs = 0;
  const storage = {
    upload: jest.fn(async (key: string, body: NodeJS.ReadableStream) => {
      for await (const _chunk of body);
      if (!key.includes('/tables/')) return;
      tableUploads.push(key);
      if (uploadDelayMs) await sleep(uploadDelayMs);
      if (uploadGate) await uploadGate;
    }),
    deleteByPrefix: jest.fn(async () => 0),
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
    service = new DataImportsService(db, { get: () => undefined } as never, storage as never, new DataImportsParser(), new LiveImportRunsService(db));
    const signedIn = {
      canActivate: (context: { switchToHttp(): { getRequest(): { user?: unknown } } }) => {
        context.switchToHttp().getRequest().user = { id: userId };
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
   * Stops the worker inside a phase until `open`: inside the first upload for
   * `uploading`, just after the phase is written for the others.
   */
  function holdAt(phase: Phase) {
    const held = gate();
    opens.push(held.open);
    let inside = false;
    if (phase === 'uploading') {
      uploadGate = held.opened;
    } else {
      const target = service as unknown as { updateLiveRun(client: unknown, runId: string, data: { status?: string }): Promise<void> };
      const write = target.updateLiveRun.bind(service);
      jest.spyOn(target, 'updateLiveRun').mockImplementation(async (client, runId, data) => {
        await write(client, runId, data);
        if (data.status !== phase) return;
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
    const runId = await newRun(importId);
    const hold = holdAt('uploading');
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

  it('refuses a second stream with a JSON 409, and shows the live run on the import', async () => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);
    const hold = holdAt('uploading');
    const first = stream(runId);
    await hold.reached();

    const second = await call('POST', `/data-imports/runs/${runId}/stream`);

    expect(second.status).toBe(409);
    expect(second.body.code).toBe('IMPORT_RUN_ALREADY_EXECUTING');
    const shown = (await call('GET', `/data-imports/${importId}`)).body.data;
    expect(shown.liveRun).toMatchObject({ id: runId, status: 'uploading' });
    expect(shown.liveRun).not.toHaveProperty('claimToken');
    expect(shown.liveRun).not.toHaveProperty('heartbeatAt');
    hold.open();
    await first.done;
    expect((await call('GET', `/data-imports/${importId}`)).body.data.liveRun).toBeNull();
  });

  // ─── Without a browser ────────────────────────────────────────────────────

  it.each(['converting', 'uploading'] as const)('completes when the client leaves while %s', async (phase) => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);
    const hold = holdAt(phase);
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

  it('runs with nobody listening', async () => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);

    expect(await service.claimRun(runId)).toBe(true);
    await service.executeImport(runId);

    expect((await runRow(runId)).status).toBe('completed');
    expect((await importRow(importId)).status).toBe('ready');
  });

  // ─── Cancel ───────────────────────────────────────────────────────────────

  it.each([
    ['converting', 0],
    ['uploading', 1],
    ['connecting', 3],
  ] as const)('stops a run cancelled while %s', async (phase, uploaded) => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);
    const connectionsBefore = await connections();
    const hold = holdAt(phase);
    const client = stream(runId);
    await hold.reached();

    const cancelled = await call('POST', `/data-imports/runs/${runId}/cancel`);

    expect([cancelled.status, cancelled.body.data.status]).toEqual([202, 'cancelled']);
    // The run and its import end at once, not when the worker notices
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage: 'Cancelled' });
    hold.open();
    await client.done;

    expect(await runRow(runId)).toMatchObject({ status: 'cancelled', progress: expect.objectContaining({ phase }) });
    expect(tableUploads).toHaveLength(uploaded);
    expect(await connections()).toBe(connectionsBefore);
    expect(await importRow(importId)).toMatchObject({ status: 'failed', errorMessage: 'Cancelled', connectionId: null, outputTables: null });
    const events = client.events();
    const phases = ['parsing', 'converting', 'uploading', 'connecting'];
    expect(events.filter((e) => e.type === 'phase_start').map((e) => e.data.phase)).toEqual(phases.slice(0, phases.indexOf(phase) + 1));
    expect(events.map((e) => e.type)).not.toContain('run_complete');
    expect(events.at(-1)).toEqual({ type: 'run_error', data: { code: 'cancelled', message: 'Cancelled' }, timestamp: expect.any(String) });
  });

  it('cancels a run that no worker took', async () => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);

    expect((await call('POST', `/data-imports/runs/${runId}/cancel`)).status).toBe(202);

    expect((await runRow(runId)).status).toBe('cancelled');
    expect((await call('POST', `/data-imports/runs/${runId}/stream`)).status).toBe(400);
    expect(tableUploads).toHaveLength(0);
  });

  it('answers 409 to a cancel of a run that ended', async () => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);
    await stream(runId).done;

    const completed = await call('POST', `/data-imports/runs/${runId}/cancel`);

    expect([completed.status, completed.body.code]).toEqual([409, 'IMPORT_RUN_NOT_LIVE']);
    expect((await runRow(runId)).status).toBe('completed');
    expect((await importRow(importId)).status).toBe('ready');

    const next = await newRun(importId);
    await call('POST', `/data-imports/runs/${next}/cancel`);
    const twice = await call('POST', `/data-imports/runs/${next}/cancel`);
    expect([twice.status, twice.body.code]).toEqual([409, 'IMPORT_RUN_NOT_LIVE']);
  });

  it('leaves the next run alone while the cancelled worker is still stopping', async () => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);
    const hold = holdAt('uploading');
    const old = stream(runId);
    await hold.reached();
    await call('POST', `/data-imports/runs/${runId}/cancel`);
    const next = await newRun(importId);

    hold.open();
    await old.done;

    expect(tableUploads).toHaveLength(1);
    expect((await runRow(next)).status).toBe('pending');
    expect((await importRow(importId)).status).toBe('pending');
    uploadGate = null;
    await stream(next).done;
    expect((await runRow(next)).status).toBe('completed');
  });

  // ─── Failures ─────────────────────────────────────────────────────────────

  it('fails with no_table_converted when no table could be converted', async () => {
    const { id: importId } = await newImport();
    const runId = await newRun(importId);
    jest.spyOn(DataImportsParser.prototype, 'prepareForParquet').mockImplementation(() => {
      throw new Error('bad column');
    });
    const client = stream(runId);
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
    const runId = await newRun(importId);
    jest.spyOn(DataImportsParser.prototype, 'parseExcelRange').mockImplementation(() => {
      throw new Error('unreadable sheet');
    });
    const client = stream(runId);
    await client.done;

    expect(client.events().at(-1)).toEqual({ type: 'run_error', data: { code: 'import_failed', message: 'unreadable sheet' }, timestamp: expect.any(String) });
    expect(await runRow(runId)).toMatchObject({ status: 'failed', progress: expect.objectContaining({ code: 'import_failed' }) });
  });

  // ─── Progress ─────────────────────────────────────────────────────────────

  it('writes progress at each phase, and inside a phase at most once a second', async () => {
    const sheets = ['Norte', 'Sur', 'Este', 'Oeste', 'Centro', 'Costa'];
    const { id: importId } = await newImport(sheets);
    const runId = await newRun(importId);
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
      await stream(runId).done;
      const writes = await prisma.$queryRaw<Array<{ status: string; progress: any; at: Date }>>`
        SELECT status, progress, at FROM it818_writes WHERE run_id = ${runId}::uuid ORDER BY n`;

      for (const { progress } of writes) expect(Object.keys(progress).sort()).toEqual(['phase', 'rowsDone', 'tablesDone', 'tablesTotal']);
      expect([...new Set(writes.map((w) => w.progress.phase))]).toEqual(['parsing', 'converting', 'uploading', 'connecting']);
      expect(writes.at(-1)).toMatchObject({ status: 'completed', progress: { phase: 'connecting', tablesDone: 6, tablesTotal: 6, rowsDone: 12 } });

      // A write inside a phase: tables were done, and the run did not end with it
      const inside = writes.map((w, i) => ({ ...w, since: i ? w.at.getTime() - writes[i - 1].at.getTime() : 0 }))
        .filter((w) => w.status !== 'completed' && w.progress.tablesDone > 0);
      for (const write of inside) expect(write.since).toBeGreaterThanOrEqual(950);
      const uploading = inside.filter((w) => w.progress.phase === 'uploading');
      expect(uploading.length).toBeGreaterThanOrEqual(1);
      expect(uploading.length).toBeLessThan(sheets.length);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS it818_log ON data_import_runs');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS it818_log()');
      await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS it818_writes');
    }
  });
});
