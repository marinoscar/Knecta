import { UsageGroupsReader, type GroupMember } from '../usage-groups.reader';

const scope = { ontologyId: 'o', from: new Date(0), to: new Date() };
const at = (day: number) => new Date(Date.UTC(2026, 11, day));
const member = (messageId: string, day = 20): GroupMember => ({ messageId, userId: 'u', answeredAt: at(day), sqlFingerprint: 'f', verifiedQueryId: null, periodKind: null, rating: null });

function setup({ rows = [], feedback = [], stored = [] }: { rows?: unknown[]; feedback?: unknown[]; stored?: string[] } = {}) {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(rows),
    dataAgentAnswerFeedback: { findMany: jest.fn().mockResolvedValue(feedback) },
    dataChatMessage: { findMany: jest.fn(async ({ where }: any) => stored.filter((id) => where.id.in.includes(id)).map((id) => ({ id }))) },
  };
  return { prisma, reader: new UsageGroupsReader(prisma as never) };
}

describe('UsageGroupsReader', () => {
  it('groups the answers with their ratings: any down wins', async () => {
    const row = (patternKey: string, messageId: string) => ({ patternKey, messageId, userId: null, answeredAt: at(1), sqlFingerprint: null });
    const { reader } = setup({
      rows: [row('a', '1'), row('b', '2'), row('a', '3')],
      feedback: [{ messageId: '1', rating: 'up' }, { messageId: '1', rating: 'down' }, { messageId: '3', rating: 'up' }],
    });
    const groups = await reader.members(scope);
    expect([...groups].map(([key, members]) => [key, members.map((m) => [m.messageId, m.rating])])).toEqual([
      ['a', [['1', 'down'], ['3', 'up']]],
      ['b', [['2', null]]],
    ]);
  });

  it('reads nothing for no groups', async () => {
    const { prisma, reader } = setup();
    expect((await reader.members(scope, [])).size).toBe(0);
    expect((await reader.firstStored(new Map(), null)).size).toBe(0);
    expect((await reader.withQuestions([])).size).toBe(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.dataChatMessage.findMany).not.toHaveBeenCalled();
  });

  it('finds the newest stored answer of each list, however far back', async () => {
    const long = Array.from({ length: 12_000 }, (_, i) => member(`a${i}`));
    const { prisma, reader } = setup({ stored: ['a11999', 'b0', 'b1'] });
    const found = await reader.firstStored(new Map([['a', long], ['b', [member('b0'), member('b1')]], ['c', [member('gone')]]]), null);
    expect([...found].sort()).toEqual([['a', 'a11999'], ['b', 'b0']]);
    for (const [{ where }] of prisma.dataChatMessage.findMany.mock.calls) expect(where.id.in.length).toBeLessThanOrEqual(5_000);
  });

  it('finds the first answer that can be saved, reading one per list and more only where that one cannot', async () => {
    const { prisma, reader } = setup();
    const canSave = new Set(['a0', 'b2']);
    prisma.$queryRaw.mockImplementation(async (sql: any) =>
      sql.values.find(Array.isArray).map((id: string) => ({ id, status: 'complete', metadata: canSave.has(id) ? { toolCalls: [{ name: 'query_database', args: { sql: 'SELECT 1' } }] } : null })),
    );
    const lists = new Map(['a', 'b', 'c'].map((key) => [key, [0, 1, 2].map((i) => member(`${key}${i}`))]));
    expect([...(await reader.firstSavable(lists, null))]).toEqual([['a', 'a0'], ['b', 'b2']]);
    expect(prisma.$queryRaw.mock.calls.map(([sql]: any) => sql.values.find(Array.isArray))).toEqual([['a0', 'b0', 'c0'], ['b1', 'b2', 'c1', 'c2']]);
  });

  describe('an answer that found no data (#1095)', () => {
    const toolCalls = [{ name: 'query_database', args: { sql: 'SELECT 1' } }];
    const stored = (id: string, facts: object) => ({ id, status: 'complete', metadata: { toolCalls }, periodOverlap: null, result: null, ...facts });
    const reads = (prisma: ReturnType<typeof setup>['prisma']) => prisma.$queryRaw.mock.calls.map(([sql]: any) => sql.values.find(Array.isArray));
    const answering = (prisma: ReturnType<typeof setup>['prisma'], facts: (id: string) => object) =>
      prisma.$queryRaw.mockImplementation(async (sql: any) => sql.values.find(Array.isArray).map((id: string) => stored(id, facts(id))));

    it.each([
      ['no row', { result: { rowCount: 0 } }],
      ['one row of nulls', { result: { rowCount: 1, rows: [[null, null]] } }],
      ['a period without data', { periodOverlap: 'none', result: { rowCount: 3 } }],
    ])('is passed over for the next one that can be saved: %s', async (_, empty) => {
      const { prisma, reader } = setup();
      answering(prisma, (id) => (id === 'a0' ? empty : { result: { rowCount: 1, rows: [[0]] } }));
      const lists = new Map([['a', [member('a0'), member('a1')]]]);
      expect([...(await reader.firstSavable(lists, null))]).toEqual([['a', 'a1']]);
      expect(reads(prisma)).toEqual([['a0'], ['a1']]);
    });

    it('leaves a group with none other without an answer, reading in the same batches', async () => {
      const { prisma, reader } = setup();
      answering(prisma, (id) => ({ result: { rowCount: id === 'c0' ? 3 : 0 } }));
      const lists = new Map(['a', 'b', 'c'].map((key) => [key, [0, 1, 2].map((i) => member(`${key}${i}`))]));
      expect([...(await reader.firstSavable(lists, null))]).toEqual([['c', 'c0']]);
      expect(reads(prisma)).toEqual([['a0', 'b0', 'c0'], ['a1', 'a2', 'b1', 'b2']]);
    });

    it('costs no more reads than an answer that cannot be saved', async () => {
      const long = new Map([['a', Array.from({ length: 3_000 }, (_, i) => member(`a${i}`))]]);
      const cannotSave = setup();
      cannotSave.prisma.$queryRaw.mockImplementation(async (sql: any) => sql.values.find(Array.isArray).map((id: string) => stored(id, { metadata: null })));
      const noData = setup();
      answering(noData.prisma, () => ({ result: { rowCount: 0 } }));
      expect((await cannotSave.reader.firstSavable(long, null)).size).toBe(0);
      expect((await noData.reader.firstSavable(long, null)).size).toBe(0);
      expect(reads(noData.prisma).map((ids: string[]) => ids.length)).toEqual(reads(cannotSave.prisma).map((ids: string[]) => ids.length));
      expect(reads(noData.prisma).map((ids: string[]) => ids.length)).toEqual([1, 8, 64, 512, 1_000, 1_000, 415]);
    });
  });

  it('skips an answer outside the history unless it is kept', async () => {
    const { reader } = setup({ stored: ['old', 'kept'] });
    const lists = new Map([['a', [member('old', 1)]], ['b', [member('old', 1), member('kept', 1)]]]);
    expect([...(await reader.firstStored(lists, { from: at(10), keptMessageIds: ['kept'] }))]).toEqual([['b', 'kept']]);
  });
});
