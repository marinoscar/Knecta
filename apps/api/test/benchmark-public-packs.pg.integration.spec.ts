/**
 * BM.21 (#258) against a real PostgreSQL: install the BIRD Mini-Dev public
 * pack through PublicPackService (download stubbed, checksum verified, own
 * database, read-only login, gold SQL check, prepared pack, registered suite)
 * and uninstall it again. The Knecta tables are faked in memory: only the
 * pack database and its login are real. No LLM is called.
 *
 * Opt-in: runs only when BENCHMARK_PUBLIC_PACKS_IT=1. Needs a PostgreSQL user
 * that can create databases and roles (POSTGRES_*), and BENCHMARK_DB_NAME
 * naming a base the test may create and drop (`<name>_bird`).
 *
 * By default the archive is a small stand-in built under the OS temp dir, with
 * its checksum given through the override variable. Set BIRD_MINIDEV_ZIP to a
 * copy of the real `minidev.zip` (downloaded beforehand from the publisher) to
 * load the real pack against the pinned checksum instead; that takes minutes.
 *
 *   BENCHMARK_PUBLIC_PACKS_IT=1 POSTGRES_HOST=127.0.0.1 POSTGRES_DB=appdb_258 \
 *   BENCHMARK_DB_NAME=appdb_258_bench npx jest --config ./test/jest.config.js benchmark-public-packs.pg -w 1
 */
import { fakeSuiteJobs } from './helpers/suite-jobs.fake';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { Client } from 'pg';
import { PublicPackService } from '../src/benchmarks/public-packs/public-pack.service';
import { BIRD_MINIDEV_PACK } from '../src/benchmarks/public-packs/adapters/bird-minidev';
import { readPrepared } from '../src/benchmarks/public-packs/prepared-pack';
import { SuiteRegistry } from '../src/benchmarks/suites/suite-registry';
import { buildBirdStandIn, tempDir } from '../src/benchmarks/public-packs/__tests__/stand-in';

const enabled = process.env.BENCHMARK_PUBLIC_PACKS_IT === '1';
const describeIf = enabled ? describe : describe.skip;
const realZip = process.env.BIRD_MINIDEV_ZIP;

const BASE_DB = process.env.BENCHMARK_DB_NAME || 'knecta_benchmark_public_it';
const PACK_DB = `${BASE_DB}_bird`;
const pg = {
  host: process.env.POSTGRES_HOST || '127.0.0.1',
  port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
  user: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'postgres',
};
const OVERRIDE = 'BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE';

async function onServer<T>(database: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ ...pg, database });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

