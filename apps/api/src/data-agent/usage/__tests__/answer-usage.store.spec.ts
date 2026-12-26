/**
 * QU.2 (#1053): the only writer of the usage tables, with a mocked client. On
 * PostgreSQL: test/answer-usage.pg.integration.spec.ts.
 */
import { Prisma } from '@prisma/client';
import { saveAnswerUsage, type AnswerUsageIds } from '../answer-usage.store';
import { answer, baseSql, derive } from './usage.fixture';

const IDS: AnswerUsageIds = {
  ontologyId: '11111111-1111-4111-8111-111111111111',
  messageId: '22222222-2222-4222-8222-222222222222',
  chatId: '33333333-3333-4333-8333-333333333333',
  userId: null,
  answeredAt: new Date('2026-12-01T10:00:00Z'),
};

function client(ontology: Array<{ status: string }> = [{ status: 'ready' }]) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue(ontology),
    dataAgentAnswerUsage: { upsert: jest.fn().mockResolvedValue({ id: 'usage-1' }) },
    dataAgentAnswerUsageElement: { deleteMany: jest.fn(), createMany: jest.fn() },
  };
  const db = { $transaction: jest.fn(async (work: (t: typeof tx) => Promise<void>) => work(tx)) };
  return { tx, db };
}

describe('saveAnswerUsage (QU.2)', () => {
  it('upserts by message and replaces the elements in one transaction', async () => {
    const { tx, db } = client();
    const usage = answer();
    await expect(saveAnswerUsage(db as never, IDS, usage)).resolves.toBe(true);
    expect(db.$transaction).toHaveBeenCalledTimes(1);

    const [{ where, create, update }] = tx.dataAgentAnswerUsage.upsert.mock.calls[0];
    expect(where).toEqual({ messageId: IDS.messageId });
    expect(create).toEqual({ ...update, messageId: IDS.messageId });
    expect(update).toMatchObject({ ontologyId: IDS.ontologyId, chatId: IDS.chatId, userId: null, answeredAt: IDS.answeredAt, patternKey: usage.patternKey });
    expect(update).not.toHaveProperty('elements');
    expect(tx.dataAgentAnswerUsageElement.deleteMany).toHaveBeenCalledWith({ where: { usageId: 'usage-1' } });
    expect(tx.dataAgentAnswerUsageElement.createMany).toHaveBeenCalledWith({
      data: usage.elements.map((e) => ({ ...e, usageId: 'usage-1', ontologyId: IDS.ontologyId, answeredAt: IDS.answeredAt })),
    });
  });

  it('stores no pattern as a database null and writes no element rows', async () => {
    const { tx, db } = client();
    await saveAnswerUsage(db as never, IDS, derive(null));
    expect(tx.dataAgentAnswerUsage.upsert.mock.calls[0][0].create.pattern).toBe(Prisma.DbNull);
    expect(tx.dataAgentAnswerUsageElement.deleteMany).toHaveBeenCalled();
    expect(tx.dataAgentAnswerUsageElement.createMany).not.toHaveBeenCalled();
  });

  it('writes in the transaction it is given', async () => {
    const { tx } = client();
    await expect(saveAnswerUsage(tx as never, IDS, answer(baseSql()))).resolves.toBe(true);
    expect(tx.dataAgentAnswerUsage.upsert).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['being deleted', [{ status: 'deleting' }]],
    ['gone', []],
  ])('writes nothing and answers false for an ontology %s', async (_case, ontology) => {
    const { tx, db } = client(ontology);
    await expect(saveAnswerUsage(db as never, IDS, answer())).resolves.toBe(false);
    expect(tx.dataAgentAnswerUsage.upsert).not.toHaveBeenCalled();
    expect(tx.dataAgentAnswerUsageElement.deleteMany).not.toHaveBeenCalled();
  });

  it('lets any other failure through', async () => {
    const { tx, db } = client();
    tx.dataAgentAnswerUsage.upsert.mockRejectedValue(new Error('down'));
    await expect(saveAnswerUsage(db as never, IDS, answer())).rejects.toThrow('down');
  });
});
