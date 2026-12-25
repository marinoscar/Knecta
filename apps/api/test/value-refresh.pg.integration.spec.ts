/**
 * #825 on a real PostgreSQL: the stored progress and end of a value index
 * refresh. A "process" here is its own ValueIndexService (with its own job
 * runner) on its own PrismaClient; only the warehouse is a fake.
 *
 * Opt-in: runs only when VALUE_REFRESH_IT_DATABASE names a database with all
 * migrations applied, used by nothing else while this spec runs (a sweep looks
 * at every refresh in it, and the value index switch is turned off in it)
 * (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER / POSTGRES_PASSWORD).
 * It deletes what it creates.
 *   VALUE_REFRESH_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js 'value-refresh\.pg'
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { DiscoveryService } from '../src/discovery/discovery.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';
import { VALUE_REFRESH } from '../src/ontologies/value-index/value-refresh';
import type { PrismaService } from '../src/prisma/prisma.service';
import { SystemSettingsService } from '../src/settings/system-settings/system-settings.service';

const database = process.env.VALUE_REFRESH_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

/** Stands in every warehouse value and warehouse error message. */
const SECRET = 'VALOR_SECRETO';
const FIELDS = 6;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

describeIfDb('Value index refresh (PostgreSQL integration, #825)', () => {
  jest.setTimeout(30_000);

  const clients: PrismaClient[] = [];
  const logLines: string[] = [];
  let processes: ValueIndexService[] = [];
  let db: PrismaClient;
  const userId = randomUUID();
  let connectionId: string;
  const models: string[] = [];
  const ontologies: string[] = [];

  /** Runs before the answer of the n-th read of values (from 1); may wait or throw. */
  let beforeRead: (n: number) => Promise<void> | void;
  let reads = 0;
  const warehouse = {
    getColumnStats: async () => ({ data: { distinctCount: 2 } }),
    getDistinctColumnValues: async () => {
      await beforeRead(++reads);
      return [`${SECRET} uno`, `${SECRET} dos`];
    },
  } as unknown as DiscoveryService;

  /** Holds the worker before its n-th read until `open`. */
  function holdAtRead(n: number) {
    const reached = gate();
    const release = gate();
    beforeRead = async (read) => {
      if (read !== n) return;
      reached.open();
      await release.opened;
    };
    return { reached: reached.opened, open: release.open };
  }

  function proc(n: number) {
    const prisma = clients[n % clients.length] as unknown as PrismaService;
    const settings = new SystemSettingsService(prisma);
    const service = new ValueIndexService(prisma, warehouse, settings);
    processes.push(service);
    return service;
  }
  const jobsOf = (s: ValueIndexService) => (s as unknown as { jobs: import('../src/common/jobs/job-runner').JobRunner }).jobs;
  const idle = async (s: ValueIndexService, id: string) => {
    while (s.isRunning(id)) await pause(10);
  };

  async function makeOntology({ sources = true } = {}) {
    const field = (i: number) => ({
      name: `campo_${i}`,
      expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `campo_${i}` }] },
      ai_context: { data_type: 'varchar' },
    });
    const model = await db.semanticModel.create({
      data: {
        name: `values-it-${randomUUID()}`,
        status: 'ready',
        model: {
          semantic_model: [
            { name: 'm', datasets: [{ name: 'ventas', source: 'db.public.ventas', primary_key: ['id'], fields: Array.from({ length: FIELDS }, (_, i) => field(i)) }] },
          ],
        },
        ...(sources && { sources: { create: { key: 'db', connectionId, databaseName: 'db', position: 0 } } }),
      },
    });
    models.push(model.id);
    const { id } = await db.ontology.create({ data: { name: `values-it-${randomUUID()}`, semanticModelId: model.id, status: 'ready' } });
    ontologies.push(id);
    return id;
  }
  const readRow = (ontologyId: string) => db.ontologyValueRefresh.findUnique({ where: { ontologyId } });
  const storedValues = (ontologyId: string) => db.ontologyFieldValue.count({ where: { ontologyId } });

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logLines.push(args.map(String).join(' ')));
    }
    clients.push(new PrismaClient({ datasourceUrl }), new PrismaClient({ datasourceUrl }));
    db = new PrismaClient({ datasourceUrl });
    await db.user.create({ data: { id: userId, email: `${userId}@example.test`, displayName: 'Lucía Herrera' } });
    connectionId = (await db.dataConnection.create({ data: { name: `values-it-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
  });

  beforeEach(() => {
    reads = 0;
    beforeRead = () => undefined;
  });

  afterEach(async () => {
    await Promise.all(processes.splice(0).map((s) => jobsOf(s).shutdown()));
    await db.ontology.deleteMany({ where: { id: { in: ontologies } } });
  });

  afterAll(async () => {
    if (db) {
      await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
      await db.semanticModel.deleteMany({ where: { id: { in: models } } });
      await db.dataConnection.deleteMany({ where: { id: connectionId } });
      await db.user.deleteMany({ where: { id: userId } });
      await db.$disconnect();
    }
    await Promise.all(clients.map((c) => c.$disconnect()));
    jest.restoreAllMocks();
  });

  it('shows the progress and then the outcome to another process', async () => {
    const id = await makeOntology();
    const [a, b] = [proc(0), proc(1)];
    // Six counted (3 of 6), three of six read (4 of 6), the fourth is held
    const held = holdAtRead(4);
    await a.refresh(id, userId);
    await held.reached;

    let status = await b.getStatus(id);
    for (let i = 0; i < 100 && status.refresh?.steps[0].done !== 4; i++) {
      await pause(50);
      status = await b.getStatus(id);
    }
    expect(status).toMatchObject({
      state: 'running',
      progress: { fieldsDone: 4, fieldsTotal: FIELDS },
      refresh: {
        kind: VALUE_REFRESH,
        status: 'running',
        percent: 66,
        steps: [{ key: 'index_fields', state: 'running', done: 4, total: FIELDS }],
        startedBy: { id: userId, name: 'Lucía Herrera' },
        canRetry: false,
      },
    });

    held.open();
    await idle(a, id);
    const end = await b.getStatus(id);
    expect(end).toMatchObject({
      state: 'idle',
      progress: null,
      refresh: { status: 'completed', percent: 100, errorCode: null, finishedAt: expect.any(String) },
      fieldsIndexed: FIELDS,
    });
    expect(await readRow(id)).toMatchObject({ fieldsIndexed: FIELDS, fieldsSkipped: 0, valuesStored: 2 * FIELDS, claimToken: expect.any(String) });
  });

  it('lets one of four simultaneous starts win; the others get 409 VALUE_INDEX_REFRESHING', async () => {
    const id = await makeOntology();
    const held = holdAtRead(1);
    const all = [proc(0), proc(1), proc(0), proc(1)];
    const results = await Promise.allSettled(all.map((s) => s.refresh(id, userId)));
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(lost).toHaveLength(3);
    for (const { reason } of lost) expect(reason).toMatchObject({ status: 409, response: { code: 'VALUE_INDEX_REFRESHING' } });
    held.open();
    await Promise.all(all.map((s) => idle(s, id)));
  });

  it('stores a failed refresh and returns it; the next start replaces it', async () => {
    const id = await makeOntology({ sources: false });
    const a = proc(0);
    await a.refresh(id, userId);
    await idle(a, id);
    expect((await proc(1).getStatus(id)).refresh).toMatchObject({
      status: 'failed',
      errorCode: 'model_source_missing',
      canRetry: true,
      steps: [{ state: 'failed', errorCode: 'model_source_missing' }],
    });

    await db.semanticModelSource.create({
      data: { semanticModelId: (await db.ontology.findUniqueOrThrow({ where: { id } })).semanticModelId, key: 'db', connectionId, databaseName: 'db', position: 0 },
    });
    await a.refresh(id, userId);
    await idle(a, id);
    expect((await a.getStatus(id)).refresh).toMatchObject({ status: 'completed', errorCode: null });
  });

  it('writes the row for the refresh after a build, with no starter', async () => {
    const id = await makeOntology();
    const a = proc(0);
    await a.scheduleRefresh(id);
    await idle(a, id);
    expect(await readRow(id)).toMatchObject({ status: 'completed', startedByUserId: null });
    expect((await proc(1).getStatus(id)).refresh).toMatchObject({ status: 'completed', startedBy: null });
  });

  it('is ended when another process switches the value index off, and stores no value afterwards', async () => {
    const id = await makeOntology();
    const [a, b] = [proc(0), proc(1)];
    const settings = new SystemSettingsService(clients[1] as unknown as PrismaService);
    const held = holdAtRead(3);
    await a.refresh(id, userId);
    await held.reached;
    expect(await storedValues(id)).toBeGreaterThan(0);
    try {
      await settings.patchSettings({ dataAgent: { valueIndex: { enabled: false } } } as never, userId);
      expect((await b.getStatus(id)).refresh).toMatchObject({ status: 'cancelled', errorCode: null, canRetry: false });
      held.open();
      await idle(a, id);
      expect(await storedValues(id)).toBe(0);
      expect((await b.getStatus(id)).refresh).toMatchObject({ status: 'cancelled' });
    } finally {
      held.open();
      await settings.patchSettings({ dataAgent: { valueIndex: { enabled: true } } } as never, userId);
    }
  });

  it('is ended when another process deletes the ontology, and writes nothing more', async () => {
    const id = await makeOntology();
    const [a, b] = [proc(0), proc(1)];
    const held = holdAtRead(3);
    await a.refresh(id, userId);
    await held.reached;
    const stored = await storedValues(id);

    // What the deletion does: claim the ontology, then stop what runs
    await db.ontology.update({ where: { id }, data: { status: 'deleting' } });
    await b.stop(id);
    expect(await readRow(id)).toMatchObject({ status: 'cancelled', claimToken: null });
    await expect(b.refresh(id, userId)).rejects.toMatchObject({ response: { code: 'ONTOLOGY_DELETING' } });
    await b.scheduleRefresh(id);
    expect(await readRow(id)).toMatchObject({ status: 'cancelled' });

    held.open();
    await idle(a, id);
    expect(await storedValues(id)).toBe(stored);
    await db.ontology.delete({ where: { id } });
    expect(await readRow(id)).toBeNull();
  });

  it('cancels itself when the ontology is being deleted and nobody stopped it', async () => {
    const id = await makeOntology();
    const a = proc(0);
    const held = holdAtRead(3);
    await a.refresh(id, userId);
    await held.reached;
    const stored = await storedValues(id);
    await db.ontology.update({ where: { id }, data: { status: 'deleting' } });
    held.open();
    await idle(a, id);
    expect(await readRow(id)).toMatchObject({ status: 'cancelled', errorCode: null });
    expect(await storedValues(id)).toBe(stored);
  });

  it('ends a refresh without a sign of life as interrupted, and its late worker changes nothing', async () => {
    const id = await makeOntology();
    const [a, b] = [proc(0), proc(1)];
    const held = holdAtRead(3);
    await a.refresh(id, userId);
    await held.reached;
    const stored = await storedValues(id);

    await db.ontologyValueRefresh.update({ where: { ontologyId: id }, data: { heartbeatAt: new Date(0) } });
    await jobsOf(b).sweep(VALUE_REFRESH);
    const interrupted = { status: 'failed', errorCode: 'interrupted', canRetry: true, steps: [{ state: 'failed', errorCode: 'interrupted' }] };
    expect((await b.getStatus(id)).refresh).toMatchObject(interrupted);

    held.open();
    await idle(a, id);
    expect((await b.getStatus(id)).refresh).toMatchObject(interrupted);
    expect(await storedValues(id)).toBe(stored);
  });

  it('gives its refresh back on shutdown, for another process to end', async () => {
    const id = await makeOntology();
    const [a, b] = [proc(0), proc(1)];
    const held = holdAtRead(3);
    await a.refresh(id, userId);
    await held.reached;
    await jobsOf(a).shutdown();
    expect(await readRow(id)).toMatchObject({ status: 'running', claimToken: null });
    held.open();
    await jobsOf(b).sweep(VALUE_REFRESH);
    expect((await b.getStatus(id)).refresh).toMatchObject({ status: 'failed', errorCode: 'interrupted' });
  });

  it('puts no value, field name or warehouse message in its row, a log or an audit row', async () => {
    const id = await makeOntology();
    const a = proc(0);
    beforeRead = (n) => {
      if (n === 2) throw new Error(`invalid input "${SECRET}"`);
    };
    await a.refresh(id, userId);
    await idle(a, id);
    expect(await readRow(id)).toMatchObject({ status: 'completed', fieldsIndexed: FIELDS - 1 });
    expect(await storedValues(id)).toBeGreaterThan(0);

    const row = JSON.stringify(await readRow(id));
    expect(row).not.toContain(SECRET);
    expect(row).not.toMatch(/campo_/);
    const audits = await db.auditEvent.findMany();
    expect(JSON.stringify(audits)).not.toContain(SECRET);
    // Every log line of the whole run
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(SECRET);
  });
});
