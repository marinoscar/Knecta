import { RequestTimedOutException, runWithRequestBudget } from '../../../common/request-budget';
import type { ConnectionParams } from '../driver.interface';

// The three drivers that only test a connection (#828): what happens to the
// statement of the test when the budget of the request ends.

const HANGS = () => new Promise<never>(() => undefined);

const mockRequest = { query: jest.fn(), cancel: jest.fn() };
const mockPool = { request: () => mockRequest, close: jest.fn(async () => undefined) };
jest.mock('mssql', () => ({ connect: jest.fn(async () => mockPool) }));

const mockConnection = { query: jest.fn(), end: jest.fn(async () => undefined), destroy: jest.fn() };
jest.mock('mysql2/promise', () => ({ createConnection: jest.fn(async () => mockConnection) }));

const mockOperation = { cancel: jest.fn(async () => undefined), close: jest.fn(async () => undefined) };
const mockSession = { executeStatement: jest.fn(), close: jest.fn(async () => undefined) };
const mockClient = { connect: jest.fn(async () => undefined), openSession: jest.fn(), close: jest.fn(async () => undefined) };
jest.mock('@databricks/sql', () => ({ DBSQLClient: jest.fn(() => mockClient) }));

import { DatabricksDriver } from '../databricks.driver';
import { MySQLDriver } from '../mysql.driver';
import { SQLServerDriver } from '../sqlserver.driver';

const params: ConnectionParams = {
  host: 'warehouse.example.com',
  port: 1234,
  databaseName: 'ventas',
  username: 'lucia',
  password: 'p',
  useSsl: true,
  options: { httpPath: '/sql/1.0/warehouses/abc' },
};

const BUDGET_MS = 40;
const later = <T>(value: T) => () => new Promise<T>((resolve) => setTimeout(() => resolve(value), BUDGET_MS * 2));
/** Lets what follows the end of the budget run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, BUDGET_MS * 3));

beforeEach(() => {
  jest.clearAllMocks();
  mockRequest.query.mockResolvedValue({});
  mockConnection.query.mockResolvedValue([]);
  mockClient.openSession.mockResolvedValue(mockSession);
  mockSession.executeStatement.mockResolvedValue(mockOperation);
});

describe('SQL Server connection test', () => {
  it('cancels the statement when the budget of the request ends', async () => {
    mockRequest.query.mockImplementation(HANGS);
    await expect(runWithRequestBudget(BUDGET_MS, () => new SQLServerDriver().testConnection(params))).rejects.toBeInstanceOf(RequestTimedOutException);
    expect(mockRequest.cancel).toHaveBeenCalledTimes(1);
  });

  it('cancels nothing when it ends in time', async () => {
    await expect(runWithRequestBudget(BUDGET_MS, () => new SQLServerDriver().testConnection(params))).resolves.toMatchObject({ success: true });
    await settle();
    expect(mockRequest.cancel).not.toHaveBeenCalled();
    expect(mockPool.close).toHaveBeenCalledTimes(1);
  });
});

describe('MySQL connection test', () => {
  it('sends a time limit for the server and closes the connection when the budget of the request ends', async () => {
    mockConnection.query.mockImplementation(HANGS);
    await expect(runWithRequestBudget(BUDGET_MS, () => new MySQLDriver().testConnection(params))).rejects.toBeInstanceOf(RequestTimedOutException);
    expect(mockConnection.query).toHaveBeenCalledWith('SELECT /*+ MAX_EXECUTION_TIME(10000) */ 1');
    expect(mockConnection.destroy).toHaveBeenCalledTimes(1);
  });

  it('ends the connection normally when it ends in time', async () => {
    await expect(runWithRequestBudget(BUDGET_MS, () => new MySQLDriver().testConnection(params))).resolves.toMatchObject({ success: true });
    await settle();
    expect(mockConnection.destroy).not.toHaveBeenCalled();
    expect(mockConnection.end).toHaveBeenCalledTimes(1);
  });
});

describe('Databricks connection test', () => {
  const run = () => runWithRequestBudget(BUDGET_MS, () => new DatabricksDriver().testConnection(params));

  it('cancels a statement whose handle comes after the budget of the request ended', async () => {
    mockSession.executeStatement.mockImplementation(later(mockOperation));
    await expect(run()).rejects.toBeInstanceOf(RequestTimedOutException);
    await settle();
    expect(mockOperation.cancel).toHaveBeenCalledTimes(1);
    expect(mockClient.close).toHaveBeenCalledTimes(1);
  });

  it('sends no statement when the session opens after the budget ended', async () => {
    mockClient.openSession.mockImplementation(later(mockSession));
    await expect(run()).rejects.toBeInstanceOf(RequestTimedOutException);
    await settle();
    expect(mockSession.executeStatement).not.toHaveBeenCalled();
    expect(mockClient.close).toHaveBeenCalledTimes(1);
  });

  it('cancels nothing when it ends in time', async () => {
    await expect(run()).resolves.toMatchObject({ success: true });
    expect(mockOperation.cancel).not.toHaveBeenCalled();
    expect(mockOperation.close).toHaveBeenCalledTimes(1);
  });
});
