/** #647: the import source check looks each dataset up on its own source, with limits of its own. */
import { Logger } from '@nestjs/common';
import { dataset, field } from '../../sources/__tests__/two-sources.fixture';
import { MAX_SOURCE_CHECK_SCHEMAS, SemanticModelInterchangeService } from '../semantic-model-interchange.service';

const row = (key: string, connectionId: string, databaseName: string) => ({ key, connectionId, databaseName, connection: { name: key, dbType: 'postgresql' } });
const SOURCES = [row('ventas', 'conn-ventas', 'erp'), row('ops', 'conn-ops', 'ops')] as never[];
const at = (name: string, source: string, sourceKey: string | null = null) => dataset(name, source, sourceKey, [field('id')]);
const doc = (...datasets: unknown[]) => ({ version: '0.1.1', semantic_model: [{ name: 'shop', datasets }] });

/** `tables` per `connection/database`; a connection with none listed refuses. */
function service(tables: Record<string, string[]>) {
  const listTables = jest.fn(async (connectionId: string, database: string, _schema: string) => {
    const names = tables[`${connectionId}/${database}`];
    if (!names) throw new Error('connect ECONNREFUSED 10.0.0.1');
    return { data: names.map((name) => ({ name, type: 'TABLE' })) };
  });
  return { listTables, check: (d: unknown) => new SemanticModelInterchangeService({} as never, { listTables } as never).checkSources({ sources: SOURCES }, d) };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('checkSources with several sources (#647)', () => {
  const SAME = doc(at('orders', 'erp.public.orders', 'ventas'), at('ops_orders', 'ops.public.orders', 'ops'));

  it('the same schema.table is looked up in each source, and missing in one only', async () => {
    const t = service({ 'conn-ventas/erp': ['orders'], 'conn-ops/ops': ['other'] });
    const out = await t.check(SAME);
    expect(out).toMatchObject({ status: 'checked', checked: 2, unchecked: [] });
    expect(out.missing.map((m) => m.dataset)).toEqual(['ops_orders']);
    expect(t.listTables.mock.calls).toEqual([['conn-ventas', 'erp', 'public'], ['conn-ops', 'ops', 'public']]);
  });

  it('one source that fails leaves its datasets unchecked, the other is checked: inconclusive', async () => {
    const out = await service({ 'conn-ventas/erp': ['orders'] }).check(SAME);
    expect(out).toMatchObject({ status: 'inconclusive', checked: 1, missing: [] });
    expect(out.unchecked.map((u) => [u.dataset, u.reason])).toEqual([['ops_orders', 'listing_failed']]);
    expect(JSON.stringify(out)).not.toContain('ECONNREFUSED');
  });

  it('a dataset that no source covers is source_unknown and listed nowhere', async () => {
    const t = service({ 'conn-ventas/erp': ['orders'] });
    const out = await t.check(doc(at('lost', 'crm.public.orders'), at('view', 'SELECT 1')));
    expect(out.status).toBe('inconclusive');
    expect(out.unchecked.map((u) => [u.dataset, u.reason])).toEqual([['lost', 'source_unknown'], ['view', 'unparsed_source']]);
    expect(t.listTables).not.toHaveBeenCalled();
  });

  it('the schema limit counts for each source on its own', async () => {
    const t = service({ 'conn-ventas/erp': ['t'], 'conn-ops/ops': ['t'] });
    const many = Array.from({ length: MAX_SOURCE_CHECK_SCHEMAS + 1 }, (_, i) => at(`v${i}`, `erp.s${i}.t`, 'ventas'));
    const few = Array.from({ length: MAX_SOURCE_CHECK_SCHEMAS }, (_, i) => at(`o${i}`, `ops.s${i}.t`, 'ops'));
    const out = await t.check(doc(...many, ...few));
    expect(out.unchecked.map((u) => [u.dataset, u.reason])).toEqual([[`v${MAX_SOURCE_CHECK_SCHEMAS}`, 'limit']]);
    expect(out.checked).toBe(2 * MAX_SOURCE_CHECK_SCHEMAS);
    expect(t.listTables).toHaveBeenCalledTimes(2 * MAX_SOURCE_CHECK_SCHEMAS);
  });
});
