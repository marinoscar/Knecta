/**
 * OD.13 (#581, epic #565) against a real PostgreSQL and the real application:
 * two processes ticking at once start one run per ontology and slot (the start
 * lock), the schedule routes with their permissions and audit, and a model
 * edit and a rebuild that each start one check-up. Neo4j is a stub, the
 * warehouse connection is closed (a run completes and says so) and no model is
 * called.
 *
 * Opt-in: ONTOLOGY_DOCTOR_IT=1. The connection comes from the AUTH_E2E_PG_*
 * variables; the user needs CREATEDB.
 *
 *   ONTOLOGY_DOCTOR_IT=1 npx jest --config ./test/jest.config.js ontology-doctor-schedule.pg -w 1
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import {
  ApiClient,
  RealApp,
  Session,
  bootRealApp,
  createFreshDatabase,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
  seedDatabase,
  useEnvironment,
} from './helpers/auth-pg.helper';
import { fakeGraphFence } from './helpers/graph-fence';

const describeDoctorPg = process.env.ONTOLOGY_DOCTOR_IT === '1' ? describe : describe.skip;

const DB = `od_581_doctor_schedule_${process.pid}`;
const ADMIN = 'ana.hernandez@example.com';
const FIRST_PASSWORD = 'amber-falcon-river-4471';
const OWN_PASSWORD = 'copper-lagoon-mesa-9032';
const PASSWORD = 'violet-harbor-canyon-5518';

/** `HH:mm` twelve hours ago, so the current slot started long before the test and ends long after it. */
const twelveHoursAgo = () => new Date(Date.now() - 12 * 3_600_000).toISOString().slice(11, 16);

