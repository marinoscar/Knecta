/**
 * #673: the value index over a dataset whose source is a query. Its fields are
 * read through the query in a read-only session, behind the read-only
 * validator, under the same limits and deny patterns as a table's; a stored
 * query that no longer passes the rules is skipped with a reason and reaches
 * no warehouse. Values are never logged.
 */
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { setDatasetQuery } from '../../semantic-models/sources/dataset-source';
import { ValueIndexService } from './value-index.service';

const ONTOLOGY = '11111111-1111-1111-1111-111111111111';
const QUERY_MARKER = 'query_marker_673v';
const VALUE_MARKER = 'value_marker_673v';
const SQL = `SELECT c.customer_id, c.segment, c.city, c.email FROM public.customers c WHERE c.segment <> '${QUERY_MARKER}'`;

const text = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] }, ai_context: { data_type: 'varchar' } });

function model(sql = SQL, keys = ['shop']) {
  const query: any = { name: 'customer_view', source: 'placeholder', primary_key: ['customer_id'], fields: [text('customer_id'), text('segment'), text('city'), text('email')] };
  setDatasetQuery(query, sql, keys);
  return {
    semantic_model: [
      {
        name: 'Shop',
        datasets: [{ name: 'customers', source: 'shop.public.customers', primary_key: ['customer_id'], fields: [text('customer_id'), text('state')] }, query],
      },
    ],
  };
}

function setup(options: { model?: unknown; valueIndex?: Record<string, unknown>; semanticModel?: unknown; openFault?: Error; countFault?: string } = {}) {
  const prisma: any = {
    ontology: {
      findUnique: jest.fn().mockResolvedValue({
        id: ONTOLOGY,
        status: 'ready',
        semanticModel: {
          model: options.model ?? model(),
          sources: [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } }],
        },
      }),
    },
    ontologyFieldValue: { deleteMany: jest.fn(), createMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    ontologyFieldValueStat: { deleteMany: jest.fn(), upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (work: any) =>
      // The row lock of a write reads the status of the ontology
      typeof work === 'function' ? work({ ...prisma, $queryRaw: jest.fn(async () => [{ status: 'ready' }]) }) : [],
    ),
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const statements: string[] = [];
  const close = jest.fn(async () => undefined);
  const openReadOnlySession = jest.fn(async () => {
    if (options.openFault) throw options.openFault;
    return {
      readOnlySession: true,
      query: async (sql: string) => {
        statements.push(sql);
        if (/COUNT\(DISTINCT "city"\)/.test(sql)) {
          if (options.countFault === 'city') throw new Error(`permission denied for ${VALUE_MARKER}`);
          return { columns: ['n'], rows: [['5000']], rowCount: 1, truncated: false };
        }
        if (/COUNT\(DISTINCT/.test(sql)) return { columns: ['n'], rows: [[2]], rowCount: 1, truncated: false };
        return { columns: ['value'], rows: [['retail'], [VALUE_MARKER]], rowCount: 2, truncated: false };
      },
      close,
    };
  });
  const discovery: any = {
    openReadOnlySession,
    getColumnStats: jest.fn().mockResolvedValue({ data: { distinctCount: 3 } }),
    getDistinctColumnValues: jest.fn().mockResolvedValue(['CA', 'NY', 'TX']),
  };
  const settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: { valueIndex: options.valueIndex ?? {} }, semanticModel: options.semanticModel }) };
  const service = new ValueIndexService(prisma, discovery, settings as any);
  const logged: string[] = [];
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn((service as any).logger, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
  const stat = (dataset: string, field: string) =>
    prisma.ontologyFieldValueStat.upsert.mock.calls
      .map((c: any[]) => c[0])
      .find((a: any) => a.where.ontologyId_datasetName_fieldName.datasetName === dataset && a.where.ontologyId_datasetName_fieldName.fieldName === field)?.create;
  const stored = () => prisma.ontologyFieldValue.createMany.mock.calls.flatMap((c: any[]) => c[0].data);
  return { service, prisma, discovery, statements, close, openReadOnlySession, logged, stat, stored };
}

