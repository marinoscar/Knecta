import { HttpException, Logger } from '@nestjs/common';
import { NoWarehouseError, UnityCatalogRequiredError } from '../../connections/drivers/warehouse-error';
import { CatalogListingCache } from '../../connections/catalog-cache/catalog-listing-cache.service';
import type { SchemaTableCounts, TableInfo, TableSearch, TableSearchResult } from '../../connections/drivers/driver.interface';
import { OutsideLakeFolderError } from '../../connections/drivers/lake-path';
import { CatalogService } from '../catalog.service';
import { catalogTablesQuerySchema, resolveTablesSchema } from '../dto/catalog.dto';
import { asAdmin } from '../../../test/helpers/people';

const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const C3 = '33333333-3333-4333-8333-333333333333';

/** database -> schema -> tables */
type World = Record<string, Record<string, TableInfo[]>>;
/** What a discovery call does before it answers: throw, or never settle. */
type Fault = Error | 'hang';

const table = (name: string, extra: Partial<TableInfo> = {}): TableInfo => ({
  name,
  schema: 'x',
  database: 'x',
  type: 'TABLE',
  ...extra,
});

class StubDiscovery {
  readonly calls: string[] = [];
  readonly worlds = new Map<string, World>();
  /** Keyed by the call, e.g. `tables <conn> db schema`; `* <conn>` for every call of a connection. */
  readonly faults = new Map<string, Fault>();

  private async answer<T>(call: string, data: () => T[]): Promise<{ data: T[] }> {
    this.calls.push(call);
    const [, connectionId] = call.split(' ');
    const fault = this.faults.get(call) ?? this.faults.get(`* ${connectionId}`);
    if (fault === 'hang') return new Promise<never>(() => undefined);
    if (fault) throw fault;
    return { data: data() };
  }

  listDatabases(id: string) {
    return this.answer(`databases ${id}`, () => Object.keys(this.worlds.get(id)!).map((name) => ({ name })));
  }

  listSchemas(id: string, database: string) {
    return this.answer(`schemas ${id} ${database}`, () => {
      const schemas = this.worlds.get(id)![database];
      if (!schemas) throw new Error(`database "${database}" does not exist`);
      return Object.keys(schemas).map((name) => ({ name, database }));
    });
  }

  listTables(id: string, database: string, schema: string) {
    return this.answer(`tables ${id} ${database} ${schema}`, () => this.worlds.get(id)![database][schema]);
  }

  listColumns(id: string, database: string, schema: string, name: string) {
    return this.answer(`columns ${id} ${database} ${schema} ${name}`, () => []);
  }
}

interface Row {
  id: string;
  name: string;
  dbType: string;
  databaseName: string | null;
  lastTestedAt: Date | null;
  updatedAt: Date;
}

const row = (id: string, name: string, extra: Partial<Row> = {}): Row => ({
  id,
  name,
  dbType: 'postgresql',
  databaseName: null,
  lastTestedAt: null,
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...extra,
});

const search = (input: Record<string, unknown>) => catalogTablesQuerySchema.parse({ connectionIds: [C1], ...input });
const filter = (input: Record<string, unknown>) => resolveTablesSchema.parse({ filter: { connectionIds: [C1], ...input } }).filter;

/** One level of the tree as the service answers it: the page, and its entries also under the older name. */
const level = <T>(key: 'databases' | 'schemas', items: T[], extra: Record<string, unknown> = {}) => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 50,
  totalPages: 1,
  [key]: items,
  ...extra,
});
const databases = (items: { name: string; default?: true }[], listing: Record<string, unknown> = { status: 'complete' }) =>
  level('databases', items, { listing });
const schemas = (database: string, items: { name: string; tableCount: number | null; reason?: string }[]) =>
  level('schemas', items, { database });

async function httpError(promise: Promise<unknown>): Promise<{ status: number; body: any }> {
  const error = await promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpException);
  return { status: (error as HttpException).getStatus(), body: (error as HttpException).getResponse() };
}

