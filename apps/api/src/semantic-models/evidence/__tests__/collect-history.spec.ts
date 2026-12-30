/** #1349: which connections a run asks for their history, and what it records when one cannot be read. */
import { NoWarehouseError } from '../../../connections/drivers/warehouse-error';
import { collectRunHistory, type CollectHistoryInput } from '../collect-history';

const table = { sourceKey: 'a', database: 'SALES', schema: 'PUBLIC', name: 'ORDERS', columns: [] };
const input: CollectHistoryInput = {
  runId: 'run-1',
  semanticModelId: null,
  sources: [
    { key: 'a', connectionId: 'c1', database: 'SALES', dbType: 'snowflake' },
    { key: 'b', connectionId: 'c2', database: 'OTHER', dbType: 'snowflake' },
  ] as never,
  tables: [table],
  otherTables: [],
  modelTables: new Map(),
  maxStatements: 100,
  denyPatterns: [],
  maxValuesPerField: 10,
};
const connection = { connectionId: 'c1', days: 30, excludeLogins: ['ETL_NOCHE'], settingsAt: new Date() };

describe('collectRunHistory (#1349)', () => {
  const discovery = { queryHistoryAccess: jest.fn(), countQueryHistory: jest.fn(), readQueryHistory: jest.fn() };
  const store = { replaceClaims: jest.fn(), recordRead: jest.fn() };
  const history = { connectionsOf: jest.fn(), storedOf: jest.fn(), datasetsSince: jest.fn() };
  const collect = (signal?: AbortSignal) => collectRunHistory(input, { discovery, store, history, signal });

  beforeEach(() => {
    jest.resetAllMocks();
    history.connectionsOf.mockResolvedValue([connection]);
    discovery.queryHistoryAccess.mockResolvedValue({ access: 'yes', source: 'account', windowDays: 365, settleMs: 0 });
  });

  it('asks only for the connections that have a table of the run', async () => {
    history.connectionsOf.mockResolvedValue([]);

    await expect(collect()).resolves.toEqual({ sources: [], reads: [], claims: [] });
    expect(history.connectionsOf).toHaveBeenCalledWith('run-1', ['c1']);
    expect(discovery.queryHistoryAccess).not.toHaveBeenCalled();
  });

  it.each([
    [() => discovery.queryHistoryAccess.mockResolvedValue({ access: 'not_supported' }), 'skipped', 'not_supported'],
    [() => discovery.queryHistoryAccess.mockResolvedValue({ access: 'needs_permission' }), 'failed', 'permission_denied'],
    [() => discovery.countQueryHistory.mockRejectedValue(new NoWarehouseError()), 'failed', 'no_warehouse'],
    [() => discovery.countQueryHistory.mockRejectedValue(new Error('near select zz_secret')), 'failed', expect.any(String)],
  ])('records a code, stores no claim and goes on (%#)', async (arrange, status, code) => {
    arrange();

    const result = await collect();

    expect(result.sources).toEqual([expect.objectContaining({ sourceKind: 'query_history', sourceKey: 'a', status, code, read: 0 })]);
    expect(result.reads).toEqual([]);
    expect(store.replaceClaims).not.toHaveBeenCalled();
    expect(store.recordRead).toHaveBeenCalledWith({ runId: 'run-1' }, expect.objectContaining({ connectionId: 'c1', status, code, watermark: null }));
    expect(JSON.stringify([result, store.recordRead.mock.calls])).not.toMatch(/zz_secret|ETL_NOCHE/);
  });

  it('ends the step when the run is stopped: that is no failure of the connection', async () => {
    const abort = new AbortController();
    discovery.countQueryHistory.mockImplementation(async () => {
      abort.abort(new Error('stopped'));
      throw new Error('cancelled');
    });

    await expect(collect(abort.signal)).rejects.toThrow('stopped');
    expect(store.recordRead).not.toHaveBeenCalled();
  });
});
