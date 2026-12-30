/** #1378: the logins and the grant are for whoever may change the switch: access level `owner` and `connections:write`. */
import { QueryHistoryController } from '../query-history.controller';
import { QueryHistoryService } from '../query-history.service';

describe('the query history switch, by reader', () => {
  const prisma = {
    dataConnection: {
      findUnique: jest.fn(async (): Promise<unknown> => ({ dbType: 'snowflake', updatedAt: new Date(0), queryHistory: { enabled: true, days: 30, excludeLogins: ['ETL_NOCHE'], updatedAt: new Date(0) } })),
    },
  };
  const discovery = { queryHistoryAccess: jest.fn(async () => ({ access: 'needs_permission' })), queryHistoryGrant: jest.fn(async () => 'GRANT ... TO ROLE KNECTA_ROLE;') };
  const settings = { getSettings: async () => ({ semanticModel: { evidence: { queryHistory: { enabled: true } } } }) };
  const service = new QueryHistoryService(prisma as never, discovery as never, settings as never);
  const read = (level: 'use' | 'owner', permissions: string[]) => new QueryHistoryController(service).getQueryHistory('c1', { id: 'u1', permissions } as never, level);

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['use', ['connections:read', 'connections:write']],
    ['owner', ['connections:read']],
  ] as const)('level %s with %j: no login, no grant, and the data source is not asked for it', async (level, permissions) => {
    await expect(read(level, [...permissions])).resolves.toMatchObject({ access: 'needs_permission', enabled: true, excludeLogins: null, grantSql: null });
    expect(discovery.queryHistoryGrant).not.toHaveBeenCalled();
  });

  it('level owner with connections:write sees both', async () => {
    await expect(read('owner', ['connections:write'])).resolves.toMatchObject({ excludeLogins: ['ETL_NOCHE'], grantSql: expect.stringContaining('KNECTA_ROLE') });
  });

  it('a connection deleted meanwhile is unknown', async () => {
    prisma.dataConnection.findUnique.mockResolvedValueOnce(null);
    await expect(read('owner', [])).rejects.toMatchObject({ status: 404, message: 'Connection with ID c1 not found' });
  });
});
