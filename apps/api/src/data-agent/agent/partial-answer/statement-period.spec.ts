import { keepsToAPeriod } from './statement-period';

/** A period is never left out without a word (BF.6, #1233): the statement has it, or the question is refused. */
describe('keepsToAPeriod', () => {
  const pack = { datasets: [{ name: 'orders', source: 'shop.s.orders', yaml: 'fields:\n  - name: placed\n    dimension:\n      is_time: true\n  - name: amount' }] } as any;
  const has = (sql: string, ...periods: string[]) => keepsToAPeriod([{ sql, dialect: 'postgresql' }], periods, { pack, today: '2026-12-27' });
  const sum = (rest = '') => `SELECT o.region_id, SUM(o.amount) FROM s.orders o ${rest} GROUP BY o.region_id`;

  it.each([
    ['a range', "WHERE o.day >= '2026-11-01' AND o.day < '2026-12-01'"],
    ['a day counted from today', "WHERE o.day >= CURRENT_DATE - INTERVAL '1 month'"],
    ['a part of a date', 'WHERE EXTRACT(YEAR FROM o.day) = 2025'],
    ['a column of a year', 'WHERE o.order_year = 2025'],
    ['a field the semantic model calls a time', "WHERE o.placed >= DATE '2026-11-01'"],
  ])('a condition on a date: %s', (_what, where) => {
    for (const period of ['last month', '2025', 'month']) expect(has(sum(where), period)).toBe(true);
  });

  it.each([
    ['none', ''],
    ['another column', 'WHERE o.amount > 2025'],
    ['only that there is a date', 'WHERE o.day IS NOT NULL'],
    ['two dates of each row', 'WHERE o.shipped_date > o.due_date'],
  ])('but not: %s', (_what, where) => {
    for (const period of ['last month', 'month']) expect(has(sum(where), period)).toBe(false);
  });

  it.each([
    "SELECT DATE_TRUNC('month', o.day) AS m, SUM(o.amount) FROM s.orders o GROUP BY DATE_TRUNC('month', o.day)",
    "SELECT DATE_TRUNC('month', o.day) AS m, SUM(o.amount) FROM s.orders o GROUP BY 1",
    "SELECT DATE_TRUNC('month', o.day) AS m, SUM(o.amount) FROM s.orders o GROUP BY m",
    'SELECT o.placed, SUM(o.amount) FROM s.orders o GROUP BY o.placed',
    "WITH t AS (SELECT DATE_TRUNC('month', o.day) AS m, o.amount FROM s.orders o) SELECT t.m, SUM(t.amount) FROM t GROUP BY t.m",
  ])('groups are enough for a unit of time, not for a span: %s', (sql) => {
    expect(has(sql, 'month')).toBe(true);
    expect(has(sql, 'last month')).toBe(false);
    expect(has(sql, '2025', 'month')).toBe(false);
  });

  it('one of the statements is enough; none that can be read is not', () => {
    const read = (...sqls: string[]) => keepsToAPeriod(sqls.map((sql) => ({ sql, dialect: 'postgresql' as const })), ['last month'], { pack });
    expect(read(sum(), sum("WHERE o.day >= '2026-11-01'"))).toBe(true);
    expect(read('SELECT FROM FROM')).toBe(false);
    expect(read()).toBe(false);
  });
});