describe('CatalogService (#640)', () => {
  let discovery: StubDiscovery;
  let cache: CatalogListingCache;
  let rows: Row[];
  let service: CatalogService;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    discovery = new StubDiscovery();
    cache = new CatalogListingCache();
    rows = [row(C1, 'Alpha'), row(C2, 'Beta'), row(C3, 'Gamma')];
    const prisma = {
      dataConnection: {
        findMany: async (args: any) => (args.where.AND ? rows.filter((r) => args.where.AND[0].id.in.includes(r.id)) : rows),
      },
    };
    service = new CatalogService(prisma as any, discovery as any, cache);
    service.timeLimits.perConnection = 60;
    service.timeLimits.single = 60;
    discovery.worlds.set(C1, { db: { public: [table('orders'), table('customers')] } });
    discovery.worlds.set(C2, { db: { public: [table('orders')] } });
    discovery.worlds.set(C3, { db: { public: [table('invoices')], sales: [table('leads')] } });
  });

  afterEach(() => jest.restoreAllMocks());

  const names = (items: { connectionId: string; name: string }[]) => items.map((i) => `${i.connectionId[0]}:${i.name}`);

  describe('partial results', () => {
    it('returns the rest when one connection hangs, one fails and one schema fails', async () => {
      discovery.faults.set(`* ${C1}`, 'hang');
      discovery.faults.set(`* ${C2}`, new Error('connect ECONNREFUSED'));
      discovery.faults.set(`tables ${C3} db sales`, new Error('boom'));

      const page = await service.listTables(search({ connectionIds: [C1, C2, C3], database: 'db' }), asAdmin());

      expect(names(page.items)).toEqual(['3:invoices']);
      expect(page.total).toBe(1);
      expect(page.partial).toEqual([
        { connectionId: C1, reason: 'timeout' },
        { connectionId: C2, reason: 'discovery_failed' },
        { connectionId: C3, reason: 'discovery_failed' },
      ]);
    });

    it.each([
      [['hang', 'denied', 'other'], 'timeout'],
      [['other', 'denied', 'other'], 'permission_denied'],
      [['other', 'other', 'other'], 'discovery_failed'],
    ])('reports one reason per connection: %j gives %s', async (faults, expected) => {
      const fault: Record<string, Fault> = {
        hang: 'hang',
        denied: new Error('permission denied for schema x'),
        other: new Error('boom'),
      };
      discovery.worlds.set(C1, { db: { a: [], b: [], c: [], d: [table('ok')] } });
      ['a', 'b', 'c'].forEach((schema, i) => discovery.faults.set(`tables ${C1} db ${schema}`, fault[faults[i]]));

      const page = await service.listTables(search({ database: 'db' }), asAdmin());

      expect(page.partial).toEqual([{ connectionId: C1, reason: expected }]);
      expect(names(page.items)).toEqual(['1:ok']);
    });

    it('starts no new read once the time of the connection is over', async () => {
      cache.configure({ maxReadsPerConnection: 2 });
      const schemas = Array.from({ length: 6 }, (_, i) => `s${i}`);
      discovery.worlds.set(C1, { db: Object.fromEntries(schemas.map((s) => [s, [table(s)]])) });
      for (const s of schemas.slice(0, 2)) discovery.faults.set(`tables ${C1} db ${s}`, 'hang');

      const page = await service.listTables(search({ database: 'db' }), asAdmin());
      await new Promise((resolve) => setImmediate(resolve));

      expect(page.partial).toEqual([{ connectionId: C1, reason: 'timeout' }]);
      expect(discovery.calls.filter((c) => c.startsWith('tables'))).toHaveLength(2);
      expect(cache.stats(C1).queued).toBe(0);
    });

    it('does not keep a failure: the next search reads the connection again', async () => {
      discovery.faults.set(`* ${C1}`, new Error('boom'));
      await service.listTables(search({ q: 'ord' }), asAdmin());
      discovery.faults.clear();

      const page = await service.listTables(search({ q: 'ord' }), asAdmin());

      expect(page.partial).toEqual([]);
      expect(names(page.items)).toEqual(['1:orders']);
    });
  });

  // SCE.10: not verified on a real workspace
  describe('a warehouse that does not run, a workspace without Unity Catalog', () => {
    it.each([
      // Found out by a connection that times out: still not a `timeout`
      ['no_warehouse', new NoWarehouseError('Connection timed out: the SQL warehouse did not answer.')],
      ['unity_catalog_required', new UnityCatalogRequiredError()],
    ])('names %s for the connection in a search and reads nothing else of it', async (reason, fault) => {
      discovery.faults.set(`* ${C1}`, fault);
      const result = await service.listTables(search({ q: 'a' }), asAdmin());
      expect(result.items).toEqual([]);
      expect(result.partial).toEqual([expect.objectContaining({ connectionId: C1, reason })]);
      expect(discovery.calls.filter((call) => call.startsWith('tables '))).toEqual([]);
    });
  });

  describe('databases and schemas', () => {
    it.each([
      ['q', { q: 'ord' }],
      ['a schema', { schema: 'public' }],
    ])('reads only the saved database, and lists none, in a search for %s without a database', async (_label, input) => {
      rows[0].databaseName = 'db';
      discovery.worlds.set(C1, { db: { public: [table('orders')] }, other: { public: [table('orders')] } });

      const page = await service.listTables(search(input), asAdmin());
      await service.resolveTables(filter(input), asAdmin());

      expect(page.items.map((i) => [i.database, i.name])).toEqual([['db', 'orders']]);
      expect(discovery.calls).toEqual([`schemas ${C1} db`, `tables ${C1} db public`]);
    });

    it('reads every database in a search without a database when none is saved', async () => {
      discovery.worlds.set(C1, { db: { public: [table('orders')] }, other: { public: [table('orders')] } });

      const page = await service.listTables(search({ q: 'ord' }), asAdmin());

      expect(page.items.map((i) => i.database)).toEqual(['db', 'other']);
      expect(discovery.calls.filter((c) => c.startsWith('databases'))).toEqual([`databases ${C1}`]);
    });

    it('lists every database when none is set', async () => {
      discovery.worlds.set(C1, { db: { public: [table('a')] }, other: { public: [table('b')] } });

      await expect(service.tree(C1, { refresh: false }, asAdmin())).resolves.toEqual(databases([{ name: 'db' }, { name: 'other' }]));
      const page = await service.listTables(search({ q: 'a' }), asAdmin());
      expect(page.items.map((i) => [i.database, i.name])).toEqual([['db', 'a']]);
    });

    it('takes a set database asked for in another letter case', async () => {
      rows[0].databaseName = 'db';

      await expect(service.tree(C1, { database: 'DB', refresh: false }, asAdmin())).resolves.toEqual(schemas('db', [{ name: 'public', tableCount: 2 }]));
      expect((await service.listTables(search({ database: 'Db' }), asAdmin())).total).toBe(2);
    });

    it('asks Snowflake for the set database in the letter case it stores', async () => {
      rows[0] = row(C1, 'Alpha', { dbType: 'snowflake', databaseName: 'analytics' });
      discovery.worlds.set(C1, { ANALYTICS: { PUBLIC: [table('ORDERS')] }, OTHER: {} });

      const page = await service.listTables(search({ q: 'orders' }), asAdmin());

      expect(page.items.map((i) => [i.database, i.schema, i.name])).toEqual([['ANALYTICS', 'PUBLIC', 'ORDERS']]);
      expect(discovery.calls).toContain(`schemas ${C1} ANALYTICS`);
      await expect(service.tree(C1, { refresh: false }, asAdmin())).resolves.toEqual(databases([{ name: 'ANALYTICS', default: true }, { name: 'OTHER' }]));
    });

    it('gives no matches, not a failure, in a search for an unknown schema', async () => {
      expect(await service.listTables(search({ schema: 'nope' }), asAdmin())).toMatchObject({ items: [], total: 0, partial: [] });
    });

    const COLUMNS = { connectionId: C1, schema: 'public', table: 'orders' };
    it.each<[string, () => Promise<unknown>]>([
      ['the tree', () => service.tree(C1, { database: 'nope', refresh: false }, asAdmin())],
      ['a search', () => service.listTables(search({ database: 'nope' }), asAdmin())],
      ['resolve', () => service.resolveTables(filter({ database: 'nope' }), asAdmin())],
      ['the columns', () => service.listColumns({ ...COLUMNS, database: 'nope' }, asAdmin())],
    ])('answers 404 DATABASE_NOT_FOUND in %s, with and without a saved database', async (_label, send) => {
      for (const saved of [null, 'db']) {
        rows[0].databaseName = saved;
        const { status, body } = await httpError(send());

        expect(status).toBe(404);
        expect(body.code).toBe('DATABASE_NOT_FOUND');
      }
      expect(discovery.calls.filter((c) => !c.startsWith('databases'))).toEqual([]);
    });

    it('counts the tables of each schema and names why one is not counted', async () => {
      discovery.faults.set(`tables ${C3} db sales`, 'hang');

      await expect(service.tree(C3, { database: 'db', refresh: false }, asAdmin())).resolves.toEqual(
        schemas('db', [
          { name: 'public', tableCount: 1 },
          { name: 'sales', tableCount: null, reason: 'timeout' },
        ]),
      );
    });

    it('answers 503 with reason timeout when the databases cannot be listed in time', async () => {
      discovery.faults.set(`* ${C1}`, 'hang');

      const { status, body } = await httpError(service.tree(C1, { refresh: false }, asAdmin()));

      expect(status).toBe(503);
      expect(body).toMatchObject({ code: 'CATALOG_UNAVAILABLE', details: { reason: 'timeout' } });
    });

    describe('a connection with a saved database (#892)', () => {
      beforeEach(() => {
        rows[0].databaseName = 'produccion';
        discovery.worlds.set(C1, {
          inventario: { public: [table('productos')] },
          produccion: { public: [table('ordenes')] },
          ventas: { public: [table('facturas'), table('clientes')] },
        });
      });

      it('lists every database, the saved one marked as the default', async () => {
        await expect(service.tree(C1, { refresh: false }, asAdmin())).resolves.toEqual(
          databases([{ name: 'inventario' }, { name: 'produccion', default: true }, { name: 'ventas' }]),
        );
      });

      it('reads another database in the tree, a search, resolve and the columns, also in another letter case', async () => {
        for (const database of ['ventas', 'VENTAS']) {
          await expect(service.tree(C1, { database, refresh: false }, asAdmin())).resolves.toEqual(schemas('ventas', [{ name: 'public', tableCount: 2 }]));
          expect((await service.listTables(search({ database, q: 'fact' }), asAdmin())).items).toMatchObject([{ database: 'ventas', name: 'facturas' }]);
          expect((await service.resolveTables(filter({ database }), asAdmin())).items.map((t) => [t.database, t.table])).toEqual([
            ['ventas', 'clientes'],
            ['ventas', 'facturas'],
          ]);
          await service.listColumns({ connectionId: C1, database, schema: 'public', table: 'facturas' }, asAdmin());
        }

        expect(discovery.calls.filter((c) => c.startsWith('columns'))).toEqual(Array(2).fill(`columns ${C1} ventas public facturas`));
        expect(discovery.calls.filter((c) => c.includes('produccion'))).toEqual([]);
      });

      it.each<[string, Fault, string]>([
        ['a missing permission', new Error('permission denied for table pg_database'), 'permission_denied'],
        ['a failure', new Error('boom'), 'discovery_failed'],
        ['the time limit', 'hang', 'timeout'],
      ])('answers the saved database alone when the listing ends with %s', async (_label, fault, reason) => {
        discovery.faults.set(`databases ${C1}`, fault);

        await expect(service.tree(C1, { refresh: false }, asAdmin())).resolves.toEqual(
          databases([{ name: 'produccion', default: true }], { status: 'saved_only', reason }),
        );
      });

      it('still reads the saved database when the databases cannot be listed', async () => {
        discovery.faults.set(`databases ${C1}`, new Error('boom'));

        await expect(service.tree(C1, { database: 'produccion', refresh: false }, asAdmin())).resolves.toMatchObject({ schemas: [{ tableCount: 1 }] });
        await expect(service.tree(C1, { database: 'Produccion', refresh: false }, asAdmin())).resolves.toMatchObject({ database: 'produccion' });
        expect(await service.listTables(search({ database: 'produccion' }), asAdmin())).toMatchObject({ total: 1, partial: [] });
        await service.listColumns({ connectionId: C1, database: 'produccion', schema: 'public', table: 'ordenes' }, asAdmin());
        expect(discovery.calls).toContain(`columns ${C1} produccion public ordenes`);
      });

      it('does not wait for the listing to read the saved database', async () => {
        discovery.faults.set(`databases ${C1}`, 'hang');

        expect(await service.listTables(search({ database: 'produccion' }), asAdmin())).toMatchObject({ total: 1, partial: [] });
      });

      it('does not say that another database is missing when the databases cannot be listed', async () => {
        discovery.faults.set(`databases ${C1}`, new Error('boom'));

        const { status, body } = await httpError(service.tree(C1, { database: 'ventas', refresh: false }, asAdmin()));
        expect([status, body.code, body.details]).toEqual([503, 'CATALOG_UNAVAILABLE', { reason: 'discovery_failed' }]);
        expect(await service.listTables(search({ database: 'ventas' }), asAdmin())).toMatchObject({
          total: 0,
          partial: [{ connectionId: C1, reason: 'discovery_failed' }],
        });
      });

      it('has the saved database in its place in the answer when the listing does not hold it', async () => {
        rows[0].databaseName = 'nomina';

        await expect(service.tree(C1, { refresh: false }, asAdmin())).resolves.toEqual(
          databases([{ name: 'inventario' }, { name: 'nomina', default: true }, { name: 'produccion' }, { name: 'ventas' }]),
        );
      });

      it('takes two databases that differ in letter case for two', async () => {
        rows[0].databaseName = 'Ventas';
        discovery.worlds.set(C1, { Ventas: { public: [table('a')] }, ventas: { public: [table('b')] } });

        expect(((await service.tree(C1, { refresh: false }, asAdmin())) as any).databases).toEqual([{ name: 'Ventas', default: true }, { name: 'ventas' }]);
        expect((await service.listTables(search({ database: 'ventas' }), asAdmin())).items.map((i) => i.name)).toEqual(['b']);
        expect((await service.listTables(search({ q: 'a' }), asAdmin())).items.map((i) => i.database)).toEqual(['Ventas']);
      });

      it('gives tableCountEstimate of the saved database only, whatever was browsed', async () => {
        await service.tree(C1, { refresh: false }, asAdmin());
        await service.tree(C1, { database: 'ventas', refresh: false }, asAdmin());
        expect((await service.listConnections({}, asAdmin()))[0]).not.toHaveProperty('tableCountEstimate');

        await service.tree(C1, { database: 'produccion', refresh: false }, asAdmin());
        expect((await service.listConnections({}, asAdmin()))[0].tableCountEstimate).toBe(1);
      });

      it('searches several connections for a database that one of them has', async () => {
        const several = { connectionIds: [C1, C2], database: 'ventas' };
        expect(await service.listTables(search(several), asAdmin())).toMatchObject({ total: 2, partial: [] });

        // None has it: unknown. One that cannot say: not known to be unknown
        expect((await httpError(service.listTables(search({ ...several, database: 'nope' }), asAdmin()))).status).toBe(404);
        discovery.faults.set(`* ${C3}`, new Error('boom'));
        expect(await service.listTables(search({ connectionIds: [C1, C3], database: 'nope' }), asAdmin())).toMatchObject({
          total: 0,
          partial: [{ connectionId: C3, reason: 'discovery_failed' }],
        });
      });
    });

    it('reads again with refresh and not without it', async () => {
      await service.listTables(search({ q: 'o' }), asAdmin());
      const first = discovery.calls.length;
      await service.listTables(search({ q: 'o' }), asAdmin());
      expect(discovery.calls).toHaveLength(first);

      await service.listTables(search({ q: 'o', refresh: 'true' }), asAdmin());
      expect(discovery.calls).toHaveLength(first * 2);
    });

    describe('after a refresh that another server answered (#1430)', () => {
      const later = (ms: number) => new Date(Date.now() + ms).toISOString();
      const reads = async (work: () => Promise<unknown>) => {
        const before = discovery.calls.length;
        await work();
        return discovery.calls.length - before;
      };

      it('answers readAt with a refresh only', async () => {
        const before = Date.now();
        const page = await service.listTables(search({ q: 'o', refresh: 'true' }), asAdmin());
        expect(Date.parse(page.readAt!)).toBeGreaterThanOrEqual(before);
        expect(Date.parse(page.readAt!)).toBeLessThanOrEqual(Date.now());
        expect(await service.listTables(search({ q: 'o' }), asAdmin())).not.toHaveProperty('readAt');

        const [databases, schemas] = [await service.tree(C1, { refresh: true }, asAdmin()), await service.tree(C1, { database: 'db', refresh: true }, asAdmin())];
        expect([databases, schemas].map((level) => typeof level.readAt)).toEqual(['string', 'string']);
      });

      it('reads again what this server read before notBefore: search, tree, counts and resolve', async () => {
        const filter = search({ q: 'o' });
        const warm = async () => {
          await service.listTables(filter, asAdmin());
          await service.resolveTables(filter, asAdmin());
          await service.tree(C1, { database: 'db', refresh: false }, asAdmin());
        };
        await warm();
        expect(await reads(warm)).toBe(0);

        for (const ask of [
          (notBefore: string) => service.listTables({ ...filter, notBefore }, asAdmin()),
          (notBefore: string) => service.tree(C1, { database: 'db', refresh: false, notBefore }, asAdmin()),
          (notBefore: string) => service.resolveTables(filter, asAdmin(), { notBefore }),
        ]) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          const notBefore = new Date().toISOString();
          expect(await reads(() => ask(notBefore))).toBeGreaterThan(0);
          // Read since then: from memory
          expect(await reads(() => ask(notBefore))).toBe(0);
        }
      });

      it('takes a future instant as now: the listing it reads then is not older than the next question', async () => {
        const notBefore = later(3_600_000);
        const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
        await service.listTables(search({ q: 'o', notBefore }), asAdmin());
        // With the clock held, what was read "now" is still good "now"
        expect(await reads(() => service.listTables(search({ q: 'o', notBefore }), asAdmin()))).toBe(0);
        now.mockRestore();
      });

      it('refuses a notBefore that is no instant', () => {
        for (const notBefore of ['ayer', '2026-12-30', '']) expect(() => search({ q: 'o', notBefore })).toThrow();
      });
    });
  });

  it('answers 404 for a table that is outside what a storage connection reads (#1443)', async () => {
    discovery.faults.set(`columns ${C1} db .. t`, new OutsideLakeFolderError('schema'));
    const { status } = await httpError(service.listColumns({ connectionId: C1, database: 'db', schema: '..', table: 't' }, asAdmin()));
    expect(status).toBe(404);
  });

  describe('type filter', () => {
    beforeEach(() => {
      rows[1] = row(C2, 'Lake', { dbType: 's3', databaseName: 'bucket' });
      discovery.worlds.set(C1, { db: { public: [table('orders'), table('orders_v', { type: 'VIEW' })] } });
      discovery.worlds.set(C2, { bucket: { raw: [table('orders_files')] } });
    });

    it.each([
      [undefined, ['1:orders', '2:orders_files', '1:orders_v']],
      ['table', ['1:orders']],
      ['view', ['1:orders_v']],
      ['files', ['2:orders_files']],
    ])('type %s over a warehouse and a data lake', async (type, expected) => {
      const page = await service.listTables(search({ connectionIds: [C1, C2], q: 'orders', ...(type ? { type } : {}) }), asAdmin());

      expect(names(page.items)).toEqual(expected);
      expect(page.partial).toEqual([]);
    });

    it('does not read a connection that cannot hold the type asked for', async () => {
      await service.listTables(search({ connectionIds: [C1, C2], q: 'orders', type: 'files' }), asAdmin());

      expect(discovery.calls.filter((c) => c.includes(C1))).toEqual([]);
    });

    it('lists one table per name of a data lake schema', async () => {
      discovery.worlds.set(C2, { bucket: { raw: [table('orders', { columnCount: 3 }), table('orders')] } });

      const page = await service.listTables(search({ connectionIds: [C2], schema: 'raw' }), asAdmin());

      expect(page.items).toEqual([expect.objectContaining({ name: 'orders', type: 'files', columnCount: 3 })]);
      expect(page.total).toBe(1);
    });
  });

  describe('items', () => {
    it('cuts a long comment and leaves out what the engine does not know', async () => {
      discovery.worlds.set(C1, {
        db: {
          public: [
            table('long', { comment: 'x'.repeat(5000), rowCountEstimate: -1 }),
            table('short', { comment: 'y'.repeat(300), rowCountEstimate: 0, columnCount: 0 }),
          ],
        },
      });

      const [long, short] = (await service.listTables(search({ database: 'db' }), asAdmin())).items;

      expect(long.comment).toHaveLength(300);
      expect(long.comment!.endsWith('…')).toBe(true);
      expect(long).not.toHaveProperty('rowCountEstimate');
      expect(long).not.toHaveProperty('columnCount');
      expect(short.comment).toBe('y'.repeat(300));
      expect(short).toMatchObject({ rowCountEstimate: 0, columnCount: 0 });
    });
  });

  describe('sorting and paging', () => {
    beforeEach(() => {
      discovery.worlds.set(C1, {
        db: {
          a: [table('b_unknown'), table('zero', { rowCountEstimate: 0 }), table('Same', { rowCountEstimate: 5 })],
          b: [table('same', { rowCountEstimate: 5 }), table('a_unknown', { rowCountEstimate: -1 })],
        },
      });
      discovery.worlds.set(C2, { db: { a: [table('same', { rowCountEstimate: 5 }), table('big', { rowCountEstimate: 100 })] } });
    });

    const keys = (items: { connectionName: string; schema: string; name: string }[]) =>
      items.map((i) => `${i.connectionName}.${i.schema}.${i.name}`);

    it('sorts by name without letter case, with ties by connection and schema', async () => {
      const page = await service.listTables(search({ connectionIds: [C2, C1], database: 'db' }), asAdmin());

      expect(keys(page.items)).toEqual([
        'Alpha.b.a_unknown',
        'Alpha.a.b_unknown',
        'Beta.a.big',
        'Alpha.a.Same',
        'Alpha.b.same',
        'Beta.a.same',
        'Alpha.a.zero',
      ]);
    });

    it('sorts by rows with the most first, zero before unknown', async () => {
      const page = await service.listTables(search({ connectionIds: [C1, C2], database: 'db', sort: 'rows' }), asAdmin());

      expect(keys(page.items)).toEqual([
        'Beta.a.big',
        'Alpha.a.Same',
        'Alpha.b.same',
        'Beta.a.same',
        'Alpha.a.zero',
        'Alpha.b.a_unknown',
        'Alpha.a.b_unknown',
      ]);
    });

    it.each(['name', 'rows'])('repeats and loses nothing over the pages (sort %s)', async (sort) => {
      const input = { connectionIds: [C1, C2], database: 'db', sort };
      const all = keys((await service.listTables(search(input), asAdmin())).items);

      const paged: string[] = [];
      for (let page = 1; page <= 4; page++) {
        const result = await service.listTables(search({ ...input, page, pageSize: 2 }), asAdmin());
        expect(result).toMatchObject({ total: 7, page, pageSize: 2 });
        paged.push(...keys(result.items));
      }

      expect(paged).toEqual(all);
      expect(new Set(paged).size).toBe(7);
    });

    it('gives an empty page past the end, with the total', async () => {
      const page = await service.listTables(search({ database: 'db', page: 9 }), asAdmin());

      expect(page).toMatchObject({ items: [], total: 5, page: 9, pageSize: 50 });
    });
  });

  describe('resolve', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => table(`t${String(i).padStart(5, '0')}`));

    it('returns 2,000 matches', async () => {
      discovery.worlds.set(C1, { db: { s: many(2000) } });

      const result = await service.resolveTables(filter({ database: 'db' }), asAdmin());

      expect(result.total).toBe(2000);
      expect(result.items).toHaveLength(2000);
      expect(result.items[0]).toEqual({ connectionId: C1, database: 'db', schema: 's', table: 't00000', type: 'table' });
      expect(result.partial).toEqual([]);
    });

    it.each([
      ['with their number', false, 2001, 'matches 2001 tables'],
      ['without a number when a connection was not read, which leaves a lower bound only', true, null, 'matches more than 2000 tables'],
    ])('refuses 2,001 matches %s', async (_label, partial, total, message) => {
      discovery.worlds.set(C1, { db: { s: many(2001) } });
      if (partial) discovery.faults.set(`* ${C2}`, new Error('boom'));

      const { status, body } = await httpError(service.resolveTables(filter({ connectionIds: [C1, C2], q: 't0' }), asAdmin()));

      expect(status).toBe(422);
      expect(body).toMatchObject({ code: 'SELECTION_TOO_LARGE', details: { total, max: 2000 } });
      expect(body.message).toContain(message);
    });

    it('returns what was read, names what was not, and carries estimates and column counts', async () => {
      discovery.worlds.set(C1, { db: { s: [table('b', { rowCountEstimate: 7, columnCount: 2, comment: 'c' })] } });
      discovery.faults.set(`* ${C2}`, new Error('boom'));

      await expect(service.resolveTables(filter({ connectionIds: [C1, C2], database: 'db' }), asAdmin())).resolves.toEqual({
        items: [{ connectionId: C1, database: 'db', schema: 's', table: 'b', type: 'table', rowCountEstimate: 7, columnCount: 2 }],
        total: 1,
        partial: [{ connectionId: C2, reason: 'discovery_failed' }],
      });
    });
  });

  describe('connections', () => {
    it('gives tableCountEstimate only when every listing is in memory, and reads nothing', async () => {
      const before = await service.listConnections({}, asAdmin());
      expect(before.every((c) => !('tableCountEstimate' in c))).toBe(true);
      expect(discovery.calls).toEqual([]);

      await service.tree(C3, { database: 'db', refresh: false }, asAdmin());
      // Alpha: only the databases are in memory
      await service.tree(C1, { refresh: false }, asAdmin());
      const calls = discovery.calls.length;
      const after = await service.listConnections({}, asAdmin());

      expect(after.find((c) => c.id === C3)?.tableCountEstimate).toBe(2);
      expect(after.find((c) => c.id === C1)).not.toHaveProperty('tableCountEstimate');
      expect(discovery.calls).toHaveLength(calls);
    });

    it('has no tableCountEstimate after the connection changed', async () => {
      await service.tree(C3, { database: 'db', refresh: false }, asAdmin());
      rows[2].updatedAt = new Date('2026-02-01T00:00:00Z');

      expect((await service.listConnections({ q: 'gam' }, asAdmin()))[0]).not.toHaveProperty('tableCountEstimate');
    });

    it('filters by kind and by text in the name, without wildcards', async () => {
      rows = [
        row(C1, 'Sales 100%'),
        row(C2, 'Lake', { dbType: 's3' }),
        row(C3, 'Legacy', { dbType: 'mysql' }),
      ];

      expect((await service.listConnections({ kind: 'files' }, asAdmin())).map((c) => c.name)).toEqual(['Lake']);
      expect((await service.listConnections({ q: '%' }, asAdmin())).map((c) => c.name)).toEqual(['Sales 100%']);
      expect((await service.listConnections({ q: 'LEG', kind: 'warehouse' }, asAdmin()))[0]).toMatchObject({
        kind: 'warehouse',
        capabilities: { discovery: false },
      });
    });
  });
});

