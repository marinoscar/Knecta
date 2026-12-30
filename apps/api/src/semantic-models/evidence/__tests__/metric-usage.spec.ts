/** Which formulas of the SQL people wrote are a metric of the model (#1348). Pure. */
import { metricMatcher } from '../metric-usage';
import { SHOP_SOURCES, buyers, inFile, inView, purchases, usageOf } from './usage-fixtures';

const matcher = async (...sql: string[]) => metricMatcher([purchases(), buyers()], SHOP_SOURCES, await usageOf(...sql.map((s) => inView(s))));
const found = (claims: Array<{ expression: string | null }>) => claims.map((c) => c.expression);

describe('metricMatcher (#1348)', () => {
  it('matches a formula written with datasets and fields to the one written with tables and columns, whatever names it', async () => {
    const claimsOf = await matcher('SELECT sum(o.amount) AS whatever FROM orders o');

    expect(found(claimsOf('SUM(purchases.total)'))).toEqual(['SUM(orders.amount)']);
    expect(found(claimsOf('sum( PURCHASES.Total )'))).toEqual(['SUM(orders.amount)']);
  });

  it('matches a formula over two datasets', async () => {
    const claimsOf = await matcher('SELECT sum(o.amount) / count(distinct c.customer_id) AS x FROM orders o JOIN customers c ON c.customer_id = o.customer_id');

    expect(claimsOf('SUM(purchases.total) / COUNT(DISTINCT buyers.id)')).toHaveLength(1);
  });

  it('does not match another aggregate, another column or a part of a formula', async () => {
    const claimsOf = await matcher('SELECT sum(amount) - sum(order_id) AS x FROM orders');

    for (const expression of ['SUM(purchases.total)', 'AVG(purchases.total) - SUM(purchases.number)', 'SUM(purchases.number) - SUM(purchases.total)']) {
      expect(claimsOf(expression)).toEqual([]);
    }
  });

  it('ignores the values of literals: a claim holds none (a known limit)', async () => {
    const claimsOf = await matcher('SELECT sum(amount * 100) AS x FROM orders');

    expect(claimsOf('SUM(purchases.total * 1000)')).toHaveLength(1);
  });

  it('does not match a CASE metric to a view that PostgreSQL printed with casts (a known limit)', async () => {
    const claimsOf = await matcher("SELECT sum(CASE WHEN (channel = 'web'::text) THEN amount ELSE NULL::numeric END) AS x FROM orders");

    // The same CASE as the view prints it is found, so the claim is there
    expect(claimsOf("SUM(CASE WHEN (purchases.channel = CAST('web' AS TEXT)) THEN purchases.total ELSE CAST(NULL AS NUMERIC) END)")).toHaveLength(1);
    expect(claimsOf("SUM(CASE WHEN purchases.channel = 'web' THEN purchases.total ELSE NULL END)")).toEqual([]);
  });

  it('finds nothing for a name the model does not have, text that is no formula, or without formulas', async () => {
    const claimsOf = await matcher('SELECT sum(amount) AS x FROM orders');
    expect(claimsOf('SUM(purchases.total)')).toHaveLength(1);

    for (const expression of ['SUM(payments.total)', 'SUM(purchases.nothing)', 'SUM(', `${'('.repeat(5000)}1${')'.repeat(5000)}`, '1']) {
      expect([expression.slice(0, 30), claimsOf(expression)]).toEqual([expression.slice(0, 30), []]);
    }
    expect(metricMatcher([purchases()], SHOP_SOURCES, await usageOf(inFile('SELECT order_id FROM orders')))('SUM(purchases.total)')).toEqual([]);
  });

  it('matches nothing over two connections: no one statement computes it', async () => {
    const usage = await usageOf(inView('SELECT sum(amount) AS x FROM orders'));
    const sources = [...SHOP_SOURCES, { key: 'crm', connectionId: 'conn-2', databaseName: 'crm', dbType: 'postgresql' }];
    const knecta = (key: string) => ({ custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { source_key: key } }) }] });
    const datasets = [{ ...purchases(), ...knecta('shop') }, { ...buyers(), source: 'crm.sales.customers', ...knecta('crm') }];

    expect(metricMatcher(datasets as never, sources, usage)('SUM(purchases.total) / COUNT(buyers.id)')).toEqual([]);
    expect(metricMatcher(datasets as never, sources, usage)('SUM(purchases.total)')).toHaveLength(1);
  });
});
