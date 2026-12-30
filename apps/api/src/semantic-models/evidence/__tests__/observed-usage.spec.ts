/** The claims of a run as generation uses them (#1348): one per claim over its sources, the joins worth a try, the use of a table. Pure. */
import { byUsage, datasetsByTable, joinsToTry, observedUsage, usageByTable } from '../observed-usage';
import { tableId } from '../claims';
import { statement } from './fixtures';
import { SHOP_SOURCES, buyers, inFile, inView, purchases, shopDataset, usageOf } from './usage-fixtures';

const JOIN = 'SELECT o.order_id FROM orders o JOIN customers c ON c.customer_id = o.customer_id';
/** The same join in statements that differ, values aside. */
const distinct = (n: number) => Array.from({ length: n }, (_, i) => statement(`SELECT ${['o.order_id', 'o.amount', 'o.status', 'o.channel'][i]} FROM orders o JOIN customers c ON c.customer_id = o.customer_id`));

describe('observedUsage (#1348)', () => {
  it('has one entry per claim over all sources, with the stored counts added and each source beside it', async () => {
    const usage = await usageOf(inView(JOIN), inFile(JOIN), inFile(JOIN), statement(JOIN, { at: new Date('2026-03-02T00:00:00Z') }));
    const joins = usage.filter((u) => u.kind === 'join');

    expect(joins).toHaveLength(1);
    expect(joins[0].statements).toBe(4);
    // The same statement in every source: one distinct one
    expect(joins[0].fingerprints).toBe(1);
    expect(joins[0].sources.map((s) => [s.sourceKind, s.sourceRef, s.statements])).toEqual([
      ['sql_file', 'part-sql', 2],
      ['query_history', '', 1],
      ['view', 'sales.v_orders', 1],
    ]);
    expect(joins[0].sources[1].lastSeen).toEqual(new Date('2026-03-02T00:00:00Z'));
  });

  it('puts the most distinct statements first, then the most statements, whatever order the claims come in', async () => {
    const usage = await usageOf(statement('SELECT amount FROM orders'), statement('SELECT status FROM orders'), statement('SELECT region FROM customers'));

    expect(usage.filter((u) => u.kind === 'table_use').map((u) => [u.subject.tables[0].table, u.fingerprints])).toEqual([['orders', 2], ['customers', 1]]);
    expect([byUsage({ statements: 9, fingerprints: 1 }, { statements: 2, fingerprints: 2 }) > 0, byUsage({ statements: 3, fingerprints: 1 }, { statements: 2, fingerprints: 1 }) < 0, byUsage(undefined, undefined)]).toEqual([true, true, 0]);
    // The order does not depend on that of the claims
    const claims = [
      { kind: 'table_use', subjectHash: 'b', expressionHash: '' },
      { kind: 'table_use', subjectHash: 'a', expressionHash: '' },
    ].map((c) => ({ ...c, subject: { tables: [] }, expression: null, alias: null, filters: [], statements: 1, fingerprints: 1, sourceKind: 'view', sourceRef: 'v', lastSeen: null }) as never);
    expect(observedUsage(claims).map((u) => u.subjectHash)).toEqual(['a', 'b']);
    expect(observedUsage([...claims].reverse()).map((u) => u.subjectHash)).toEqual(['a', 'b']);
  });
});

describe('joinsToTry (#1348)', () => {
  it('takes a join of a view or a SQL file from one statement on', async () => {
    for (const one of [inView(JOIN), inFile(JOIN)]) expect(joinsToTry(await usageOf(one), 3)).toHaveLength(1);
  });

  it('takes a join of the query history only from that many distinct statements on', async () => {
    expect(joinsToTry(await usageOf(...distinct(2)), 3)).toEqual([]);
    expect(joinsToTry(await usageOf(...distinct(3)), 3)).toHaveLength(1);
    expect(joinsToTry(await usageOf(...distinct(2)), 2)).toHaveLength(1);
    // One statement run many times is one distinct statement
    expect(joinsToTry(await usageOf(...Array.from({ length: 50 }, () => statement(JOIN))), 3)).toEqual([]);
  });

  it('takes nothing that is no join', async () => {
    expect(joinsToTry(await usageOf(inView("SELECT sum(amount) FROM orders WHERE status = 'paid' GROUP BY channel")), 1)).toEqual([]);
  });
});

describe('datasetsByTable (#1348)', () => {
  const of = datasetsByTable([purchases(), buyers(), shopDataset('again', 'orders', ['order_id']), { name: 'q', source: 'SELECT 1' } as never], SHOP_SOURCES);
  const orders = { sourceKey: 'shop', database: 'shopdb', schema: 'sales', table: 'orders' };

  it('finds the first dataset of a table and names its fields by their columns', () => {
    const at = of(orders)!;

    expect(at.dataset.name).toBe('purchases');
    expect(at.fieldsOf(['customer_id', 'amount'])).toEqual(['buyer', 'total']);
    // A column without a field: no join or filter can be written over the dataset
    expect(at.fieldsOf(['customer_id', 'payload'])).toBeNull();
    expect(of({ ...orders, table: 'payments' })).toBeUndefined();
    expect(of({ ...orders, database: 'other' })).toBeUndefined();
  });
});

describe('usageByTable (#1348)', () => {
  it('keeps of each table how often it is read and what its columns are filtered and grouped by, with the stored counts', async () => {
    const usage = await usageOf(
      inView("SELECT channel, count(*) FROM orders WHERE status = 'paid' GROUP BY channel"),
      inFile("SELECT order_id FROM orders WHERE status = 'paid'"),
    );
    const orders = usageByTable(usage).get(tableId({ sourceKey: 'shop', database: 'shopdb', schema: 'sales', table: 'orders' }))!;

    expect(orders.read!.statements).toBe(2);
    expect(orders.filters.get('status')!.map((f) => [f.expression, f.statements])).toEqual([["= 'paid'", 2]]);
    expect(orders.groupings.get('channel')!.statements).toBe(1);
    expect(orders.groupings.has('status')).toBe(false);
  });

  it('keeps the five most used comparisons of a column', async () => {
    const usage = await usageOf(...[1, 2, 3, 4, 5, 6, 7].map((n) => statement(`SELECT order_id FROM orders WHERE amount ${['=', '<>', '>', '>=', '<', '<=', 'IS NOT'][n - 1]} ${n === 7 ? 'NULL' : n}`)));
    const [orders] = [...usageByTable(usage).values()];

    expect(usage.filter((u) => u.kind === 'filter').length).toBeGreaterThan(5);
    expect(orders.filters.get('amount')).toHaveLength(5);
  });
});
