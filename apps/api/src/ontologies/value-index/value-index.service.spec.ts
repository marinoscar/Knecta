import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { setSourceKey } from '../../semantic-models/sources/dataset-source';
import { rankMatches, ValueIndexService } from './value-index.service';
import type { ValueMatch } from './value-index.types';
import { cancelValueRefreshes, REFRESH_STEPS } from './value-refresh';

const ONTOLOGY = '11111111-1111-1111-1111-111111111111';

const text = (name: string) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  ai_context: { data_type: 'varchar' },
});

const MODEL = {
  semantic_model: [
    {
      name: 'Shop',
      datasets: [
        {
          name: 'customers',
          source: 'shop.public.customers',
          primary_key: ['customer_id'],
          fields: [text('customer_id'), text('state'), text('segment'), text('city'), text('email')],
        },
      ],
    },
  ],
};

function settingsWith(valueIndex: Record<string, unknown> = {}) {
  return { getSettings: jest.fn().mockResolvedValue({ dataAgent: { valueIndex } }) };
}

/** The one row of `ontology_value_refreshes`, kept in memory. */
function valueRefreshRow() {
  let row: any = null;
  return {
    findMany: jest.fn(async () => (row?.status === 'running' ? [row] : [])),
    findUnique: jest.fn(async () => row),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const held = row && (where.claimToken ? where.claimToken === row.claimToken : row.status !== 'running');
      if (held) row = { ...row, ...data, updatedAt: new Date() };
      return { count: held ? 1 : 0 };
    }),
    createMany: jest.fn(async ({ data }: any) => {
      if (row) return { count: 0 };
      row = { ...data, updatedAt: new Date() };
      return { count: 1 };
    }),
  };
}

