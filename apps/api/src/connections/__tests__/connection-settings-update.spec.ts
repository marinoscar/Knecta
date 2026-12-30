import { randomBytes } from 'crypto';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';
import { ConnectionsService } from '../connections.service';
import { getDriver } from '../drivers';

jest.mock('../drivers', () => ({ ...jest.requireActual('../drivers'), getDriver: jest.fn() }));

/** `PATCH`, `POST :id/test` and the answers, for an owner who is no administrator (#1378). */
const admin = { id: 'a', roles: ['admin'] };
const owner = { id: 'o', roles: ['contributor'] };
const row = {
  id: 'c1', name: 'Import: sales', description: null, dbType: 's3', host: 's3.us-east-1.amazonaws.com', port: 443, databaseName: null, username: 'STORAGEKEY',
  encryptedCredential: 'enc' as string | null, useSsl: true, options: { bucket: 'the-bucket', pathPrefix: 'data-imports/i1/tables/r1', region: 'us-east-1' },
  createdByUserId: 'o', ownerUserId: 'o', createdAt: new Date(), updatedAt: new Date(), lastTestedAt: null, lastTestResult: false, lastTestMessage: 'no such bucket: the-bucket',
};
const warehouse = { ...row, dbType: 'postgresql', username: 'reader', options: null, encryptedCredential: 'enc' };

