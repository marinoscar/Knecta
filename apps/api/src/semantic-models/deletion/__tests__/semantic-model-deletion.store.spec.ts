import { HttpException } from '@nestjs/common';
import { JobClaimLostError } from '../../../common/jobs/job-claim';
import type { PrismaService } from '../../../prisma/prisma.service';
import { MODEL_DELETION_STEPS } from '../model-deletion-steps';
import { SemanticModelDeletionStore } from '../semantic-model-deletion.store';

const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

function prismaFake() {
  const tx = {
    $executeRaw: jest.fn(),
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ status: 'ready' }), update: jest.fn(), delete: jest.fn().mockResolvedValue({ name: 'Ventas' }) },
    ontology: { findMany: jest.fn().mockResolvedValue([]) },
    semanticModelRun: { findFirst: jest.fn().mockResolvedValue(null) },
    semanticModelDeletion: { create: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    semanticModelSuggestionJob: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    auditEvent: { create: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((work: (client: typeof tx) => unknown) => work(tx)),
    semanticModelDeletion: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  return { tx, prisma, store: new SemanticModelDeletionStore(prisma as unknown as PrismaService) };
}

const body = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  return { status: (error as HttpException).getStatus(), ...((error as HttpException).getResponse() as object) };
};
const audits = (tx: ReturnType<typeof prismaFake>['tx']) => tx.auditEvent.create.mock.calls.map(([{ data }]) => [data.action, data.meta]);
const stored = (states: string[]) => MODEL_DELETION_STEPS.initial().map((step, i) => ({ ...step, state: states[i], done: 3, total: 9 }));

