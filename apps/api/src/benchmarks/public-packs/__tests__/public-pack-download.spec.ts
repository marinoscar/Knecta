/**
 * Download, checksum and the install's refusal paths (BM.21, #258).
 * A fake `fetch` serves the stand-in archive; nothing leaves the machine.
 */
import { fakeSuiteJobs } from '../../../../test/helpers/suite-jobs.fake';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  ChecksumMismatchError,
  ChecksumUnknownError,
  DownloadBlockedError,
  checksumEnvVar,
  downloadVerified,
  expectedChecksum,
  type FetchLike,
} from '../download';
import { PublicPackService } from '../public-pack.service';
import type { PublicPackAdapter } from '../public-pack.types';
import { buildBirdStandIn, tempDir } from './stand-in';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function serve(bytes: Buffer, init: { status?: number; type?: string } = {}): FetchLike & jest.Mock {
  return jest.fn(async () => ({
    ok: (init.status ?? 200) < 400,
    status: init.status ?? 200,
    statusText: init.status === 403 ? 'Forbidden' : 'OK',
    headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? init.type ?? 'application/zip' : null) },
    body: (async function* () {
      for (let i = 0; i < bytes.length; i += 1000) yield new Uint8Array(bytes.subarray(i, i + 1000));
    })(),
  })) as any;
}

describe('downloadVerified', () => {
  let dir: string;
  let archive: Buffer;
  beforeEach(() => {
    dir = tempDir();
    archive = fs.readFileSync(buildBirdStandIn(tempDir()));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps a file whose SHA-256 matches, and reuses it without a request', async () => {
    const dest = path.join(dir, 'minidev.zip');
    const fetchImpl = serve(archive);
    const first = await downloadVerified('https://packs.example.org/minidev.zip', dest, { expectedSha256: sha(archive), maxBytes: archive.length, fetchImpl });
    expect(first).toEqual({ sha256: sha(archive), bytes: archive.length, reused: false });
    expect(fs.readFileSync(dest).equals(archive)).toBe(true);
    const again = await downloadVerified('https://packs.example.org/minidev.zip', dest, { expectedSha256: sha(archive), maxBytes: archive.length, fetchImpl });
    expect(again.reused).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('aborts on a checksum mismatch and deletes the file', async () => {
    const dest = path.join(dir, 'minidev.zip');
    await expect(
      downloadVerified('https://packs.example.org/minidev.zip', dest, { expectedSha256: 'b'.repeat(64), maxBytes: archive.length, fetchImpl: serve(archive) }),
    ).rejects.toBeInstanceOf(ChecksumMismatchError);
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(`${dest}.part`)).toBe(false);
  });

  it('reports the host when the download is refused or unreachable', async () => {
    const dest = path.join(dir, 'x.zip');
    await expect(
      downloadVerified('https://blocked.example.net/x.zip', dest, { expectedSha256: sha(archive), maxBytes: 10, fetchImpl: serve(archive, { status: 403 }) }),
    ).rejects.toThrow(/Could not download from blocked\.example\.net: HTTP 403 Forbidden/);
    const failing: FetchLike = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND' } });
    };
    const err = await downloadVerified('https://gone.example.net/x.zip', dest, { expectedSha256: sha(archive), maxBytes: 10, fetchImpl: failing }).catch((e) => e);
    expect(err).toBeInstanceOf(DownloadBlockedError);
    expect(err.host).toBe('gone.example.net');
  });

  it('refuses a web page in place of the file and a file larger than expected', async () => {
    const dest = path.join(dir, 'x.zip');
    await expect(
      downloadVerified('https://drive.example.com/x', dest, { expectedSha256: sha(archive), maxBytes: archive.length, fetchImpl: serve(Buffer.from('<html/>'), { type: 'text/html; charset=utf-8' }) }),
    ).rejects.toThrow(/web page instead of the file/);
    await expect(
      downloadVerified('https://packs.example.org/x', dest, { expectedSha256: sha(archive), maxBytes: 100, fetchImpl: serve(archive) }),
    ).rejects.toThrow(/larger than the 100 bytes expected/);
    expect(fs.existsSync(dest)).toBe(false);
  });
});

describe('expectedChecksum', () => {
  const pack = { key: 'bird-minidev' };
  it('uses the pinned checksum, an override when set, and refuses when neither is known', () => {
    expect(checksumEnvVar('bird-minidev', 'archive')).toBe('BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE');
    expect(expectedChecksum(pack, { id: 'archive', sha256: 'a'.repeat(64) }, {})).toEqual({ sha256: 'a'.repeat(64), source: 'pinned' });
    expect(expectedChecksum(pack, { id: 'archive', sha256: 'a'.repeat(64) }, { BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE: 'C'.repeat(64) })).toEqual({
      sha256: 'c'.repeat(64),
      source: 'override',
    });
    expect(() => expectedChecksum(pack, { id: 'archive', sha256: null }, {})).toThrow(ChecksumUnknownError);
    expect(() => expectedChecksum(pack, { id: 'archive', sha256: null }, {})).toThrow(/set BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE/);
    expect(() => expectedChecksum(pack, { id: 'archive', sha256: null }, { BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE: 'nope' })).toThrow(/64 hex/);
  });
});