async function until<T>(what: string, look: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeDoctorPg('The Doctor schedule on PostgreSQL (OD.13, #581)', () => {
  jest.setTimeout(60_000);

  let real: RealApp;
  let api: ApiClient;
  let db: Client;
  let admin: Session;
  let contributor: Session;
  let viewer: Session;
  let adminId: string;
  let connectionId: string;
  const clients: PrismaClient[] = [];

  const rows = async <T = any>(sql: string, values: unknown[] = []): Promise<T[]> => (await db.query(sql, values)).rows as T[];
  const runsOf = (ontologyId: string) =>
    rows<{ trigger: string; status: string; tier: string; started_by_user_id: string | null }>(
      'SELECT trigger, status, tier, started_by_user_id FROM ontology_doctor_runs WHERE ontology_id = $1 ORDER BY created_at',
      [ontologyId],
    );
  const ended = (ontologyId: string, count: number) =>
    until(`${count} ended run(s)`, async () => {
      const runs = await runsOf(ontologyId);
      return runs.length >= count && runs.every((r) => !['queued', 'running'].includes(r.status)) && runs;
    });
  const scheduleOf = (ontologyId: string) => `/api/ontologies/${ontologyId}/doctor/schedule`;
  const auditOf = (ontologyId: string) =>
    rows<{ actor_user_id: string; meta: any }>(
      `SELECT actor_user_id, meta FROM audit_events WHERE action = 'ontology.doctor_schedule_changed' AND target_id = $1 ORDER BY created_at`,
      [ontologyId],
    );

  async function addModel(): Promise<string> {
    const raw = shopModel();
    validateAndFixModel(raw);
    const id = randomUUID();
    const prisma = clients[0];
    await prisma.semanticModel.create({
      data: { id, name: `od581-${id}`, connectionId, databaseName: 'shop', sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } }, status: 'ready', model: checkOssieDocument(raw).document as any },
    });
    return id;
  }

  async function addOntology(semanticModelId: string): Promise<string> {
    const id = randomUUID();
    await clients[0].ontology.create({ data: { id, name: `od581-${id}`, semanticModelId, status: 'ready', grants: { create: { subject: 'everyone', level: 'edit' } } } });
    return id;
  }

  beforeAll(async () => {
    await createFreshDatabase(DB);
    migrateDatabase(DB);
    seedDatabase(DB);
    useEnvironment(DB, { INITIAL_ADMIN_AUTH: 'password', INITIAL_ADMIN_EMAIL: ADMIN, INITIAL_ADMIN_PASSWORD: FIRST_PASSWORD });
    real = await bootRealApp();
    const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
    Object.assign(real.module.get(NeoOntologyService, { strict: false }), {
      loadGraph: async () => ({ nodeCount: 3, relationshipCount: 1 }),
      embedGraph: async () => ({ total: 3, stored: 3, failed: 0, noProvider: false, errorCode: null }),
      fence: fakeGraphFence(),
      deleteGraph: async () => undefined,
    });

    api = new ApiClient(real.app);
    db = await openClient(DB);
    const url = `postgresql://${pgSettings.user}:${pgSettings.password}@${pgSettings.host}:${pgSettings.port}/${DB}`;
    clients.push(new PrismaClient({ datasourceUrl: url }), new PrismaClient({ datasourceUrl: url }));

    admin = await api.signIn(ADMIN, FIRST_PASSWORD);
    expect((await api.as(admin).post('/api/auth/password/change', { newPassword: OWN_PASSWORD })).status).toBe(204);
    admin = await api.renew(admin);
    const signUp = async (email: string, role: string) => {
      expect((await api.as(admin).post('/api/users', { email, role, password: PASSWORD, mustChange: false })).status).toBe(201);
      return api.signIn(email, PASSWORD);
    };
    contributor = await signUp('carlos.mendoza@example.com', 'contributor');
    viewer = await signUp('valentina.ortiz@example.com', 'viewer');
    adminId = (await rows<{ id: string }>('SELECT id FROM users WHERE email = $1', [ADMIN]))[0].id;

    const connection = await clients[0].dataConnection.create({
      data: { name: 'od581-closed', dbType: 'postgresql', host: '127.0.0.1', port: 1, databaseName: 'shop', username: 'reader' } as any,
    });
    connectionId = connection.id;
  }, 240_000);

  afterAll(async () => {
    await Promise.all(clients.map((c) => c.$disconnect()));
    await db?.end();
    await real?.close();
    await dropDatabase(DB);
  });

  describe('two processes ticking at once', () => {
    /** The task and run engine of one API process, on its own database sessions. */
    function processOn(prisma: PrismaClient) {
      const { DoctorScheduleTask } = require('../src/ontologies/doctor/doctor-schedule.task');
      const { DoctorRunService } = require('../src/ontologies/doctor/doctor-run.service');
      const { DoctorPipeline } = require('../src/ontologies/doctor/doctor-pipeline.service');
      const { SystemSettingsService } = require('../src/settings/system-settings/system-settings.service');
      const settings = real.module.get(SystemSettingsService, { strict: false });
      const current = async () => {
        const all = await settings.getSettings();
        return { ...all, ontologyDoctor: { ...all.ontologyDoctor, schedule: { ...all.ontologyDoctor.schedule, quickTime: slotTime, quickTimeZone: 'UTC' } } };
      };
      const own = { getSettings: current };
      const runs = new DoctorRunService(prisma, own, real.module.get(DoctorPipeline, { strict: false }));
      return new DoctorScheduleTask(prisma, own, runs);
    }
    const slotTime = twelveHoursAgo();
    let ontologies: string[];
    let skipped: string[];

    beforeAll(async () => {
      const model = await addModel();
      ontologies = [await addOntology(model), await addOntology(model), await addOntology(model)];
      skipped = [await addOntology(model), await addOntology(model)];
      await clients[0].benchmarkSuiteInstall.create({ data: { suiteKey: 'od581-built-in', suiteVersion: '1', ontologyId: skipped[0] } });
      await clients[0].benchmarkSuiteInstall.create({ data: { suiteKey: 'od581-generated', suiteVersion: '1', generatedOntologyId: skipped[1] } });
    });

    afterAll(async () => {
      // Later tests tick nothing: leave no ontology of this block behind
      await rows('DELETE FROM benchmark_suite_installs');
      await rows('DELETE FROM ontologies WHERE id = ANY($1)', [[...ontologies, ...skipped]]);
    });

    it('start one run per ontology and slot, also when the first run has ended before the second looks', async () => {
      // Hold the start lock of every ontology, so both ticks have looked before either may start
      const holder = await openClient(DB);
      try {
        await holder.query('BEGIN');
        for (const id of ontologies) await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`ontology_doctor:${id}`]);
        const ticks = Promise.all(clients.map((c) => processOn(c).tick()));
        // Two processes, two workers each, all waiting for a lock; nothing has started
        await until('both ticks to wait for the lock', async () => {
          const [{ waiting }] = await rows<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
          );
          return waiting === 4;
        });
        expect(await rows('SELECT 1 FROM ontology_doctor_runs WHERE ontology_id = ANY($1)', [ontologies])).toEqual([]);
        await holder.query('COMMIT');

        const results = await ticks;
        expect(results.map((r) => r.status)).toEqual(['done', 'done']);
        expect(results[0].started + results[1].started).toBe(3);
      } finally {
        await holder.end();
      }
      for (const id of ontologies) {
        expect(await runsOf(id)).toEqual([{ trigger: 'schedule', status: 'completed', tier: 'quick', started_by_user_id: null }]);
      }
    });

    it('a later tick in the same slot starts nothing, and no tick runs a benchmark ontology', async () => {
      expect(await processOn(clients[1]).tick()).toEqual({ status: 'done', started: 0 });
      for (const id of skipped) expect(await runsOf(id)).toEqual([]);
    });

    it('a due full examination runs once, when its switch is on', async () => {
      const id = await addOntology(await addModel());
      ontologies.push(id);
      await clients[0].ontologyDoctorSchedule.create({ data: { ontologyId: id, quickEnabled: false, fullEnabled: true } });

      expect(await processOn(clients[0]).tick()).toEqual({ status: 'done', started: 1 });
      expect(await runsOf(id)).toEqual([{ trigger: 'schedule', status: 'completed', tier: 'full', started_by_user_id: null }]);
      expect(await processOn(clients[1]).tick()).toEqual({ status: 'done', started: 0 });
    });
  });

  describe('GET and PUT /doctor/schedule', () => {
    let id: string;
    const switches = { quickEnabled: true, fullEnabled: true, onChangeEnabled: false, emailEnabled: false };

    beforeAll(async () => {
      id = await addOntology(await addModel());
    });

    it('answers the defaults for an ontology without a row, and the next check-up', async () => {
      const res = await api.as(viewer).get(scheduleOf(id));
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        quickEnabled: true,
        fullEnabled: false,
        onChangeEnabled: true,
        emailEnabled: false,
        quickTime: '06:00',
        quickTimeZone: 'UTC',
        fullWeekday: 0,
        fullTime: '02:00',
        fullTimeZone: 'UTC',
        nextFullAt: null,
      });
      expect(res.body.data).not.toHaveProperty('quickTimeUtc');
      expect(res.body.data).not.toHaveProperty('fullTimeUtc');
      const next = res.body.data.nextQuickAt;
      expect(Date.parse(next)).toBeGreaterThan(Date.now() - 1000);
      const overview = await api.as(viewer).get(`/api/ontologies/${id}/doctor`);
      expect(overview.status).toBe(200);
      expect(overview.body.data.nextRunAt).toBe(next);
      expect(await rows('SELECT 1 FROM ontology_doctor_schedules WHERE ontology_id = $1', [id])).toEqual([]);
    });

    it('needs ontologies:read to read and ontologies:write to change', async () => {
      expect((await api.send('get', scheduleOf(id))).status).toBe(401);
      expect((await api.send('put', scheduleOf(id), { body: switches })).status).toBe(401);
      expect((await api.as(viewer).put(scheduleOf(id), switches)).status).toBe(403);
      expect(await auditOf(id)).toEqual([]);
      expect((await api.as(contributor).put(scheduleOf(id), switches)).status).toBe(200);
    });

    it('stores the switches and audits what changed, once', async () => {
      expect((await api.as(admin).get(scheduleOf(id))).body.data).toMatchObject(switches);
      const again = await api.as(admin).put(scheduleOf(id), switches);
      expect(again.status).toBe(200);
      expect(again.body.data).toMatchObject(switches);
      // Never examined, so it is due now: at the next tick
      const wait = Date.parse(again.body.data.nextFullAt) - Date.now();
      expect(wait).toBeGreaterThan(-1000);
      expect(wait).toBeLessThanOrEqual(15 * 60_000);
      const audit = await auditOf(id);
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_user_id).not.toBe(adminId);
      expect(audit[0].meta).toEqual({ ...switches, changed: ['fullEnabled', 'onChangeEnabled'] });
    });

    it('has the next check-up of the tier that is on, and none while both are off', async () => {
      const full = await api.as(admin).put(scheduleOf(id), { ...switches, quickEnabled: false });
      expect(full.body.data).toMatchObject({ nextQuickAt: null, nextFullAt: expect.any(String) });
      expect((await api.as(admin).get(`/api/ontologies/${id}/doctor`)).body.data.nextRunAt).toEqual(expect.any(String));

      const none = await api.as(admin).put(scheduleOf(id), { ...switches, quickEnabled: false, fullEnabled: false });
      expect(none.body.data).toMatchObject({ nextQuickAt: null, nextFullAt: null });
      expect((await api.as(admin).get(`/api/ontologies/${id}/doctor`)).body.data.nextRunAt).toBeNull();
      expect((await auditOf(id)).at(-1)!.actor_user_id).toBe(adminId);
    });

    it.each([
      ['no body', undefined],
      ['a missing switch', { quickEnabled: true, fullEnabled: false, onChangeEnabled: true }],
      ['a switch that is no boolean', { ...switches, emailEnabled: 'yes' }],
    ])('refuses %s with 400 and changes nothing', async (_name, body) => {
      const before = await auditOf(id);
      expect((await api.as(admin).put(scheduleOf(id), body)).status).toBe(400);
      expect(await auditOf(id)).toEqual(before);
    });

    it('answers 400 for a bad id and 404 for an unknown ontology', async () => {
      expect((await api.as(admin).get(scheduleOf('not-an-id'))).status).toBe(400);
      expect((await api.as(admin).get(scheduleOf(randomUUID()))).status).toBe(404);
      expect((await api.as(admin).put(scheduleOf(randomUUID()), switches)).status).toBe(404);
    });
  });

  describe('a check-up after a change', () => {
    it('an edit of the model starts one run of each ontology on it; a second edit inside 5 minutes none', async () => {
      const modelId = await addModel();
      const first = await addOntology(modelId);
      const second = await addOntology(modelId);
      const stored = await clients[0].semanticModel.findUniqueOrThrow({ where: { id: modelId } });
      const next = JSON.parse(JSON.stringify(stored.model));
      next.semantic_model[0].datasets[0].description = 'Buyers';

      expect((await api.as(admin).patch(`/api/semantic-models/${modelId}`, { model: next })).status).toBe(200);
      const run = { trigger: 'model_change', status: 'completed', tier: 'quick', started_by_user_id: adminId };
      expect(await ended(first, 1)).toEqual([run]);
      expect(await ended(second, 1)).toEqual([run]);

      next.semantic_model[0].datasets[0].description = 'People who buy';
      expect((await api.as(admin).patch(`/api/semantic-models/${modelId}`, { model: next })).status).toBe(200);
      await pause(500);
      expect(await runsOf(first)).toHaveLength(1);
      expect(await runsOf(second)).toHaveLength(1);
    });

    it('a rebuild starts one run', async () => {
      const id = await addOntology(await addModel());
      const res = await api.as(admin).post(`/api/ontologies/${id}/rebuild`, {});
      expect(res.status).toBe(202);
      expect(res.body.data.status).toBe('creating');
      expect(await ended(id, 1)).toEqual([{ trigger: 'rebuild', status: 'completed', tier: 'quick', started_by_user_id: adminId }]);
      await pause(500);
      expect(await runsOf(id)).toHaveLength(1);
    });
  });
});