describe('SemanticModelDeletionStore', () => {
  const jobs: { close: () => void }[] = [];
  afterEach(() => jobs.splice(0).forEach((job) => job.close()));

  describe('claim', () => {
    it('takes the model out of use and records the deletion in one transaction', async () => {
      const { store, tx, prisma } = prismaFake();

      const claim = await store.claim(ID, USER);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.semanticModel.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'deleting' } }));
      expect(tx.semanticModelDeletion.create.mock.calls[0][0].data).toMatchObject({
        semanticModelId: ID,
        status: 'running',
        claimToken: claim.token,
        startedByUserId: USER,
      });
      expect(claim.steps.map((s) => s.state)).toEqual(['done', 'waiting', 'waiting', 'waiting']);
      expect(audits(tx)).toEqual([['semantic_model.deletion_started', {}]]);
    });

    it('asks the synonym suggestions that are being made to stop', async () => {
      const { store, tx } = prismaFake();
      await store.claim(ID, USER);
      expect(tx.semanticModelSuggestionJob.updateMany).toHaveBeenCalledWith({
        where: { semanticModelId: ID, status: 'running', cancelRequestedAt: null },
        data: { cancelRequestedAt: expect.any(Date) },
      });
    });

    it.each([
      ['there is no such model', 404, undefined, (tx: any) => tx.semanticModel.findUnique.mockResolvedValue(null)],
      ['it is being deleted', 409, 'SEMANTIC_MODEL_DELETING', (tx: any) => tx.semanticModel.findUnique.mockResolvedValue({ status: 'deleting' })],
      ['an ontology uses it', 409, 'SEMANTIC_MODEL_IN_USE', (tx: any) => tx.ontology.findMany.mockResolvedValue([{ id: 'o', name: 'n' }])],
      ['a run is live', 409, 'RUN_IN_PROGRESS', (tx: any) => tx.semanticModelRun.findFirst.mockResolvedValue({ id: 'r' })],
    ])('refuses when %s, and writes nothing', async (_why, status, code, arrange) => {
      const { store, tx } = prismaFake();
      arrange(tx);

      const refused = await body(store.claim(ID, USER));

      expect(refused).toMatchObject({ status, ...(code ? { code } : {}) });
      expect(tx.semanticModel.update).not.toHaveBeenCalled();
      expect(tx.semanticModelDeletion.create).not.toHaveBeenCalled();
      expect(tx.auditEvent.create).not.toHaveBeenCalled();
    });
  });

  describe('continue', () => {
    it('is 404 without a deletion', async () => {
      const { store } = prismaFake();
      expect(await body(store.continue(ID, USER))).toMatchObject({ status: 404 });
    });

    it('goes on at the first step not done, keeping what was reached', async () => {
      const { store, tx, prisma } = prismaFake();
      prisma.semanticModelDeletion.findUnique.mockResolvedValue({ status: 'stopped', steps: stored(['done', 'done', 'failed', 'waiting']) });

      const claim = await store.continue(ID, USER);

      expect(claim.steps.map((s) => [s.state, s.done])).toEqual([['done', 3], ['done', 3], ['waiting', 3], ['waiting', 3]]);
      expect(tx.semanticModelDeletion.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { semanticModelId: ID, status: 'stopped' }, data: expect.objectContaining({ errorCode: null, stoppedAt: null }) }),
      );
      expect(audits(tx)).toEqual([['semantic_model.deletion_continued', { step: 'delete_runs' }]]);
    });

    it('is 409 DELETION_RUNNING when it is not stopped, and is not audited', async () => {
      const { store, tx, prisma } = prismaFake();
      prisma.semanticModelDeletion.findUnique.mockResolvedValue({ status: 'running', steps: [] });
      tx.semanticModelDeletion.updateMany.mockResolvedValue({ count: 0 });

      expect(await body(store.continue(ID, USER))).toMatchObject({ status: 409, code: 'DELETION_RUNNING' });
      expect(tx.auditEvent.create).not.toHaveBeenCalled();
    });
  });

  describe('takeOver', () => {
    it('is null when the deletion is not abandoned', async () => {
      const { store, prisma } = prismaFake();
      prisma.semanticModelDeletion.findFirst.mockResolvedValue(null);
      expect(await store.takeOver(ID)).toBeNull();
      expect(prisma.semanticModelDeletion.updateMany).not.toHaveBeenCalled();
    });

    it('claims with a new token, for whoever started it', async () => {
      const { store, prisma } = prismaFake();
      prisma.semanticModelDeletion.findFirst.mockResolvedValue({ steps: stored(['done', 'running', 'waiting', 'waiting']), startedByUserId: USER });

      const claim = (await store.takeOver(ID))!;

      expect(claim.userId).toBe(USER);
      expect(claim.steps[1]).toMatchObject({ state: 'waiting', done: 3, total: 9 });
      const [{ where, data }] = prisma.semanticModelDeletion.updateMany.mock.calls[0];
      // The condition again, so that one of several processes wins
      expect(where).toMatchObject({ semanticModelId: ID, status: 'running', OR: expect.any(Array) });
      expect(data).toMatchObject({ claimToken: claim.token, attempt: { increment: 1 } });
    });

    it('is null when another process was faster', async () => {
      const { store, prisma } = prismaFake();
      prisma.semanticModelDeletion.findFirst.mockResolvedValue({ steps: [], startedByUserId: null });
      prisma.semanticModelDeletion.updateMany.mockResolvedValue({ count: 0 });
      expect(await store.takeOver(ID)).toBeNull();
    });
  });

  describe('the end', () => {
    const jobOf = (store: SemanticModelDeletionStore) => {
      const steps = MODEL_DELETION_STEPS.initial().map((s) => (s.key === 'take_out_of_use' ? s : { ...s, total: 2, done: 2 }));
      const job = store.job({ semanticModelId: ID, token: 'mine', steps, userId: USER });
      jobs.push(job);
      return job;
    };

    it('deletes the row of the model and audits the name and the counts of the steps', async () => {
      const { store, tx } = prismaFake();

      await store.finish(jobOf(store));

      expect(tx.semanticModel.delete).toHaveBeenCalledWith({ where: { id: ID }, select: { name: true } });
      expect(audits(tx)).toEqual([['semantic_model.deleted', { name: 'Ventas', counts: { delete_review: 2, delete_runs: 2, delete_model: 2 } }]]);
    });

    it('deletes nothing when the claim is lost', async () => {
      const { store, tx } = prismaFake();
      tx.semanticModelDeletion.updateMany.mockResolvedValue({ count: 0 });

      await expect(store.finish(jobOf(store))).rejects.toBeInstanceOf(JobClaimLostError);
      expect(tx.semanticModel.delete).not.toHaveBeenCalled();
      expect(tx.auditEvent.create).not.toHaveBeenCalled();
    });

    it('stops with the step and the code', async () => {
      const { store, tx } = prismaFake();

      await store.stop(jobOf(store), 'delete_runs', 'database_error');

      expect(tx.semanticModelDeletion.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'stopped', errorCode: 'database_error' });
      expect(audits(tx)).toEqual([['semantic_model.deletion_stopped', { step: 'delete_runs', code: 'database_error' }]]);
    });

    it('gives back a running deletion by its token', async () => {
      const { store, prisma } = prismaFake();

      await store.release(jobOf(store));

      expect(prisma.semanticModelDeletion.updateMany).toHaveBeenCalledWith({
        where: { semanticModelId: ID, status: 'running', claimToken: 'mine' },
        data: expect.objectContaining({ claimToken: null }),
      });
    });
  });
});
