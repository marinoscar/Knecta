import { randomBytes } from 'crypto';
import { ConnectionsService } from '../connections.service';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';

/** Updating or deleting a connection closes its pooled warehouse sessions (DA2.11). */
describe('ConnectionsService pool eviction', () => {
  const row = {
    id: 'conn-1',
    name: 'Warehouse',
    description: null,
    dbType: 'postgresql',
    host: 'h',
    port: 5432,
    databaseName: 'db',
    username: 'u',
    encryptedCredential: null,
    useSsl: false,
    options: null,
    createdByUserId: 'user-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    lastTestedAt: null,
    lastTestResult: null,
    lastTestMessage: null,
  };
  let prisma: ReturnType<typeof createMockPrismaService>;
  let pool: { evict: jest.Mock };
  let service: ConnectionsService;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  beforeEach(() => {
    prisma = createMockPrismaService();
    prisma.dataConnection.findUnique.mockResolvedValue(row as any);
    prisma.dataConnection.update.mockResolvedValue(row as any);
    prisma.$transaction.mockImplementation((async (work: any) => (typeof work === 'function' ? work(prisma) : Promise.all(work))) as any);
    prisma.semanticModel.findMany.mockResolvedValue([]);
    prisma.semanticModelRun.count.mockResolvedValue(0);
    prisma.dataConnection.delete.mockResolvedValue(row as any);
    (prisma as any).auditEvent.create.mockResolvedValue({});
    pool = { evict: jest.fn().mockResolvedValue(undefined) };
    service = new ConnectionsService(prisma as any, {} as any, pool as any);
  });

  it('evicts on update (including a credential change)', async () => {
    await service.update('conn-1', { password: 'rotated' } as any, { id: 'user-1', roles: ['admin'] });
    expect(pool.evict).toHaveBeenCalledWith('conn-1');
  });

  it('evicts on delete', async () => {
    await service.delete('conn-1', 'user-1');
    expect(pool.evict).toHaveBeenCalledWith('conn-1');
  });

  it('works without a pool', async () => {
    const plain = new ConnectionsService(prisma as any, {} as any);
    await expect(plain.delete('conn-1', 'user-1')).resolves.toBeUndefined();
  });
});
