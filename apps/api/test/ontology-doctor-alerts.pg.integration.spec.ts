/**
 * OD.14 (#582, epic #565): the home item and the email on a new breaking
 * finding, through the real application on a real PostgreSQL that is both the
 * application database and the source warehouse (the benchmark fixture's
 * `knecta_bench` schema). The email channel is a fake registered on the real
 * NotificationsService, the clock of the acknowledgements is replaced and
 * Neo4j is the inert stub of the shared boot helper. No model call.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import request from 'supertest';
import type { Client } from 'pg';
import { bootRealApp, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createFreshDatabase, describeDoctorPg, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/doctor-pg.helper';

const DB = `od_582_doctor_alerts_${process.pid}`;
const WAREHOUSE_SQL = join(__dirname, '../src/benchmarks/packs/knecta-fixture/schema.sql');
const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date('2027-03-10T08:00:00.000Z');
/** The zone the second administrator saved in the settings; the first saved none. */
const SAVED_ZONE = 'America/Mexico_City';
/** The day and the clock time of an instant in a zone, as `Dec 26, 2026` and `09:14`. */
const dayAndTime = (at: Date, timeZone: string) => ({
  day: new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' }).format(at),
  time: new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at),
});
/** Texts that must reach no message, audit row or log line. */
const SENTINELS = ['zzsentinel_question', 'zzsentinel_literal', 'zzsentinel_description'];

