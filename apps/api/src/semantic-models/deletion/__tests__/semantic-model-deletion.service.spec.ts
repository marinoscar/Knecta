import { ConflictException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { JobClaimLostError } from '../../../common/jobs/job-claim';
import type { PrismaService } from '../../../prisma/prisma.service';
import { semanticModelDeleting } from '../model-deletion-guard';
import { MODEL_DELETION_STEPS, toModelDeletionView } from '../model-deletion-steps';
import { SemanticModelDeletionService } from '../semantic-model-deletion.service';
import { SemanticModelDeletionStore } from '../semantic-model-deletion.store';
import { OpenAccessService } from '../../../../test/helpers/open-access';
import { asAdmin } from '../../../../test/helpers/people';

const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const READER = { person: asAdmin(USER), access: new OpenAccessService({} as never) };
const unreachable = () => Object.assign(new Error('secret message'), { name: 'PrismaClientKnownRequestError', code: 'P1001' });
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Rows per table, deleted by id. */
function prismaFake(rows: Record<string, number> = {}) {
  const table = (name: string) => {
    const ids = Array.from({ length: rows[name] ?? 0 }, (_, i) => `${name}-${i}`);
    return {
      ids,
      count: jest.fn(async () => ids.length),
      findMany: jest.fn(async ({ take }: { take: number }) => ids.slice(0, take).map((id) => ({ id }))),
      deleteMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => ({ count: ids.splice(0, where.id.in.length).length })),
    };
  };
  /** A full copy has the id of its version for a key. */
  const byVersion = (t: ReturnType<typeof table>) => ({
    ...t,
    findMany: jest.fn(async ({ take }: { take: number }) => t.ids.slice(0, take).map((versionId) => ({ versionId }))),
    deleteMany: jest.fn(async ({ where }: { where: { versionId: { in: string[] } } }) => ({ count: t.ids.splice(0, where.versionId.in.length).length })),
  });
  return {
    semanticModelElement: table('elements'),
    changeItem: table('historyItems'),
    changeSnapshot: byVersion(table('historyCopies')),
    changeVersion: table('historyVersions'),
    changeBlob: table('historyTexts'),
    semanticModelRun: table('runs'),
    semanticModelContextPart: table('parts'),
    semanticModelEvidenceClaim: table('evidenceClaims'),
    semanticModelEvidenceRead: table('evidenceReads'),
    excelJob: table('excelJobs'),
    llmTrace: table('traces'),
  };
}

/** The real store's recorder over a fake row; the rest of the store is stubbed. */
function setup(rows: Record<string, number> = {}) {
  const prisma = prismaFake(rows);
  const tx = {
    $executeRaw: jest.fn(),
    semanticModelDeletion: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    semanticModel: { delete: jest.fn().mockResolvedValue({ name: 'Ventas' }) },
    auditEvent: { create: jest.fn() },
  };
  const db = Object.assign(prisma, {
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
    semanticModelDeletion: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  }) as unknown as PrismaService;
  const store = new SemanticModelDeletionStore(db);
  const claim = () => ({
    semanticModelId: ID,
    token: 'mine',
    userId: USER,
    steps: MODEL_DELETION_STEPS.initial().map((s) => (s.key === 'take_out_of_use' ? { ...s, state: 'done' as const } : s)),
  });
  const stubs = {
    claim: jest.spyOn(store, 'claim').mockImplementation(async () => claim()),
    continue: jest.spyOn(store, 'continue').mockImplementation(async () => claim()),
    takeOver: jest.spyOn(store, 'takeOver').mockResolvedValue(null),
    read: jest.spyOn(store, 'read').mockResolvedValue(null),
    stop: jest.spyOn(store, 'stop'),
    finish: jest.spyOn(store, 'finish'),
  };
  const service = new SemanticModelDeletionService(db, store);
  service.wait = jest.fn(async () => undefined);
  const run = () => service.removeSemanticModelAndWait(ID, USER);
  return { prisma, tx, service, stubs, claim, run };
}

const stoppedRow = { status: 'stopped' as const, steps: [], errorCode: 'database_error' };
const code = (error: unknown) => (error as HttpException).getResponse() as { code: string };

