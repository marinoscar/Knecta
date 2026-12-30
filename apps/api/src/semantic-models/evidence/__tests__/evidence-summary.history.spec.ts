/** #1349: the summary shows one query history per connection, whatever its number of sources in the model. */
import { EvidenceSummaryService } from '../evidence-summary.service';

describe('EvidenceSummaryService: query history (#1349)', () => {
  const prisma = {
    semanticModel: {
      findUnique: jest.fn(async () => ({ id: 'm', sources: [{ key: 'a', connectionId: 'c1' }, { key: 'b', connectionId: 'c1' }], contextParts: [] })),
    },
  };
  const read = (sourceKey: string, connectionId: string | null, statements: number) => ({
    sourceKind: 'query_history',
    sourceKey,
    sourceRef: '',
    connectionId,
    status: 'read',
    code: null,
    read: statements,
  parsed: statements,
  failed: {},
  durationMs: 1,
  runId: 'r',
    createdAt: new Date(),
  });
  const claim = (sourceKey: string, claims: number) => ({ sourceKind: 'query_history', sourceKey, sourceRef: '', kind: 'join', claims });

  it('adds up the claims of its sources and keeps its newest read, also one from before its first source changed', async () => {
    // Newest first, as the store gives them
    const store = { latestReads: jest.fn(async () => [read('b', 'c1', 7), read('a', 'c1', 3)]), countClaims: jest.fn(async () => [claim('a', 2), claim('b', 3)]) };

    const summary = await new EvidenceSummaryService(prisma as never, store as never).summary('m');

    expect(summary.claims).toEqual({ join: 5 });
    expect(summary.sources).toEqual([expect.objectContaining({ sourceKind: 'query_history', connectionId: 'c1', statementsRead: 7, claims: { join: 5 } })]);
  });
});
