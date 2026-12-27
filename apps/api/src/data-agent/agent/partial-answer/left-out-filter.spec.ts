import { conditionsOf, filtersOnlyWhatIsKnown, type KnownFilters } from './left-out-filter';
import type { PartialAnswer } from './partial-answer';

/** A left-out filter is never replaced by another one without the question saying so (BF.6, #1233). */

const values = (sql: string) => conditionsOf(sql, 'postgresql')?.map((c) => `${c.kind}:${c.value}`) ?? null;

describe('conditionsOf', () => {
  it.each<[string, string, string[]]>([
    ['WHERE', "SELECT a FROM s.t WHERE b = 'x' AND n > 10", ['text:x', 'number:10']],
    ['HAVING', 'SELECT a FROM s.t GROUP BY a HAVING SUM(n) > 5', ['number:5']],
    ['JOIN', "SELECT 1 FROM s.t JOIN s.u ON t.id = u.id AND u.k = 'vip'", ['text:vip']],
    ['a CTE and a subquery', "WITH c AS (SELECT a FROM s.t WHERE b = 'x') SELECT a FROM c WHERE a IN (SELECT a FROM s.u WHERE n = 3)", ['text:x', 'number:3']],
    ['both sides of a UNION', "SELECT a FROM s.t WHERE b = 'x' UNION ALL SELECT a FROM s.t WHERE b = 'y'", ['text:x', 'text:y']],
    ['CASE WHEN', "SELECT SUM(CASE WHEN b = 'x' THEN n ELSE 0 END) FROM s.t", ['text:x']],
    ['a list and a range', "SELECT a FROM s.t WHERE b IN ('x', 'y') AND n BETWEEN 1 AND 2", ['text:x', 'text:y', 'number:1', 'number:2']],
    ['a boolean, and a column alone', 'SELECT a FROM s.t WHERE active = TRUE AND vip', ['boolean:true', 'boolean:true']],
    ['nothing outside conditions', "SELECT 'label' AS a, ROUND(n, 2) FROM s.t ORDER BY 1 LIMIT 10", []],
    ['a value of an earlier step', 'SELECT a FROM s.t WHERE id IN ({{step1.id}})', []],
  ])('reads %s', (_what, sql, expected) => {
    const read = values(sql)?.map((v) => v.toLowerCase());
    expect(read?.sort()).toEqual([...expected].sort());
  });

  it('is null when the statement cannot be read for certain', () => {
    expect(conditionsOf('SELECT FROM WHERE', 'postgresql')).toBeNull();
    expect(conditionsOf('SELECT 1', null)).toBeNull();
  });
});

const QUESTION = 'Revenue in 2025 by region of clients in Quito with a gold loyalty tier';
const PARTIAL: PartialAnswer = {
  gaps: [{ kind: 'attribute', name: 'Client.tier', displayName: 'Client · Loyalty tier', definition: null, leftOut: 'filter' }],
  phrases: ['gold loyalty tier'],
  known: ['revenue', 'region', 'clients', 'Quito'],
  things: ['revenue', 'region', 'clients'],
  asked: QUESTION,
};
const ok = (condition: string, known: Partial<KnownFilters> = {}, asked = QUESTION) => {
  const conditions = conditionsOf(`SELECT SUM(o.amount) FROM s.orders o WHERE ${condition}`, 'postgresql');
  return conditions !== null && filtersOnlyWhatIsKnown(conditions, { ...PARTIAL, asked }, { values: [], planFilters: [], timeWindow: null, ...known });
};

describe('filtersOnlyWhatIsKnown', () => {
  it.each([
    ['a value of the question', "o.city = 'Quito'"],
    ['the year asked', "o.day >= '2025-01-01' AND o.day < '2026-01-01'"],
    ['the year as a number', 'EXTRACT(YEAR FROM o.day) = 2025'],
    ['a unit of a date', "DATE_TRUNC('year', o.day) = '2025-01-01'"],
  ])('accepts %s', (_what, condition) => expect(ok(condition)).toBe(true));

  it.each([
    ['a text nobody said', "o.name = 'VIP'"],
    ['a number nobody said', 'o.amount > 1000'],
    ['the value that was left out', "o.name = 'gold'"],
    ['a boolean', 'o.is_member = TRUE'],
    ['a boolean column alone', 'o.is_member'],
    ['another year', "o.day >= '2019-01-01'"],
    ['a proxy inside a subquery', 'o.id IN (SELECT id FROM s.x WHERE points > 500)'],
    ['a proxy beside a known value', "o.city = 'Quito' AND o.amount > 1000"],
  ])('refuses %s', (_what, condition) => expect(ok(condition)).toBe(false));

  it('accepts a stored value the question matched, unless a left-out word matched it', () => {
    expect(ok("o.region = 'R-07'", { values: [{ phrase: 'Quito', value: 'R-07' }] })).toBe(true);
    expect(ok("o.name = 'GLD'", { values: [{ phrase: 'gold', value: 'GLD' }] })).toBe(false);
  });

  it('accepts a filter of the plan only when it says something of the question', () => {
    expect(ok("o.place = 'Quito city'", { planFilters: ['place is Quito city'] })).toBe(true);
    expect(ok('o.amount > 1000', { planFilters: ['revenue over 1000'] })).toBe(false);
    expect(ok("o.name = 'VIP'", { planFilters: ['loyalty tier is VIP'] })).toBe(false);
  });

  it('accepts a period only when one was asked for', () => {
    expect(ok("o.day >= CURRENT_DATE - INTERVAL '3 months'", {}, 'Revenue of the last 3 months of clients with a gold loyalty tier')).toBe(true);
    expect(ok("o.day >= '2025-01-01'", {}, 'Revenue of clients with a gold loyalty tier')).toBe(false);
    expect(ok('EXTRACT(MONTH FROM o.day) = 3', {}, 'Revenue in March 2025 of clients with a gold loyalty tier')).toBe(true);
    expect(ok('EXTRACT(MONTH FROM o.day) = 4', {}, 'Revenue in March 2025 of clients with a gold loyalty tier')).toBe(false);
  });

  it('accepts a boolean whose column the question names', () => {
    expect(ok('o.active = TRUE', {}, 'Revenue of active clients with a gold loyalty tier')).toBe(true);
  });
});
