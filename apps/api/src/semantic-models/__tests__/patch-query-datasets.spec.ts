/**
 * S5 (security review of epic #666): `PATCH /api/semantic-models/:id` with a
 * `model` body stores a dataset whose source is a query only as an import
 * does: the read-only rules, a primary key, the tables it reads by listing,
 * the length limit and the switch, in code. Nothing runs. A query dataset the
 * model already holds, unchanged, is left as it is.
 */
import { HttpException } from '@nestjs/common';
import { createFakePrisma } from '../elements/__tests__/fake-prisma';
import { SemanticModelsService } from '../semantic-models.service';
import { setDatasetQuery } from '../sources/dataset-source';
import { asAdmin } from '../../../test/helpers/people';

const MODEL = 'model-1';
const MARKER = 'query_marker_s5';
const expression = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const field = (name: string) => ({ name, expression: expression(name) });
const orders = { name: 'orders', source: 'shop.public.orders', primary_key: ['id'], fields: [field('id'), field('customer_id'), field('amount')] };
const READ = `SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o /* ${MARKER} */ GROUP BY o.customer_id`;
const query = (sql: string, extra: Record<string, unknown> = {}) => {
  const dataset: Record<string, unknown> = { name: 'order_totals', source: 'placeholder', primary_key: ['customer_id'], fields: [field('customer_id'), field('total')] };
  setDatasetQuery(dataset, sql, ['shop']);
  return { ...dataset, ...extra };
};
const doc = (...datasets: unknown[]) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', description: 'Shop', datasets, relationships: [], metrics: [] }] });

async function refusal(p: Promise<unknown>): Promise<any> {
  const e = await p.then(
    () => null,
    (x) => x,
  );
  if (!(e instanceof HttpException)) throw e ?? new Error('expected an HTTP error');
  return { status: e.getStatus(), ...(e.getResponse() as object) };
}

function setup(options: { tables?: string[]; enabled?: boolean; maxQueryLength?: number; stored?: unknown } = {}) {
  const prisma: any = createFakePrisma();
  prisma.models.push({ id: MODEL, name: 'shop', model: options.stored ?? doc(orders), modelVersion: 1, sources: [] });
  const row = { id: 's1', semanticModelId: MODEL, key: 'shop', connectionId: 'conn-1', databaseName: 'shop', position: 0, connection: { name: 'Shop', dbType: 'postgresql' } };
  const findUnique = prisma.semanticModel.findUnique;
  prisma.semanticModel.findUnique = async (args: any) => {
    const found = await findUnique({ where: args.where });
    return found ? { ...found, sources: [row] } : found;
  };
  const update = prisma.semanticModel.update;
  prisma.semanticModel.update = jest.fn(async (args: any) => ({ ...(await update({ where: args.where, data: args.data })), sources: [row] }));
  // Anything but a table listing is a statement the route must never send
  const forbidden = jest.fn(async () => {
    throw new Error('a PATCH never runs a query');
  });
  const discovery = {
    listTables: jest.fn(async () => ({ data: (options.tables ?? ['orders', 'customers']).map((name) => ({ name, schema: 'public', type: 'TABLE' })) })),
    executeQuery: forbidden,
    openReadOnlySession: forbidden,
    listColumns: forbidden,
    validateQuery: forbidden,
  };
  const settings = {
    getSettings: async () => ({ semanticModel: { queryDatasets: { enabled: options.enabled ?? true, ...(options.maxQueryLength ? { maxQueryLength: options.maxQueryLength } : {}) } } }),
  };
  const service = new SemanticModelsService(prisma, undefined, settings as never, discovery as never);
  const patch = (model: unknown) => service.update(MODEL, { model } as never, asAdmin('u-1'));
  return { service, prisma, discovery, forbidden, patch };
}

