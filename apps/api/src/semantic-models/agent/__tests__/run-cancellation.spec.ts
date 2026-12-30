/**
 * SMQ.14 (#322): a cancelled run stores no model and stays cancelled, whether
 * the graph reaches persist_model or fail_run after the person cancelled it.
 */
import { createPersistNode } from '../nodes/persist-model';
import { createFailRunNode } from '../nodes/fail-run';
import { isRunCancelled, RunEndedError } from '../run-cancellation';
import { BULK_TRANSACTION_OPTIONS } from '../../elements/element-batch';

function prismaWithStatus(status: string) {
  const tx = {
    semanticModelRun: {
      findUnique: jest.fn().mockResolvedValue({ status }),
      update: jest.fn(),
    },
    semanticModel: { create: jest.fn() },
  };
  const prisma = {
    semanticModelContextPart: { findMany: jest.fn().mockResolvedValue([]) },
    semanticModelRun: {
      findUnique: jest.fn().mockResolvedValue({ status, report: null }),
      update: jest.fn(),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return { prisma, tx };
}

const state: any = {
  runId: 'run-1',
  connectionId: 'c',
  databaseName: 'db',
  userId: 'u',
  selectedTables: ['public.orders'],
  semanticModel: { semantic_model: [{ name: 'm', datasets: [] }] },
  failedTables: [],
  failedTableDetails: [],
  datasets: [],
  phases: [],
};

describe('run cancellation (SMQ.14)', () => {
  it('isRunCancelled reads the status', async () => {
    expect(await isRunCancelled(prismaWithStatus('cancelled').prisma as any, 'run-1')).toBe(true);
    expect(await isRunCancelled(prismaWithStatus('executing').prisma as any, 'run-1')).toBe(false);
  });

  it('persist_model creates no model and does not complete a cancelled run', async () => {
    const { prisma, tx } = prismaWithStatus('cancelled');
    const out = await createPersistNode(prisma as any)(state);
    expect(out).toEqual({ semanticModelId: null });
    expect(tx.semanticModel.create).not.toHaveBeenCalled();
    expect(tx.semanticModelRun.update).not.toHaveBeenCalled();
  });

  it('persist_model rethrows errors other than a cancellation', async () => {
    const { prisma } = prismaWithStatus('executing');
    prisma.$transaction.mockRejectedValueOnce(new Error('db down'));
    await expect(createPersistNode(prisma as any)(state)).rejects.toThrow('db down');
    expect(new RunEndedError('x')).toBeInstanceOf(Error);
  });

  it('persist_model gives its transaction the bulk limits (#533)', async () => {
    const { prisma } = prismaWithStatus('cancelled');
    await createPersistNode(prisma as any)(state);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), BULK_TRANSACTION_OPTIONS);
  });

  it('fail_run leaves a cancelled run cancelled', async () => {
    const { prisma } = prismaWithStatus('cancelled');
    const out = await createFailRunNode(prisma as any)({ ...state, validation: { fatal: ['x'], warnings: [], autoFixes: [] } });
    expect(out.semanticModelId).toBeNull();
    expect(prisma.semanticModelRun.update).not.toHaveBeenCalled();
  });
});
