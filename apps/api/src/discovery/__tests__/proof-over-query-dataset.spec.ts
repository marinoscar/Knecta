/**
 * #673: the statements of the relationship proof and of the key reads over a
 * dataset whose source is a query. The query stands in front of the statement
 * as a CTE; the whole text goes through the shared read-only validator and
 * the read-only path of the driver, the only one this service uses for it. A
 * query that does not pass the rules of a dataset query reaches no driver.
 */
import { randomBytes } from 'crypto';
import { DiscoveryService, relationRefs } from '../discovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';
import { getDiscoveryDriver } from '../../connections/drivers';
import { validateReadOnly } from '../../connections/drivers/read-only-sql';
import { QUERY_NOT_READ_ONLY } from '../../semantic-models/sources/dataset-relation';
import { setDatasetQuery } from '../../semantic-models/sources/dataset-source';

jest.mock('../../connections/drivers', () => ({ getDiscoveryDriver: jest.fn() }));

const MARKER = 'query_marker_673';
const SQL = `SELECT o.customer_id, SUM(o.amount) AS total\nFROM public.orders o\nWHERE o.note <> '${MARKER}' -- paid only\nGROUP BY o.customer_id`;
const SOURCES = [{ key: 'shop', connectionId: 'conn-1', databaseName: 'db' }];

function queryDataset(sql = SQL, sourceKeys = ['shop']) {
  const dataset = { name: 'customer_totals', source: 'x', primary_key: ['customer_id'], fields: [] };
  setDatasetQuery(dataset, sql, sourceKeys);
  return dataset;
}
const ofQuery = (sql?: string, sourceKeys?: string[]) => ({ schema: '', table: 'customer_totals', relation: { dataset: queryDataset(sql, sourceKeys), sources: SOURCES } });
const customers = { schema: 'public', table: 'customers' };