describeDoctorPg('Ontology Doctor home item and email on PostgreSQL (OD.14, #582)', () => {
  jest.setTimeout(180_000);

  let real: RealApp;
  let client: Client;
  let prisma: any;
  let runs: any;
  let admin: string;
  let viewer: string;
  let viewerId: string;
  let adminId: string;
  let secondAdminId: string;
  let connectionId: string;
  let model: any;
  let ontologyId: string;
  let clock = T0;

  /** What the fake email channel was asked to send. */
  const sent: any[] = [];
  let delivery: 'ok' | 'throws' | 'hangs' = 'ok';
  const releases: (() => void)[] = [];
  const email = {
    name: 'email' as const,
    enabled: true,
    isEnabled: () => email.enabled,
    send: async (payload: unknown) => {
      sent.push(payload);
      if (delivery === 'throws') throw new Error('mail server refused');
      if (delivery === 'hangs') await new Promise<void>((resolve) => releases.push(resolve));
    },
  };

  const send = (method: 'get' | 'post' | 'put' | 'patch', path: string, token = admin, body?: object) => {
    const call = request(real.app.getHttpServer())[method](`/api/${path}`).set('Authorization', `Bearer ${token}`);
    return body === undefined ? call : call.send(body);
  };
  const data = async (path: string, token = admin) => {
    const res = await send('get', path, token);
    expect({ path, status: res.status }).toEqual({ path, status: 200 });
    return res.body.data;
  };
  const doctor = () => `ontologies/${ontologyId}/doctor`;
  const provider = <T = any>(path: string, name: string): T => real.module.get(require(path)[name], { strict: false });

  const attention = async (token = admin) => {
    const summary = await data('home/summary', token);
    expect(summary.sectionErrors).toEqual([]);
    // The seeded draft concepts have an item of their own
    return summary.attention.filter((a: any) => a.entityId === ontologyId && a.kind !== 'draft_concepts');
  };
  const emailSwitch = async (emailEnabled: boolean) => {
    const res = await send('put', `${doctor()}/schedule`, admin, {
      quickEnabled: true,
      fullEnabled: false,
      onChangeEnabled: true,
      emailEnabled,
    });
    expect(res.status).toBe(200);
  };

  /** A check-up as the schedule or a change starts it, waited for. */
  const automatic = async (trigger: 'schedule' | 'model_change' = 'schedule'): Promise<string> => {
    const { runId } = await runs.startRun(ontologyId, { tier: 'quick', trigger, userId: null });
    await runs.waitForIdle(runId);
    await expectCompleted(runId);
    return runId;
  };
  const manual = async (): Promise<string> => {
    const res = await send('post', `${doctor()}/runs`);
    expect(res.status).toBe(202);
    await runs.waitForIdle(res.body.data.runId);
    await expectCompleted(res.body.data.runId);
    return res.body.data.runId;
  };
  const expectCompleted = async (runId: string) => {
    const run = await prisma.ontologyDoctorRun.findUnique({ where: { id: runId } });
    expect({ status: run.status, errorCode: run.errorCode }).toEqual({ status: 'completed', errorCode: null });
  };
  const breakingOf = (runId: string) =>
    prisma.ontologyDoctorFinding.findMany({ where: { runId, severity: 'breaking', causedBy: null }, orderBy: { code: 'asc' } });

  /** The second line of a message about a run, without a saved zone and in {@link SAVED_ZONE}. */
  const checkedLines = async (runId: string) => {
    const { finishedAt } = await prisma.ontologyDoctorRun.findUniqueOrThrow({ where: { id: runId } });
    const utc = dayAndTime(finishedAt, 'UTC');
    const local = dayAndTime(finishedAt, SAVED_ZONE);
    // The UTC day is named only when it is not the local one
    const utcPart = local.day === utc.day ? utc.time : `${utc.day}, ${utc.time}`;
    return {
      utc: `Checked ${utc.day}, ${utc.time} UTC.`,
      zoned: `Checked ${local.day}, ${local.time} ${SAVED_ZONE} (${utcPart} UTC).`,
    };
  };

  const warehouse = (statement: string) => client.query(statement);
  const renameStoreId = () => warehouse('ALTER TABLE knecta_bench.orders RENAME COLUMN store_id TO shop_id');

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, {});
    client = await openClient(DB);
    const { DOCTOR_CLOCK } = require('../src/ontologies/doctor/doctor-clock');
    real = await bootRealApp({ providers: [{ provide: DOCTOR_CLOCK, useValue: () => clock }] });
    // The testing module drops all but error lines; the log checks need what the API writes
    const { ConsoleLogger, Logger } = require('@nestjs/common');
    Logger.overrideLogger(new ConsoleLogger());
    provider('../src/notifications/notifications.service', 'NotificationsService').registerChannel(email);
    prisma = provider('../src/prisma/prisma.service', 'PrismaService');
    runs = provider('../src/ontologies/doctor/doctor-run.service', 'DoctorRunService');
    const auth = provider('../src/auth/auth.service', 'AuthService');

    const signIn = async (address: string, displayName: string, role: string) => {
      const found = await prisma.role.findUnique({ where: { name: role } });
      const user = await prisma.user.create({
        data: { email: address, displayName, userRoles: { create: { roleId: found.id } } },
        include: { userRoles: { include: { role: true } } },
      });
      return { id: user.id as string, token: (await auth.generateTokens(user)).accessToken as string };
    };
    ({ id: adminId, token: admin } = await signIn('lucia@example.com', 'Lucía Fernández', 'admin'));
    ({ id: secondAdminId } = await signIn('carlos@example.com', 'Carlos Mendoza', 'admin'));
    await prisma.userSettings.upsert({
      where: { userId: secondAdminId },
      create: { userId: secondAdminId, value: { timeZone: SAVED_ZONE } },
      update: { value: { timeZone: SAVED_ZONE } },
    });
    const gone = await signIn('elena@example.com', 'Elena Vargas', 'admin');
    await prisma.user.update({ where: { id: gone.id }, data: { isActive: false } });
    await signIn('diego@example.com', 'Diego Ramírez', 'contributor');
    ({ id: viewerId, token: viewer } = await signIn('mateo@example.com', 'Mateo García', 'viewer'));

    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = (
      await prisma.dataConnection.create({
        data: {
          name: 'bench',
          dbType: 'postgresql',
          host: pgSettings.host,
          port: pgSettings.port,
          databaseName: DB,
          username: pgSettings.user,
          encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
          createdByUserId: adminId,
        },
      })
    ).id;
    model = require('../src/benchmarks/packs/knecta-fixture/osi-model').buildOsiModel();
    model.semantic_model[0].description = SENTINELS[2];
    // Give the model the warehouse's column types, so the check-up can compare them
    await client.query(readFileSync(WAREHOUSE_SQL, 'utf8'));
    const { rows } = await client.query(
      `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'knecta_bench'`,
    );
    const types = new Map(rows.map((r) => [`${r.table_name}.${r.column_name}`, r.data_type as string]));
    const { setKnectaValues } = require('../src/semantic-models/agent/osi/knecta-extensions');
    for (const dataset of model.semantic_model[0].datasets) {
      for (const field of dataset.fields ?? []) {
        const type = types.get(`${String(dataset.source).split('.').pop()}.${field.name}`);
        if (type) setKnectaValues(field, { data_type: type });
      }
    }
  });

  beforeEach(async () => {
    clock = T0;
    delivery = 'ok';
    email.enabled = true;
    sent.length = 0;
    await client.query(readFileSync(WAREHOUSE_SQL, 'utf8'));
    await prisma.ontology.deleteMany();
    await prisma.semanticModel.deleteMany();
    const semantic = await prisma.semanticModel.create({
      data: { name: 'retail', connectionId, databaseName: DB, sources: { create: { key: 'main', connectionId, databaseName: DB, position: 0 } }, status: 'ready', model, createdByUserId: adminId },
    });
    const { hashSemanticModel } = require('../src/semantic-models/utils/semantic-model-hash');
    ontologyId = (
      await prisma.ontology.create({
        data: {
          name: 'Commercial operations',
          semanticModelId: semantic.id,
          status: 'ready',
          sourceModelHash: hashSemanticModel(model),
          createdByUserId: adminId,
        },
      })
    ).id;
    await provider('../src/ontologies/business/business-seed.service', 'BusinessSeedService').seedAtCreation(ontologyId, adminId);
    await prisma.ontologyBusinessModel.updateMany({ data: { projectionStale: false } });
    await prisma.dataAgentVerifiedQuery.create({
      data: {
        ontologyId,
        question: SENTINELS[0],
        sql: `SELECT o.store_id, '${SENTINELS[1]}' AS note FROM knecta_bench.orders o`,
      },
    });
    await prisma.auditEvent.deleteMany();
  });

  afterEach(async () => {
    for (const release of releases.splice(0)) release();
    await runs.onModuleDestroy();
  });

  afterAll(async () => {
    await real?.close();
    await client?.end();
    await dropDatabase(DB);
  });

  async function expectNoSentinel(): Promise<void> {
    const audit = JSON.stringify(await prisma.auditEvent.findMany());
    for (const sentinel of SENTINELS) {
      expect(JSON.stringify(sent)).not.toContain(sentinel);
      expect(audit).not.toContain(sentinel);
      expect(real.output.text).not.toContain(sentinel);
    }
  }

  it('tells the administrators once, shows the home item and follows acknowledgements and the repair', async () => {
    await emailSwitch(true);
    expect((await data(`${doctor()}/schedule`)).emailAvailable).toBe(true);
    await automatic();
    expect(sent).toEqual([]);
    expect(await attention()).toEqual([]);

    // The source breaks
    await renameStoreId();
    const broken = await automatic();
    const breaking = await breakingOf(broken);
    expect(breaking.length).toBeGreaterThan(0);
    const codes = [...new Set(breaking.map((f: any) => f.code))].sort().join(', ');
    const lines = await checkedLines(broken);
    const message = (userId: string, checked: string) => ({
      title: 'Ontology Doctor: Commercial operations needs treatment',
      body: `New breaking findings: ${breaking.length} (${codes})\n${checked}`,
      module: 'ontologies',
      severity: 'error',
      clickUrl: `http://localhost:8319/ontologies/${ontologyId}?section=doctor`,
      userId,
    });
    expect([...sent].sort((a, b) => a.userId.localeCompare(b.userId))).toEqual(
      [message(adminId, lines.utc), message(secondAdminId, lines.zoned)].sort((a, b) => a.userId.localeCompare(b.userId)),
    );

    // Nothing new: neither a repeat run nor a manual one sends
    sent.length = 0;
    await automatic();
    await automatic('model_change');
    await manual();
    expect(sent).toEqual([]);

    // Home, for a reader and a writer; "out of date" gives way to the Doctor item
    await prisma.ontology.update({ where: { id: ontologyId }, data: { sourceModelHash: 'stale' } });
    const item = {
      kind: 'ontology_needs_treatment',
      severity: 'error',
      entityId: ontologyId,
      entityName: 'Commercial operations',
      at: expect.any(String),
      count: breaking.length,
    };
    // A reader sees it only for an ontology shared with them (ACC.7, #1381)
    expect(await attention(viewer)).toEqual([]);
    const shared = await send('put', `ontologies/${ontologyId}/access`, admin, { subject: { kind: 'user', id: viewerId }, level: 'use' });
    expect(shared.status).toBe(200);
    expect(await attention(viewer)).toEqual([item]);
    expect(await attention()).toEqual([item]);

    // Every breaking finding acknowledged: no item; it is back when that ends
    for (const f of breaking) {
      expect((await send('put', `${doctor()}/acknowledgements/${f.fingerprint}`, admin, { days: 7 })).status).toBe(200);
    }
    expect(await attention(viewer)).toEqual([]);
    expect((await attention()).map((a: any) => a.kind)).toContain('ontology_out_of_date');
    clock = new Date(T0.getTime() + 7 * DAY_MS);
    expect(await attention(viewer)).toEqual([item]);

    // Switched off: hidden. A hidden item is not a repair
    const off = await send('patch', 'system-settings', admin, { ontologyDoctor: { enabled: false } });
    expect(off.status).toBe(200);
    expect(await attention(viewer)).toEqual([]);
    expect((await send('patch', 'system-settings', admin, { ontologyDoctor: { enabled: true } })).status).toBe(200);
    expect(await attention(viewer)).toEqual([item]);

    // Repaired: the latest run decides
    await warehouse('ALTER TABLE knecta_bench.orders RENAME COLUMN shop_id TO store_id');
    await automatic();
    expect(await attention(viewer)).toEqual([]);
    expect(sent).toEqual([]);
    await expectNoSentinel();
  });

  it('sends on a first run, and not for a finding a manual run found before', async () => {
    await emailSwitch(true);
    await renameStoreId();
    await automatic();
    expect(sent).toHaveLength(2);

    sent.length = 0;
    await prisma.ontologyDoctorRun.deleteMany();
    await manual();
    await automatic();
    expect(sent).toEqual([]);
  });

  it('does not tell about an acknowledged finding', async () => {
    await emailSwitch(true);
    await renameStoreId();
    const found = await manual();
    for (const f of await breakingOf(found)) {
      expect((await send('put', `${doctor()}/acknowledgements/${f.fingerprint}`, admin, { days: 7 })).status).toBe(200);
    }
    // Without an earlier run every finding would be new
    await prisma.ontologyDoctorRun.deleteMany();
    await automatic();
    expect(sent).toEqual([]);
  });

  it.each([
    ['the switch of the ontology is off', async () => emailSwitch(false)],
    ['the email channel is disabled', async () => {
      await emailSwitch(true);
      email.enabled = false;
    }],
  ])('sends nothing while %s', async (_name, arrange) => {
    await arrange();
    await renameStoreId();
    const runId = await automatic();
    expect((await breakingOf(runId)).length).toBeGreaterThan(0);
    expect((await data(`${doctor()}/schedule`)).emailAvailable).toBe(email.enabled);
    expect(sent).toEqual([]);
  });

  it('completes the run when the channel throws', async () => {
    await emailSwitch(true);
    await renameStoreId();
    delivery = 'throws';
    await automatic();
    expect(sent).toHaveLength(2);
    expect(real.output.text).toContain(`Notification channel 'email' failed (module=ontologies, user=${adminId})`);
    await expectNoSentinel();
  });

  it('has the run completed while the channel hangs, and ends it after the limit', async () => {
    await emailSwitch(true);
    await renameStoreId();
    delivery = 'hangs';
    const { runId } = await runs.startRun(ontologyId, { tier: 'quick', trigger: 'schedule', userId: null });
    let idle = false;
    const ended = runs.waitForIdle(runId).then(() => (idle = true));
    const until = Date.now() + 30_000;
    while (sent.length < 2 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    const startedSending = Date.now();
    expect(sent).toHaveLength(2);
    await expectCompleted(runId);
    expect(idle).toBe(false);

    await ended;
    // ALERT_WAIT_MS, with room for a slow machine
    expect(Date.now() - startedSending).toBeGreaterThan(8_000);
    expect(Date.now() - startedSending).toBeLessThan(20_000);
    expect(real.output.text).toContain('still sending');
    await expectCompleted(runId);
  });
});
