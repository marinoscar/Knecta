import { importConnections, assertCredentialStays, changedSettings, type StoredSettings } from '../connection-settings';
import { mayChangeConnectionSettings } from '../connection-creation.guard';

/** Who changes the settings of a connection, and with which credential (#1378). */
const stored: StoredSettings = {
  dbType: 's3',
  host: 's3.us-east-1.amazonaws.com',
  port: 443,
  databaseName: null,
  username: 'KEY',
  encryptedCredential: 'x',
  useSsl: true,
  options: { bucket: 'b', pathPrefix: 'p', region: 'r' },
};
const admin = { id: 'a', roles: ['admin'] };
const contributor = { id: 'c', roles: ['contributor'] };
const changes = (dto: object, of = stored) => [...changedSettings(of, dto as never)];

describe('changedSettings', () => {
  it('a form that sends every stored value changes nothing', () => {
    expect(
      changes({ name: 'New', description: null, dbType: 's3', host: stored.host, port: 443, databaseName: '', username: 'KEY', useSsl: true, options: { region: 'r', pathPrefix: 'p', bucket: 'b', endpointUrl: '' } }),
    ).toEqual([]);
    expect(changes({})).toEqual([]);
    expect(changes({ options: {} }, { ...stored, options: null })).toEqual([]);
  });

  it.each([
    ['dbType', { dbType: 'postgresql' }],
    ['host', { host: 'elsewhere.example' }],
    ['port', { port: 444 }],
    ['databaseName', { databaseName: 'x' }],
    ['username', { username: null }],
    ['useSsl', { useSsl: false }],
    ['options', { options: { bucket: 'b', region: 'r' } }],
    ['options', { options: {} }],
    ['options', { options: { ...(stored.options as object), tableManifest: { t: { uri: 's3://b/x' } } } }],
    ['password', { password: 'x' }],
    ['password', { password: '' }],
  ])('sees a change of %s: %j', (key, dto) => {
    expect(changes(dto)).toEqual([key]);
  });

  it('clearing a password that is not stored is no change', () => {
    expect(changes({ password: '' }, { ...stored, encryptedCredential: null })).toEqual([]);
  });
});

describe('who may change them', () => {
  it('an administrator, and nobody else yet', async () => {
    for (const madeByImport of [false, true]) {
      expect(await mayChangeConnectionSettings(admin, { madeByImport })).toBe(true);
      expect(await mayChangeConnectionSettings(contributor, { madeByImport })).toBe(false);
    }
  });

  it('a switch that lets others create connections (ACC.8) opens theirs, never the one of an import', async () => {
    const on = async () => true;
    expect(await mayChangeConnectionSettings(contributor, { madeByImport: false }, on)).toBe(true);
    expect(await mayChangeConnectionSettings(contributor, { madeByImport: true }, on)).toBe(false);
    expect(await mayChangeConnectionSettings(admin, { madeByImport: true }, on)).toBe(true);
  });
});

describe('assertCredentialStays: a new address needs its password', () => {
  const check = (person: typeof admin, dto: object, of = stored) => () => assertCredentialStays(person, of, dto as never, changedSettings(of, dto as never));

  it.each([{ dbType: 'postgresql' }, { host: 'elsewhere.example' }, { port: 1 }, { useSsl: false }, { options: { endpointUrl: 'https://elsewhere.example' } }, { options: { ...(stored.options as object), pathPrefix: '' } }])(
    '%j needs the password again',
    (dto) => {
      expect(check(contributor, dto)).toThrow(expect.objectContaining({ status: 400, response: expect.objectContaining({ code: 'CONNECTION_PASSWORD_REQUIRED' }) }));
      expect(check(contributor, { ...dto, password: 'mine' })).not.toThrow();
      // Clearing it sends nothing
      expect(check(contributor, { ...dto, password: '' })).not.toThrow();
      expect(check(admin, dto)).not.toThrow();
      expect(check(contributor, dto, { ...stored, encryptedCredential: null })).not.toThrow();
    },
  );

  it('a database or user name at the same address does not', () => {
    expect(check(contributor, { databaseName: 'x', username: 'y' })).not.toThrow();
  });
});

describe('importConnections', () => {
  const one = (id: string, over: object = {}) => ({ id, dbType: 's3', username: 'OTHER', options: null, ...over });
  const db = (rows: object[] = []) => ({ dataImport: { findMany: jest.fn(async () => rows) } });

  it('those an import names, or one table of an old import', async () => {
    const prisma = db([{ connectionId: 'c1', outputTables: null }, { connectionId: null, outputTables: [{ connectionId: 'c2' }, { tableName: 't' }] }]);
    expect([...(await importConnections(prisma as never, [one('c1'), one('c2', { dbType: 'postgresql' }), one('c3')], 'KEY'))].sort()).toEqual(['c1', 'c2']);
    expect(prisma.dataImport.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { OR: expect.arrayContaining([{ connectionId: { in: ['c1', 'c2', 'c3'] } }, { outputTables: { array_contains: [{ connectionId: 'c2' }] } }]) } }),
    );
  });

  it('those that outlived their import: by the folder, or by the key of the storage', async () => {
    const left = [one('c1', { options: { pathPrefix: 'data-imports/i1/tables' } }), one('c2', { username: 'KEY' }), one('c3', { options: { pathPrefix: 'data-imports-2/x' } })];
    expect([...(await importConnections(db() as never, left, 'KEY'))]).toEqual(['c1', 'c2']);
    // Without a configured key, a connection without a user name is not taken for one
    expect([...(await importConnections(db() as never, [one('c4', { username: '' }), one('c5', { username: null })], ''))]).toEqual([]);
  });

  it('asks nothing for nothing', async () => {
    const prisma = db();
    expect((await importConnections(prisma as never, [], 'KEY')).size).toBe(0);
    expect(prisma.dataImport.findMany).not.toHaveBeenCalled();
  });
});