function makePrisma() {
  const prisma: any = {
    ontology: { findUnique: jest.fn() },
    ontologyFieldValue: {
      deleteMany: jest.fn().mockReturnValue('values.deleteMany'),
      createMany: jest.fn().mockReturnValue('values.createMany'),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    ontologyFieldValueStat: {
      deleteMany: jest.fn().mockReturnValue('stats.deleteMany'),
      upsert: jest.fn().mockReturnValue('stats.upsert'),
      findMany: jest.fn().mockResolvedValue([]),
    },
    ontologyValueRefresh: valueRefreshRow(),
    $transaction: jest.fn(async (work: any) =>
      // The row lock of a write reads the status of the ontology
      typeof work === 'function' ? work({ ...prisma, $queryRaw: jest.fn(async () => [{ status: 'ready' }]) }) : [],
    ),
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  return prisma;
}

describe('ValueIndexService', () => {
  let prisma: any;
  let discovery: any;
  let settings: any;
  let service: ValueIndexService;
  let logged: string[];

  beforeEach(() => {
    prisma = makePrisma();
    prisma.ontology.findUnique.mockResolvedValue({
      id: ONTOLOGY,
      status: 'ready',
      semanticModel: {
        model: MODEL,
        sources: [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } }],
      },
    });
    discovery = {
      getColumnStats: jest.fn().mockImplementation(async (_c: string, _d: string, _s: string, _t: string, column: string) => {
        if (column === 'city') throw new Error('permission denied');
        return { data: { distinctCount: column === 'state' ? 3 : 2000 } };
      }),
      getDistinctColumnValues: jest.fn().mockResolvedValue(['CA', 'NY', 'TX']),
    };
    settings = settingsWith();
    service = new ValueIndexService(prisma, discovery, settings);
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn((service as any).logger, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
  });

  describe('build', () => {
    it('counts candidates, indexes eligible fields, records skipped ones and never fails on a field error', async () => {
      const result = await service.build(ONTOLOGY);

      expect(result).toEqual({ fieldsIndexed: 1, fieldsSkipped: 4, valuesStored: 3, rangesRead: 0, rangesFailed: 0 });
      // Only plain, non-key, non-denied text fields are counted, read-only through discovery
      expect(discovery.getColumnStats.mock.calls.map((c: any[]) => c[4])).toEqual(['state', 'segment', 'city']);
      expect(discovery.getColumnStats).toHaveBeenCalledWith('conn-1', 'shop', 'public', 'customers', 'state');
      // The whole column is read (no sampling), one value more than the cap to detect overflow
      expect(discovery.getDistinctColumnValues).toHaveBeenCalledTimes(1);
      expect(discovery.getDistinctColumnValues).toHaveBeenCalledWith('conn-1', 'shop', 'public', 'customers', 'state', undefined, 1001, null);

      expect(prisma.ontologyFieldValue.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ ontologyId: ONTOLOGY, datasetName: 'customers', fieldName: 'state', value: 'CA', valueNormalized: 'ca' }),
          expect.objectContaining({ value: 'NY', valueNormalized: 'ny' }),
          expect.objectContaining({ value: 'TX', valueNormalized: 'tx' }),
        ],
        skipDuplicates: true,
      });
      const statFor = (field: string) =>
        prisma.ontologyFieldValueStat.upsert.mock.calls.find((c: any[]) => c[0].where.ontologyId_datasetName_fieldName.fieldName === field)?.[0];
      expect(statFor('state').create).toMatchObject({ indexed: true, distinctCount: 3, reasonSkipped: null });
      expect(statFor('segment').create).toMatchObject({ indexed: false, distinctCount: 2000, reasonSkipped: 'too_many_values' });
      expect(statFor('city').create).toMatchObject({ indexed: false, distinctCount: null, reasonSkipped: 'stats_failed' });
      expect(statFor('customer_id').create).toMatchObject({ reasonSkipped: 'key' });
      expect(statFor('email').create).toMatchObject({ reasonSkipped: 'deny_pattern' });

      // Rows from earlier builds are removed at the end
      expect(prisma.ontologyFieldValue.deleteMany).toHaveBeenCalledWith({
        where: { ontologyId: ONTOLOGY, createdAt: { lt: expect.any(Date) } },
      });
    });

    it('records a field whose value read fails and goes on', async () => {
      discovery.getColumnStats.mockResolvedValue({ data: { distinctCount: 5 } });
      discovery.getDistinctColumnValues.mockImplementation(async (_c: string, _d: string, _s: string, _t: string, column: string) => {
        if (column === 'segment') throw new Error('timeout');
        return ['a', 'b'];
      });
      const result = await service.build(ONTOLOGY);
      expect(result.fieldsIndexed).toBe(2);
      const failed = prisma.ontologyFieldValueStat.upsert.mock.calls.find(
        (c: any[]) => c[0].where.ontologyId_datasetName_fieldName.fieldName === 'segment',
      )[0];
      expect(failed.create).toMatchObject({ indexed: false, reasonSkipped: 'values_failed' });
    });

    it('drops values longer than 200 characters and skips a field that returns more than the cap', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { maxValuesPerField: 2 } } });
      discovery.getColumnStats.mockResolvedValue({ data: { distinctCount: 2 } });
      discovery.getDistinctColumnValues.mockImplementation(async (_c: string, _d: string, _s: string, _t: string, column: string) =>
        column === 'state' ? ['ok', 'x'.repeat(201)] : ['a', 'b', 'c'],
      );
      await service.build(ONTOLOGY);
      const created = prisma.ontologyFieldValue.createMany.mock.calls.flatMap((c: any[]) => c[0].data.map((r: any) => r.value));
      expect(created).toEqual(['ok']);
      const overflow = prisma.ontologyFieldValueStat.upsert.mock.calls.find(
        (c: any[]) => c[0].where.ontologyId_datasetName_fieldName.fieldName === 'segment',
      )[0];
      expect(overflow.create.reasonSkipped).toBe('too_many_values');
    });

    it('skips a field without a recorded type whose values are all numbers or dates', async () => {
      prisma.ontology.findUnique.mockResolvedValue({
        id: ONTOLOGY,
        status: 'ready',
        semanticModel: {
          model: { semantic_model: [{ datasets: [{ name: 'd', source: 's.t', fields: [{ name: 'code', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'code' }] } }, { name: 'tier', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'tier' }] } }] }] }] },
          sources: [{ key: 'db', connectionId: 'conn-1', databaseName: 'db', connection: { name: 'Db', dbType: 'postgresql' } }],
        },
      });
      discovery.getColumnStats.mockResolvedValue({ data: { distinctCount: 2 } });
      discovery.getDistinctColumnValues.mockImplementation(async (_c: string, _d: string, _s: string, _t: string, column: string) =>
        column === 'code' ? ['10', '20'] : ['gold', 'silver'],
      );
      const result = await service.build(ONTOLOGY);
      expect(result.fieldsIndexed).toBe(1);
      const code = prisma.ontologyFieldValueStat.upsert.mock.calls.find(
        (c: any[]) => c[0].where.ontologyId_datasetName_fieldName.fieldName === 'code',
      )[0];
      expect(code.create.reasonSkipped).toBe('not_text');
    });

    it('does nothing when the value index is switched off', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } });
      expect(await service.build(ONTOLOGY)).toEqual({ fieldsIndexed: 0, fieldsSkipped: 0, valuesStored: 0, rangesRead: 0, rangesFailed: 0 });
      expect(discovery.getColumnStats).not.toHaveBeenCalled();
    });

    it('never logs a stored value', async () => {
      discovery.getColumnStats.mockResolvedValue({ data: { distinctCount: 3 } });
      discovery.getDistinctColumnValues.mockResolvedValue(['SecretValueA', 'SecretValueB']);
      await service.build(ONTOLOGY);
      expect(logged.length).toBeGreaterThan(0);
      expect(logged.join('\n')).not.toMatch(/SecretValue/);
    });
  });

  describe('a model with several sources (#648)', () => {
    const dataset = (name: string, address: string, key: string | null) => {
      const d = { name, source: address, primary_key: ['id'], fields: [text('state'), text('segment')] };
      if (key) setSourceKey(d, key);
      return d;
    };
    const source = (key: string, n: number, databaseName: string) => ({ key, connectionId: `conn-${n}`, databaseName, connection: { name: key, dbType: 'postgresql' } });
    const DATASETS = [
      dataset('customers', 'shop.public.customers', 'shop'),
      dataset('accounts', 'ops.public.accounts', 'ops'),
      dataset('contacts', 'ops.public.contacts', 'ops'),
      dataset('loose', 'elsewhere.public.loose', null),
    ];

    function withSources(sources: ReturnType<typeof source>[], datasets = DATASETS) {
      prisma.ontology.findUnique.mockResolvedValue({
        id: ONTOLOGY,
        status: 'ready',
        semanticModel: { model: { semantic_model: [{ name: 'm', datasets }] }, sources },
      });
    }
    const outcomes = () =>
      Object.fromEntries(
        prisma.ontologyFieldValueStat.upsert.mock.calls.map((c: any[]) => [
          `${c[0].create.datasetName}.${c[0].create.fieldName}`,
          c[0].create.indexed ? 'indexed' : c[0].create.reasonSkipped,
        ]),
      );
    const TWO = [source('shop', 1, 'shop'), source('ops', 2, 'ops')];
    let probe: jest.Mock;

    beforeEach(() => {
      probe = jest.fn(async (): Promise<{ available: boolean; reasonCode?: string }> => ({ available: true }));
      discovery.probeConnection = probe;
      discovery.getColumnStats.mockResolvedValue({ data: { distinctCount: 3 } });
    });

    it('reads each field on the connection and database of its dataset, and opens each source once', async () => {
      withSources(TWO);
      await service.build(ONTOLOGY);

      expect(probe.mock.calls).toEqual([
        ['conn-1', 'shop'],
        ['conn-2', 'ops'],
      ]);
      const reads = discovery.getDistinctColumnValues.mock.calls.map((c: any[]) => `${c[0]} ${c[1]}.${c[3]}.${c[4]}`);
      expect(reads.sort()).toEqual(
        [
          'conn-1 shop.customers.segment',
          'conn-1 shop.customers.state',
          'conn-2 ops.accounts.segment',
          'conn-2 ops.accounts.state',
          'conn-2 ops.contacts.segment',
          'conn-2 ops.contacts.state',
        ].sort(),
      );
      expect(outcomes()).toMatchObject({ 'customers.state': 'indexed', 'accounts.state': 'indexed', 'loose.state': 'source_unresolved', 'loose.segment': 'source_unresolved' });
    });

    it.each([
      ['answers that it is not available', async () => ({ available: false, reasonCode: 'unreachable' })],
      [
        'throws',
        async () => {
          throw new Error('connect ECONNREFUSED db-host.internal:5432');
        },
      ],
    ])('a source that %s marks its fields and the other one is indexed', async (_name, down) => {
      withSources(TWO);
      probe.mockImplementation(async (connectionId: string) => (connectionId === 'conn-2' ? down() : { available: true }));

      const result = await service.build(ONTOLOGY);

      expect(result).toMatchObject({ fieldsIndexed: 2 });
      expect(outcomes()).toMatchObject({
        'customers.state': 'indexed',
        'customers.segment': 'indexed',
        'accounts.state': 'source_unavailable',
        'accounts.segment': 'source_unavailable',
        'contacts.state': 'source_unavailable',
        'loose.state': 'source_unresolved',
      });
      // Nothing is tried on the source that does not answer
      expect(probe).toHaveBeenCalledTimes(2);
      for (const call of [...discovery.getColumnStats.mock.calls, ...discovery.getDistinctColumnValues.mock.calls]) {
        expect(call[0]).toBe('conn-1');
      }
      // Its values of an earlier build are removed with it
      expect(prisma.ontologyFieldValue.deleteMany).toHaveBeenCalledWith({
        where: { ontologyId: ONTOLOGY, datasetName: 'accounts', fieldName: 'state' },
      });
      expect(logged.join('\n')).not.toMatch(/db-host|ECONNREFUSED|CA|NY/);
    });

    it('with one source opens nothing first and reads every field on its connection', async () => {
      withSources([source('shop', 1, 'shop')], [DATASETS[0]]);
      await service.build(ONTOLOGY);

      expect(probe).not.toHaveBeenCalled();
      expect(discovery.getDistinctColumnValues.mock.calls.map((c: any[]) => c.slice(0, 2))).toEqual([
        ['conn-1', 'shop'],
        ['conn-1', 'shop'],
      ]);
    });
  });

  describe('refresh', () => {
    it('starts a background build and reports it as running', async () => {
      let release!: () => void;
      jest.spyOn(service, 'build').mockImplementation(() => new Promise((r) => (release = () => r({} as any))));
      const status = await service.refresh(ONTOLOGY);
      expect(status).toMatchObject({ ontologyId: ONTOLOGY, enabled: true, state: 'running' });
      await expect(service.refresh(ONTOLOGY)).rejects.toBeInstanceOf(ConflictException);
      release();
      await new Promise((r) => setImmediate(r));
      expect(service.isRunning(ONTOLOGY)).toBe(false);
    });

    it('refuses when switched off, when the ontology is not ready or does not exist', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } });
      await expect(service.refresh(ONTOLOGY)).rejects.toBeInstanceOf(BadRequestException);

      settings.getSettings.mockResolvedValue({ dataAgent: {} });
      prisma.ontology.findUnique.mockResolvedValue({ id: ONTOLOGY, status: 'creating' });
      await expect(service.refresh(ONTOLOGY)).rejects.toBeInstanceOf(BadRequestException);

      prisma.ontology.findUnique.mockResolvedValue(null);
      await expect(service.refresh(ONTOLOGY)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('scheduleRefresh is a no-op when switched off and never throws', async () => {
      const build = jest.spyOn(service, 'build').mockResolvedValue({} as any);
      settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } });
      await service.scheduleRefresh(ONTOLOGY);
      expect(build).not.toHaveBeenCalled();

      settings.getSettings.mockRejectedValue(new Error('db down'));
      await expect(service.scheduleRefresh(ONTOLOGY)).resolves.toBeUndefined();
    });
  });

  describe('the stored refresh (#825)', () => {
    const soon = () => new Promise<void>((resolve) => setImmediate(resolve));
    const row = () => prisma.ontologyValueRefresh.findUnique();
    const ended = async () => {
      while (service.isRunning(ONTOLOGY)) await soon();
    };

    /** Holds the worker while it reads the values of the one selected field. */
    function holdValueRead() {
      let reached!: () => void;
      let open!: () => void;
      const atRead = new Promise<void>((resolve) => (reached = resolve));
      const released = new Promise<void>((resolve) => (open = resolve));
      discovery.getDistinctColumnValues.mockImplementation(async () => {
        reached();
        await released;
        return ['CA', 'NY'];
      });
      return { atRead, open };
    }

    it('never lowers the percentage: the total is counted once', async () => {
      discovery.getColumnStats.mockImplementation(async (...args: string[]) => {
        await soon();
        if (args[4] === 'city') throw new Error('permission denied');
        return { data: { distinctCount: 3 } };
      });
      discovery.getDistinctColumnValues.mockImplementation(async (...args: string[]) => {
        await soon();
        if (args[4] === 'segment') throw new Error('timeout');
        return ['CA'];
      });
      // Every progress write is due at once
      let now = Date.now();
      jest.spyOn(Date, 'now').mockImplementation(() => (now += 2000));

      // As each write was sent: the recorder goes on changing the objects it passed
      const written: any[] = [];
      for (const write of [prisma.ontologyValueRefresh.updateMany, prisma.ontologyValueRefresh.createMany]) {
        const real = write.getMockImplementation();
        write.mockImplementation(async (args: any) => {
          written.push(JSON.parse(JSON.stringify(args.data)));
          return real(args);
        });
      }

      await service.refresh(ONTOLOGY);
      await ended();

      written.splice(0, written.length, ...written.filter((data) => data.steps)); // not the bare signs of life
      const steps = written.map((data) => REFRESH_STEPS.parse(data.steps));
      const percents = written.map((data, i) => REFRESH_STEPS.percent(data.status, steps[i]));
      expect(percents).toEqual([...percents].sort((a, b) => a - b));
      expect(new Set(percents).size).toBeGreaterThan(2);
      expect(percents.at(-1)).toBe(100);
      expect(new Set(steps.map((s) => s[0].total).filter((t) => t !== null))).toEqual(new Set([3]));
    });

    it('answers 409 VALUE_INDEX_REFRESHING to a second start, also from another instance', async () => {
      const held = holdValueRead();
      await service.refresh(ONTOLOGY, 'user-1');
      await held.atRead;
      const other = new ValueIndexService(prisma, discovery, settings as any);
      for (const s of [service, other]) {
        await expect(s.refresh(ONTOLOGY)).rejects.toMatchObject({ status: 409, response: { code: 'VALUE_INDEX_REFRESHING' } });
      }
      // The starter of the running one stays
      expect(await row()).toMatchObject({ status: 'running', startedByUserId: 'user-1' });
      held.open();
      await ended();
    });

    it('writes the refresh after a build with no starter', async () => {
      await service.scheduleRefresh(ONTOLOGY);
      await ended();
      expect(await row()).toMatchObject({ status: 'completed', startedByUserId: null, fieldsIndexed: 1 });
    });

    it.each([
      ['the value index is switched off in another process', () => cancelValueRefreshes(prisma)],
      ['the ontology is deleted', () => service.stop(ONTOLOGY)],
    ])('ends as cancelled, and stores no value afterwards, when %s', async (_name, end) => {
      const held = holdValueRead();
      await service.refresh(ONTOLOGY);
      await held.atRead;

      await end();
      expect(await row()).toMatchObject({ status: 'cancelled', claimToken: null });
      held.open();
      await ended();

      expect(await row()).toMatchObject({ status: 'cancelled' });
      expect(prisma.ontologyFieldValue.createMany).not.toHaveBeenCalled();
      expect(prisma.ontologyFieldValueStat.upsert).not.toHaveBeenCalled();
    });

    it('ends as cancelled when the switch is off before the values are read', async () => {
      discovery.getColumnStats.mockImplementation(async () => {
        settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } });
        return { data: { distinctCount: 3 } };
      });
      await service.refresh(ONTOLOGY);
      await ended();
      expect(await row()).toMatchObject({ status: 'cancelled' });
      expect(discovery.getDistinctColumnValues).not.toHaveBeenCalled();
      expect(prisma.ontologyFieldValue.createMany).not.toHaveBeenCalled();
    });
  });

  describe('the stored refresh of a model with a time field (#825, #854)', () => {
    const MIN = '2024-01-07';
    const soon = () => new Promise<void>((resolve) => setImmediate(resolve));
    const row = () => prisma.ontologyValueRefresh.findUnique();
    const ended = async () => {
      while (service.isRunning(ONTOLOGY)) await soon();
    };
    let rangeRead: () => Promise<void>;

    beforeEach(() => {
      const [model] = MODEL.semantic_model;
      const orderDate = { ...text('order_date'), ai_context: { data_type: 'date' }, dimension: { is_time: true } };
      prisma.ontology.findUnique.mockResolvedValue({
        id: ONTOLOGY,
        status: 'ready',
        semanticModel: {
          model: { semantic_model: [{ ...model, datasets: [{ ...model.datasets[0], fields: [text('state'), orderDate] }] }] },
          sources: [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } }],
        },
      });
      rangeRead = async () => undefined;
      discovery.getColumnStats.mockImplementation(async (...args: string[]) => {
        if (args[4] === 'order_date') await rangeRead();
        return { data: { distinctCount: 3, min: MIN, max: '2026-05-31' } };
      });
    });

    const storedRanges = () => prisma.ontologyFieldValueStat.upsert.mock.calls.filter(([args]: any[]) => args.create.rangeMin !== null);

    it('counts the time field as one field, and the row holds the three counts and no date', async () => {
      await service.refresh(ONTOLOGY);
      await ended();
      const stored = await row();
      expect(stored).toMatchObject({ status: 'completed', fieldsIndexed: 1, fieldsSkipped: 1, valuesStored: 3 });
      expect(REFRESH_STEPS.parse(stored.steps)[0]).toMatchObject({ done: 2, total: 2 });
      // Columns of the table only: Prisma refuses any other
      expect(Object.keys(stored).filter((key) => /range/i.test(key))).toEqual([]);
      expect(JSON.stringify(prisma.ontologyValueRefresh.updateMany.mock.calls)).not.toContain(MIN);
      expect(storedRanges()).toHaveLength(1);
    });

    it('stores no range once the refresh was cancelled while it was read', async () => {
      rangeRead = () => cancelValueRefreshes(prisma);
      await service.refresh(ONTOLOGY);
      await ended();
      expect(await row()).toMatchObject({ status: 'cancelled', claimToken: null });
      expect(prisma.ontologyFieldValueStat.upsert).not.toHaveBeenCalled();
    });

    it('stores no range once the index is off, and ends as cancelled', async () => {
      // Off after the values of the text field are stored
      prisma.ontologyFieldValue.createMany.mockImplementation(() => {
        settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } });
      });
      await service.refresh(ONTOLOGY);
      await ended();
      expect(await row()).toMatchObject({ status: 'cancelled' });
      expect(storedRanges()).toEqual([]);
    });
  });

  describe('getStatus', () => {
    it('summarises the last build without values', async () => {
      const t1 = new Date('2026-12-01T10:00:00Z');
      const t2 = new Date('2026-12-01T10:05:00Z');
      prisma.ontologyFieldValueStat.findMany.mockResolvedValue([
        { datasetName: 'customers', fieldName: 'state', indexed: true, distinctCount: 3, reasonSkipped: null, refreshedAt: t2 },
        { datasetName: 'customers', fieldName: 'email', indexed: false, distinctCount: null, reasonSkipped: 'deny_pattern', refreshedAt: t1 },
      ]);
      prisma.ontologyFieldValue.count.mockResolvedValue(3);
      const status = await service.getStatus(ONTOLOGY);
      expect(status).toMatchObject({
        state: 'idle',
        progress: null,
        lastRefreshedAt: t2.toISOString(),
        fieldsIndexed: 1,
        fieldsSkipped: 1,
        valuesStored: 3,
      });
      expect(JSON.stringify(status)).not.toContain('"values"');
    });
  });

  describe('matchQuestion', () => {
    it('returns exact matches first and tries prefix and trigram only for unmatched phrases', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ phrase: 'new york', dataset_name: 'customers', field_name: 'city', value: 'New York' }])
        .mockResolvedValueOnce([{ phrase: 'electronic', dataset_name: 'products', field_name: 'category', value: 'Electronics' }])
        .mockResolvedValueOnce([{ ok: true }])
        .mockResolvedValueOnce([{ phrase: 'gadgetz', dataset_name: 'products', field_name: 'category', value: 'Gadgets', similarity: 0.61234 }]);

      const matches = await service.matchQuestion(ONTOLOGY, 'electronic and gadgetz sales in New York', true);

      expect(matches).toEqual([
        { phrase: 'new york', dataset: 'customers', field: 'city', value: 'New York', matchType: 'exact' },
        { phrase: 'electronic', dataset: 'products', field: 'category', value: 'Electronics', matchType: 'prefix' },
        { phrase: 'gadgetz', dataset: 'products', field: 'category', value: 'Gadgets', matchType: 'trigram', similarity: 0.612 },
      ]);
      // exact query gets every phrase; the fuzzy queries skip the exactly matched one
      const exactPhrases = prisma.$queryRaw.mock.calls[0][0].values.find((v: unknown) => Array.isArray(v));
      expect(exactPhrases).toEqual(expect.arrayContaining(['new york', 'electronic', 'gadgetz', 'sales']));
      const prefixPhrases = prisma.$queryRaw.mock.calls[1][0].values.find((v: unknown) => Array.isArray(v));
      expect(prefixPhrases).not.toContain('new york');
      const trigramPhrases = prisma.$queryRaw.mock.calls[3][0].values.find((v: unknown) => Array.isArray(v));
      expect(trigramPhrases).not.toContain('electronic');
    });

    it('matches regardless of case and accents: phrases are normalised like stored values', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([{ phrase: 'sao paulo', dataset_name: 'customers', field_name: 'city', value: 'São Paulo' }]);
      prisma.$queryRaw.mockResolvedValue([]);
      const matches = await service.matchQuestion(ONTOLOGY, 'Revenue in SAO PAULO and Zürich', true);
      const exactPhrases = prisma.$queryRaw.mock.calls[0][0].values.find((v: unknown) => Array.isArray(v));
      expect(exactPhrases).toEqual(expect.arrayContaining(['sao paulo', 'zurich']));
      expect(matches[0]).toMatchObject({ value: 'São Paulo', matchType: 'exact' });
    });

    it('skips the trigram step when pg_trgm is not installed', async () => {
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ ok: false }]);
      expect(await service.matchQuestion(ONTOLOGY, 'zzzz sales', true)).toEqual([]);
      expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    });

    it('does not query when the index is switched off', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } });
      expect(await service.matchQuestion(ONTOLOGY, 'sales in California')).toEqual([]);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('fieldValueLists', () => {
    it('lists every value of small indexed fields of the given datasets, in dataset order', async () => {
      prisma.ontologyFieldValueStat.findMany.mockResolvedValue([
        { datasetName: 'orders', fieldName: 'status', distinctCount: 2 },
        { datasetName: 'customers', fieldName: 'state', distinctCount: 2 },
      ]);
      prisma.ontologyFieldValue.findMany.mockResolvedValue([
        { datasetName: 'customers', fieldName: 'state', value: 'CA' },
        { datasetName: 'customers', fieldName: 'state', value: 'NY' },
        { datasetName: 'orders', fieldName: 'status', value: 'open' },
        { datasetName: 'orders', fieldName: 'status', value: 'shipped' },
      ]);
      const lists = await service.fieldValueLists(ONTOLOGY, ['customers', 'orders'], 30, true);
      expect(lists).toEqual([
        { dataset: 'customers', field: 'state', values: ['CA', 'NY'], distinctCount: 2 },
        { dataset: 'orders', field: 'status', values: ['open', 'shipped'], distinctCount: 2 },
      ]);
      expect(prisma.ontologyFieldValueStat.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { ontologyId: ONTOLOGY, indexed: true, datasetName: { in: ['customers', 'orders'] }, distinctCount: { lte: 30 } },
        }),
      );
    });

    it('returns nothing when switched off', async () => {
      settings.getSettings.mockResolvedValue({ dataAgent: { valueIndex: { enabled: false } } });
      expect(await service.fieldValueLists(ONTOLOGY, ['customers'])).toEqual([]);
      expect(prisma.ontologyFieldValueStat.findMany).not.toHaveBeenCalled();
    });
  });

  describe('rankMatches', () => {
    const m = (phrase: string, value: string, matchType: ValueMatch['matchType'], similarity?: number): ValueMatch => ({
      phrase,
      dataset: 'd',
      field: 'f',
      value,
      matchType,
      ...(similarity !== undefined ? { similarity } : {}),
    });

    it('orders by match type, phrase length and similarity, one match per value', () => {
      const ranked = rankMatches([
        m('york', 'Yorkshire', 'prefix'),
        m('sao paolo', 'São Paulo', 'trigram', 0.53),
        m('york', 'New York', 'trigram', 0.7),
        m('new york', 'New York', 'exact'),
        m('ca', 'CA', 'exact'),
      ]);
      expect(ranked.map((r) => [r.value, r.matchType])).toEqual([
        ['New York', 'exact'],
        ['CA', 'exact'],
        ['Yorkshire', 'prefix'],
        ['São Paulo', 'trigram'],
      ]);
      expect(rankMatches(ranked, 2)).toHaveLength(2);
    });
  });
});
