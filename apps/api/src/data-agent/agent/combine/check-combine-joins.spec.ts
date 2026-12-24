import { checkCombineJoins } from './check-combine-joins';
import type { ShapeTable } from './select-shape';
import type { CombineLink } from './types';

const side = (stepId: number, dataset: string) => ({ stepId, dataset, columns: ['id'], aliases: ['k'], kinds: ['integer' as const] });
/** Orders (many) to customers (one); customers (many) to regions (one). */
const links: CombineLink[] = [
  { name: 'link_1', relationship: 'orders_customers', from: side(2, 'orders'), to: side(3, 'customers') },
  { name: 'link_2', relationship: 'customers_regions', from: side(3, 'customers'), to: side(4, 'regions') },
];
const raw = (...names: string[]) => names.map((name) => ({ name, kind: 'raw' as const }));
const ORDERS: ShapeTable = { name: 'step_2', columns: [...raw('link_1', 'status', 'amount'), { name: 'avg_amount', kind: 'other' }, { name: 'total', kind: 'sum' }], unique: [] };
const CUSTOMERS: ShapeTable = { name: 'step_3', columns: raw('link_1', 'link_2', 'name', 'credit'), unique: ['link_1'] };
const REGIONS: ShapeTable = { name: 'step_4', columns: raw('link_2', 'region'), unique: ['link_2'] };

const two = (sql: string) => checkCombineJoins(sql, [ORDERS, CUSTOMERS], links.slice(0, 1));
const three = (sql: string) => checkCombineJoins(sql, [ORDERS, CUSTOMERS, REGIONS], links);
const JOIN = 'step_2 o JOIN step_3 c ON o.link_1 = c.link_1';

