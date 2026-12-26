/** QU.2 (#1053): whether a statement calculates more than its metrics. */
import { hasExtraCalculation } from '../extra-calculation';

const REVENUE = 'SUM(order_items.amount)';
const RATIO = 'SUM(order_items.amount) / NULLIF(SUM(order_items.quantity), 0)';
const SHIPPED = "SUM(CASE WHEN orders.status = 'shipped' THEN order_items.amount END)";

describe('hasExtraCalculation (QU.2)', () => {
  it.each([
    ['the metric with an alias and a key', `SELECT c.region, SUM(oi.amount) AS revenue FROM t oi GROUP BY 1`, [REVENUE]],
    ['the metric rounded and defaulted', `SELECT ROUND(COALESCE(SUM(oi.amount), 0), 2) FROM t oi`, [REVENUE]],
    ['a ratio of several aggregates', `SELECT SUM(oi.amount) / NULLIF(SUM(oi.quantity), 0) AS p FROM t oi`, [RATIO]],
    ['a ratio beside one of its parts that is a metric', `SELECT SUM(oi.amount), SUM(oi.amount) / NULLIF(SUM(oi.quantity), 0) FROM t oi`, [REVENUE, RATIO]],
    ['the CASE of the metric', `SELECT SUM(CASE WHEN o.status = 'shipped' THEN oi.amount END) FROM t o`, [SHIPPED]],
    ['the metric through a CTE', `WITH x AS (SELECT SUM(oi.amount) AS r FROM t oi) SELECT r FROM x`, [REVENUE]],
    ['every column of a subquery', `SELECT * FROM (SELECT SUM(oi.amount) AS r FROM t oi) s`, [REVENUE]],
  ])('finds none in %s', (_case, sql, formulas) => {
    expect(hasExtraCalculation({ sql }, formulas.map((f) => ({ sql: f })))).toBe(false);
  });

  it.each([
    ['another count', `SELECT SUM(oi.amount), COUNT(DISTINCT o.id) FROM t`, [REVENUE]],
    ['a number times a sum', `SELECT 100 * SUM(oi.quantity), SUM(oi.amount) FROM t`, [REVENUE]],
    ['a number times the metric', `SELECT 100 * SUM(oi.amount) FROM t`, [REVENUE]],
    ['another literal in the CASE of the metric', `SELECT SUM(CASE WHEN o.status = 'returned' THEN oi.amount END) FROM t`, [SHIPPED]],
    ['a window', `SELECT SUM(oi.amount), SUM(SUM(oi.amount)) OVER () FROM t`, [REVENUE]],
    ['a rank by the metric', `SELECT SUM(oi.amount), RANK() OVER (ORDER BY SUM(oi.amount)) FROM t`, [REVENUE]],
    ['a filtered metric', `SELECT SUM(oi.amount) FILTER (WHERE o.status = 'x') FROM t`, [REVENUE]],
    ['a calculation in a CTE', `WITH x AS (SELECT AVG(oi.amount) AS a FROM t) SELECT SUM(oi.amount), a FROM x`, [REVENUE]],
    ['an unknown function', `SELECT SUM(oi.amount), my_total(oi.quantity) FROM t`, [REVENUE]],
    ['a statement that cannot be read', `SELECT 'open`, [REVENUE]],
  ])('finds %s', (_case, sql, formulas) => {
    expect(hasExtraCalculation({ sql }, formulas.map((f) => ({ sql: f })))).toBe(true);
  });
});