describe('proof statements over a query dataset (#673)', () => {
  let service: DiscoveryService;
  let executeReadOnlyQuery: jest.Mock;
  let driver: Record<string, jest.Mock>;

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  beforeEach(() => {
    const prisma = createMockPrismaService();
    prisma.dataConnection.findUnique.mockResolvedValue({ id: 'conn-1', dbType: 'postgresql', host: 'h', port: 5432, databaseName: 'db', username: 'u', encryptedCredential: null, useSsl: false, options: null } as any);
    executeReadOnlyQuery = jest.fn(async () => ({ columns: [], rows: [[3, 3, 3, 0]], rowCount: 1 }));
    // Every other way to a warehouse counts as a failure of the test
    driver = { executeReadOnlyQuery, executeQuery: jest.fn(), openSession: jest.fn(), getSampleData: jest.fn(), getColumnStats: jest.fn() };
    (getDiscoveryDriver as jest.Mock).mockReturnValue(driver);
    service = new DiscoveryService(prisma as unknown as PrismaService);
  });

  const sent = (): string[] => executeReadOnlyQuery.mock.calls.map((c) => c[1] as string);
  const onlyReadOnlyPath = () => {
    for (const [name, fn] of Object.entries(driver)) if (name !== 'executeReadOnlyQuery') expect(fn).not.toHaveBeenCalled();
  };

  it('uniqueness: the query is a CTE in front, and the statement counts over its name', async () => {
    await service.runRelationshipProof('conn-1', 'db', { kind: 'uniqueness', ...ofQuery(), columns: ['customer_id'] });
    expect(sent()).toHaveLength(1);
    expect(sent()[0].startsWith(`WITH knecta_rows AS (\n${SQL}\n)\nSELECT`)).toBe(true);
    expect(sent()[0]).toContain('FROM knecta_rows t');
    // The name of the dataset is never a table of the statement
    expect(sent()[0]).not.toContain('customer_totals');
    onlyReadOnlyPath();
  });

  it.each(['containment', 'probe'] as const)('%s from a query dataset to a table: one CTE, the table by its name', async (kind) => {
    executeReadOnlyQuery.mockResolvedValue({ columns: [], rows: [[3, 3, 3, 0]], rowCount: 1 });
    await service.runRelationshipProof('conn-1', 'db', {
      kind,
      from: { ...ofQuery(), columns: ['customer_id'] },
      to: { ...customers, columns: ['customer_id'] },
      castToText: false,
    });
    const [sql] = sent();
    expect(sql.startsWith(`WITH knecta_from_rows AS (\n${SQL}\n)\nSELECT`)).toBe(true);
    expect(sql).toContain('knecta_from_rows f');
    expect(sql).toContain('"public"."customers" t');
    expect(sql).not.toContain('knecta_to_rows');
    onlyReadOnlyPath();
  });

  it('proof statements and key reads carry the time limit of the proof, as profiling does without a pool (#759, #756)', async () => {
    const at = { ...customers, columns: ['customer_id'] };
    const limitOf = () => executeReadOnlyQuery.mock.calls.at(-1)![3];
    for (const request of [
      { kind: 'uniqueness', ...at },
      { kind: 'containment', from: at, to: at, castToText: false },
      { kind: 'probe', from: at, to: at, castToText: false },
      { kind: 'integer_range', ...customers, column: 'customer_id' },
    ] as const) {
      await service.runRelationshipProof('conn-1', 'db', request as never);
      expect(limitOf()).toEqual({ statementTimeoutMs: 60_000 });
    }
    await service.getTopColumnValues('conn-1', 'db', 'public', 'customers', 'segment', 100, 5);
    expect(limitOf()).toEqual({ statementTimeoutMs: 60_000 });
    executeReadOnlyQuery.mockResolvedValue({ columns: [], rows: [], rowCount: 0 });
    await service.readKeys('conn-1', 'db', { kind: 'sample', table: { ...customers, columns: [{ name: 'customer_id', kind: 'text' }] }, limit: 10 });
    expect(limitOf()).toEqual({ statementTimeoutMs: 60_000 });
  });

  it('containment between two query datasets: two CTEs', async () => {
    const other = `SELECT c.customer_id FROM public.customers c`;
    await service.runRelationshipProof('conn-1', 'db', {
      kind: 'containment',
      from: { ...ofQuery(), columns: ['customer_id'] },
      to: { ...ofQuery(other), columns: ['customer_id'] },
      castToText: true,
    });
    expect(sent()[0].startsWith(`WITH knecta_from_rows AS (\n${SQL}\n),\nknecta_to_rows AS (\n${other}\n)\nSELECT`)).toBe(true);
  });

  it('integer_range and the key reads of the proof across sources read the query the same way', async () => {
    await service.runRelationshipProof('conn-1', 'db', { kind: 'integer_range', ...ofQuery(), column: 'customer_id' });
    executeReadOnlyQuery.mockResolvedValue({ columns: [], rows: [], rowCount: 0 });
    await service.readKeys('conn-1', 'db', { kind: 'sample', table: { ...ofQuery(), columns: [{ name: 'customer_id', kind: 'text' }] }, limit: 10 });
    expect(sent()).toHaveLength(2);
    for (const sql of sent()) {
      expect(sql.startsWith(`WITH knecta_rows AS (\n${SQL}\n)\n`)).toBe(true);
      expect(sql).not.toContain('customer_totals');
    }
    onlyReadOnlyPath();
  });

  it('key_copy counts over the query (#758)', async () => {
    executeReadOnlyQuery.mockResolvedValue({ columns: [], rows: [['8', '7']], rowCount: 1 });
    const { data } = await service.runRelationshipProof('conn-1', 'db', { kind: 'key_copy', ...ofQuery(), column: 'customer_id', other: 'total', castToText: false });
    expect(data).toEqual({ rows: 8, same: 7 });
    expect(sent()).toHaveLength(1);
    expect(sent()[0].startsWith(`WITH knecta_rows AS (\n${SQL}\n)\nSELECT`)).toBe(true);
    expect(sent()[0]).toContain('FROM knecta_rows t WHERE t."customer_id" IS NOT NULL');
    expect(() => validateReadOnly(sent()[0], { dialect: 'postgresql' })).not.toThrow();
    onlyReadOnlyPath();
  });

  it('every statement sent is one read-only statement for the shared validator', async () => {
    await service.runRelationshipProof('conn-1', 'db', { kind: 'uniqueness', ...ofQuery(), columns: ['customer_id'] });
    await service.runRelationshipProof('conn-1', 'db', { kind: 'probe', from: { ...customers, columns: ['customer_id'] }, to: { ...ofQuery(), columns: ['customer_id'] }, castToText: false });
    for (const sql of sent()) expect(() => validateReadOnly(sql, { dialect: 'postgresql' })).not.toThrow();
  });

  it('a table request is the same statement as before', async () => {
    await service.runRelationshipProof('conn-1', 'db', { kind: 'uniqueness', ...customers, columns: ['customer_id'] });
    expect(sent()[0].startsWith('SELECT')).toBe(true);
    expect(sent()[0]).toContain('FROM "public"."customers"');
  });

  it.each([
    ['a write', `DELETE FROM public.orders WHERE note = '${MARKER}'`],
    ['a write in a CTE', `WITH gone AS (DELETE FROM public.orders RETURNING customer_id) SELECT customer_id FROM gone`],
    ['two statements', 'SELECT o.customer_id FROM public.orders o; DROP TABLE public.orders'],
    ['a bracket that closes the CTE early', 'SELECT o.customer_id FROM public.orders o) SELECT 1; DROP TABLE public.orders; --'],
    ['a locking clause', 'SELECT o.customer_id FROM public.orders o FOR UPDATE'],
    ['SELECT INTO', 'SELECT o.customer_id INTO public.copy FROM public.orders o'],
    ['a denied function', 'SELECT pg_sleep(9) AS customer_id FROM public.orders o'],
    ['a table of no source of the model', 'SELECT o.customer_id FROM elsewhere.public.orders o'],
  ])('a query that does not pass the rules (%s) reaches no driver, on any statement', async (_name, sql) => {
    const requests = [
      () => service.runRelationshipProof('conn-1', 'db', { kind: 'uniqueness', ...ofQuery(sql), columns: ['customer_id'] }),
      () => service.runRelationshipProof('conn-1', 'db', { kind: 'probe', from: { ...customers, columns: ['customer_id'] }, to: { ...ofQuery(sql), columns: ['customer_id'] }, castToText: false }),
      () => service.runRelationshipProof('conn-1', 'db', { kind: 'containment', from: { ...ofQuery(sql), columns: ['customer_id'] }, to: { ...customers, columns: ['customer_id'] }, castToText: false }),
      () => service.runRelationshipProof('conn-1', 'db', { kind: 'integer_range', ...ofQuery(sql), column: 'customer_id' }),
      () => service.runRelationshipProof('conn-1', 'db', { kind: 'key_copy', ...ofQuery(sql), column: 'customer_id', other: 'total', castToText: false }),
      () => service.readKeys('conn-1', 'db', { kind: 'sample', table: { ...ofQuery(sql), columns: [{ name: 'customer_id', kind: 'text' }] }, limit: 10 }),
    ];
    for (const request of requests) {
      const error: any = await request().then(() => null, (e) => e);
      expect(error).toMatchObject({ code: QUERY_NOT_READ_ONLY });
      // The refusal holds codes: never the text of the query
      expect(String(error.message)).not.toContain(MARKER);
      expect(JSON.stringify(error)).not.toContain('public.orders');
    }
    for (const fn of Object.values(driver)) expect(fn).not.toHaveBeenCalled();
  });

  it('a query over several sources is not read here (#676)', async () => {
    const error: any = await service
      .runRelationshipProof('conn-1', 'db', { kind: 'uniqueness', ...ofQuery(SQL, ['shop', 'ops']), columns: ['customer_id'] })
      .then(() => null, (e) => e);
    expect(error).toBeTruthy();
    expect(executeReadOnlyQuery).not.toHaveBeenCalled();
  });

  it('relationRefs: a table by its quoted name and no WITH clause', () => {
    expect(relationRefs('postgresql', 'db', [{ name: 'knecta_rows', of: customers }])).toEqual({ refs: ['"public"."customers"'], withClause: '' });
  });
});
