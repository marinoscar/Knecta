import { getDriver, getDiscoveryDriver, ConnectionParams } from '../index';
import { ReadOnlyViolationError } from '../read-only-sql';

/**
 * Every driver that can run agent SQL must reject a write before it opens a
 * connection. A driver added to getDiscoveryDriver without calling the
 * shared validator fails here (it would try to connect and fail with a
 * different error instead).
 */

const params: ConnectionParams = {
  host: '127.0.0.1',
  port: 1,
  databaseName: 'db',
  username: 'u',
  password: 'p',
  useSsl: false,
  options: { account: 'acct', bucket: 'b', containerName: 'c' },
};

const AGENT_SQL_DRIVERS = ['postgresql', 'snowflake', 's3', 'azure_blob'];
const NO_AGENT_SQL_DRIVERS = ['mysql', 'sqlserver', 'databricks'];

describe('read-only by construction, across drivers', () => {
  describe.each(AGENT_SQL_DRIVERS)('%s', (dbType) => {
    it.each([
      'DELETE FROM t',
      'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
      'CALL p()',
      'SELECT 1; DROP TABLE t',
      'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
    ])('rejects %s with a read-only error', async (sql) => {
      const driver = getDiscoveryDriver(dbType);
      await expect(driver.executeReadOnlyQuery(params, sql)).rejects.toBeInstanceOf(
        ReadOnlyViolationError,
      );
    });
  });

  describe.each(NO_AGENT_SQL_DRIVERS)('%s', (dbType) => {
    it('has no path that runs agent SQL', () => {
      expect(() => getDiscoveryDriver(dbType)).toThrow('Schema discovery not yet implemented');
      expect('executeReadOnlyQuery' in getDriver(dbType)).toBe(false);
    });
  });
});
