/**
 * OD.2 (#570, epic #565): the Ontology Doctor tables against a real
 * PostgreSQL: the migration applied to a database that already holds data, the
 * one-live-run partial unique index, and what deletions take with them.
 *
 * Opt-in: runs only with ONTOLOGY_DOCTOR_IT=1 (see ./helpers/doctor-pg.helper).
 */
import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import { OntologyDoctorRunStatus, PrismaClient } from '@prisma/client';
import {
  createFreshDatabase,
  describeDoctorPg,
  dropDatabase,
  migrateDatabase,
  openClient,
  pgSettings,
} from './helpers/doctor-pg.helper';

const DB = `od_570_doctor_tables_${process.pid}`;
const MIGRATION = '20261223120000_ontology_doctor';
const TABLES = [
  'ontology_doctor_acknowledgements',
  'ontology_doctor_findings',
  'ontology_doctor_runs',
  'ontology_doctor_schedules',
];

/** Columns, indexes and constraints of the public schema, one line each. */
async function describeSchema(): Promise<Array<{ table: string; line: string }>> {
  const client = await openClient(DB);
  try {
    const { rows } = await client.query(`
      SELECT table_name AS table,
             format('column %s %s %s %s %s', table_name, column_name, udt_name, is_nullable,
                    coalesce(column_default, '')) AS line
        FROM information_schema.columns WHERE table_schema = 'public'
      UNION ALL
      SELECT tablename, format('index %s', indexdef) FROM pg_indexes WHERE schemaname = 'public'
      UNION ALL
      SELECT c.relname, format('constraint %s %s %s', c.relname, x.conname, pg_get_constraintdef(x.oid))
        FROM pg_constraint x
        JOIN pg_class c ON c.oid = x.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'`);
    return rows.filter((row) => row.table !== '_prisma_migrations');
  } finally {
    await client.end();
  }
}