describe('settings of a connection', () => {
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
  it.each(changes)('the owner of an import cannot send %j, and nothing is written', async (dto) => {
    is(row);
    const refused = { status: 403, response: { code: 'CONNECTION_CREATION_RESTRICTED' } };
    await expect(service.update('c1', { name: 'n', ...dto } as any, owner)).rejects.toMatchObject(refused);
    expect(written()).toEqual([]);
    expect(prisma.auditEvent.create).not.toHaveBeenCalled();
  });

  it('any other connection refuses its owner the same while the switch is off', async () => {
    is(warehouse);
    await expect(service.update('c1', { host: 'elsewhere.example' }, owner)).rejects.toMatchObject({ status: 403 });
    expect(written()).toEqual([]);
  });

  describe('the switch, read in the locked transaction', () => {
    const contributor = { ...owner, permissions: ['connections:write'] };
    const refused = { status: 403, response: { code: 'CONNECTION_CREATION_RESTRICTED' } };
    /** The client of the transaction reads the switch; `prisma` itself must not be asked. */
    let tx: any;
    const switched = (contributorsCreateConnections: boolean) =>
      tx.systemSettings.findUnique.mockResolvedValue({ value: { access: { contributorsCreateConnections } } });
    beforeEach(() => {
      tx = { $executeRaw: prisma.$executeRaw, dataConnection: prisma.dataConnection, dataImport: prisma.dataImport, systemSettings: { findUnique: jest.fn() } };
      prisma.$transaction.mockImplementation(async (work: any) => work(tx));
      prisma.systemSettings.findUnique.mockRejectedValue(new Error('a second connection'));
    });

    it('off: 403 and nothing written, also with the password', async () => {
      is(warehouse);
      switched(false);
      await expect(service.update('c1', { host: 'elsewhere.example', password: 'x' }, contributor)).rejects.toMatchObject(refused);
      expect(written()).toEqual([]);
      expect(prisma.auditEvent.create).not.toHaveBeenCalled();
    });

    it('on: a setting of their own connection, and another destination with its password again', async () => {
      is(warehouse);
      switched(true);
      await service.update('c1', { databaseName: 'ventas' }, contributor);
      await expect(service.update('c1', { host: 'elsewhere.example' }, contributor)).rejects.toMatchObject({ status: 400, response: { code: 'CONNECTION_PASSWORD_REQUIRED' } });
      expect(written()).toEqual([{ databaseName: 'ventas' }]);
      await service.update('c1', { host: 'elsewhere.example', password: 'x' }, contributor);
      expect(written()[1]).toEqual({ host: 'elsewhere.example', encryptedCredential: expect.any(String) });
      expect(prisma.systemSettings.findUnique).not.toHaveBeenCalled();
      const [lock, read] = [prisma.$executeRaw, tx.systemSettings.findUnique].map((f: jest.Mock) => f.mock.invocationCallOrder[0]);
      expect(lock).toBeLessThan(read);
    });

    it('on: a connection of a data import stays for administrators, and the switch is not asked', async () => {
      is(row);
      switched(true);
      await expect(service.update('c1', { host: 'elsewhere.example', password: 'x' }, contributor)).rejects.toMatchObject(refused);
      expect(tx.systemSettings.findUnique).not.toHaveBeenCalled();
      expect(written()).toEqual([]);
    });

    it('cannot be read: refused and nothing written; name and administrators need no switch', async () => {
      is(warehouse);
      tx.systemSettings.findUnique.mockRejectedValue(new Error('down'));
      await expect(service.update('c1', { host: 'elsewhere.example', password: 'x' }, contributor)).rejects.toThrow('down');
      expect(written()).toEqual([]);
      await service.update('c1', { name: 'Bodega' }, contributor);
      await service.update('c1', { port: 5439 }, admin);
      expect(written()).toEqual([{ name: 'Bodega' }, { port: 5439 }]);
      expect(tx.systemSettings.findUnique).toHaveBeenCalledTimes(1);
    });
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
    await service.update('c1', { name: 'Mine', description: 'd', dbType: 's3', host: row.host, port: 443, username: 'STORAGEKEY', databaseName: null, useSsl: true, options: { ...row.options } }, owner);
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

  it('the owner of an import sees neither account, host, bucket nor folder', async () => {
    const as = (level: string) => ({ ...row, hasCredential: true, capabilities: { discovery: true }, access: { level } }) as any;
    const [seen] = await service.asSeenBy(owner, [as('owner')]);
    expect(JSON.stringify(seen)).not.toMatch(/STORAGEKEY|the-bucket|data-imports|amazonaws/);
    expect(seen).toMatchObject({ id: 'c1', name: 'Import: sales', hasCredential: true, lastTestResult: false });
    for (const key of ['host', 'port', 'username', 'useSsl', 'options', 'lastTestMessage']) expect(seen).not.toHaveProperty(key);
    // An administrator, and the owner of a connection of their own, see all of it
    expect((await service.asSeenBy(admin, [as('owner')]))[0]).toMatchObject({ options: row.options, username: 'STORAGEKEY' });
    expect((await service.asSeenBy(owner, [{ ...as('owner'), username: 'reader', options: { a: 1 } }]))[0]).toMatchObject({ host: row.host, options: { a: 1 }, username: 'reader' });
    // With `use`, less, and no lookup is needed
    prisma.dataImport.findMany.mockClear();
    expect(Object.keys((await service.asSeenBy(owner, [as('use')]))[0]).sort()).toEqual(['access', 'capabilities', 'databaseName', 'dbType', 'description', 'id', 'name']);
    expect(prisma.dataImport.findMany).not.toHaveBeenCalled();
  });

  it('a failed test tells that owner no more than that it failed; it is stored for administrators', async () => {
    is({ ...row, encryptedCredential: null });
    (getDriver as jest.Mock).mockReturnValue({ testConnection: async () => ({ success: false, message: 'NoSuchBucket the-bucket', latencyMs: 1 }) } as any);
    const seen = await service.testExisting('c1', owner);
    expect(seen).toMatchObject({ success: false });
    expect(seen.message).not.toContain('the-bucket');
    expect(written()[0]).toMatchObject({ lastTestMessage: 'NoSuchBucket the-bucket' });
    expect((await service.testExisting('c1', admin)).message).toContain('the-bucket');
    is({ ...warehouse, encryptedCredential: null });
    expect((await service.testExisting('c1', owner)).message).toContain('the-bucket');
  });
});
