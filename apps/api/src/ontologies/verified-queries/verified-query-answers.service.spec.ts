import { VerifiedQueryAnswersService } from './verified-query-answers.service';

/** Which answers a verified query was saved from (ANS.2, #973). */
describe('VerifiedQueryAnswersService', () => {
  const findMany = jest.fn();
  const service = new VerifiedQueryAnswersService({ dataAgentVerifiedQuery: { findMany } } as any);
  const saved = (sourceMessageId: string | null, id: string, status: string) => ({
    id,
    status,
    sourceMessageId,
    createdByUserId: 'u1',
    createdAt: new Date('2026-01-01T00:00:00Z'),
  });

  beforeEach(() => findMany.mockReset());

  it('lists the answers with an active query, once each, of one ontology or of all', async () => {
    findMany.mockResolvedValue([{ sourceMessageId: 'm1' }, { sourceMessageId: 'm1' }, { sourceMessageId: 'm2' }, { sourceMessageId: null }]);
    expect(await service.verifiedMessageIds('o1')).toEqual(['m1', 'm2']);
    expect(findMany.mock.calls[0][0].where).toEqual({ ontologyId: 'o1', status: 'active', sourceMessageId: { not: null } });
    await service.verifiedMessageIds(null);
    expect(findMany.mock.calls[1][0].where).toEqual({ status: 'active', sourceMessageId: { not: null } });
  });

  it('gives each answer its newest active query, else its newest', async () => {
    // Newest first, as the read orders them
    findMany.mockResolvedValue([
      saved('m1', 'newest-disabled', 'disabled'),
      saved('m1', 'newer-active', 'active'),
      saved('m1', 'older-active', 'active'),
      saved('m2', 'newest-disabled-2', 'disabled'),
      saved('m2', 'older-disabled', 'disabled'),
      saved(null, 'none', 'active'),
    ]);
    const map = await service.forMessages(['m1', 'm2', 'm3']);
    expect([...map].map(([messageId, q]) => [messageId, q.id, q.status])).toEqual([
      ['m1', 'newer-active', 'active'],
      ['m2', 'newest-disabled-2', 'disabled'],
    ]);
    // Ids, status, author and time: never the question, SQL or notes
    expect(Object.keys(map.get('m1')!).sort()).toEqual(['createdAt', 'createdByUserId', 'id', 'status']);
    expect(Object.keys(findMany.mock.calls[0][0].select).sort()).toEqual(['createdAt', 'createdByUserId', 'id', 'sourceMessageId', 'status']);
  });

  it('says which of some answers have an active query saved from them (#1062)', async () => {
    findMany.mockResolvedValue([{ sourceMessageId: 'm1' }, { sourceMessageId: 'm1' }, { sourceMessageId: null }]);
    expect([...(await service.verifiedAmong(['m1', 'm2']))]).toEqual(['m1']);
    expect(findMany.mock.calls[0][0]).toEqual({ where: { sourceMessageId: { in: ['m1', 'm2'] }, status: 'active' }, select: { sourceMessageId: true } });
    findMany.mockReset();
    expect((await service.verifiedAmong([])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('reads nothing for no answers', async () => {
    expect((await service.forMessages([])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
