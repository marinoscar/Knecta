import { Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { NotFoundException } from '@nestjs/common';
import { DiscoveryService } from '../discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';
import { getDiscoveryDriver } from '../../connections/drivers';
import { WarehouseConnectionPool } from '../../connections/pool/warehouse-connection-pool.service';
import type { DiscoveryDriver, QueryResult } from '../../connections/drivers';
import { RandomSampleFailedError } from '../table-profile-sql';
import { ReadOnlyViolationError } from '../../connections/drivers/read-only-sql';

// Mock the drivers module
jest.mock('../../connections/drivers', () => ({
  getDiscoveryDriver: jest.fn(),
}));

describe('DiscoveryService', () => {
  let service: DiscoveryService;
  let mockPrisma: ReturnType<typeof createMockPrismaService>;
  let mockDriver: jest.Mocked<DiscoveryDriver>;

  const mockConnection = {
    id: 'conn-1',
    name: 'Test Connection',
    dbType: 'postgresql',
    host: 'localhost',
    port: 5432,
    databaseName: 'default_db', // Important: different from target database
    username: 'user',
    encryptedCredential: null,
    useSsl: false,
    options: null,
    createdByUserId: 'user-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    description: null,
    lastTestedAt: null,
    lastTestResult: null,
    lastTestMessage: null,
  };

  beforeAll(() => {
    // CRITICAL: Must set ENCRYPTION_KEY before constructing service
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  beforeEach(() => {
    // Create mock Prisma instance
    mockPrisma = createMockPrismaService();

    // Create mock driver with all required methods
    mockDriver = {
      executeReadOnlyQuery: jest.fn(),
      listDatabases: jest.fn(),
      listSchemas: jest.fn(),
      listTables: jest.fn(),
      listColumns: jest.fn(),
      listForeignKeys: jest.fn(),
      getSampleData: jest.fn(),
      getColumnStats: jest.fn(),
      getColumnValueOverlap: jest.fn(),
    } as any;

    // Mock getDiscoveryDriver to return our mock driver
    (getDiscoveryDriver as jest.Mock).mockReturnValue(mockDriver);

    // Default mock for connection lookup
    mockPrisma.dataConnection.findUnique.mockResolvedValue(mockConnection as any);

    // Instantiate service directly (no NestJS TestingModule needed)
    service = new DiscoveryService(mockPrisma as unknown as PrismaService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  afterAll(() => {
    delete process.env.ENCRYPTION_KEY;
  });

  describe('getDistinctColumnValues', () => {
    describe('database parameter forwarding', () => {
      it('should forward the target database in params, not the connection\'s databaseName', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1'], ['val2']],
          rowCount: 2,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act - target database is 'target_db', different from connection's 'default_db'
        await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
        );

        // Assert - verify the first argument (params) has databaseName overridden
        expect(mockDriver.executeReadOnlyQuery).toHaveBeenCalledTimes(1);
        const callArgs = mockDriver.executeReadOnlyQuery.mock.calls[0];
        const params = callArgs[0];

        expect(params).toMatchObject({
          databaseName: 'target_db', // Should be the target, not 'default_db'
        });
      });

      it('should preserve other connection params (host, port, username, ssl)', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1']],
          rowCount: 1,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
        );

        // Assert
        const callArgs = mockDriver.executeReadOnlyQuery.mock.calls[0];
        const params = callArgs[0];

        expect(params).toMatchObject({
          host: 'localhost',
          port: 5432,
          username: 'user',
          useSsl: false,
          databaseName: 'target_db', // Only databaseName should be overridden
        });
      });
    });

    describe('return values', () => {
      it('should return distinct values from query result', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1'], ['val2'], ['val3']],
          rowCount: 3,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        const result = await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
        );

        // Assert
        expect(result).toEqual(['val1', 'val2', 'val3']);
      });

      it('should convert all row values to strings', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [[123], [null], [true], ['text']],
          rowCount: 4,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        const result = await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'status',
        );

        // Assert
        expect(result).toEqual(['123', 'null', 'true', 'text']);
        expect(result.every(v => typeof v === 'string')).toBe(true);
      });

      it('should return empty array when no rows are returned', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [],
          rowCount: 0,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        const result = await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
        );

        // Assert
        expect(result).toEqual([]);
      });
    });

    describe('SQL generation for PostgreSQL', () => {
      it('should build correct SQL without orderByColumn', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1']],
          rowCount: 1,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
          undefined, // no orderByColumn
          5,
        );

        // Assert
        const callArgs = mockDriver.executeReadOnlyQuery.mock.calls[0];
        const sql = callArgs[1];

        expect(sql).toContain('SELECT DISTINCT');
        expect(sql).toContain('"description"::text AS value');
        expect(sql).toContain('FROM (');
        expect(sql).toContain('"public"."products"');
        expect(sql).toContain('WHERE "description" IS NOT NULL');
        expect(sql).toContain('LIMIT 100'); // Subquery sample limit
        expect(sql).toContain('LIMIT 5'); // Outer distinct limit
        expect(sql).not.toContain('ORDER BY'); // No ordering without recency column
      });

      it('should build correct SQL with orderByColumn', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1']],
          rowCount: 1,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
          'updated_at',
          5,
        );

        // Assert
        const callArgs = mockDriver.executeReadOnlyQuery.mock.calls[0];
        const sql = callArgs[1];

        expect(sql).toContain('SELECT DISTINCT');
        expect(sql).toContain('"description"::text AS value');
        expect(sql).toContain('FROM (');
        expect(sql).toContain('SELECT "description", "updated_at"');
        expect(sql).toContain('"public"."products"');
        expect(sql).toContain('WHERE "description" IS NOT NULL');
        expect(sql).toContain('ORDER BY "updated_at" DESC');
        expect(sql).toContain('LIMIT 100'); // Subquery limit
        expect(sql).toMatch(/\) sub/); // Subquery alias
        expect(sql).toContain('LIMIT 5'); // Outer limit
      });

      it('should use custom limit value', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1']],
          rowCount: 1,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
          undefined,
          10, // custom limit
        );

        // Assert
        const callArgs = mockDriver.executeReadOnlyQuery.mock.calls[0];
        const sql = callArgs[1];

        expect(sql).toContain('LIMIT 10');
      });

      describe.each([
        ['postgresql', '"my-s"."sec-""ret.x"'],
        ['snowflake', '"target_db"."my-s"."sec-""ret.x"'],
        ['s3', '"target_db"."my-s"."sec-""ret.x"'],
      ])('names on %s (#740)', (dbType, tableRef) => {
        const read = (table: string, column: string, orderBy?: string, sampleRows?: number | null) =>
          service.getDistinctColumnValues('conn-1', 'target_db', 'my-s', table, column, orderBy, 5, sampleRows);

        beforeEach(() => {
          mockPrisma.dataConnection.findUnique.mockResolvedValue({ ...mockConnection, dbType } as any);
          mockDriver.executeReadOnlyQuery.mockResolvedValue({ columns: ['value'], rows: [], rowCount: 0, truncated: false });
        });

        it('quotes every name as given, in every form of the statement', async () => {
          await read('sec-"ret.x', 'Na me');
          await read('sec-"ret.x', 'Na me', 'up-dated');
          await read('sec-"ret.x', 'Na me', undefined, null);
          const sent = mockDriver.executeReadOnlyQuery.mock.calls.map((c) => c[1]);
          expect(sent).toHaveLength(3);
          for (const sql of sent) {
            expect(sql).toContain(`FROM ${tableRef}\n`);
            expect(sql).toMatch(/SELECT DISTINCT "Na me"::(text|VARCHAR) AS value/);
            expect(sql).toContain('WHERE "Na me" IS NOT NULL');
          }
          expect(sent[1]).toContain('ORDER BY "up-dated" DESC');
        });

        it('refuses a name it cannot quote, and sends nothing', async () => {
          await expect(read('', 'c')).rejects.toThrow('Cannot read table');
          await expect(read('t', 'a\0b')).rejects.toThrow('Cannot read table "my-s"."t"');
          const long = read('t'.repeat(64), 'c');
          if (dbType === 'postgresql') await expect(long).rejects.toThrow('longer than the 63 bytes');
          else await expect(long).resolves.toEqual([]);
          expect(mockDriver.executeReadOnlyQuery).toHaveBeenCalledTimes(dbType === 'postgresql' ? 0 : 1);
        });
      });

      it('should quote identifiers correctly', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1']],
          rowCount: 1,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'my_schema',
          'product_table',
          'col_name',
        );

        // Assert
        const callArgs = mockDriver.executeReadOnlyQuery.mock.calls[0];
        const sql = callArgs[1];

        // PostgreSQL uses double quotes
        expect(sql).toContain('"my_schema"."product_table"');
        expect(sql).toContain('"col_name"');
      });
    });

    describe('error handling', () => {
      it('should throw NotFoundException when connection does not exist', async () => {
        // Arrange
        mockPrisma.dataConnection.findUnique.mockResolvedValue(null);

        // Act & Assert
        await expect(
          service.getDistinctColumnValues(
            'nonexistent-id',
            'target_db',
            'public',
            'products',
            'description',
          ),
        ).rejects.toThrow(NotFoundException);

        expect(mockDriver.executeReadOnlyQuery).not.toHaveBeenCalled();
      });

      it('should propagate driver errors', async () => {
        // Arrange
        const driverError = new Error('Connection timeout');
        mockDriver.executeReadOnlyQuery.mockRejectedValue(driverError);

        // Act & Assert
        await expect(
          service.getDistinctColumnValues(
            'conn-1',
            'target_db',
            'public',
            'products',
            'description',
          ),
        ).rejects.toThrow('Connection timeout');
      });
    });

    describe('driver selection', () => {
      it('should call getDiscoveryDriver with connection dbType', async () => {
        // Arrange
        const mockQueryResult: QueryResult = {
          columns: ['value'],
          rows: [['val1']],
          rowCount: 1,
          truncated: false,
        };
        mockDriver.executeReadOnlyQuery.mockResolvedValue(mockQueryResult);

        // Act
        await service.getDistinctColumnValues(
          'conn-1',
          'target_db',
          'public',
          'products',
          'description',
        );

        // Assert
        expect(getDiscoveryDriver).toHaveBeenCalledWith('postgresql');
      });
    });
  });

  describe('listColumns log line', () => {
    it('names the table by default and writes nothing when quiet', async () => {
      mockDriver.listColumns.mockResolvedValue([]);
      const log = jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);

      await service.listColumns('conn-1', 'target_db', 'public', 'products');
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toContain('products');

      expect(await service.listColumns('conn-1', 'target_db', 'public', 'products', { quiet: true })).toEqual({ data: [] });
      expect(log).toHaveBeenCalledTimes(1);
    });
  });

  describe('listColumnsOfTables (#904)', () => {
    const TABLES = ['secret_orders', 'secret_customers'];
    const ROWS = [{ table: 'secret_orders', name: 'secret_column', dataType: 'text' }];

    it('passes the call to the driver with the target database and gives its rows', async () => {
      mockDriver.listColumnsOfTables = jest.fn().mockResolvedValue(ROWS);

      await expect(service.listColumnsOfTables('conn-1', 'target_db', 'public', TABLES)).resolves.toEqual({ data: ROWS });
      expect(mockDriver.listColumnsOfTables).toHaveBeenCalledWith(
        expect.objectContaining({ host: 'localhost' }),
        'target_db',
        'public',
        TABLES,
      );
    });

    it('answers no rows on an engine without it, and reads no column', async () => {
      delete mockDriver.listColumnsOfTables;

      await expect(service.listColumnsOfTables('conn-1', 'target_db', 'public', TABLES)).resolves.toEqual({ data: [] });
      expect(mockDriver.listColumns).not.toHaveBeenCalled();
    });

    it('logs counts and the connection id only', async () => {
      mockDriver.listColumnsOfTables = jest.fn().mockResolvedValue(ROWS);
      const log = jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);

      await service.listColumnsOfTables('conn-1', 'target_db', 'secret_schema', TABLES);

      expect(log.mock.calls).toEqual([['Listed 1 columns of 2 tables for connection conn-1']]);
    });

    it('fails for an unknown connection and lets a driver error through', async () => {
      mockDriver.listColumnsOfTables = jest.fn().mockRejectedValue(new Error('permission denied'));
      await expect(service.listColumnsOfTables('conn-1', 'target_db', 'public', TABLES)).rejects.toThrow('permission denied');

      mockPrisma.dataConnection.findUnique.mockResolvedValue(null);
      await expect(service.listColumnsOfTables('gone', 'target_db', 'public', TABLES)).rejects.toThrow(NotFoundException);
    });
  });

  describe('executeQuery read-only violations', () => {
    it('logs the reason at warn level without the SQL and rethrows', async () => {
      mockDriver.executeReadOnlyQuery.mockRejectedValue(new ReadOnlyViolationError('MERGE'));
      const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
      const log = jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);
      const sql = 'MERGE INTO secret_table USING s ON 1 = 1 WHEN MATCHED THEN DELETE';

      await expect(service.executeQuery('conn-1', sql)).rejects.toThrow(
        'read-only: statement type not allowed (MERGE)',
      );

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('MERGE');
      expect(warn.mock.calls[0][0]).not.toContain('secret_table');
      expect(log).not.toHaveBeenCalled();
    });
  });

  describe('pooled execution and dry run (DA2.11)', () => {
    const pooledResult: QueryResult = { columns: ['n'], rows: [[1]], rowCount: 1, truncated: true };
    let session: { query: jest.Mock; validate: jest.Mock; isAlive: jest.Mock; close: jest.Mock };
    let pool: { withSession: jest.Mock };
    let pooledService: DiscoveryService;

    beforeEach(() => {
      session = {
        query: jest.fn().mockResolvedValue(pooledResult),
        validate: jest.fn().mockResolvedValue({ ok: false, error: 'column "x" does not exist' }),
        isAlive: jest.fn(),
        close: jest.fn(),
      };
      pool = {
        withSession: jest.fn(async (_target, fn) => ({ value: await fn(session), reused: true, connectMs: 0 })),
      };
      pooledService = new DiscoveryService(mockPrisma as unknown as PrismaService, pool as any);
    });

    it('runs the query on a pooled session keyed by connection, type and database', async () => {
      const { data, timings } = await pooledService.executeQuery('conn-1', 'SELECT 1 AS n', 500, 'target_db');

      expect(data).toEqual(pooledResult);
      expect(session.query).toHaveBeenCalledWith('SELECT 1 AS n', 500);
      expect(mockDriver.executeReadOnlyQuery).not.toHaveBeenCalled();
      const target = pool.withSession.mock.calls[0][0];
      expect(target).toMatchObject({ connectionId: 'conn-1', dbType: 'postgresql' });
      expect(target.params.databaseName).toBe('target_db');
      expect(timings).toMatchObject({ connectMs: 0, reused: true, pooled: true });
      expect(typeof timings.elapsedMs).toBe('number');
    });

    it('dry-runs on a pooled session and returns the warehouse error', async () => {
      const { data, timings } = await pooledService.validateQuery('conn-1', 'SELECT x FROM t');
      expect(data).toEqual({ ok: false, error: 'column "x" does not exist' });
      expect(session.validate).toHaveBeenCalledWith('SELECT x FROM t');
      expect(timings.pooled).toBe(true);
    });

    it('rejects a write before taking a session from the pool', async () => {
      await expect(pooledService.executeQuery('conn-1', 'DELETE FROM t')).rejects.toThrow('read-only');
      await expect(pooledService.validateQuery('conn-1', 'DROP TABLE t')).rejects.toThrow('read-only');
      expect(pool.withSession).not.toHaveBeenCalled();
    });

    describe('table profiling (#756)', () => {
      const at = ['conn-1', 'target_db', 'public', 'orders'] as const;
      const specs = [{ name: 'status', kind: 'text' as const }];

      it('runs its statements on the profiling lane, one statement for all columns', async () => {
        session.query.mockResolvedValueOnce({ columns: [], rows: [[3, 2, 0, null, null]], rowCount: 1, truncated: false });
        await pooledService.profileColumnStats(...at, specs, 100);
        session.query.mockResolvedValueOnce({ columns: ['c', 'v'], rows: [[0, 'open'], [0, 'late'], [1, 'web']], rowCount: 3, truncated: false });
        const { data } = await pooledService.getTopValuesOfColumns(...at, ['status', 'channel'], 100, 5);
        await pooledService.getTopColumnValues(...at, 'status', 100, 5);
        session.query.mockResolvedValueOnce({ columns: [], rows: [['9', '9', '9', '8', '9']], rowCount: 1, truncated: false });
        const counts = await pooledService.countUniqueColumns(...at, ['order_no', 'ticket_no']);

        expect(data).toEqual([['open', 'late'], ['web']]);
        expect(counts.data).toEqual({ rowCount: 9, columns: [{ distinctCount: 9, nonNullCount: 9 }, { distinctCount: 8, nonNullCount: 9 }] });
        expect(session.query).toHaveBeenCalledTimes(4);
        expect(session.query.mock.calls[3]).toEqual([expect.not.stringContaining('LIMIT'), 1]);
        expect(session.query.mock.calls[1][1]).toBe(10);
        expect(mockDriver.executeReadOnlyQuery).not.toHaveBeenCalled();
        for (const [t] of pool.withSession.mock.calls) {
          expect(t).toMatchObject({ connectionId: 'conn-1', params: { databaseName: 'target_db' } });
          expect(t.lane).toMatchObject({ name: 'profile', maxSessions: 5, session: { statementTimeoutMs: 60_000 } });
          // A second run waits for the first instead of losing evidence
          expect(t.lane.acquireTimeoutMs).toBeGreaterThan(10 * 60_000);
        }
      });

      describe('the random sample (#1345)', () => {
        const row = (n: number) => ({ columns: ['n', 'd0', 'e0', 'lo0', 'hi0'], rows: [[n, 2, 0, null, null]], rowCount: 1, truncated: false });
        const stats = async (rows: number, estimate: number | null, sampleRows = 100) => {
          session.query.mockResolvedValueOnce(row(rows));
          const { data } = await pooledService.profileColumnStats(...at, specs, sampleRows, { rowCountEstimate: estimate });
          return { data, sql: session.query.mock.calls.at(-1)![0] as string };
        };

        it('samples a table with more rows than the sample and says so', async () => {
          const { data, sql } = await stats(98, 10_000);
          expect(sql).toContain('TABLESAMPLE BERNOULLI');
          expect(data).toMatchObject({ sampledRows: 98, sampleKind: 'random' });
          expect(data).not.toHaveProperty('tooFewRows');
        });

        it('says when the sample gave under half of what was asked', async () => {
          expect((await stats(3, 10_000)).data).toMatchObject({ sampleKind: 'random', tooFewRows: true });
        });

        it('reads the first rows of a view, which has no row estimate', async () => {
          const { data, sql } = await stats(100, null);
          expect(sql).not.toContain('TABLESAMPLE');
          expect(data.sampleKind).toBe('first_rows');
        });

        it('marks a failed sampled statement, and only that one', async () => {
          session.query.mockRejectedValueOnce(new Error('TABLESAMPLE clause can only be applied to tables'));
          await expect(pooledService.profileColumnStats(...at, specs, 100, { rowCountEstimate: 10_000 })).rejects.toBeInstanceOf(RandomSampleFailedError);
          session.query.mockRejectedValueOnce(new Error('permission denied'));
          await expect(pooledService.profileColumnStats(...at, specs, 100)).rejects.not.toBeInstanceOf(RandomSampleFailedError);
        });

        it('samples the values statements the same way', async () => {
          session.query.mockResolvedValue({ columns: ['c', 'v'], rows: [], rowCount: 0, truncated: false });
          await pooledService.getTopColumnValues(...at, 'status', 100, 5, { rowCountEstimate: 10_000 });
          await pooledService.getTopValuesOfColumns(...at, ['status'], 100, 5, { rowCountEstimate: 10_000 });
          for (const [sql] of session.query.mock.calls) expect(sql).toContain('REPEATABLE (1345)');
        });
      });

      it('has as many sessions as a run profiles tables at a time', async () => {
        process.env.SEMANTIC_MODEL_CONCURRENCY = '9';
        try {
          await pooledService.getTopColumnValues(...at, 'status', 100, 5);
        } finally {
          delete process.env.SEMANTIC_MODEL_CONCURRENCY;
        }
        expect(pool.withSession.mock.calls[0][0].lane.maxSessions).toBe(9);
      });

      it('agent SQL and proofs do not use the lane', async () => {
        await pooledService.executeQuery('conn-1', 'SELECT 1', 5);
        expect(pool.withSession.mock.calls[0][0]).not.toHaveProperty('lane');
        mockDriver.executeReadOnlyQuery.mockResolvedValue({ columns: [], rows: [[1, 1, 0]], rowCount: 1, truncated: false });
        await pooledService.runRelationshipProof('conn-1', 'target_db', { kind: 'uniqueness', schema: 'public', table: 'orders', columns: ['id'] });
        expect(pool.withSession).toHaveBeenCalledTimes(1);
      });

      it('opens no more sessions than tables are profiled at a time, for any number of statements', async () => {
        const real = new WarehouseConnectionPool();
        const query = jest.fn(async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return { columns: ['c', 'v'], rows: [[0, 'x']], rowCount: 1, truncated: false };
        });
        const openSession = jest.fn(async () => ({ query, validate: jest.fn(), isAlive: async () => true, close: async () => undefined }));
        Object.assign(mockDriver, { openSession });
        const run = new DiscoveryService(mockPrisma as unknown as PrismaService, real);
        await Promise.all(Array.from({ length: 40 }, () => run.getTopValuesOfColumns(...at, ['status'], 100, 5)));
        expect(query).toHaveBeenCalledTimes(40);
        expect(openSession).toHaveBeenCalledTimes(5);
        await real.onModuleDestroy();
      });

      it('logs counts and never a value', async () => {
        session.query.mockResolvedValue({ columns: ['c', 'v'], rows: [[0, 'secret-value']], rowCount: 1, truncated: false });
        const log = jest.spyOn((pooledService as any).logger, 'log');
        await pooledService.getTopValuesOfColumns(...at, ['status'], 100, 5);
        expect(log).toHaveBeenCalledWith('Retrieved 1 top values for 1 columns of table orders for connection conn-1');
        expect(JSON.stringify(log.mock.calls)).not.toContain('secret-value');
      });
    });

    it('falls back to the driver when no pool is available', async () => {
      mockDriver.executeReadOnlyQuery.mockResolvedValue(pooledResult);
      (mockDriver as any).validateQuery = jest.fn().mockResolvedValue({ ok: true });
      const run = await service.executeQuery('conn-1', 'SELECT 1', 10);
      expect(run.timings).toMatchObject({ connectMs: null, pooled: false });
      await expect(service.validateQuery('conn-1', 'SELECT 1')).resolves.toMatchObject({ data: { ok: true } });
    });
  });

  describe('the catalog lane (#1342)', () => {
    let opened: Array<{ databaseName?: string | null }>;
    let sessions: Array<{ alive: boolean; login: boolean; closed: boolean }>;
    let pool: WarehouseConnectionPool;
    let catalog: DiscoveryService;
    let lanes: jest.SpyInstance;

    beforeEach(() => {
      opened = [];
      sessions = [];
      pool = new WarehouseConnectionPool();
      lanes = jest.spyOn(pool, 'withSession');
      Object.assign(mockDriver, {
        catalogReach: 'database',
        openSession: jest.fn(async (params: { databaseName?: string | null }) => {
          const session = { alive: true, login: true, closed: false };
          opened.push(params);
          sessions.push(session);
          return {
            query: jest.fn(),
            validate: jest.fn(),
            isAlive: async () => session.alive,
            loginExists: async () => session.alive && session.login,
            close: async () => void (session.closed = true),
          };
        }),
      });
      mockDriver.listSchemas.mockResolvedValue([]);
      mockDriver.listTables.mockResolvedValue([]);
      catalog = new DiscoveryService(mockPrisma as unknown as PrismaService, pool);
    });

    afterEach(() => pool.onModuleDestroy());

    const lost = () => Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' });

    it('reads the listings of a database on one session of its own lane, one session per database', async () => {
      await catalog.listSchemas('conn-1', 'sales');
      await catalog.listSchemas('conn-1', 'sales');
      await catalog.listTables('conn-1', 'sales', 'public');
      await catalog.listSchemas('conn-1', 'stock');

      expect(opened.map((p) => p.databaseName)).toEqual(['sales', 'stock']);
      expect(mockDriver.listSchemas.mock.calls[0][2]).toBeDefined();
      for (const [target] of lanes.mock.calls) {
        expect(target.lane).toMatchObject({ name: 'catalog', maxSessions: 4, idleMs: 60_000, session: { statementTimeoutMs: 30_000 } });
      }
    });

    it('reads view definitions there too, and logs how many, never a name or a text (#1347)', async () => {
      const text = 'SELECT zq_secret_column FROM zq_secret_table';
      const listViewDefinitions = jest.fn().mockResolvedValue({ views: [{ schema: 'public', name: 'zq_secret_view', definition: text }], unreadable: 0, leftOut: 0 });
      Object.assign(mockDriver, { listViewDefinitions });
      const log = jest.spyOn(Logger.prototype, 'log');

      const { data } = await catalog.listViewDefinitions('conn-1', 'sales', ['public'], 5);

      expect(data).toMatchObject({ views: [{ name: 'zq_secret_view' }] });
      expect(listViewDefinitions.mock.calls[0].slice(1, 4)).toEqual(['sales', ['public'], 5]);
      expect(listViewDefinitions.mock.calls[0][4]).toBeDefined();
      for (const [target] of lanes.mock.calls) expect(target.lane).toMatchObject({ name: 'catalog' });
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/zq_secret/);
      log.mockRestore();
      delete (mockDriver as unknown as Record<string, unknown>).listViewDefinitions;

      await expect(catalog.listViewDefinitions('conn-1', 'sales', ['public'], 5)).resolves.toEqual({ data: null });
    });

    it('opens the session on the saved database where one session reads every database', async () => {
      Object.assign(mockDriver, { catalogReach: 'account' });

      await catalog.listSchemas('conn-1', 'sales');
      await catalog.listSchemas('conn-1', 'stock');

      expect(opened.map((p) => p.databaseName)).toEqual(['default_db']);
      expect(mockDriver.listSchemas.mock.calls.map(([, database]) => database)).toEqual(['sales', 'stock']);
    });

    it('replaces a session that lost its connection, once', async () => {
      await catalog.listSchemas('conn-1', 'sales');
      mockDriver.listSchemas.mockImplementationOnce(async () => {
        sessions[0].alive = false;
        throw lost();
      });

      await expect(catalog.listSchemas('conn-1', 'sales')).resolves.toEqual({ data: [] });

      expect(sessions).toHaveLength(2);
      expect(sessions[0].closed).toBe(true);
    });

    it('never lists on a session whose login no longer exists', async () => {
      await catalog.listSchemas('conn-1', 'sales');
      sessions[0].login = false;

      await catalog.listSchemas('conn-1', 'sales');

      // One listing each: the check comes before it, on the old session
      expect(mockDriver.listSchemas).toHaveBeenCalledTimes(2);
      expect(sessions.map((s) => s.closed)).toEqual([true, false]);
    });

    it('gives up when the new session loses its connection too', async () => {
      mockDriver.listSchemas.mockImplementation(async () => {
        sessions.forEach((s) => (s.alive = false));
        throw lost();
      });

      await expect(catalog.listSchemas('conn-1', 'sales')).rejects.toThrow('terminated');

      expect(mockDriver.listSchemas).toHaveBeenCalledTimes(2);
    });

    it('does not run a refused statement again', async () => {
      mockDriver.listSchemas.mockRejectedValue(Object.assign(new Error('permission denied'), { code: '42501' }));

      await expect(catalog.listSchemas('conn-1', 'sales')).rejects.toThrow('permission denied');

      expect(mockDriver.listSchemas).toHaveBeenCalledTimes(1);
    });
  });
});
