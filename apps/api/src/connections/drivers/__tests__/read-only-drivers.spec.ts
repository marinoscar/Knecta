import { randomBytes } from 'crypto';
import { getDriver, getDiscoveryDriver, ConnectionParams } from '../index';
import { ReadOnlyViolationError } from '../read-only-sql';
import { DatabricksDriver } from '../databricks.driver';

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
  password: randomBytes(32).toString('base64'),
  useSsl: false,
  options: { account: 'acct', bucket: 'b', containerName: 'c' },
};

const AGENT_SQL_DRIVERS = ['postgresql', 'snowflake', 's3', 'azure_blob'];
const NO_AGENT_SQL_DRIVERS = ['mysql', 'sqlserver'];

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

// Switched off for discovery, but its driver runs agent SQL: it is held to the
// same rule, on the driver itself. Not verified on a real workspace.
describe('read-only by construction, databricks', () => {
  it('is not offered for discovery', () => {
    expect(() => getDiscoveryDriver('databricks')).toThrow('Schema discovery not yet implemented');
  });

  it.each([
    'INSERT INTO t VALUES (1)',
    'INSERT OVERWRITE t SELECT 1',
    'UPDATE t SET a = 1',
    'DELETE FROM t',
    'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
    'CREATE TABLE t (a INT)',
    'ALTER TABLE t ADD COLUMN b INT',
    'DROP TABLE t',
    'TRUNCATE TABLE t',
    "COPY INTO t FROM '/x'",
    'GRANT SELECT ON t TO `u`',
    'REVOKE SELECT ON t FROM `u`',
    'OPTIMIZE t',
    'VACUUM t',
    'SET x = 1',
    'USE main',
    'CALL p()',
    'SELECT 1; DROP TABLE t',
    'WITH d AS (SELECT 1) INSERT INTO t SELECT * FROM d',
    'FROM s INSERT INTO t SELECT *',
    'EXPLAIN DELETE FROM t',
  ])('refuses %s before anything reaches the SDK', async (sql) => {
    const driver = getDriver('databricks') as DatabricksDriver;
    const sdk = jest.spyOn(DatabricksDriver.prototype as any, 'getDatabricks');
    const databricks: ConnectionParams = { ...params, options: { httpPath: '/sql/1.0/warehouses/a' } };
    await expect(driver.executeReadOnlyQuery(databricks, sql)).rejects.toBeInstanceOf(ReadOnlyViolationError);
    await expect(driver.validateQuery(databricks, sql)).rejects.toBeInstanceOf(ReadOnlyViolationError);
    expect(sdk).not.toHaveBeenCalled();
    sdk.mockRestore();
  });
});
