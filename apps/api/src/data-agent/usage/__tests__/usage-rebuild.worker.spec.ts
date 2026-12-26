import { Logger } from '@nestjs/common';
import { newRebuildState, UsageRebuildJob } from '../usage-rebuild.job';
import { USAGE_REBUILD_PAGE_SIZE as PAGE, type RebuildPageRow } from '../usage-rebuild.sql';
import { UsageRebuildFailedError, UsageRebuildWorker } from '../usage-rebuild.worker';
import { USAGE_DERIVE_VERSION } from '../usage-codes';
import { MODEL } from './usage.fixture';

/** The loop of a rebuild (#1055) with a mocked database; the SQL runs in `test/usage-rebuild.pg.integration.spec.ts`. */

const DAY_MS = 24 * 60 * 60 * 1000;
const row = (n: number, over: Partial<RebuildPageRow> = {}): RebuildPageRow => ({
  messageId: `m${n}`,
  createdAt: new Date(),
  position: `p${n}`,
  deriveVersion: null,
  patternGaps: null,
  ...over,
});
const upToDate = { deriveVersion: USAGE_DERIVE_VERSION, patternGaps: [] };

describe('UsageRebuildWorker (#1055)', () => {
  let warnings: string[];
  beforeEach(() => {
    warnings = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((text: unknown) => void warnings.push(String(text)));
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(...pages: RebuildPageRow[][]) {
    const total = pages.flat().length;
    const prisma = {
      $queryRaw: jest.fn(async (sql: { sql: string }) => (sql.sql.includes('AS "total"') ? [{ total }] : (pages.shift() ?? []))),
      dataChatMessage: {
        findMany: jest.fn(async ({ where }: any) =>
          where.id.in.map((id: string) => ({ id, chatId: 'c', status: 'complete', metadata: {}, createdAt: new Date(), chat: { ownerId: 'u' } })),
        ),
      },
    };
    const recorder = {
      settings: jest.fn().mockResolvedValue({ enabled: true, retentionDays: 0 }),
      questionsOf: jest.fn().mockResolvedValue(new Map([['m1', 'how much']])),
      recordStored: jest.fn().mockResolvedValue(true),
    };
    const facts = { factsOf: jest.fn().mockResolvedValue(MODEL) };
    const job = new UsageRebuildJob({ id: 'job', token: 't' }, newRebuildState(), { hold: async () => true, end: async () => undefined });
    const worker = new UsageRebuildWorker(prisma as any, recorder as any, facts as any);
    const written = () => recorder.recordStored.mock.calls.map(([answer]: any) => answer.messageId);
    return { prisma, recorder, facts, job, written, run: () => worker.run(job, 'o').finally(() => job.close()) };
  }

  it('records what has no record, an older version, or one made without the model', async () => {
    const { run, job, written, recorder } = setup([
      row(1),
      row(2, upToDate),
      row(3, { deriveVersion: USAGE_DERIVE_VERSION - 1, patternGaps: [] }),
      row(4, { ...upToDate, patternGaps: ['time_fields_unknown', 'sql_not_parsed'] }),
      row(5, { ...upToDate, patternGaps: ['sql_not_parsed'] }),
    ]);
    await run();
    expect(written()).toEqual(['m1', 'm3', 'm4']);
    expect(recorder.recordStored.mock.calls[0].slice(1)).toEqual(['how much', MODEL]);
    expect(job.snapshot()).toMatchObject({ counts: { answersRead: 5, recordsWritten: 3, skipped: 2 }, steps: [{ state: 'done', done: 5, total: 5 }] });
  });

  it('leaves a record made without the model while there still is none', async () => {
    const { run, facts, written } = setup([row(1), row(2, { ...upToDate, patternGaps: ['time_fields_unknown'] })]);
    facts.factsOf.mockResolvedValue(null);
    await run();
    expect(written()).toEqual(['m1']);
  });

  it('reads the questions once per page, and nothing of a page that is up to date', async () => {
    const full = Array.from({ length: PAGE }, (_, i) => row(i));
    const { run, prisma, recorder } = setup(full, full.map((r) => ({ ...r, ...upToDate })), [row(1)]);
    await run();
    expect(recorder.questionsOf).toHaveBeenCalledTimes(2);
    expect(prisma.dataChatMessage.findMany).toHaveBeenCalledTimes(2);
  });

  it('skips an answer older than the records are kept', async () => {
    const { run, recorder, written, job } = setup([row(1, { createdAt: new Date(Date.now() - 31 * DAY_MS) }), row(2, { createdAt: new Date(Date.now() - 29 * DAY_MS) })]);
    recorder.settings.mockResolvedValue({ enabled: true, retentionDays: 30 });
    await run();
    expect(written()).toEqual(['m2']);
    expect(job.snapshot().counts).toEqual({ answersRead: 2, recordsWritten: 1, skipped: 1 });
  });

  it('counts an answer that fails as skipped and goes on, without its message in the log', async () => {
    const { run, recorder, job } = setup([row(1), row(2), row(3)]);
    recorder.recordStored.mockRejectedValueOnce(new Error('PLANTED'));
    await run();
    expect(job.snapshot()).toMatchObject({ counts: { answersRead: 3, recordsWritten: 2, skipped: 1 }, steps: [{ state: 'done' }] });
    expect(warnings).toEqual(['Usage rebuild job: 1 answers of a page not recorded (Error)']);
  });

  it('fails when every record that was due failed', async () => {
    const { run, recorder } = setup([row(1), row(2), row(3, upToDate)]);
    recorder.recordStored.mockRejectedValue(new Error('PLANTED'));
    await expect(run()).rejects.toBeInstanceOf(UsageRebuildFailedError);
  });

  it('ends cancelled when usage is switched off, with what it wrote', async () => {
    const { run, recorder, job } = setup(Array.from({ length: PAGE }, (_, i) => row(i)), [row(999)]);
    recorder.settings.mockResolvedValueOnce({ enabled: true, retentionDays: 0 }).mockResolvedValue({ enabled: false, retentionDays: 0 });
    await run();
    expect(job.snapshot()).toMatchObject({ status: 'cancelled', counts: { recordsWritten: PAGE }, steps: [{ state: 'waiting', done: PAGE, total: PAGE + 1 }] });
  });

  it('ends cancelled when the ontology is being deleted', async () => {
    const { run, recorder, job, written } = setup([row(1), row(2), row(3)]);
    recorder.recordStored.mockResolvedValueOnce(true).mockResolvedValue(false);
    await run();
    expect(written()).toEqual(['m1', 'm2']);
    expect(job.snapshot()).toMatchObject({ status: 'cancelled', counts: { answersRead: 3, recordsWritten: 1, skipped: 2 } });
  });

  it('completes an ontology without answers', async () => {
    const { run, job, facts } = setup();
    await run();
    expect(job.snapshot().steps).toMatchObject([{ state: 'done', done: 0, total: 0 }]);
    expect(facts.factsOf).toHaveBeenCalledTimes(1);
  });
});