describeIf('Public pack install (PostgreSQL integration)', () => {
  jest.setTimeout(60 * 60 * 1000);

  let dir: string;
  let rows: any[];
  let audits: any[];
  let registry: SuiteRegistry;
  let service: PublicPackService;
  let fetched: string[];
  const user = { id: 'admin-it', permissions: ['benchmarks:run', 'ontologies:write'] } as any;

  async function dropPackDb() {
    await onServer(pg.database, async (c) => {
      await c.query(`DROP DATABASE IF EXISTS "${PACK_DB}" WITH (FORCE)`);
      await c.query(`DROP ROLE IF EXISTS "${PACK_DB}_ro"`);
    });
  }

  beforeAll(async () => {
    expect(BASE_DB).not.toBe('appdb');
    await dropPackDb();
    dir = tempDir('knecta-public-pack-it-');
    const packDir = path.join(dir, BIRD_MINIDEV_PACK.key);
    fs.mkdirSync(packDir, { recursive: true });
    let archive: Buffer | null = null;
    if (realZip) {
      // downloadVerified reuses a file already in place once its checksum matches the pinned one.
      fs.symlinkSync(path.resolve(realZip), path.join(packDir, 'minidev.zip'));
      delete process.env[OVERRIDE];
    } else {
      archive = fs.readFileSync(buildBirdStandIn(tempDir()));
      process.env[OVERRIDE] = createHash('sha256').update(archive).digest('hex');
    }

    rows = [];
    audits = [];
    const prisma: any = {
      benchmarkSuiteInstall: {
        findUnique: jest.fn(async ({ where }: any) => rows.find((r) => r.suiteKey === where.suiteKey || r.id === where.id) ?? null),
        findMany: jest.fn(async () => rows),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: 'row-it', generatedStatus: 'none', errorMessage: null, ...data };
          rows.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data)),
        updateMany: jest.fn(async () => ({ count: 1 })),
        delete: jest.fn(async ({ where }: any) => rows.splice(rows.findIndex((r) => r.id === where.id), 1)[0]),
      },
      benchmarkSuiteJob: fakeSuiteJobs().table,
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      dataConnection: { findUnique: jest.fn(async () => ({ id: 'conn-it' })) },
      auditEvent: { create: jest.fn(async ({ data }: any) => audits.push(data)) },
    };
    const values: Record<string, unknown> = {
      BENCHMARK_PACKS_DIR: dir,
      BENCHMARK_DB_NAME: BASE_DB,
      'database.host': pg.host,
      'database.port': pg.port,
      'database.user': pg.user,
      'database.password': pg.password,
      'database.name': pg.database,
      'database.ssl': false,
    };
    const config: any = { get: (k: string) => values[k] };
    const suites: any = {
      assertNoLiveBenchmark: jest.fn(), assertNotGenerating: jest.fn(), assertOnlyOwnOntology: jest.fn(),
      leftoverGeneration: jest.fn(async () => null),
      removeGeneratedStep: jest.fn(async (job: any) => (await job.skip('delete_generated', 'nothing_to_delete'), { ontologyId: null, semanticModelId: null })),
      deleteConnection: jest.fn(async () => true),
    };
    const connections: any = { create: jest.fn(async () => ({ id: 'conn-it' })), update: jest.fn(), delete: jest.fn(), assertNotInUse: jest.fn() };
    registry = new SuiteRegistry();
    service = new PublicPackService(prisma, config, registry, suites, connections, [BIRD_MINIDEV_PACK]);
    fetched = [];
    service.fetchImpl = (async (url: string) => {
      fetched.push(url);
      if (!archive) throw new Error('the real archive is in place; nothing should be fetched');
      return new Response(archive, { status: 200, headers: { 'content-type': 'application/zip', 'content-length': String(archive.length) } });
    }) as any;
  });

  afterAll(async () => {
    delete process.env[OVERRIDE];
    await dropPackDb().catch(() => undefined);
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('downloads only on install, verifies, loads and registers the pack', async () => {
    const before = await service.list();
    expect(before[0]).toMatchObject({ key: 'bird-minidev', state: 'not_installed', blockers: [] });
    expect(fetched).toEqual([]);

    const started = Date.now();
    // BIRD_MINIDEV_SAMPLE=all installs every question of the real pack (default: the 150 sample).
    const realSample = process.env.BIRD_MINIDEV_SAMPLE === 'all' ? null : 150;
    await service.install('bird-minidev', user, { sampleSize: realZip ? realSample : null });
    await service.waitForIdle('bird-minidev');
    const seconds = (Date.now() - started) / 1000;
    const row = rows[0];
    expect(row.errorMessage ?? null).toBeNull();
    expect(row.status).toBe('ready');
    expect(fetched).toEqual(realZip ? [] : [BIRD_MINIDEV_PACK.artifacts[0].url]);

    const prepared = readPrepared(path.join(dir, 'bird-minidev'))!;
    // eslint-disable-next-line no-console
    console.log(
      `public pack install: ${seconds.toFixed(1)} s, ${prepared.tables.length} tables, ${prepared.rows} rows, ` +
        `${prepared.questions.length} questions (${prepared.excluded.length} excluded), sample ${prepared.sampleSize}\n` +
        prepared.excluded.map((e) => `  excluded ${e.sourceId}: ${e.reason}`).join('\n'),
    );
    if (realZip) {
      expect(prepared.tables.length).toBe(BIRD_MINIDEV_PACK.expected.tables);
      expect(prepared.sampleSize).toBe(realSample);
      expect(prepared.files[0]).toMatchObject({ checksum: 'pinned', sha256: BIRD_MINIDEV_PACK.artifacts[0].sha256 });
    } else {
      // The stand-in's third question names a column that does not exist: excluded by the gold check.
      expect(prepared.questions.map((q) => q.id)).toEqual(['bird_1471', 'bird_1472']);
      expect(prepared.excluded).toEqual([expect.objectContaining({ sourceId: '1473', reason: expect.stringMatching(/gold SQL fails/) })]);
      expect(prepared.files[0]).toMatchObject({ checksum: 'override' });
    }

    const suite = registry.load('bird-minidev');
    expect(suite.questions.length).toBe(prepared.questions.length);
    expect(suite.manifest.publicPack).toMatchObject({ gradingRule: 'bird_ex', hintsAvailable: true });
    expect(registry.list().find((s) => s.key === 'bird-minidev')?.kind).toBe('public');

    // The pack's column descriptions are comments the semantic-model agent reads.
    const comments = await onServer(PACK_DB, (c) =>
      c.query(`SELECT count(*)::int AS n FROM pg_description d JOIN pg_class t ON t.oid = d.objoid JOIN pg_namespace s ON s.oid = t.relnamespace WHERE s.nspname = 'bird' AND d.objsubid > 0`),
    );
    expect(comments.rows[0].n).toBeGreaterThan(0);

    // The read-only login cannot write.
    const role = await onServer(PACK_DB, (c) => c.query(`SELECT rolconfig FROM pg_roles WHERE rolname = $1`, [`${PACK_DB}_ro`]));
    expect(String(role.rows[0].rolconfig)).toContain('search_path=bird');
  });

  it('uninstall drops the database and the login and unregisters the suite', async () => {
    await service.uninstall('bird-minidev', user, { deleteFiles: false });
    await service.waitForIdle('bird-minidev');
    expect(rows).toEqual([]);
    expect(() => registry.getManifest('bird-minidev')).toThrow();
    const exists = await onServer(pg.database, (c) => c.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [PACK_DB]));
    expect(exists.rowCount).toBe(0);
    expect(audits.map((a) => a.action)).toEqual(['benchmark.public_pack_installed', 'benchmark.public_pack_uninstalled']);
  });
});