describe('checkCombineJoins', () => {
  it.each([
    ['a join on the key', `SELECT c.name, SUM(o.amount) AS total FROM ${JOIN} GROUP BY c.name`],
    ['USING', 'SELECT name, SUM(amount) FROM step_2 JOIN step_3 USING (link_1) GROUP BY name'],
    ['a filter in ON', 'SELECT c.name, COUNT(*) FROM step_2 o LEFT JOIN step_3 c ON o.link_1 = c.link_1 AND c.credit > 5 GROUP BY 1'],
    ['rows with no partner', 'SELECT COUNT(*) FROM step_2 o LEFT JOIN step_3 c ON o.link_1 = c.link_1 WHERE c.link_1 IS NULL'],
    ['the many side aggregated first', `WITH t AS (SELECT link_1, SUM(amount) AS total FROM step_2 GROUP BY link_1) SELECT c.name, t.total, c.credit, t.total / c.credit FROM t JOIN step_3 c ON c.link_1 = t.link_1`],
    ['the credit of customers with orders', `WITH t AS (SELECT DISTINCT link_1 FROM step_2) SELECT SUM(c.credit) FROM step_3 c JOIN t ON t.link_1 = c.link_1`],
    ['the credit per status', `WITH t AS (SELECT link_1, status FROM step_2 GROUP BY link_1, status) SELECT t.status, SUM(c.credit) FROM step_3 c JOIN t ON t.link_1 = c.link_1 GROUP BY t.status`],
    ['a semi join', 'SELECT SUM(credit) FROM step_3 WHERE link_1 IN (SELECT link_1 FROM step_2)'],
    ['two totals side by side', 'SELECT (SELECT SUM(amount) FROM step_2) AS a, (SELECT SUM(credit) FROM step_3) AS b'],
    ['a figure that repeats safely', `SELECT o.status, MAX(c.credit), COUNT(DISTINCT c.link_1) FROM ${JOIN} GROUP BY o.status`],
    ['a full join of two results per key', `WITH t AS (SELECT link_1, SUM(amount) a FROM step_2 GROUP BY 1) SELECT COALESCE(t.link_1, c.link_1) k, t.a FROM t FULL JOIN step_3 c ON c.link_1 = t.link_1`],
    ['groups of both joined again on one label', `WITH a AS (SELECT c.name, SUM(o.amount) s FROM ${JOIN} GROUP BY c.name), b AS (SELECT c.name, SUM(c.credit) s FROM step_3 c GROUP BY c.name) SELECT a.name, a.s, b.s FROM a JOIN b ON a.name = b.name`],
    ['a share of the total', `SELECT c.name, SUM(o.amount) / SUM(SUM(o.amount)) OVER () FROM ${JOIN} GROUP BY c.name`],
  ])('accepts %s', (_name, sql) => {
    expect(two(sql)).toBeNull();
  });

  it.each([
    ['a comma join', 'SELECT COUNT(*) FROM step_2 o, step_3 c WHERE o.link_1 = c.link_1', /comma/],
    ['a cross join', 'SELECT COUNT(*) FROM step_2 CROSS JOIN step_3', /CROSS JOIN/],
    ['a cross join of aliases', 'SELECT COUNT(*) FROM step_2 o CROSS JOIN step_3 c', /could not be checked|join key|CROSS/],
    ['a natural join', 'SELECT COUNT(*) FROM step_2 NATURAL JOIN step_3', /NATURAL JOIN/],
    ['a join on true', 'SELECT COUNT(*) FROM step_2 o JOIN step_3 c ON TRUE', /without a join key/],
    ['a join on another column', 'SELECT COUNT(*) FROM step_2 o JOIN step_3 c ON o.status = c.name', /o?step_2\.status.*not a join key/],
    ['another column next to the key', 'SELECT COUNT(*) FROM step_2 o JOIN step_3 c ON o.link_1 = c.link_1 AND o.status = c.name', /not a join key/],
    ['another equality in WHERE', `SELECT COUNT(*) FROM ${JOIN} WHERE o.status = c.name`, /not a join key/],
    ['OR in the condition', 'SELECT COUNT(*) FROM step_2 o JOIN step_3 c ON o.link_1 = c.link_1 OR o.status = c.name', /other than the equality/],
    ['a range join', 'SELECT COUNT(*) FROM step_2 o JOIN step_3 c ON o.amount > c.credit', /other than the equality/],
    ['a changed key', 'SELECT COUNT(*) FROM step_2 o JOIN step_3 c ON LEFT(o.link_1, 1) = c.link_1', /other than the equality/],
    ['a key made up in a CTE', 'WITH t AS (SELECT status AS link_1, amount FROM step_2) SELECT COUNT(*) FROM t JOIN step_3 c ON t.link_1 = c.link_1', /not a join key/],
    ['a lateral join', 'SELECT COUNT(*) FROM step_2 o JOIN LATERAL (SELECT * FROM step_3 c WHERE c.name = o.status) t ON TRUE', /./],
    ['a correlated subquery', 'SELECT o.status, (SELECT MAX(c.credit) FROM step_3 c WHERE c.name = o.status) FROM step_2 o', /could not be traced/],
    ['IN on another column', 'SELECT COUNT(*) FROM step_2 WHERE status IN (SELECT name FROM step_3)', /not a join key/],
    ['NOT IN', 'SELECT COUNT(*) FROM step_2 WHERE link_1 NOT IN (SELECT link_1 FROM step_3)', /NOT IN/],
    ['a table left out', 'SELECT SUM(amount) FROM step_2', /does not read step_3/],
    ['a statement that cannot be read', `SELECT c.name, SUM(o.amount) FROM ${JOIN} GROUP BY ALL`, /GROUP BY ALL/],
  ])('refuses %s', (_name, sql, reason) => {
    expect(two(sql)).toMatch(reason);
  });

  describe('figures counted twice', () => {
    it.each([
      ['a measure of the one side', `SELECT SUM(c.credit) FROM ${JOIN}`],
      ['... per group', `SELECT o.status, AVG(c.credit) FROM ${JOIN} GROUP BY o.status`],
      ['... in a window', `SELECT o.status, SUM(c.credit) OVER () FROM ${JOIN}`],
      ['... through a CTE', `WITH t AS (SELECT o.status, c.credit FROM ${JOIN}) SELECT status, SUM(credit) FROM t GROUP BY status`],
      ['... behind SUM(DISTINCT)', `SELECT SUM(DISTINCT c.credit) FROM ${JOIN}`],
      ['... with a CTE that is not one row per key', `WITH t AS (SELECT link_1, status FROM step_2 GROUP BY link_1, status) SELECT SUM(c.credit) FROM step_3 c JOIN t ON t.link_1 = c.link_1`],
    ])('refuses %s', (_name, sql) => {
      expect(two(sql)).toMatch(/more than once|repeated|could not be checked/);
    });

    it('refuses a sum or an average of averages', () => {
      expect(two(`SELECT c.name, AVG(o.avg_amount) FROM ${JOIN} GROUP BY c.name`)).toMatch(/step_2\.avg_amount.*cannot be aggregated again/);
      expect(two(`SELECT c.name, SUM(o.total) FROM ${JOIN} GROUP BY c.name`)).toBeNull();
      expect(two(`WITH t AS (SELECT link_1, SUM(amount) / COUNT(*) AS r FROM step_2 GROUP BY 1) SELECT AVG(t.r) FROM t JOIN step_3 c ON c.link_1 = t.link_1`)).toMatch(/cannot be aggregated again/);
    });

    it('refuses the measure of either side when both have several rows per key', () => {
      const many = { ...CUSTOMERS, unique: [] };
      expect(checkCombineJoins(`SELECT SUM(o.amount) FROM ${JOIN}`, [ORDERS, many], links.slice(0, 1))).toMatch(/step_|more than once/);
      expect(checkCombineJoins(`SELECT COUNT(*) FROM ${JOIN}`, [ORDERS, many], links.slice(0, 1))).toMatch(/more than once/);
    });
  });

  it('follows a chain of three tables, each on its own key', () => {
    const chain = `${JOIN} JOIN step_4 r ON r.link_2 = c.link_2`;
    expect(three(`SELECT r.region, SUM(o.amount) FROM ${chain} GROUP BY r.region`)).toBeNull();
    expect(three(`SELECT r.region, SUM(c.credit) FROM ${chain} GROUP BY r.region`)).toMatch(/more than once/);
    expect(three(`SELECT r.region, SUM(o.amount) FROM ${JOIN} JOIN step_4 r ON r.link_2 = o.link_1 GROUP BY r.region`)).toMatch(/not a join key/);
  });
});
