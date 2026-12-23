/** OD.4 (#572): the Doctor's catalog read against a fake discovery service. */
import { Logger } from '@nestjs/common';
import { datasetIn, doctorFixture } from './doctor-fixture';
import { catalogModel, catalogReader, readCatalog, warehouseOf } from './fake-warehouse';

const ALL = ['crm.customers', 'finance.invoices', 'ops.shipments_legacy', 'sales.orders', 'sales.sales_regions'];
const access = (schema: string, table: string, readable = true, unreadableColumns: string[] = []) => ({ schema, table, readable, unreadableColumns });

describe('CatalogReader', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads every table of the model and lists the other tables of its schemas', async () => {
    const input = doctorFixture();
    const w = warehouseOf(input, (x) => {
      x.tables.set('sales.returns', []);
    });
    const result = await readCatalog(input, w);
    expect(result.engineSupported).toBe(true);
    expect(result.connectionAvailable).toBe(true);
    expect([...result.tables.keys()].sort()).toEqual(ALL);
    expect(result.missingTables).toEqual([]);
    expect(result.unreadable).toEqual([]);
    expect(result.otherTables.map((t) => t.name)).toEqual(['returns']);
    expect(result.missingIsCertain).toBe(false);
  });

  it('lists also the schemas the runs of the model selected', async () => {
    const input = doctorFixture();
    const w = warehouseOf(input, (x) => {
      x.selectedSchemas = ['hr'];
      x.tables.set('hr.people', []);
    });
    expect((await readCatalog(input, w)).otherTables.map((t) => t.name)).toEqual(['people']);
  });

  it('reads nothing for an engine without a catalog', async () => {
    const input = doctorFixture();
    const { reader, discovery, prisma } = catalogReader(warehouseOf(input, (w) => (w.supported = false)));
    const result = await reader.read(catalogModel(input));
    expect(result.engineSupported).toBe(false);
    expect(discovery.listTables).not.toHaveBeenCalled();
    expect(discovery.listColumns).not.toHaveBeenCalled();
    expect(discovery.probeConnection).not.toHaveBeenCalled();
    expect(prisma.semanticModelRun.findMany).not.toHaveBeenCalled();
  });

  it('tells a connection that does not open apart from unreadable tables', async () => {
    const input = doctorFixture();
    const w = warehouseOf(input, (x) => {
      x.probe = { available: false, reasonCode: 'unreachable' };
      for (const s of ['crm', 'sales', 'ops', 'finance']) x.schemaErrors.set(s, new Error('ECONNREFUSED'));
    });
    const result = await readCatalog(input, w);
    expect(result).toMatchObject({ connectionAvailable: false, connectionReason: 'unreachable', unreadable: [], missingTables: [] });
  });

  it('keeps reading the other tables when one is refused, and logs no error text', async () => {
    const input = doctorFixture();
    const w = warehouseOf(input, (x) => x.columnErrors.set('crm.customers', new Error('permission denied for Lucía Hernández')));
    const result = await readCatalog(input, w);
    expect(result.unreadable).toEqual([{ source: 'crm.customers', reason: 'permission_denied' }]);
    expect([...result.tables.keys()].sort()).toEqual(ALL.filter((t) => t !== 'crm.customers'));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Lucía');
  });

  it('reports a column listing that fails for another reason as discovery_failed', async () => {
    const input = doctorFixture();
    const w = warehouseOf(input, (x) => x.columnErrors.set('crm.customers', new Error('boom')));
    expect((await readCatalog(input, w)).unreadable).toEqual([{ source: 'crm.customers', reason: 'discovery_failed' }]);
  });

  it('does not take a schema it cannot list as removed tables', async () => {
    const input = doctorFixture();
    const w = warehouseOf(input, (x) => {
      x.schemaErrors.set('crm', new Error('permission denied for schema crm'));
      x.columnErrors.set('crm.customers', new Error('permission denied for schema crm'));
    });
    const result = await readCatalog(input, w);
    expect(result.missingTables).toEqual([]);
    expect(result.unreadableSchemas).toEqual([{ schema: 'crm', reason: 'permission_denied' }]);
    expect(result.unreadable).toEqual([{ source: 'crm.customers', reason: 'permission_denied' }]);
  });

  it('does not take an empty column listing as removed columns', async () => {
    const input = doctorFixture();
    const w = warehouseOf(input, (x) => x.tables.set('crm.customers', []));
    const result = await readCatalog(input, w);
    expect(result.tables.has('crm.customers')).toBe(false);
    expect(result.unreadable).toEqual([{ source: 'crm.customers', reason: 'discovery_failed' }]);
  });

  describe('with an existence lookup', () => {
    const everything = [
      access('crm', 'customers'),
      access('finance', 'invoices'),
      access('ops', 'shipments_legacy'),
      access('sales', 'orders'),
      access('sales', 'sales_regions'),
    ];

    it('is certain that a table in no listing is gone', async () => {
      const input = doctorFixture();
      const w = warehouseOf(input, (x) => {
        x.tables.delete('ops.shipments_legacy');
        x.access = everything.filter((a) => a.table !== 'shipments_legacy');
      });
      const result = await readCatalog(input, w);
      expect(result.missingTables).toEqual(['ops.shipments_legacy']);
      expect(result.missingIsCertain).toBe(true);
    });

    it('reports a table that exists without a grant as refused, not removed', async () => {
      const input = doctorFixture();
      const w = warehouseOf(input, (x) => {
        x.tables.delete('ops.shipments_legacy');
        x.access = everything.map((a) => (a.table === 'shipments_legacy' ? { ...a, readable: false } : a));
      });
      const result = await readCatalog(input, w);
      expect(result.missingTables).toEqual([]);
      expect(result.unreadable).toEqual([{ source: 'ops.shipments_legacy', reason: 'permission_denied' }]);
      expect(result.otherTables).toEqual([]);
    });

    it('lists the columns the login may not read apart from the removed ones', async () => {
      const input = doctorFixture();
      const w = warehouseOf(input, (x) => {
        x.tables.set('crm.customers', x.tables.get('crm.customers')!.filter((c) => c.name !== 'email'));
        x.access = everything.map((a) => (a.table === 'customers' ? { ...a, unreadableColumns: ['Email'] } : a));
      });
      const result = await readCatalog(input, w);
      expect([...result.hiddenColumns]).toEqual([['crm.customers', ['Email']]]);
    });

    it('is not certain when the lookup fails', async () => {
      const input = doctorFixture();
      const w = warehouseOf(input, (x) => (x.access = new Error('no catalog for Lucía')));
      const result = await readCatalog(input, w);
      expect(result.missingIsCertain).toBe(false);
      expect([...result.tables.keys()].sort()).toEqual(ALL);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('Lucía');
    });
  });

  it('names the datasets whose source is not a schema and table', async () => {
    const input = doctorFixture((i) => (datasetIn(i, 'invoices').source = 'invoices'));
    const result = await readCatalog(input, warehouseOf(input));
    expect(result.datasetsWithoutTable).toEqual(['invoices']);
  });

  it('rejects when the signal is already aborted', async () => {
    const input = doctorFixture();
    const { reader } = catalogReader(warehouseOf(input));
    const abort = new AbortController();
    abort.abort();
    await expect(reader.read(catalogModel(input), { signal: abort.signal })).rejects.toBeDefined();
  });
});
