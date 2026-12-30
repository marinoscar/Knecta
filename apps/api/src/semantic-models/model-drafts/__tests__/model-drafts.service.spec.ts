import { ModelDraftsService } from '../model-drafts.service';
import { asAdmin } from '../../../../test/helpers/people';

/**
 * Requests that wait for a person's lock each hold a connection of the pool:
 * with more of them than the pool has, the one that holds the lock stopped and
 * the others answered 503 BULK_TIMEOUT (#1340). The service takes turns first.
 */
describe('ModelDraftsService: creations take turns before they open a transaction', () => {
  function build() {
    const open = { all: 0, most: 0, of: new Map<string, number>(), mostOfOne: 0 };
    const prisma = {
      $transaction: jest.fn(async (work: (tx: unknown) => Promise<unknown>) => {
        let user = '';
        open.most = Math.max(open.most, ++open.all);
        try {
          return await work({
            $executeRaw: jest.fn(async (_sql: unknown, key: string) => {
              user = key;
              open.of.set(user, (open.of.get(user) ?? 0) + 1);
              open.mostOfOne = Math.max(open.mostOfOne, open.of.get(user)!);
              await new Promise((resolve) => setTimeout(resolve, 2));
            }),
            semanticModelDraft: {
              findMany: jest.fn().mockResolvedValue([]),
              create: jest.fn(async () => ({ id: 'd', connectionIds: [], selection: [], updatedAt: new Date(), createdAt: new Date() })),
            },
          });
        } finally {
          open.all--;
          open.of.set(user, open.of.get(user)! - 1);
        }
      }),
    };
    return { service: new ModelDraftsService(prisma as never, {} as never), prisma, open };
  }

  it('one at a time of a person and two in all, and every one is made', async () => {
    const { service, prisma, open } = build();

    await Promise.all(['ana', 'luis', 'rosa'].flatMap((user) => Array.from({ length: 14 }, () => service.create({}, asAdmin(user)))));

    expect(prisma.$transaction).toHaveBeenCalledTimes(42);
    expect(open).toMatchObject({ most: 2, mostOfOne: 1 });
  });

  it('a refused creation gives its turn back', async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockRejectedValueOnce(new Error('refused'));

    await expect(service.create({}, asAdmin('ana'))).rejects.toThrow('refused');
    await expect(service.create({}, asAdmin('ana'))).resolves.toMatchObject({ id: 'd' });
  });
});

describe('ModelDraftsService: what a run takes of the query history choices (#1378)', () => {
  it('only those of connections with a table, which the start of the run checks', async () => {
    const [read, empty] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    const draft = {
      id: 'd', name: 'Ventas', description: '', connectionIds: [read, empty], selection: [{ connectionId: read, database: 'db', schema: 's', table: 't' }],
      queryHistory: { [read]: false, [empty]: true }, updatedAt: new Date(), contextParts: [],
    };
    const service = new ModelDraftsService({ semanticModelDraft: { findFirst: async () => draft } } as never, {} as never);

    expect((await service.forRun('d', 'ana')).queryHistory).toEqual({ [read]: false });
  });
});
