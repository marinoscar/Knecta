/** #1349: which connections a run asks for their history, and what it records when one cannot be read. */
import { NoWarehouseError } from '../../../connections/drivers/warehouse-error';
import { tableId } from '../claims';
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
  maxStatements: 100,
  denyPatterns: [],
  maxValuesPerField: 10,
};
const connection = { connectionId: 'c1', days: 30, excludeLogins: ['ETL_NOCHE'], settingsAt: new Date() };

describe('collectRunHistory (#1349)', () => {
  const discovery = { queryHistoryAccess: jest.fn(), countQueryHistory: jest.fn(), readQueryHistory: jest.fn() };
  const store = { replaceClaims: jest.fn(), recordRead: jest.fn() };
  const history = { connectionOf: jest.fn(), storedOf: jest.fn() };
  const collect = (signal?: AbortSignal, more: Partial<CollectHistoryInput> = {}) => collectRunHistory({ ...input, ...more }, { discovery, store, history, signal });

  beforeEach(() => {
    jest.resetAllMocks();
    history.connectionOf.mockResolvedValue(connection);
    discovery.queryHistoryAccess.mockResolvedValue({ access: 'yes', source: 'account', windowDays: 365, settleMs: 0 });
  });

  it('asks only for the connections that have a table of the run', async () => {
    history.connectionOf.mockResolvedValue(null);

    await expect(collect()).resolves.toEqual({ sources: [], reads: [], claims: [] });
    expect(history.connectionOf.mock.calls).toEqual([['run-1', 'c1']]);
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

  describe('the settings of now', () => {
    const claim = { subject: { tables: [{ sourceKey: 'a', database: 'SALES', schema: 'PUBLIC', table: 'ORDERS', columns: [] }] } };
    const ordersId = tableId({ ...table, table: table.name });
    const readUntil = new Date(Date.now() - 86_400_000);
    const regeneration = { semanticModelId: 'm1' };

    beforeEach(() => {
      history.storedOf.mockResolvedValue({ claims: [claim], readUntil, tables: [ordersId] });
      discovery.countQueryHistory.mockResolvedValue({ queries: 0, people: 0 });
      discovery.readQueryHistory.mockImplementation(async function* () {});
    });

    it.each([
      ['switched off', null],
      ['a login left out', { ...connection, settingsAt: new Date(connection.settingsAt.getTime() + 1) }],
      ['changed by a server whose clock is behind', { ...connection, settingsAt: new Date(connection.settingsAt.getTime() - 300_000) }],
    ])('throws a read away when they changed during it: %s', async (_, now) => {
      history.connectionOf.mockResolvedValueOnce(connection).mockResolvedValue(now);

      const result = await collect(undefined, regeneration);

      expect(discovery.readQueryHistory).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ sources: [expect.objectContaining({ status: 'skipped', code: 'settings_changed', read: 0 })], reads: [], claims: [] });
      expect(store.replaceClaims).not.toHaveBeenCalled();
      expect(store.recordRead).toHaveBeenCalledWith({ runId: 'run-1' }, expect.objectContaining({ code: 'settings_changed', watermark: null }));
    });

    it('asks again before each connection, so that a switch turned off in between stops the next', async () => {
      history.connectionOf.mockImplementation(async (_run: string, id: string) => (id === 'c1' ? connection : null));

      const result = await collect(undefined, { tables: [table, { ...table, sourceKey: 'b', database: 'OTHER' }] });

      expect(history.connectionOf.mock.calls.map(([, id]) => id)).toEqual(['c1', 'c1', 'c2']);
      expect(discovery.queryHistoryAccess.mock.calls.map(([id]) => id)).toEqual(['c1']);
      expect(result.sources).toHaveLength(1);
    });

    it('goes on from the last read, and reads the whole window for a table that it did not look for', async () => {
      const [known] = (await collect(undefined, regeneration)).reads;
      expect(known).toMatchObject({ from: readUntil, fresh: new Set(), windowDays: 30, tables: [ordersId], settingsAt: connection.settingsAt });
      expect(discovery.countQueryHistory.mock.calls[0][1].since).toEqual(readUntil);

      const customers = { ...table, name: 'CUSTOMERS' };
      const customersId = tableId({ ...customers, table: customers.name });
      const [added] = (await collect(undefined, { ...regeneration, otherTables: [customers] })).reads;
      expect(added).toMatchObject({ from: readUntil, fresh: new Set([customersId]), tables: [customersId, ordersId] });
      expect(discovery.countQueryHistory.mock.calls[1][1].since.getTime()).toBeLessThan(readUntil.getTime() - 28 * 86_400_000);
    });
  });
});
