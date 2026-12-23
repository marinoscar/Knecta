/** OD.4 (#572): which engines have a catalog, and why a connection does not open, as codes only. */
import { Logger } from '@nestjs/common';
import { getDiscoveryDriver, supportsDiscovery } from '../../connections/drivers';
import { PostgreSQLDriver } from '../../connections/drivers/postgresql.driver';
import { encrypt, getEncryptionKey } from '../../common/utils/encryption.util';
import { DiscoveryService } from '../discovery.service';

describe('DiscoveryService for the Ontology Doctor', () => {
  let warn: jest.SpyInstance;
  let row: Record<string, unknown>;
  const service = () => new DiscoveryService({ dataConnection: { findUnique: async () => row } } as never);

  beforeAll(() => {
    process.env.ENCRYPTION_KEY ||= 'od-572-probe-test-key-32-bytes!!';
  });
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    row = { dbType: 'postgresql', host: 'h', port: 5432, databaseName: 'db', encryptedCredential: encrypt('p', getEncryptionKey()), useSsl: false };
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['postgresql', 'snowflake', 's3', 'azure_blob'])('%s has a catalog', (type) => {
    expect(supportsDiscovery(type)).toBe(true);
    expect(getDiscoveryDriver(type)).toBeDefined();
  });

  it.each(['mysql', 'sqlserver', 'databricks', 'constructor'])('%s has none', async (type) => {
    row.dbType = type;
    expect(await service().supportsCatalog('c')).toBe(false);
  });

  it('cannot tell a table that is gone from one not granted outside PostgreSQL', async () => {
    row.dbType = 'snowflake';
    expect(await service().listTableAccess('c', 'db', [{ schema: 's', table: 't' }])).toBeNull();
  });

  it.each([
    ['password authentication failed for user "lucia"', 'authentication_failed'],
    ['permission denied for database "lucia"', 'permission_denied'],
    ['timeout expired', 'timeout'],
    ['connect ECONNREFUSED 10.0.0.1:5432', 'unreachable'],
    ['database "lucia" does not exist', 'connection_failed'],
  ])('reads "%s" as %s and keeps the text out of the result and the log', async (message, reasonCode) => {
    jest.spyOn(PostgreSQLDriver.prototype, 'testConnection').mockResolvedValue({ success: false, message, latencyMs: 1 });
    expect(await service().probeConnection('c', 'db')).toEqual({ available: false, reasonCode });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('lucia');
  });

  it('says a credential that cannot be read', async () => {
    row.encryptedCredential = 'garbage';
    expect(await service().probeConnection('c', 'db')).toEqual({ available: false, reasonCode: 'credentials_unreadable' });
  });

  it('is available when the driver connects', async () => {
    jest.spyOn(PostgreSQLDriver.prototype, 'testConnection').mockResolvedValue({ success: true, message: 'ok', latencyMs: 1 });
    expect(await service().probeConnection('c', 'db')).toEqual({ available: true });
  });
});