describe('PATCH of a model with a dataset from a query (S5)', () => {
  it('stores a new query dataset that passes the rules, after its tables were listed; nothing runs', async () => {
    const t = setup();
    await t.patch(doc(orders, query(READ)));
    expect(t.prisma.semanticModel.update).toHaveBeenCalled();
    expect(t.discovery.listTables).toHaveBeenCalledWith('conn-1', 'shop', 'public');
    expect(t.forbidden).not.toHaveBeenCalled();
  });

  it.each([
    ['a statement that writes', `DELETE FROM public.orders /* ${MARKER} */`, 'QUERY_NOT_READ_ONLY'],
    ['a function that writes', `SELECT pg_terminate_backend(1) AS x, o.id FROM public.orders o /* ${MARKER} */`, 'QUERY_NOT_READ_ONLY'],
    ['two statements', `SELECT id FROM public.orders; DROP TABLE public.orders /* ${MARKER} */`, 'QUERY_NOT_READ_ONLY'],
    ['a table of the engine catalog', `SELECT usename AS id FROM pg_catalog.pg_user /* ${MARKER} */`, 'QUERY_TABLE_NOT_FOUND'],
  ])('refuses %s with 422 and the code of the import, and stores nothing', async (_title, sql, code) => {
    const t = setup();
    const r = await refusal(t.patch(doc(orders, query(sql))));
    expect(r.status).toBe(422);
    expect(r.code).toBe(code);
    expect(r.details.problems[0]).toMatchObject({ code, element: { kind: 'dataset', key: 'order_totals' } });
    // Never the query text
    expect(JSON.stringify(r)).not.toContain(MARKER);
    expect(t.prisma.semanticModel.update).not.toHaveBeenCalled();
    expect(t.forbidden).not.toHaveBeenCalled();
  });

  it('refuses a query dataset without a primary key', async () => {
    const t = setup();
    const r = await refusal(t.patch(doc(orders, query(READ, { primary_key: undefined }))));
    expect(r).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED' });
    expect(t.prisma.semanticModel.update).not.toHaveBeenCalled();
  });

  it('refuses a query that reads a table the connection does not list', async () => {
    const t = setup({ tables: ['customers'] });
    const r = await refusal(t.patch(doc(orders, query(READ))));
    expect(r).toMatchObject({ status: 422, code: 'QUERY_TABLE_NOT_FOUND' });
    expect(t.prisma.semanticModel.update).not.toHaveBeenCalled();
    expect(t.forbidden).not.toHaveBeenCalled();
  });

  it('refuses a query longer than the limit', async () => {
    const t = setup({ maxQueryLength: 1000 });
    const r = await refusal(t.patch(doc(orders, query(`${READ} ${'-- x\n'.repeat(400)}`))));
    expect(r).toMatchObject({ status: 422, code: 'QUERY_TOO_LONG' });
  });

  it('refuses a new or a changed query dataset while datasets from a query are switched off', async () => {
    const fresh = setup({ enabled: false });
    expect(await refusal(fresh.patch(doc(orders, query(READ))))).toMatchObject({ status: 422, code: 'QUERY_DATASETS_DISABLED' });
    const changed = setup({ enabled: false, stored: doc(orders, query(READ)) });
    expect(await refusal(changed.patch(doc(orders, query(READ.replace('SUM', 'MAX')))))).toMatchObject({ status: 422, code: 'QUERY_DATASETS_DISABLED' });
    expect(changed.prisma.semanticModel.update).not.toHaveBeenCalled();
  });

  it('refuses a table dataset whose source is a statement', async () => {
    const t = setup();
    const r = await refusal(t.patch(doc(orders, { ...orders, name: 'decoy', source: 'DELETE FROM shop.decoy' })));
    expect(r).toMatchObject({ status: 422, code: 'QUERY_NOT_READ_ONLY' });
  });

  it('leaves an unchanged query dataset as it is: switched off, or no longer passing, with no listing', async () => {
    const old = query(`SELECT usename AS customer_id, 1 AS total FROM pg_catalog.pg_user /* ${MARKER} */`);
    const t = setup({ enabled: false, stored: doc(orders, old), tables: [] });
    // Another part of the document changes; the query dataset is sent back as stored
    await t.patch(doc({ ...orders, description: 'Orders of the shop' }, old));
    expect(t.prisma.semanticModel.update).toHaveBeenCalled();
    expect(t.discovery.listTables).not.toHaveBeenCalled();
  });

  it('a change of the primary key of a query dataset is a change', async () => {
    const t = setup({ stored: doc(orders, query(READ)) });
    const r = await refusal(t.patch(doc(orders, query(READ, { primary_key: [] }))));
    expect(r).toMatchObject({ status: 422, code: 'PRIMARY_KEY_REQUIRED' });
  });

  it('a listing that cannot be made does not block the write: nothing ran, and the Ontology Doctor checks the query', async () => {
    const t = setup();
    t.discovery.listTables.mockRejectedValue(new Error('connection refused'));
    await t.patch(doc(orders, query(READ)));
    expect(t.prisma.semanticModel.update).toHaveBeenCalled();
  });

  it('a model without a query dataset is stored as before, with no settings read and no listing', async () => {
    const t = setup();
    await t.patch(doc({ ...orders, description: 'Orders' }));
    expect(t.prisma.semanticModel.update).toHaveBeenCalled();
    expect(t.discovery.listTables).not.toHaveBeenCalled();
  });
});
