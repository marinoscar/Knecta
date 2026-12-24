import { OntologyDeletionStore, type DeletionClaim } from '../ontology-deletion.store';
import { DELETION_STEP_KEYS } from '../deletion-steps';

function setup(held: boolean) {
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    ontologyDeletion: { updateMany: jest.fn(async () => ({ count: held ? 1 : 0 })) },
    ontology: { delete: jest.fn(async () => ({ name: 'Ventas' })) },
    auditEvent: { create: jest.fn(async () => ({})) },
  };
  const prisma = { $transaction: jest.fn(async (work: (t: typeof tx) => unknown) => work(tx)) };
  const claim: DeletionClaim = {
    ontologyId: 'ont-1',
    token: 't-1',
    userId: 'user-1',
    steps: DELETION_STEP_KEYS.map((key, i) => ({ key, state: 'done', done: i * 10, total: i ? i * 10 : null, errorCode: null })),
  };
  return { tx, claim, store: new OntologyDeletionStore(prisma as any, {} as any) };
}

describe('OntologyDeletionStore.finish', () => {
  it('audits the name of the ontology that is gone, beside the counts, in the same transaction', async () => {
    const { tx, claim, store } = setup(true);
    await expect(store.finish(claim)).resolves.toBe(true);
    expect(tx.auditEvent.create).toHaveBeenCalledWith({
      data: {
        actorUserId: 'user-1',
        action: 'ontology.deleted',
        targetType: 'ontology',
        targetId: 'ont-1',
        meta: { name: 'Ventas', counts: { delete_graph: 10, delete_glossary: 20, delete_chats: 30, delete_rest: 40 } },
      },
    });
  });

  it('deletes and audits nothing when the claim is lost', async () => {
    const { tx, claim, store } = setup(false);
    await expect(store.finish(claim)).resolves.toBe(false);
    expect(tx.ontology.delete).not.toHaveBeenCalled();
    expect(tx.auditEvent.create).not.toHaveBeenCalled();
  });
});