describe('value index of a query dataset (#673)', () => {
  it('indexes a low-cardinality field through the relation, in a read-only session', async () => {
    const t = setup();
    const result = await t.service.build(ONTOLOGY);

    // `segment` of the query and `state` of the table; `city` is over the limit, `email` denied, the key skipped
    expect(result.fieldsIndexed).toBe(2);
    expect(t.stored().filter((v: any) => v.datasetName === 'customer_view').map((v: any) => [v.fieldName, v.value])).toEqual([
      ['segment', 'retail'],
      ['segment', VALUE_MARKER],
    ]);
    expect(t.stat('customer_view', 'segment')).toMatchObject({ indexed: true, distinctCount: 2, reasonSkipped: null });
    expect(t.stat('customer_view', 'city')).toMatchObject({ indexed: false, reasonSkipped: 'too_many_values' });

    expect(t.openReadOnlySession).toHaveBeenCalledWith('conn-1', 'shop', { statementTimeoutMs: 30_000 });
    expect(t.close).toHaveBeenCalledTimes(t.openReadOnlySession.mock.calls.length);
    // Every statement reads the relation and passes the read-only validator; one value more than the cap
    for (const sql of t.statements) {
      expect(sql).toContain(SQL);
      expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
    }
    expect(t.statements.filter((s) => /SELECT DISTINCT/.test(s))).toEqual([expect.stringMatching(/"segment" IS NOT NULL LIMIT 1001$/)]);
    // The table dataset is read as before, the query dataset never through the table path
    expect(t.discovery.getColumnStats.mock.calls.map((c: any[]) => [c[3], c[4]])).toEqual([['customers', 'state']]);
  });

  it('never reads a field a deny pattern or the key rule excludes', async () => {
    const t = setup();
    await t.service.build(ONTOLOGY);
    expect(t.statements.some((s) => /"email"|"customer_id"\)/.test(s.replace(SQL, '')))).toBe(false);
    expect(t.stat('customer_view', 'email')).toMatchObject({ indexed: false, reasonSkipped: 'deny_pattern' });
    expect(t.stat('customer_view', 'customer_id').indexed).toBe(false);
  });

  it('a denied field of the settings is skipped without a statement', async () => {
    const t = setup({ valueIndex: { denyPatterns: ['segment', 'email'] } });
    await t.service.build(ONTOLOGY);
    expect(t.stat('customer_view', 'segment')).toMatchObject({ indexed: false, reasonSkipped: 'deny_pattern' });
    expect(t.statements.some((s) => /"segment"/.test(s.replace(SQL, '')))).toBe(false);
    expect(t.stored().filter((v: any) => v.datasetName === 'customer_view')).toEqual([]);
  });

  it('the same value cap applies', async () => {
    const t = setup({ valueIndex: { maxValuesPerField: 1 } });
    await t.service.build(ONTOLOGY);
    // Two distinct values against a cap of one: not indexed
    expect(t.stat('customer_view', 'segment')).toMatchObject({ indexed: false });
    expect(t.stored().filter((v: any) => v.datasetName === 'customer_view')).toEqual([]);
  });

  it('a stored query that no longer passes the rules is skipped with a reason and no warehouse call', async () => {
    const t = setup({ model: model(`UPDATE public.customers SET segment = '${QUERY_MARKER}'`) });
    const result = await t.service.build(ONTOLOGY);
    expect(t.openReadOnlySession).not.toHaveBeenCalled();
    expect(t.stat('customer_view', 'segment')).toMatchObject({ indexed: false, reasonSkipped: 'query_not_read_only' });
    expect(t.stat('customer_view', 'city')).toMatchObject({ indexed: false, reasonSkipped: 'query_not_read_only' });
    // The table dataset is still indexed
    expect(result.fieldsIndexed).toBe(1);
  });

  it('a session that does not open leaves the fields skipped, and the rest of the index is built', async () => {
    const t = setup({ openFault: new Error('connect ECONNREFUSED') });
    const result = await t.service.build(ONTOLOGY);
    expect(t.stat('customer_view', 'segment')).toMatchObject({ indexed: false, reasonSkipped: 'source_unavailable' });
    expect(result.fieldsIndexed).toBe(1);
  });

  it('one field that fails is skipped; the others are read', async () => {
    const t = setup({ countFault: 'city' });
    await t.service.build(ONTOLOGY);
    expect(t.stat('customer_view', 'city')).toMatchObject({ indexed: false, reasonSkipped: 'stats_failed' });
    expect(t.stat('customer_view', 'segment')).toMatchObject({ indexed: true });
  });

  it('the time limit is semanticModel.queryDatasets.testTimeoutSeconds', async () => {
    const t = setup({ semanticModel: { queryDatasets: { testTimeoutSeconds: 9 } } });
    await t.service.build(ONTOLOGY);
    expect(t.openReadOnlySession).toHaveBeenCalledWith('conn-1', 'shop', { statementTimeoutMs: 9_000 });
  });

  it('a stored query dataset is still read while datasets from a query are switched off: the switch refuses authoring only', async () => {
    const t = setup({ semanticModel: { queryDatasets: { enabled: false } } });
    const result = await t.service.build(ONTOLOGY);
    expect(t.openReadOnlySession).toHaveBeenCalled();
    expect(result.fieldsIndexed).toBeGreaterThan(0);
    expect(t.stat('customer_view', 'segment')).toMatchObject({ indexed: true });
  });

  it('no log line holds the query, a value or a database message', async () => {
    for (const options of [{}, { countFault: 'city' }, { openFault: new Error(`boom ${VALUE_MARKER}`) }, { model: model(`DELETE FROM public.customers WHERE segment = '${QUERY_MARKER}'`) }]) {
      const t = setup(options);
      await t.service.build(ONTOLOGY);
      const all = t.logged.join('\n');
      expect(all).not.toContain(QUERY_MARKER);
      expect(all).not.toContain(VALUE_MARKER);
      expect(all).not.toContain('SELECT');
    }
  });
});
