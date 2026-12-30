/**
 * #673: an imported document whose dataset `source` is a query. The service
 * checks it as a write through the authoring routes does (rules, tables,
 * primary key, the switch), reports problems on a dry run, refuses an applied
 * import with 422 IMPORT_INVALID, and never runs a query.
 */
import { HttpException } from '@nestjs/common';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { definitionOf } from '../../elements/element-document';
import { isQueryDataset, statedSourceKeys } from '../../sources/dataset-source';
import { checkImportQueries } from '../import-queries';
import { mapImportSources } from '../import-document';
import { SemanticModelInterchangeService } from '../semantic-model-interchange.service';
import { asAdmin } from '../../../../test/helpers/people';

const MODEL = 'model-1';
const QUERY_MARKER = 'query_marker_673i';
const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string) => ({ name, expression: expression(name) });
const SOURCES = [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shop', dbType: 'postgresql' }];

const orders = { name: 'orders', source: 'shop.public.orders', primary_key: ['id'], fields: [field('id'), field('customer_id'), field('amount')] };
const READ = `SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o WHERE o.amount > 0 /* ${QUERY_MARKER} */ GROUP BY o.customer_id`;
const query = (sql: string, extra: Record<string, unknown> = {}) => ({
  name: 'order_totals',
  source: sql,
  primary_key: ['customer_id'],
  fields: [field('customer_id'), field('total')],
  ...extra,
});
const doc = (...datasets: unknown[]) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', description: 'Shop', datasets, relationships: [], metrics: [] }] });

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(() => null, (x) => x);
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

function setup(options: { tables?: string[]; settings?: unknown; stored?: unknown } = {}) {
  const prisma: any = createFakePrisma();
  prisma.models.push({ id: MODEL, name: 'shop', model: options.stored ?? doc(orders), modelVersion: 1, sources: [] });
  const row = { id: 's1', semanticModelId: MODEL, key: 'shop', connectionId: 'conn-1', databaseName: 'shop', position: 0, connection: { name: 'Shop', dbType: 'postgresql' } };
  const findUnique = prisma.semanticModel.findUnique;
  prisma.semanticModel.findUnique = async (args: any) => {
    const found = await findUnique({ where: args.where });
    return found ? { ...found, sources: [row] } : found;
  };
  prisma.auditEvent = prisma.auditEvent ?? { create: jest.fn(async () => ({})) };
  // Anything but a table listing is a statement the import must never send
  const forbidden = jest.fn(async () => {
    throw new Error('an import never runs a query');
  });
  const discovery: any = {
    listTables: jest.fn(async (_c: string, database: string, schema: string) => ({
      data: (options.tables ?? ['orders', 'customers']).map((name) => ({ name, schema, database, type: 'TABLE' })),
    })),
    openReadOnlySession: forbidden,
    executeQuery: forbidden,
    validateQuery: forbidden,
    listColumns: forbidden,
  };
  const settings = { getSettings: jest.fn(async () => options.settings ?? {}) };
  const service = new SemanticModelInterchangeService(prisma, discovery, undefined, settings as any);
  const logged: string[] = [];
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn((service as any).logger, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
  const run = (document: unknown, dryRun: boolean, mode: 'replace' | 'merge' = 'replace') =>
    service.importDocument(MODEL, { document: document as any, mode, dryRun }, 1, asAdmin('user-1'));
  return { service, prisma, discovery, forbidden, logged, run };
}

describe('importing a document with a query dataset (#673)', () => {
  it('applies a read-only query: the dataset is stored as a query dataset of its source, and nothing is run', async () => {
    const t = setup();
    const dry = await t.run(doc(orders, query(READ)), true);
    expect(dry).toMatchObject({ valid: true, problems: [] });
    expect(t.prisma.models[0].modelVersion).toBe(1);

    const applied = await t.run(doc(orders, query(READ)), false);
    expect(applied.valid).toBe(true);
    const stored = definitionOf(t.prisma.models[0].model)!.datasets.find((d: any) => d.name === 'order_totals');
    expect(stored.source).toBe(READ);
    expect(isQueryDataset(stored)).toBe(true);
    expect(statedSourceKeys(stored)).toEqual(['shop']);
    // The tables it reads were looked up by listing; no statement was sent
    expect(t.discovery.listTables).toHaveBeenCalledWith('conn-1', 'shop', 'public');
    expect(t.forbidden).not.toHaveBeenCalled();
    expect(applied.sources).toMatchObject({ status: 'checked', missing: [], unchecked: [] });
  });

  it.each([
    ['writes data', `DELETE FROM public.orders WHERE amount = 0 /* ${QUERY_MARKER} */`, 'QUERY_NOT_READ_ONLY'],
    ['holds two statements', `SELECT 1 AS customer_id, 2 AS total; DROP TABLE public.orders /* ${QUERY_MARKER} */`, 'QUERY_NOT_READ_ONLY'],
    ['writes in a CTE', `WITH gone AS (DELETE FROM public.orders RETURNING customer_id, amount) SELECT customer_id, amount AS total FROM gone /* ${QUERY_MARKER} */`, 'QUERY_NOT_READ_ONLY'],
    ['reads a table in no source of the model', `SELECT c.customer_id, 1 AS total FROM other_db.public.customers c /* ${QUERY_MARKER} */`, 'QUERY_TABLE_NOT_FOUND'],
  ])('refuses a query that %s, on a dry run and on apply, without running anything', async (_name, sql, code) => {
    const t = setup();
    const dry = await t.run(doc(orders, query(sql)), true);
    expect(dry.valid).toBe(false);
    expect(dry.problems).toEqual(expect.arrayContaining([expect.objectContaining({ code, severity: 'error', element: { kind: 'dataset', key: 'order_totals' }, pointer: '/semantic_model/0/datasets/1/source' })]));
    expect(dry.diff).toBeNull();

    const applied = await refusal(t.run(doc(orders, query(sql)), false));
    expect(applied).toMatchObject({ status: 422, code: 'IMPORT_INVALID' });
    expect(applied.details.problems).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));

    expect(t.prisma.models[0].modelVersion).toBe(1);
    expect(definitionOf(t.prisma.models[0].model)!.datasets).toHaveLength(1);
    expect(t.forbidden).not.toHaveBeenCalled();
    // Neither the answer nor a log line holds the query
    expect(JSON.stringify([dry.problems, applied, t.logged])).not.toContain(QUERY_MARKER);
  });

  it('names the rule that refused the query, never the query', async () => {
    const t = setup();
    const dry = await t.run(doc(orders, query(`DELETE FROM public.orders`)), true);
    expect(dry.problems.find((p) => p.code === 'QUERY_NOT_READ_ONLY')).toMatchObject({ rule: expect.any(String) });
  });

  it('requires a primary key', async () => {
    const t = setup();
    const dry = await t.run(doc(orders, query(READ, { primary_key: undefined })), true);
    expect(dry.valid).toBe(false);
    expect(dry.problems).toEqual([expect.objectContaining({ code: 'PRIMARY_KEY_REQUIRED', pointer: '/semantic_model/0/datasets/1/primary_key' })]);
    expect(await refusal(t.run(doc(orders, query(READ, { primary_key: [] })), false))).toMatchObject({ status: 422, code: 'IMPORT_INVALID' });
  });

  it('a table the query reads that the catalog does not list refuses the import', async () => {
    const t = setup({ tables: ['customers'] });
    const document = doc(query(READ));
    const dry = await t.run(document, true, 'merge');
    expect(dry.valid).toBe(false);
    expect(dry.problems).toEqual([expect.objectContaining({ code: 'QUERY_TABLE_NOT_FOUND', element: { kind: 'dataset', key: 'order_totals' } })]);
    expect(dry.sources.missing).toEqual(expect.arrayContaining([expect.objectContaining({ dataset: 'order_totals', source: 'public.orders', sourceKind: 'query' })]));
    expect(await refusal(t.run(document, false, 'merge'))).toMatchObject({ status: 422, code: 'IMPORT_INVALID' });
    expect(t.prisma.models[0].modelVersion).toBe(1);
    expect(t.forbidden).not.toHaveBeenCalled();
  });

  it('a query longer than the limit is refused', async () => {
    const t = setup({ settings: { semanticModel: { queryDatasets: { maxQueryLength: 1000 } } } });
    const long = `SELECT o.customer_id, 1 AS total FROM public.orders o WHERE o.amount IN (${Array.from({ length: 400 }, (_, i) => i).join(', ')})`;
    const dry = await t.run(doc(orders, query(long)), true);
    expect(dry.problems).toEqual([expect.objectContaining({ code: 'QUERY_TOO_LONG' })]);
  });

  describe('with datasets from a query switched off', () => {
    const off = { semanticModel: { queryDatasets: { enabled: false } } };

    it('refuses a document that brings one', async () => {
      const t = setup({ settings: off });
      const dry = await t.run(doc(orders, query(READ)), true);
      expect(dry.valid).toBe(false);
      expect(dry.problems).toEqual([expect.objectContaining({ code: 'QUERY_DATASETS_DISABLED', element: { kind: 'dataset', key: 'order_totals' } })]);
      const applied = await refusal(t.run(doc(orders, query(READ)), false));
      expect(applied).toMatchObject({ status: 422, code: 'IMPORT_INVALID' });
      expect(applied.details.problems[0].code).toBe('QUERY_DATASETS_DISABLED');
      expect(t.discovery.listTables).not.toHaveBeenCalled();
    });

    it('keeps one the model already has, unchanged; a changed query is refused', async () => {
      const stored = mapImportSources(doc(orders, query(READ)) as any, { sources: SOURCES, stored: null }).document;
      const t = setup({ settings: off, stored });
      expect(await t.run(doc(orders, query(READ)), true)).toMatchObject({ valid: true });
      const changed = await t.run(doc(orders, query(READ.replace('> 0', '> 1'))), true);
      expect(changed.problems).toEqual([expect.objectContaining({ code: 'QUERY_DATASETS_DISABLED' })]);
    });
  });
});