describe('PublicPackService install', () => {
  let dir: string;
  let archive: Buffer;
  let adapter: PublicPackAdapter & { open: jest.Mock };
  let prisma: any;
  let jobs: ReturnType<typeof fakeSuiteJobs>;
  let service: PublicPackService;
  const user = { id: 'admin-1', permissions: ['benchmarks:run'] } as any;

  beforeEach(() => {
    dir = tempDir();
    archive = fs.readFileSync(buildBirdStandIn(tempDir()));
    adapter = {
      key: 'stand-in',
      version: 1,
      title: 'Stand-in',
      description: 'Stand-in pack',
      source: { publisher: 'Test', homepage: 'https://packs.example.org', licence: { name: 'CC-BY-SA-4.0', url: 'https://x', note: '' }, verifiedOn: '2026-12-21' },
      artifacts: [{ id: 'archive', fileName: 'minidev.zip', url: 'https://packs.example.org/minidev.zip', sizeBytes: archive.length, sha256: 'b'.repeat(64), description: 'archive' }],
      suppliedFiles: [],
      schemaName: 'bird',
      databaseSuffix: 'standin',
      questionIdPrefix: 'bird',
      gradingRule: 'bird_ex',
      hints: { available: true, description: '' },
      sampling: null,
      expected: { questions: 3, usableQuestions: 3, databases: 1, tables: 2 },
      open: jest.fn(),
    };
    const rows: any[] = [];
    jobs = fakeSuiteJobs();
    prisma = {
      benchmarkSuiteJob: jobs.table,
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
      benchmarkSuiteInstall: {
        findUnique: jest.fn(async ({ where }: any) => rows.find((r) => r.suiteKey === where.suiteKey || r.id === where.id) ?? null),
        findMany: jest.fn(async () => rows),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: 'row-1', generatedStatus: 'none', errorMessage: null, ...data };
          rows.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data)),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      auditEvent: { create: jest.fn(async () => ({})) },
    };
    const config = { get: (k: string) => (k === 'BENCHMARK_PACKS_DIR' ? dir : undefined) } as any;
    service = new PublicPackService(prisma, config, { register: jest.fn() } as any, {} as any, {} as any, [adapter]);
    service.fetchImpl = serve(archive);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('aborts the install on a checksum mismatch: the file is deleted, nothing is read or loaded', async () => {
    const started = await service.install('stand-in', user);
    expect(started).toMatchObject({ status: 'installing', started: true });
    await service.waitForIdle('stand-in');
    const failed = prisma.benchmarkSuiteInstall.update.mock.calls.map((c: any[]) => c[0].data).find((d: any) => d.status === 'failed');
    expect(failed.errorMessage).toMatch(/Checksum mismatch for minidev\.zip: expected sha256 b{64}, got [0-9a-f]{64}/);
    expect(jobs.states()).toEqual({ download: 'done', verify: 'failed', load_data: 'waiting', check_reference_sql: 'waiting' });
    expect(jobs.rows[0]).toMatchObject({ status: 'failed', errorCode: 'checksum_mismatch' });
    expect(adapter.open).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, 'stand-in', 'minidev.zip'))).toBe(false);
    expect(prisma.auditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'benchmark.public_pack_installed', meta: expect.objectContaining({ outcome: 'failed', reason: 'ChecksumMismatchError' }) }) }),
    );
  });

  it('records the blocked host when the download is refused', async () => {
    adapter.artifacts[0].sha256 = sha(archive);
    service.fetchImpl = serve(archive, { status: 403 });
    await service.install('stand-in', user);
    await service.waitForIdle('stand-in');
    const failed = prisma.benchmarkSuiteInstall.update.mock.calls.map((c: any[]) => c[0].data).find((d: any) => d.status === 'failed');
    expect(failed.errorMessage).toMatch(/Could not download from packs\.example\.org/);
  });

  it('refuses before downloading when a checksum is unknown or a supplied file is missing', async () => {
    adapter.artifacts[0].sha256 = null;
    await expect(service.install('stand-in', user)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'CHECKSUM_UNKNOWN' }) });
    adapter.artifacts[0].sha256 = sha(archive);
    adapter.suppliedFiles = [{ id: 'gold', fileName: 'gt.jsonl', description: 'Ground truth', howToObtain: 'Ask the publisher.' }];
    await expect(service.install('stand-in', user)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SUPPLIED_FILE_MISSING' }) });
    expect(service.fetchImpl).not.toHaveBeenCalled();
    expect(prisma.benchmarkSuiteInstall.create).not.toHaveBeenCalled();
  });

  it('lists source, licence, size and blockers without downloading anything', async () => {
    adapter.artifacts[0].sha256 = null;
    const [view] = await service.list();
    expect(view).toMatchObject({
      key: 'stand-in',
      source: { licence: { name: 'CC-BY-SA-4.0' } },
      downloadBytes: archive.length,
      state: 'not_installed',
      gradingRule: { name: 'bird_ex' },
    });
    expect(view.artifacts[0]).toMatchObject({ host: 'packs.example.org', checksum: { known: false, envVar: 'BENCHMARK_PACK_SHA256_STAND_IN_ARCHIVE' } });
    expect(view.blockers[0]).toMatch(/No SHA-256 is known/);
    expect(service.fetchImpl).not.toHaveBeenCalled();
  });
});