describeDoctorPg('Ontology Doctor tables on PostgreSQL (OD.2, #570)', () => {
  jest.setTimeout(180_000);

  let prisma: PrismaClient;
  let before: Array<{ table: string; line: string }>;
  let after: Array<{ table: string; line: string }>;
  const existing = { connection: randomUUID(), semanticModel: randomUUID(), ontology: randomUUID() };

  beforeAll(async () => {
    await createFreshDatabase(DB);
    // A database of the release before this migration, with data in it
    const later = readdirSync(join(__dirname, '../prisma/migrations'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name >= MIGRATION)
      .map((entry) => entry.name);
    migrateDatabase(DB, { exclude: later });

    // In SQL, naming columns of that release only: the generated client also names those added since
    const old = await openClient(DB);
    try {
      await old.query(
        `INSERT INTO data_connections (id, name, db_type, host, port, updated_at) VALUES ($1, 'it', 'postgresql', 'localhost', 5432, now())`,
        [existing.connection],
      );
      await old.query(`INSERT INTO semantic_models (id, name, connection_id, database_name, updated_at) VALUES ($1, 'it', $2, 'db', now())`, [
        existing.semanticModel,
        existing.connection,
      ]);
      await old.query(`INSERT INTO ontologies (id, name, semantic_model_id, updated_at) VALUES ($1, 'existing', $2, now())`, [
        existing.ontology,
        existing.semanticModel,
      ]);
    } finally {
      await old.end();
    }

    before = await describeSchema();
    // This migration alone, so a later one that changes a table does not count against it
    migrateDatabase(DB, { exclude: later.filter((name) => name > MIGRATION) });
    after = await describeSchema();
    // The rest: the generated client needs the current schema
    migrateDatabase(DB);

    const url = `postgresql://${pgSettings.user}:${encodeURIComponent(pgSettings.password)}@${pgSettings.host}:${pgSettings.port}/${DB}`;
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await dropDatabase(DB);
  });

  // ── Seeding ──

  const ontology = async () =>
    (await prisma.ontology.create({ data: { name: 'it', semanticModelId: existing.semanticModel } })).id;

  const user = async () =>
    (await prisma.user.create({ data: { email: `lucia.ramirez+${randomUUID()}@example.com` } })).id;

  const run = async (
    ontologyId: string,
    status: OntologyDoctorRunStatus = 'completed',
    startedByUserId: string | null = null,
  ) =>
    (
      await prisma.ontologyDoctorRun.create({
        data: { ontologyId, tier: 'quick', trigger: 'manual', status, startedByUserId },
      })
    ).id;

  const finding = async (
    ontologyId: string,
    runId: string,
    carried: { carriedFromRunId?: string; carriedFromCheckedAt?: Date } = {},
  ) =>
    (
      await prisma.ontologyDoctorFinding.create({
        data: {
          ontologyId,
          runId,
          fingerprint: 'a'.repeat(64),
          code: 'column_missing',
          severity: 'critical',
          layer: 'source',
          subject: { dataset: 'orders', field: 'total' },
          affects: {},
          evidence: {},
          treatment: {},
          firstSeenAt: new Date('2026-12-01T06:00:00.000Z'),
          ...carried,
        },
      })
    ).id;

  const rowsOf = async (ontologyId: string) => ({
    runs: await prisma.ontologyDoctorRun.count({ where: { ontologyId } }),
    findings: await prisma.ontologyDoctorFinding.count({ where: { ontologyId } }),
    acknowledgements: await prisma.ontologyDoctorAcknowledgement.count({ where: { ontologyId } }),
    schedules: await prisma.ontologyDoctorSchedule.count({ where: { ontologyId } }),
  });

  const acknowledge = (ontologyId: string, fingerprint: string, userId: string | null = null) =>
    prisma.ontologyDoctorAcknowledgement.create({
      data: {
        ontologyId,
        fingerprint,
        snoozedUntil: new Date('2027-01-01T00:00:00.000Z'),
        acknowledgedByUserId: userId,
      },
    });

  describe('migration on an existing database', () => {
    it('only adds: the four tables, nothing about an existing table changes', () => {
      const beforeTables = new Set(before.map((row) => row.table));
      const kept = after.filter((row) => beforeTables.has(row.table));

      expect(kept.map((row) => row.line).sort()).toEqual(before.map((row) => row.line).sort());
      const added = [...new Set(after.map((row) => row.table).filter((table) => !beforeTables.has(table)))];
      expect(added.sort()).toEqual(TABLES);
    });

    it('keeps the data that was there', async () => {
      await expect(prisma.ontology.findUnique({ where: { id: existing.ontology } })).resolves.toMatchObject({
        name: 'existing',
      });
    });

    it('creates the partial unique index over live runs', async () => {
      const client = await openClient(DB);
      try {
        const { rows } = await client.query(
          `SELECT indexdef FROM pg_indexes WHERE indexname = 'ontology_doctor_runs_one_live'`,
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].indexdef).toMatch(/^CREATE UNIQUE INDEX .* \(ontology_id\) WHERE /);
        expect(rows[0].indexdef).toContain("'queued'");
        expect(rows[0].indexdef).toContain("'running'");
      } finally {
        await client.end();
      }
    });
  });

  describe('column defaults', () => {
    it('a new run is queued with empty counts and layers and no verdict', async () => {
      const id = await ontology();
      const row = await prisma.ontologyDoctorRun.create({
        data: { ontologyId: id, tier: 'full', trigger: 'schedule' },
      });

      expect(row).toMatchObject({ status: 'queued', verdict: null, counts: {}, layers: [], finishedAt: null });
    });

    it('a new schedule row has the switches of a missing one', async () => {
      const id = await ontology();
      const row = await prisma.ontologyDoctorSchedule.create({ data: { ontologyId: id } });

      expect(row).toMatchObject({
        quickEnabled: true,
        fullEnabled: false,
        onChangeEnabled: true,
        emailEnabled: false,
      });
    });
  });

  describe('one live run per ontology', () => {
    const LIVE: OntologyDoctorRunStatus[] = ['queued', 'running'];
    const ENDED: OntologyDoctorRunStatus[] = ['completed', 'failed', 'cancelled'];
    const PAIRS = LIVE.flatMap((first) => LIVE.map((second) => [first, second] as const));

    it.each(PAIRS)('with a %s run, a second %s run is rejected', async (first, second) => {
      const id = await ontology();
      await run(id, first);

      await expect(run(id, second)).rejects.toMatchObject({ code: 'P2002' });
      expect((await rowsOf(id)).runs).toBe(1);
    });

    it.each(LIVE)('ended runs are accepted beside a %s one, any number of them', async (live) => {
      const id = await ontology();
      await run(id, live);

      for (const status of [...ENDED, ...ENDED]) await run(id, status);

      expect((await rowsOf(id)).runs).toBe(1 + 2 * ENDED.length);
    });

    it('another ontology has its own live run', async () => {
      const one = await ontology();
      const other = await ontology();

      await run(one, 'running');

      await expect(run(other, 'queued')).resolves.toEqual(expect.any(String));
    });

    it('an ended run cannot be set live again while another is live', async () => {
      const id = await ontology();
      const ended = await run(id, 'failed');
      await run(id, 'running');

      await expect(
        prisma.ontologyDoctorRun.update({ where: { id: ended }, data: { status: 'queued' } }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('a new run is accepted once the live one ends', async () => {
      const id = await ontology();
      const first = await run(id, 'queued');
      await prisma.ontologyDoctorRun.update({ where: { id: first }, data: { status: 'running' } });
      await prisma.ontologyDoctorRun.update({ where: { id: first }, data: { status: 'completed' } });

      await expect(run(id, 'queued')).resolves.toEqual(expect.any(String));
    });
  });

  describe('acknowledgements', () => {
    it('are unique per ontology and fingerprint', async () => {
      const one = await ontology();
      const other = await ontology();
      await acknowledge(one, 'f1');

      await expect(acknowledge(one, 'f1')).rejects.toMatchObject({ code: 'P2002' });
      await expect(acknowledge(one, 'f2')).resolves.toBeDefined();
      await expect(acknowledge(other, 'f1')).resolves.toBeDefined();
    });
  });

  describe('deletion', () => {
    async function seedAll(ontologyId: string) {
      const full = await run(ontologyId, 'completed');
      const quick = await run(ontologyId, 'running');
      await finding(ontologyId, full);
      await finding(ontologyId, quick, {
        carriedFromRunId: full,
        carriedFromCheckedAt: new Date('2026-12-20T02:00:00.000Z'),
      });
      await acknowledge(ontologyId, 'a'.repeat(64));
      await prisma.ontologyDoctorSchedule.create({ data: { ontologyId } });
    }

    it('of an ontology deletes its rows in all four tables, and no other ontology\'s', async () => {
      const gone = await ontology();
      const kept = await ontology();
      await seedAll(gone);
      await seedAll(kept);
      const full = { runs: 2, findings: 2, acknowledgements: 1, schedules: 1 };
      expect(await rowsOf(gone)).toEqual(full);

      await prisma.ontology.delete({ where: { id: gone } });

      expect(await rowsOf(gone)).toEqual({ runs: 0, findings: 0, acknowledgements: 0, schedules: 0 });
      expect(await rowsOf(kept)).toEqual(full);
    });

    it('of a full run clears carried_from_run_id, keeps the checked date, and takes its own findings', async () => {
      const id = await ontology();
      const checkedAt = new Date('2026-12-20T02:00:00.000Z');
      const full = await run(id);
      const quick = await run(id);
      const own = await finding(id, full);
      const carried = await finding(id, quick, { carriedFromRunId: full, carriedFromCheckedAt: checkedAt });

      await prisma.ontologyDoctorRun.delete({ where: { id: full } });

      await expect(prisma.ontologyDoctorFinding.findUnique({ where: { id: own } })).resolves.toBeNull();
      await expect(prisma.ontologyDoctorFinding.findUnique({ where: { id: carried } })).resolves.toMatchObject({
        runId: quick,
        carriedFromRunId: null,
        carriedFromCheckedAt: checkedAt,
      });
    });

    it('of a user keeps the rows and clears who started, snoozed or changed them', async () => {
      const id = await ontology();
      const userId = await user();
      const runId = await run(id, 'completed', userId);
      const { id: ackId } = await acknowledge(id, 'f1', userId);
      await prisma.ontologyDoctorSchedule.create({ data: { ontologyId: id, updatedByUserId: userId } });

      await prisma.user.delete({ where: { id: userId } });

      await expect(prisma.ontologyDoctorRun.findUnique({ where: { id: runId } })).resolves.toMatchObject({
        startedByUserId: null,
      });
      await expect(prisma.ontologyDoctorAcknowledgement.findUnique({ where: { id: ackId } })).resolves.toMatchObject({
        acknowledgedByUserId: null,
      });
      await expect(prisma.ontologyDoctorSchedule.findUnique({ where: { ontologyId: id } })).resolves.toMatchObject({
        updatedByUserId: null,
      });
    });
  });
});