describe('checkImportQueries', () => {
  const options = { sources: SOURCES, enabled: true, maxQueryLength: 20000 };

  it('passes a table dataset untouched and lists what a query reads', () => {
    const mapped = mapImportSources(doc(orders, query(READ)) as any, { sources: SOURCES, stored: null }).document;
    const out = checkImportQueries(mapped, options);
    expect(out.problems).toEqual([]);
    expect(out.queries).toEqual([expect.objectContaining({ dataset: 'order_totals', reads: [expect.objectContaining({ schema: 'public', table: 'orders' })] })]);
  });

  it('takes a query over several sources by its own rules, in code (#676), and refuses one over an engine with no dataset queries', () => {
    const two = [...SOURCES, { key: 'ops', connectionId: 'conn-2', databaseName: 'ops', dbType: 'postgresql' }];
    const extension = (keys: string[]) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_kind: 'query', source_keys: keys } }) }];
    const check = (sql: string, keys = ['shop', 'ops']) => checkImportQueries(doc(query(sql, { custom_extensions: extension(keys) })), { ...options, sources: two });
    // Each table with its source in front: the reads name the source of each
    const across = check('SELECT o.id, n.note FROM shop.public.orders o JOIN ops.public.notes n ON n.order_id = o.id');
    expect(across.problems).toEqual([]);
    expect(across.queries[0].reads).toEqual([
      expect.objectContaining({ sourceKey: 'shop', schema: 'public', table: 'orders' }),
      expect.objectContaining({ sourceKey: 'ops', schema: 'public', table: 'notes' }),
    ]);
    // Written for one source: its tables are of no source the query names
    expect(check(READ).problems.map((p) => p.code)).toEqual(['QUERY_TABLE_NOT_FOUND']);
    expect(check("SELECT * FROM read_csv('/etc/passwd') f JOIN shop.public.orders o ON true").problems.map((p) => p.code)).toEqual(['QUERY_TABLE_NOT_FOUND']);
    expect(check('DELETE FROM shop.public.orders').problems.map((p) => p.code)).toEqual(['QUERY_NOT_READ_ONLY']);
    expect(check('SELECT o.id FROM shop.public.orders o', ['shop', 'elsewhere']).problems.map((p) => p.code)).toEqual(['SOURCE_REQUIRED']);
    const mysql = [{ ...SOURCES[0], dbType: 'mysql' }];
    expect(checkImportQueries(doc(query(READ, { custom_extensions: extension(['shop']) })), { ...options, sources: mysql }).problems.map((p) => p.code)).toEqual(['SOURCE_NOT_DISCOVERABLE']);
  });
});

describe('mapImportSources and a query dataset', () => {
  it('goes to the source its source_keys name, through sourceMap, and is unmapped without one in a model of several', () => {
    const two = [...SOURCES, { key: 'ops', connectionId: 'conn-2', databaseName: 'ops', dbType: 'postgresql' }];
    const extension = (keys: string[]) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_kind: 'query', source_keys: keys } }) }];
    const named = mapImportSources(doc(query(READ, { custom_extensions: extension(['warehouse']) })) as any, { sources: two, sourceMap: { warehouse: 'ops' }, stored: null });
    expect(named.mapping).toEqual([{ dataset: 'order_totals', sourceKey: 'ops' }]);
    expect(statedSourceKeys(definitionOf(named.document)!.datasets[0])).toEqual(['ops']);
    expect(definitionOf(named.document)!.datasets[0].source).toBe(READ);

    const lost = mapImportSources(doc(query(READ)) as any, { sources: two, stored: null });
    // Listed without its query
    expect(lost.unmapped).toEqual([{ dataset: 'order_totals', source: '' }]);
  });
});
