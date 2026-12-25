/**
 * #854: the value index stores the dates each time field covers. The field
 * stays skipped for its values, a read that fails is counted and never fails
 * the refresh, and no date reaches a log line or the status.
 */
import { setDatasetQuery, setSourceKey } from '../../semantic-models/sources/dataset-source';
import { ValueIndexReadService } from './value-index-read.service';
import { ValueIndexService } from './value-index.service';

const ONTOLOGY = '11111111-1111-1111-1111-111111111111';
const MIN = '2024-01-07';
const MAX = '2026-05-31 17:45:12-06';
const RANGE = { rangeMin: '2024-01-07', rangeMax: '2026-05-31T23:45:12Z', rangeRefreshedAt: expect.any(Date) };
const NO_RANGE = { rangeMin: null, rangeMax: null, rangeRefreshedAt: null };

const field = (name: string, dataType: string, extra: Record<string, unknown> = {}) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  ai_context: { data_type: dataType },
  ...extra,
});
const time = (name: string, extra: Record<string, unknown> = {}) => field(name, 'date', { dimension: { is_time: true }, ...extra });

const orders = (fields = [field('order_id', 'integer'), field('status', 'varchar'), time('order_date'), time('ship_date')]) => ({
  name: 'orders',
  source: 'shop.public.orders',
  primary_key: ['order_id'],
  fields,
});
const source = (key: string, connectionId: string) => ({ key, connectionId, databaseName: key, connection: { name: key, dbType: 'postgresql' } });

