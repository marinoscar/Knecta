/**
 * SCE.5 (#1339): the other tables of the schemas of a run, by name, from
 * listings only. Stubbed discovery: no network.
 */
import { Logger } from '@nestjs/common';
import { SchemaTablesService } from '../schema-tables.service';

const CONNECTION = '6f1c0000-0000-4000-8000-000000000001';
const known = (table: string, schema = 'public') => ({ connectionId: CONNECTION, database: 'shopdb', schema, table });

function setup(listTables: (...args: any[]) => Promise<unknown>) {
  const prisma: any = {
    dataConnection: { findMany: jest.fn(async () => [{ id: CONNECTION, name: 'shop', dbType: 'postgresql', databaseName: 'shopdb', updatedAt: new Date(0) }]) },
  };
  const discovery: any = { listTables: jest.fn(listTables), listColumns: jest.fn(), listSchemas: jest.fn(async () => ({ data: [{ name: 'public' }, { name: 'hr' }] })) };
  return { discovery, service: new SchemaTablesService(prisma, discovery) };
}
const tables = (...names: string[]) => async (_c: string, database: string, schema: string) => ({
  data: names.map((name) => ({ name, schema, database, type: 'TABLE' })),
});

describe('SchemaTablesService', () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(((...args: unknown[]) => void logged.push(args.join(' '))) as any);
  });
  afterEach(() => jest.restoreAllMocks());

  it('gives the tables of the schema that are not known, without case, as not in the run, and reads no column', async () => {
    const { service, discovery } = setup(tables('ORDERS', 'stores', 'salaries'));
    await expect(service.othersThan([known('orders'), known('Stores')], { waitMs: 5_000 })).resolves.toEqual({
      tables: [{ sourceKey: null, database: 'shopdb', schema: 'public', table: 'salaries', columns: [], notInRun: true }],
      code: null,
    });
    // One listing for one schema, however many of its tables are known
    expect(discovery.listTables).toHaveBeenCalledTimes(1);
    expect(discovery.listColumns).not.toHaveBeenCalled();
  });

  it('says why a schema could not be listed, without a name in the log', async () => {
    const { service } = setup(async () => {
      throw new Error('permission denied for schema secret_schema');
    });
    const out = await service.othersThan([known('orders')], { waitMs: 5_000 });
    expect(out.tables).toEqual([]);
    expect(out.code).not.toBeNull();
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toMatch(/secret_schema|orders|shopdb/);
  });

  it('gives up after the wait, with `timed_out`', async () => {
    const { service } = setup(() => new Promise(() => undefined));
    await expect(service.othersThan([known('orders')], { waitMs: 30 })).resolves.toEqual({ tables: [], code: 'timed_out' });
  });

  it('throws only when the caller stops it', async () => {
    const { service } = setup(() => new Promise(() => undefined));
    const controller = new AbortController();
    const waiting = service.othersThan([known('orders')], { waitMs: 5_000, signal: controller.signal });
    setTimeout(() => controller.abort(new Error('run cancelled')), 10);
    await expect(waiting).rejects.toThrow('run cancelled');
  });

  it('a connection that is gone is a schema that could not be listed', async () => {
    const service = new SchemaTablesService({ dataConnection: { findMany: async () => [] } } as any, {} as any);
    await expect(service.othersThan([known('orders')], { waitMs: 5_000 })).resolves.toEqual({ tables: [], code: 'discovery_failed' });
  });
});