/**
 * A data source that searches its own catalog (#1342), over the same worlds.
 * A cursor is the number of matches before it.
 */
class SearchStub extends StubDiscovery {
  readonly searches: TableSearch[] = [];
  /** Keyed by connection: what the nth statement does instead of answering (0 is the first). */
  readonly searchFaults = new Map<string, (statement: number) => Fault | undefined>();
  readonly cut = new Set<string>();
  countAnswer: ((database: string) => Promise<SchemaTableCounts | null>) | undefined;

  async searchTables(id: string, request: TableSearch): Promise<{ data: TableSearchResult }> {
    const statement = this.searches.filter((s) => (s as { id?: string }).id === id).length;
    this.searches.push({ ...request, id } as TableSearch);
    const fault = this.searchFaults.get(id)?.(statement);
    if (fault === 'hang') return new Promise<never>(() => undefined);
    if (fault) throw fault;
    const { q, names, database, schema, types, limit, after } = request;
    const asked = names?.map((name) => name.toLowerCase());
    const text = q?.toLowerCase() ?? '';
    const all = Object.entries(this.worlds.get(id)!)
      .filter(([name]) => database === undefined || name === database)
      .flatMap(([databaseName, schemas]) =>
        Object.entries(schemas).flatMap(([schemaName, tables]) =>
          tables.map((t) => ({ ...t, database: databaseName, schema: schemaName })),
        ),
      )
      .filter((t) => (!schema || t.schema === schema) && (!types || types.includes(t.type)) && t.name.toLowerCase().includes(text) && (!asked || asked.includes(t.name.toLowerCase())))
      .sort((a, b) => a.name.localeCompare(b.name));
    const from = after === undefined ? 0 : Number(after);
    const items = all.slice(from, from + limit);
    const next = from + limit < all.length ? String(from + limit) : null;
    if (this.cut.has(id)) return { data: { items, next: null, truncated: 'too_many_matches' } };
    return { data: { items, next, total: all.length } };
  }

