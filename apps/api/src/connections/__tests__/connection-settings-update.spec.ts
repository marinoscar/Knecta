import { randomBytes } from 'crypto';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';
import { ConnectionsService } from '../connections.service';

/** `PATCH` of a connection, for an administrator and for anybody else (#1443). */
const admin = { id: 'a', roles: ['admin'] };
const contributor = { id: 'o', roles: ['contributor'] };
const row = {
  id: 'c1', name: 'Import: sales', description: null, dbType: 's3', host: 's3.us-east-1.amazonaws.com', port: 443, databaseName: null, username: 'STORAGEKEY',
  encryptedCredential: 'enc' as string | null, useSsl: true, options: { bucket: 'the-bucket', pathPrefix: 'data-imports/i1/tables/r1', region: 'us-east-1' },
  createdByUserId: 'o', createdAt: new Date(), updatedAt: new Date(), lastTestedAt: null, lastTestResult: false, lastTestMessage: 'no such bucket: the-bucket',
};
const warehouse = { ...row, dbType: 'postgresql', username: 'reader', options: null, encryptedCredential: 'enc' };

describe('ConnectionsService.update', () => {
  let prisma: any;
  let service: ConnectionsService;
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });
  beforeEach(() => {
    prisma = createMockPrismaService();
    prisma.$transaction.mockImplementation(async (work: any) => work(prisma));
    prisma.dataConnection.update.mockImplementation(async ({ data }: any) => ({ ...row, ...data }));
    prisma.dataImport.findMany.mockResolvedValue([]);
    prisma.auditEvent.create.mockResolvedValue({});
    service = new ConnectionsService(prisma, { get: (key: string) => (key === 'storage.s3.accessKeyId' ? 'STORAGEKEY' : undefined) } as any);
  });
  const is = (stored: object) => prisma.dataConnection.findUnique.mockResolvedValue(stored);
  const written = () => prisma.dataConnection.update.mock.calls.map(([args]: any) => JSON.parse(JSON.stringify(args.data)));

  const changes = [
    { options: { ...row.options, pathPrefix: 'data-imports' } },
    { options: { bucket: 'the-bucket' } },
    { options: { ...row.options, endpointUrl: 'https://elsewhere.example' } },
    { host: 'elsewhere.example' },
    { dbType: 'postgresql', host: 'elsewhere.example', port: 5432 },
    { username: 'x' },
    { password: 'x' },
    { password: '' },
  ];
  it.each(changes)('with the connection of an import a person cannot send %j, and nothing is written', async (dto) => {
    is(row);
    const refused = { status: 403, response: { code: 'CONNECTION_CREATION_RESTRICTED' } };
    await expect(service.update('c1', { name: 'n', ...dto } as any, contributor)).rejects.toMatchObject(refused);
    expect(written()).toEqual([]);
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('any other connection takes a new address with its password only', async () => {
    is(warehouse);
    await expect(service.update('c1', { name: 'n', host: 'new.example' }, contributor)).rejects.toMatchObject({ status: 400, response: { code: 'CONNECTION_PASSWORD_REQUIRED' } });
    expect(written()).toEqual([]);
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    await service.update('c1', { host: 'new.example', password: 'mine' }, contributor);
    expect(written()).toEqual([{ host: 'new.example', encryptedCredential: expect.any(String) }]);
    await service.update('c1', { databaseName: 'sales', username: 'reader2' }, contributor);
    expect(written()[1]).toEqual({ databaseName: 'sales', username: 'reader2' });
  });

  it('reads and writes the row in one transaction, after its lock', async () => {
    is(warehouse);
    await service.update('c1', { port: 5439 }, admin);
    const [lock, read, write] = [prisma.$executeRaw, prisma.dataConnection.findUnique, prisma.dataConnection.update].map((f: jest.Mock) => f.mock.invocationCallOrder[0]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw.mock.calls[0][0].join('?')).toContain('FOR UPDATE');
    expect(lock).toBeLessThan(read);
    expect(read).toBeLessThan(write);
  });

  it('name, description and unchanged settings are written, the settings not', async () => {
    is(row);
    await service.update('c1', { name: 'Mine', description: 'd', dbType: 's3', host: row.host, port: 443, username: 'STORAGEKEY', databaseName: null, useSsl: true, options: { ...row.options } }, contributor);
    expect(written()).toEqual([{ name: 'Mine', description: 'd' }]);
  });

  it('writes only what changes, so that an old value sent along undoes nothing', async () => {
    is(warehouse);
    await service.update('c1', { host: warehouse.host, port: 5439, username: 'reader' }, admin);
    expect(written()).toEqual([{ port: 5439 }]);
  });

  it('an administrator changes everything, with the stored password kept', async () => {
    is(warehouse);
    await service.update('c1', { host: 'new.example', options: { a: 1 } }, admin);
    expect(written()).toEqual([{ host: 'new.example', options: { a: 1 } }]);
    expect(prisma.dataImport.findMany).not.toHaveBeenCalled();
  });
});