describe('SemanticModelDeletionService', () => {
  const logged: string[] = [];
  const services: SemanticModelDeletionService[] = [];
  const make = (rows?: Record<string, number>) => {
    const made = setup(rows);
    services.push(made.service);
    return made;
  };

  beforeEach(() => {
    logged.length = 0;
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.join(' ')));
    }
  });
  afterEach(async () => {
    for (const service of services.splice(0)) await service.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('deletes the rows of the steps in order, then the model', async () => {
    const { run, prisma, stubs } = make({ elements: 3, historyItems: 4, historyCopies: 2, historyVersions: 3, historyTexts: 1, excelJobs: 2, traces: 2, runs: 1, parts: 2 });
    const order: string[] = [];
    for (const [name, table] of Object.entries(prisma)) {
      const remove = (table as any).deleteMany;
      if (remove) remove.mockImplementation(async ({ where }: any) => (order.push(name), { count: (table as any).ids.splice(0, (where.id ?? where.versionId).in.length).length }));
    }

    await run();

    expect(order).toEqual([
      'semanticModelElement',
      // Its change history (#1163)
      'changeItem',
      'changeSnapshot',
      'changeVersion',
      'changeBlob',
      'llmTrace',
      'semanticModelRun',
      // Its Excel jobs (#1260)
      'excelJob',
      'semanticModelContextPart',
    ]);
    expect(stubs.finish).toHaveBeenCalledTimes(1);
    expect(stubs.stop).not.toHaveBeenCalled();
  });

  it('answers before the background work starts, and starts it also when the answer fails', async () => {
    const { service, prisma } = make({ elements: 1 });
    const answer = jest.fn(async () => {
      expect(prisma.semanticModelElement.count).not.toHaveBeenCalled();
      throw new NotFoundException();
    });

    await expect(service.removeSemanticModel(ID, READER, answer)).rejects.toBeInstanceOf(NotFoundException);
    await tick();

    expect(prisma.semanticModelElement.count).toHaveBeenCalled();
  });

  it('tries a step three times for a passing failure, then stops with database_error', async () => {
    const { run, prisma, stubs, service } = make({ elements: 1 });
    prisma.semanticModelElement.deleteMany.mockRejectedValue(unreachable());

    const error = await run().catch((e: unknown) => e);

    expect(code(error)).toMatchObject({ code: 'SEMANTIC_MODEL_DELETION_STOPPED', details: { semanticModelId: ID, errorCode: 'database_error' } });
    expect((error as HttpException).getStatus()).toBe(503);
    expect(prisma.semanticModelElement.deleteMany).toHaveBeenCalledTimes(3);
    expect((service.wait as jest.Mock).mock.calls).toEqual([[2000], [8000]]);
    expect(stubs.stop).toHaveBeenCalledWith(expect.anything(), 'delete_review', 'database_error');
    expect(logged.join('\n')).not.toContain('secret message');
  });

  it('stops at once, with internal, for a failure another try cannot help', async () => {
    const { run, prisma, stubs } = make({ parts: 1 });
    prisma.semanticModelContextPart.deleteMany.mockRejectedValue(new Error('bug'));

    await expect(run()).rejects.toBeInstanceOf(HttpException);

    expect(prisma.semanticModelContextPart.deleteMany).toHaveBeenCalledTimes(1);
    expect(stubs.stop).toHaveBeenCalledWith(expect.anything(), 'delete_model', 'internal');
  });

  it.each([
    ['delete_review', 2, 2, 'semanticModelElement'],
    ['delete_runs', 3, 50, 'llmTrace'],
    ['delete_model', 4, 90, 'semanticModelContextPart'],
  ] as const)('stops in the step whose rows cannot be counted (%s)', async (key, stepIndex, percent, table) => {
    const { run, prisma, tx } = make({ elements: 1 });
    prisma[table].count.mockRejectedValue(new Error('bug'));

    await expect(run()).rejects.toBeInstanceOf(HttpException);

    const [{ data }] = tx.semanticModelDeletion.updateMany.mock.lastCall!;
    const now = new Date();
    const view = toModelDeletionView({ ...data, startedAt: now, updatedAt: now });
    expect(view).toMatchObject({ status: 'stopped', errorCode: 'internal', stepIndex, percent, canRetry: true });
    expect(view!.steps.filter((s) => s.state === 'failed')).toEqual([{ key, state: 'failed', done: null, total: null, errorCode: 'internal' }]);
    expect(prisma[table].deleteMany).not.toHaveBeenCalled();
  });

  it('counts again when the count failed for a passing reason, and stores the total', async () => {
    const { run, prisma, tx } = make({ elements: 3 });
    prisma.semanticModelElement.count.mockRejectedValueOnce(unreachable());

    await run();

    expect(tx.auditEvent.create).toHaveBeenLastCalledWith({
      data: expect.objectContaining({ action: 'semantic_model.deleted', meta: { name: 'Ventas', counts: { delete_review: 3, delete_runs: 0, delete_model: 0 } } }),
    });
  });

  it('a step that goes on keeps its total and catches up with what was deleted', async () => {
    const { run, prisma, stubs, claim, tx } = make({ elements: 4 });
    const steps = claim().steps.map((s) => (s.key === 'delete_review' ? { ...s, done: 2, total: 10 } : s));
    stubs.claim.mockResolvedValue({ ...claim(), steps });
    prisma.semanticModelElement.deleteMany.mockRejectedValue(new Error('bug'));

    await expect(run()).rejects.toBeInstanceOf(HttpException);

    const [{ data }] = tx.semanticModelDeletion.updateMany.mock.lastCall!;
    expect(data.steps[1]).toMatchObject({ state: 'failed', done: 6, total: 10 });
  });

  it('writes nothing more when the claim is lost', async () => {
    const { run, prisma, stubs } = make({ elements: 1 });
    prisma.semanticModelElement.count.mockRejectedValue(new JobClaimLostError());

    // The row is gone when it looks
    await run();

    expect(stubs.stop).not.toHaveBeenCalled();
    expect(stubs.finish).not.toHaveBeenCalled();
    expect(prisma.semanticModelElement.deleteMany).not.toHaveBeenCalled();
  });

  describe('removeSemanticModelAndWait', () => {
    it('does nothing when there is no such model', async () => {
      const { run, stubs, prisma } = make({ elements: 1 });
      stubs.claim.mockRejectedValue(new NotFoundException());
      await run();
      expect(prisma.semanticModelElement.count).not.toHaveBeenCalled();
    });

    it('passes a refusal on', async () => {
      const { run, stubs } = make();
      const inUse = new ConflictException({ code: 'SEMANTIC_MODEL_IN_USE' });
      stubs.claim.mockRejectedValue(inUse);
      await expect(run()).rejects.toBe(inUse);
    });

    it('waits for a deletion another process runs', async () => {
      const { run, stubs, service } = make();
      stubs.claim.mockRejectedValue(semanticModelDeleting());
      stubs.read.mockResolvedValueOnce({ ...stoppedRow, status: 'running' }).mockResolvedValue(null);

      await run();

      expect(service.wait).toHaveBeenCalledTimes(1);
      expect(stubs.continue).not.toHaveBeenCalled();
    });

    it('takes over an abandoned one', async () => {
      const { run, stubs, claim } = make({ elements: 1 });
      stubs.claim.mockRejectedValue(semanticModelDeleting());
      stubs.read.mockResolvedValueOnce({ ...stoppedRow, status: 'running' }).mockResolvedValue(null);
      stubs.takeOver.mockResolvedValue(claim());

      await run();

      expect(stubs.finish).toHaveBeenCalledTimes(1);
    });

    it('continues a stopped one once', async () => {
      const { run, stubs } = make();
      stubs.claim.mockRejectedValue(semanticModelDeleting());
      stubs.read.mockResolvedValueOnce(stoppedRow).mockResolvedValue(null);

      await run();

      expect(stubs.continue).toHaveBeenCalledTimes(1);
    });

    it('is 503 when it stops again after that', async () => {
      const { run, stubs, prisma } = make({ elements: 1 });
      stubs.claim.mockRejectedValue(semanticModelDeleting());
      stubs.read.mockResolvedValue(stoppedRow);
      prisma.semanticModelElement.deleteMany.mockRejectedValue(new Error('bug'));

      const error = await run().catch((e: unknown) => e);

      expect(code(error).code).toBe('SEMANTIC_MODEL_DELETION_STOPPED');
      expect(stubs.continue).toHaveBeenCalledTimes(1);
    });
  });

  it('gives its running deletion back when the process stops', async () => {
    const { service, prisma } = make({ elements: 1 });
    let release!: () => void;
    prisma.semanticModelElement.count.mockImplementation(() => new Promise<number>((resolve) => (release = () => resolve(1))));
    await service.removeSemanticModel(ID, READER, async () => undefined);
    await tick();

    await service.onModuleDestroy();
    release();
    await tick();

    const db = prisma as unknown as { semanticModelDeletion: { updateMany: jest.Mock } };
    expect(db.semanticModelDeletion.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ claimToken: null }) }),
    );
    expect(prisma.semanticModelElement.deleteMany).not.toHaveBeenCalled();
  });
});