  async countTables(id: string, database: string): Promise<{ data: SchemaTableCounts | null }> {
    this.calls.push(`counts ${id} ${database}`);
    if (this.countAnswer) return { data: await this.countAnswer(database) };
    const schemas = Object.entries(this.worlds.get(id)![database]).map(([schema, tables]) => ({ schema, tables: tables.length }));
    return { data: { schemas } };
  }
}

describe('CatalogService over data sources that search (#1342)', () => {
  let discovery: SearchStub;
  let rows: Row[];
  let service: CatalogService;

  const many = (count: number, prefix = 't') => Array.from({ length: count }, (_, i) => table(`${prefix}_${String(i).padStart(5, '0')}`));
  const refused = () => Object.assign(new Error('permission denied for view pg_class'), { code: '42501' });
  const lost = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });
  const listings = () => discovery.calls.filter((c) => /^(schemas|tables) /.test(c));
  const list = (input: Record<string, unknown>) => service.listTables(search({ database: 'db', ...input }), asAdmin());
  const names = (items: { name: string }[]) => items.map((i) => i.name);

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    discovery = new SearchStub();
    rows = [row(C1, 'Alpha'), row(C2, 'Beta')];
    const prisma = {
      dataConnection: {
        findMany: async (args: any) => (args.where.AND ? rows.filter((r) => args.where.AND[0].id.in.includes(r.id)) : rows),
      },
    };
    service = new CatalogService(prisma as any, discovery as any, new CatalogListingCache());
    service.timeLimits.perConnection = 60;
    service.timeLimits.single = 60;
    discovery.worlds.set(C1, { db: { public: [table('orders'), table('customers')], sales: [table('leads')] } });
    discovery.worlds.set(C2, { db: { public: [table('order_lines')] } });
  });

  afterEach(() => jest.restoreAllMocks());

  it('asks the data source for the page and the number of matches, and lists nothing', async () => {
    const page = await list({ q: 'ord', connectionIds: [C1, C2] });

    expect(names(page.items)).toEqual(['order_lines', 'orders']);
    expect(page).toMatchObject({ total: 2, totalIsExact: true, totalPages: 1, hasMore: false, partial: [] });
    expect(listings()).toEqual([]);
  });

  it('gives the good results when another connection hangs, and names that one in partial', async () => {
    discovery.searchFaults.set(C1, () => 'hang');

    const page = await list({ q: 'ord', connectionIds: [C1, C2] });

    expect(names(page.items)).toEqual(['order_lines']);
    expect(page).toMatchObject({ totalIsExact: false, partial: [{ connectionId: C1, reason: 'timeout' }] });
    // A search that was too slow is not tried again by listing
    expect(listings()).toEqual([]);
  });

  it('lists schema by schema when the data source refuses the search', async () => {
    discovery.searchFaults.set(C1, () => refused());

    const page = await list({ q: 'ord' });

    expect(names(page.items)).toEqual(['orders']);
    expect(page).toMatchObject({ total: 1, partial: [] });
    expect(listings()).toContain(`tables ${C1} db public`);
  });

  it('does not list instead when the connection is lost', async () => {
    discovery.searchFaults.set(C1, () => lost());

    const page = await list({ q: 'ord' });

    expect(page.items).toEqual([]);
    expect(page).toMatchObject({ totalIsExact: false, partial: [{ connectionId: C1, reason: 'discovery_failed' }] });
    expect(listings()).toEqual([]);
  });

  it('keeps what it read, without listing, when a later statement is refused', async () => {
    discovery.worlds.set(C1, { db: { public: many(700) } });
    discovery.searchFaults.set(C1, (statement) => (statement > 0 ? refused() : undefined));

    const page = await list({ q: 't_', page: 11 });

    expect(page.items).toHaveLength(0);
    expect(page.partial).toEqual([{ connectionId: C1, reason: 'permission_denied' }]);
    expect(listings()).toEqual([]);
  });

  it('reads 500 tables first and more for a page further down, without a gap', async () => {
    discovery.worlds.set(C1, { db: { public: many(1_300) } });

    const first = await list({ q: 't_' });
    const far = await list({ q: 't_', page: 24 });

    expect(first).toMatchObject({ total: 1_300, hasMore: true });
    expect(discovery.searches.map((s) => [s.limit, s.after])).toEqual([
      [500, undefined],
      [1000, '500'],
    ]);
    expect(names(far.items)).toEqual(names(many(1_300).slice(1_150, 1_200)));
  });

  it('has no total while the data source gives none and the end was not read', async () => {
    discovery.worlds.set(C1, { db: { public: many(700) } });
    const answer = discovery.searchTables.bind(discovery);
    jest.spyOn(discovery, 'searchTables').mockImplementation(async (id, request) => {
      const { total: _total, ...found } = (await answer(id, request)).data;
      return { data: found };
    });

    const page = await list({ q: 't_' });

    expect(page).toMatchObject({ total: null, totalIsExact: false, totalPages: null, hasMore: true, partial: [] });
  });

  it('says too_many_matches when the data source cut the search, also for a selection', async () => {
    discovery.worlds.set(C1, { db: { public: many(2_500) } });
    discovery.cut.add(C1);

    const page = await list({ q: 't_' });
    const { status, body } = await httpError(service.resolveTables(filter({ database: 'db', q: 't_' }), asAdmin()));

    expect(page.partial).toEqual([{ connectionId: C1, reason: 'too_many_matches' }]);
    expect(page.totalIsExact).toBe(false);
    expect(status).toBe(422);
    expect(body).toMatchObject({ code: 'SELECTION_TOO_LARGE', details: { total: null, max: 2_000 } });
    expect(body.message).toContain('more than 2000 tables');
  });

  it('sorts by rows from one statement, and says so when there are more than it reads', async () => {
    discovery.worlds.set(C1, { db: { public: many(10_001).map((t, i) => ({ ...t, rowCountEstimate: i })) } });

    const page = await list({ q: 't_', sort: 'rows' });

    expect(discovery.searches).toHaveLength(1);
    expect(discovery.searches[0].limit).toBe(10_000);
    expect(page.items[0].name).toBe('t_09999');
    expect(page.partial).toEqual([{ connectionId: C1, reason: 'too_many_matches' }]);
  });

  describe('tables of some names (#1343)', () => {
    const named = (names: string[], connectionIds = [C1, C2]) => service.tablesNamed(connectionIds, names, asAdmin());
    const places = ({ tables }: Awaited<ReturnType<typeof named>>) => tables.map((t) => `${t.connectionName}.${t.schema}.${t.name}`).sort();

    beforeEach(() => {
      discovery.worlds.set(C1, { db: { public: [table('Orders'), table('order_lines'), table('customers')], sales: [table('orders'), table('leads')] } });
      discovery.worlds.set(C2, { db: { public: [table('ORDERS'), table('orders_old')] } });
    });

    it('gives the tables with exactly one of the names, without case, with one search on each connection', async () => {
      const found = await named(['orders', 'LEADS', 'absent']);

      expect(places(found)).toEqual(['Alpha.public.Orders', 'Alpha.sales.leads', 'Alpha.sales.orders', 'Beta.public.ORDERS']);
      expect(found.partial).toEqual([]);
      expect(discovery.searches).toHaveLength(2);
      expect(discovery.searches.map((s) => [s.q, s.names, s.limit])).toEqual([
        [undefined, ['orders', 'LEADS', 'absent'], 10_000],
        [undefined, ['orders', 'LEADS', 'absent'], 10_000],
      ]);
      expect(listings()).toEqual([]);
    });

    it('lists schema by schema when the search is refused; a schema of that name does not take all its tables', async () => {
      discovery.searchFaults.set(C1, () => refused());

      const found = await named(['orders', 'sales'], [C1]);

      expect(places(found)).toEqual(['Alpha.public.Orders', 'Alpha.sales.orders']);
      expect(found.partial).toEqual([]);
      expect(listings()).toContain(`tables ${C1} db sales`);
    });

    it('keeps the tables of the other connection and names the one that was not reached', async () => {
      discovery.searchFaults.set(C1, () => lost());

      const found = await named(['orders']);

      expect(places(found)).toEqual(['Beta.public.ORDERS']);
      expect(found.partial).toEqual([{ connectionId: C1, reason: 'discovery_failed' }]);
    });

    it('says so when the data source cut the search, or has more than one statement gives', async () => {
      discovery.cut.add(C1);
      discovery.worlds.set(C2, { db: Object.fromEntries(Array.from({ length: 10_001 }, (_, i) => [`s${i}`, [table('orders')]])) });

      const found = await named(['orders']);

      expect(found.partial).toEqual([
        { connectionId: C1, reason: 'too_many_matches' },
        { connectionId: C2, reason: 'too_many_matches' },
      ]);
      expect(found.tables).toHaveLength(10_002);
      expect(discovery.searches.filter((s) => (s as { id?: string }).id === C2)).toHaveLength(1);
    });

    it('logs no name', async () => {
      discovery.searchFaults.set(C1, () => refused());
      await named(['zzclientes_secretos']);

      const logged = JSON.stringify([(Logger.prototype.log as jest.Mock).mock.calls, (Logger.prototype.warn as jest.Mock).mock.calls]);
      expect(logged).toContain('Catalog search');
      expect(logged).not.toContain('zzclientes');
    });
  });

  describe('counts of the tree', () => {
    const schemasOf = async () =>
      (await service.tree(C1, { database: 'db', refresh: true }, asAdmin())) as { items: { name: string; tableCount: number | null; reason?: string }[] };

    it('come from one statement', async () => {
      expect((await schemasOf()).items).toEqual([
        { name: 'public', tableCount: 2 },
        { name: 'sales', tableCount: 1 },
      ]);
      expect(discovery.calls.filter((c) => c.startsWith('tables'))).toEqual([]);
    });

    it('are unknown without a running warehouse, and the schemas are still there', async () => {
      discovery.countAnswer = async () => ({ schemas: null, reason: 'no_warehouse' });

      expect((await schemasOf()).items).toEqual([
        { name: 'public', tableCount: null, reason: 'no_warehouse' },
        { name: 'sales', tableCount: null, reason: 'no_warehouse' },
      ]);
      expect(discovery.calls.filter((c) => c.startsWith('tables'))).toEqual([]);
    });

    it('are read schema by schema when the statement is refused', async () => {
      discovery.countAnswer = async () => {
        throw refused();
      };

      expect((await schemasOf()).items).toEqual([
        { name: 'public', tableCount: 2 },
        { name: 'sales', tableCount: 1 },
      ]);
    });

    it('are unknown, without a listing, when the connection is lost', async () => {
      discovery.countAnswer = async () => {
        throw lost();
      };

      expect((await schemasOf()).items.map((s) => s.reason)).toEqual(['discovery_failed', 'discovery_failed']);
      expect(discovery.calls.filter((c) => c.startsWith('tables'))).toEqual([]);
    });

    it('are paged and filtered before they are asked for', async () => {
      const page = await service.tree(C1, { database: 'db', q: 'SAL', page: 1, pageSize: 1, refresh: true }, asAdmin());

      expect(page).toMatchObject({ items: [{ name: 'sales', tableCount: 1 }], total: 1, totalPages: 1 });
    });
  });
});