function setup(options: { datasets?: unknown[]; sources?: unknown[]; valueIndex?: Record<string, unknown>; stats?: (column: string) => unknown; openFault?: Error; rows?: unknown[][] } = {}) {
  let valueIndex: Record<string, unknown> = options.valueIndex ?? {};
  const prisma: any = {
    ontology: {
      findUnique: jest.fn().mockResolvedValue({
        id: ONTOLOGY,
        status: 'ready',
        semanticModel: {
          model: { semantic_model: [{ name: 'Shop', datasets: options.datasets ?? [orders()] }] },
          sources: options.sources ?? [source('shop', 'conn-1')],
        },
      }),
    },
    ontologyFieldValue: { deleteMany: jest.fn(), createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    ontologyFieldValueStat: { deleteMany: jest.fn(), upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    ontologyValueRefresh: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn(async (work: any) =>
      typeof work === 'function' ? work({ ...prisma, $queryRaw: jest.fn(async () => [{ status: 'ready' }]) }) : [],
    ),
  };
  const statements: string[] = [];
  const discovery: any = {
    getColumnStats: jest.fn(async (_c: string, _d: string, _s: string, _t: string, column: string) => ({
      data: options.stats?.(column) ?? { distinctCount: 3, min: MIN, max: MAX },
    })),
    getDistinctColumnValues: jest.fn().mockResolvedValue(['open', 'shipped']),
    probeConnection: jest.fn(async (id: string) => ({ available: id !== 'conn-down' })),
    openReadOnlySession: jest.fn(async () => {
      if (options.openFault) throw options.openFault;
      return {
        readOnlySession: true,
        query: async (sql: string) => {
          statements.push(sql);
          return { columns: ['min', 'max'], rows: options.rows ?? [[MIN, MAX]], rowCount: 1, truncated: false };
        },
        close: jest.fn(async () => undefined),
      };
    }),
  };
  const settings = { getSettings: jest.fn(async () => ({ dataAgent: { valueIndex } })) };
  const service = new ValueIndexService(prisma, discovery, settings as any);
  const logged: string[] = [];
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn((service as any).logger, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
  const stat = (dataset: string, name: string) =>
    prisma.ontologyFieldValueStat.upsert.mock.calls
      .map((c: any[]) => c[0])
      .find((a: any) => a.create.datasetName === dataset && a.create.fieldName === name);
  return { service, prisma, discovery, statements, logged, stat, reader: new ValueIndexReadService(prisma, service), setValueIndex: (v: Record<string, unknown>) => (valueIndex = v) };
}

describe('date ranges of time fields (#854)', () => {
  describe('build', () => {
    it('stores the range of a time field, which stays skipped for its values', async () => {
      const t = setup();
      const result = await t.service.build(ONTOLOGY);

      expect(result).toEqual({ fieldsIndexed: 1, fieldsSkipped: 3, valuesStored: 2, rangesRead: 2, rangesFailed: 0 });
      expect(t.discovery.getColumnStats.mock.calls.map((c: any[]) => c[4])).toEqual(['status', 'order_date', 'ship_date']);
      expect(t.stat('orders', 'order_date').create).toMatchObject({ indexed: false, reasonSkipped: 'time', distinctCount: null, ...RANGE });
      expect(t.stat('orders', 'status').create).toMatchObject({ indexed: true, ...NO_RANGE });
      // Its values are never read
      expect(t.discovery.getDistinctColumnValues.mock.calls.map((c: any[]) => c[4])).toEqual(['status']);
    });

    it('a read that fails is counted, clears an earlier range and does not fail the refresh', async () => {
      const t = setup({
        stats: (column) => {
          if (column === 'order_date') throw new Error(`permission denied near ${MIN}`);
          return undefined;
        },
      });
      const result = await t.service.build(ONTOLOGY);

      expect(result).toMatchObject({ fieldsIndexed: 1, rangesRead: 1, rangesFailed: 1 });
      expect(t.stat('orders', 'order_date').update).toMatchObject({ reasonSkipped: 'time', ...NO_RANGE });
      expect(t.stat('orders', 'ship_date').create).toMatchObject(RANGE);
      expect(t.logged.join('\n')).toMatch(/could not read the date range of orders\.order_date/);
    });

    it('a value that is no date stores nothing and is counted; a column without a value is not a failure', async () => {
      const t = setup({
        stats: (column) => (column === 'order_date' ? { distinctCount: 3, min: '01/02/2024', max: '31/12/2025' } : { distinctCount: 0, min: null, max: null }),
      });
      expect(await t.service.build(ONTOLOGY)).toMatchObject({ rangesRead: 1, rangesFailed: 1 });
      expect(t.stat('orders', 'order_date').create).toMatchObject(NO_RANGE);
      expect(t.stat('orders', 'ship_date').create).toMatchObject({ rangeMin: null, rangeMax: null, rangeRefreshedAt: expect.any(Date) });
    });

    it('reads a time field that is a key, never a denied, sensitive or calculated one', async () => {
      const t = setup({
        datasets: [
          {
            ...orders([
              time('calendar_day'),
              time('birth_date'),
              time('visit_date', { ai_context: { data_type: 'date', sensitive: true } }),
              time('month', { expression: { dialects: [{ dialect: 'ANSI_SQL', expression: "DATE_TRUNC('month', d)" }] } }),
              field('created_on', 'timestamp'),
            ]),
            primary_key: ['calendar_day'],
          },
        ],
        valueIndex: { denyPatterns: ['birth'] },
      });
      await t.service.build(ONTOLOGY);
      expect(t.discovery.getColumnStats.mock.calls.map((c: any[]) => c[4])).toEqual(['calendar_day']);
      expect(t.stat('orders', 'calendar_day').create).toMatchObject({ reasonSkipped: 'key', ...RANGE });
      expect(t.stat('orders', 'birth_date').create).toMatchObject({ reasonSkipped: 'deny_pattern', ...NO_RANGE });
    });

    it('reads at most maxFieldsPerOntology time fields, on top of the text fields', async () => {
      const t = setup({ valueIndex: { maxFieldsPerOntology: 1 } });
      expect(await t.service.build(ONTOLOGY)).toMatchObject({ fieldsIndexed: 1, rangesRead: 1, rangesFailed: 0 });
      expect(t.stat('orders', 'ship_date').create).toMatchObject({ reasonSkipped: 'time', ...NO_RANGE });
      expect(t.logged.join('\n')).toContain('1 over the field cap');
    });

    it('reads each field on the connection of its dataset; one that does not open is a failure', async () => {
      const dataset = (name: string, key: string) => {
        const d = { ...orders([time('order_date')]), name, source: `${key}.public.${name}` };
        setSourceKey(d, key);
        return d;
      };
      const t = setup({ datasets: [dataset('orders', 'shop'), dataset('visits', 'web')], sources: [source('shop', 'conn-1'), source('web', 'conn-down')] });
      expect(await t.service.build(ONTOLOGY)).toMatchObject({ rangesRead: 1, rangesFailed: 1 });
      expect(t.discovery.getColumnStats.mock.calls.map((c: any[]) => c.slice(0, 2))).toEqual([['conn-1', 'shop']]);
      expect(t.stat('visits', 'order_date').create).toMatchObject({ reasonSkipped: 'time', ...NO_RANGE });
    });

    describe('of a query dataset', () => {
      const SQL = 'SELECT o.order_id, o.order_date FROM public.orders o';
      const view = (sql = SQL) => {
        const d: any = { name: 'order_view', source: 'placeholder', primary_key: ['order_id'], fields: [field('order_id', 'integer'), time('order_date')] };
        setDatasetQuery(d, sql, ['shop']);
        return [orders([field('order_id', 'integer')]), d];
      };

      it('is read through the query, in one read-only session', async () => {
        const t = setup({ datasets: view() });
        expect(await t.service.build(ONTOLOGY)).toMatchObject({ rangesRead: 1, rangesFailed: 0 });
        expect(t.discovery.getColumnStats).not.toHaveBeenCalled();
        expect(t.discovery.openReadOnlySession).toHaveBeenCalledTimes(1);
        expect(t.statements).toEqual([expect.stringContaining(SQL)]);
        expect(t.statements[0]).toMatch(/^SELECT CAST\(MIN\("order_date"\) AS VARCHAR\) AS "min", CAST\(MAX\("order_date"\) AS VARCHAR\) AS "max" FROM /);
        expect(t.stat('order_view', 'order_date').create).toMatchObject({ reasonSkipped: 'time', ...RANGE });
      });

      it('a refused query reaches no warehouse, and a session that does not open is counted', async () => {
        const refused = setup({ datasets: view('DELETE FROM public.orders') });
        expect(await refused.service.build(ONTOLOGY)).toMatchObject({ rangesRead: 0, rangesFailed: 1 });
        expect(refused.discovery.openReadOnlySession).not.toHaveBeenCalled();
        expect(refused.stat('order_view', 'order_date').create).toMatchObject({ reasonSkipped: 'time', ...NO_RANGE });

        const down = setup({ datasets: view(), openFault: new Error('connect ECONNREFUSED') });
        expect(await down.service.build(ONTOLOGY)).toMatchObject({ rangesRead: 0, rangesFailed: 1 });
      });
    });

    it('stores no range once the index is switched off during the build', async () => {
      const t = setup({ datasets: [orders([time('order_date')])] });
      t.discovery.getColumnStats.mockImplementation(async () => {
        t.setValueIndex({ enabled: false });
        return { data: { distinctCount: 3, min: MIN, max: MAX } };
      });
      await t.service.build(ONTOLOGY);
      expect(t.prisma.ontologyFieldValueStat.upsert).not.toHaveBeenCalled();
    });

    it('never logs a date of a range', async () => {
      const faults: Array<Parameters<typeof setup>[0]> = [
        {},
        { stats: () => ({ distinctCount: 3, min: MIN, max: 'infinity' }) },
        {
          stats: () => {
            throw new Error(`invalid value ${MIN} ${MAX}`);
          },
        },
      ];
      for (const options of faults) {
        const t = setup(options);
        await t.service.build(ONTOLOGY);
        expect(t.logged.length).toBeGreaterThan(0);
        expect(t.logged.join('\n')).not.toMatch(/2024-01-07|2026-05-31/);
      }
    });
  });

  it('the status says whether a range is stored and when, never the dates', async () => {
    const t = setup();
    const at = new Date('2026-12-01T10:00:00Z');
    const row = { datasetName: 'orders', indexed: false, distinctCount: null, reasonSkipped: 'time', refreshedAt: at };
    t.prisma.ontologyFieldValueStat.findMany.mockResolvedValue([
      { ...row, fieldName: 'order_date', rangeMin: '2024-01-07', rangeMax: '2026-05-31', rangeRefreshedAt: at },
      { ...row, fieldName: 'ship_date', rangeMin: null, rangeMax: null, rangeRefreshedAt: null },
    ]);
    const status = await t.service.getStatus(ONTOLOGY);
    expect(status.fields.map((f) => [f.field, f.hasRange, f.rangeRefreshedAt])).toEqual([
      ['order_date', true, at.toISOString()],
      ['ship_date', false, null],
    ]);
    expect(JSON.stringify(status)).not.toMatch(/2024-01-07|2026-05-31/);
  });

  describe('ValueIndexReadService.timeRanges', () => {
    const at = new Date('2026-12-01T10:00:00Z');
    const rows = [
      { datasetName: 'visits', fieldName: 'day', rangeMin: '2025-01-01', rangeMax: '2025-02-01', rangeRefreshedAt: at },
      { datasetName: 'orders', fieldName: 'order_date', rangeMin: '2024-01-07', rangeMax: '2026-05-31', rangeRefreshedAt: at },
      { datasetName: 'orders', fieldName: 'other', rangeMin: '2024-01-07', rangeMax: '2026-05-31', rangeRefreshedAt: at },
    ];

    it('returns the ranges of the given fields in their order; a field without one is left out', async () => {
      const t = setup();
      t.prisma.ontologyFieldValueStat.findMany.mockResolvedValue(rows);
      const fields = [
        { dataset: 'orders', field: 'order_date' },
        { dataset: 'orders', field: 'ship_date' },
        { dataset: 'visits', field: 'day' },
      ];
      expect(await t.reader.timeRanges(ONTOLOGY, fields)).toEqual([
        { dataset: 'orders', field: 'order_date', min: '2024-01-07', max: '2026-05-31', refreshedAt: at.toISOString() },
        { dataset: 'visits', field: 'day', min: '2025-01-01', max: '2025-02-01', refreshedAt: at.toISOString() },
      ]);
      expect(t.prisma.ontologyFieldValueStat.findMany.mock.calls[0][0].where).toEqual({
        ontologyId: ONTOLOGY, datasetName: { in: ['orders', 'visits'] }, rangeMin: { not: null },
      });
    });

    it('returns nothing when the index is off, or for no field, and reads nothing', async () => {
      const t = setup({ valueIndex: { enabled: false } });
      expect(await t.reader.timeRanges(ONTOLOGY, [{ dataset: 'orders', field: 'order_date' }])).toEqual([]);
      expect(await t.reader.timeRanges(ONTOLOGY, [], true)).toEqual([]);
      expect(t.prisma.ontologyFieldValueStat.findMany).not.toHaveBeenCalled();
    });
  });
});
