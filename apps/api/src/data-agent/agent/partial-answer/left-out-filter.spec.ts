import { conditionsOf, filtersOnlyWhatIsKnown, type KnownFilters, measuresOf, shownFields } from './left-out-filter';
import type { PartialAnswer } from './partial-answer';

/** A left-out filter is never replaced by another one without the question saying so (BF.6, #1233). */

const values = (sql: string) => conditionsOf(sql, 'postgresql')?.map((c) => `${c.kind}:${c.value}`) ?? null;

describe('conditionsOf', () => {
  it.each<[string, string, string[]]>([
    ['WHERE', "SELECT a FROM s.t WHERE b = 'x' AND n > 10", ['text:x', 'number:10']],
    ['HAVING', 'SELECT a FROM s.t GROUP BY a HAVING SUM(n) > 5', ['number:5']],
    ['JOIN', "SELECT 1 FROM s.t JOIN s.u ON t.id = u.id AND u.k = 'vip'", ['text:vip']],
    ['a CTE and a subquery', "WITH c AS (SELECT a FROM s.t WHERE b = 'x') SELECT a FROM c WHERE a IN (SELECT a FROM s.u WHERE n = 3)", ['text:x', 'number:3', 'other:subquery']],
    ['both sides of a UNION', "SELECT a FROM s.t WHERE b = 'x' UNION ALL SELECT a FROM s.t WHERE b = 'y'", ['text:x', 'text:y']],
    ['CASE WHEN', "SELECT SUM(CASE WHEN b = 'x' THEN n ELSE 0 END) FROM s.t", ['text:x']],
    ['a list and a range', "SELECT a FROM s.t WHERE b IN ('x', 'y') AND n BETWEEN 1 AND 2", ['text:x', 'text:y', 'number:1', 'number:2']],
    ['a boolean, and a column alone', 'SELECT a FROM s.t WHERE active = TRUE AND vip', ['boolean:true', 'boolean:true']],
    ['nothing outside conditions', "SELECT 'label' AS a, ROUND(n, 2) FROM s.t ORDER BY 1", []],
    ['a cut', 'SELECT a FROM s.t ORDER BY 1 LIMIT 10', ['limit:10']],
    ['a comparison outside conditions', "SELECT a = 'x' FROM s.t", ['text:x']],
    ['a join on two columns', 'SELECT 1 FROM s.t t JOIN s.u u ON t.id = u.t_id', []],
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

describe('a stand-in without a value', () => {
  const statement = (sql: string, asked: string, dialect: 'postgresql' | 'snowflake' | 'sqlserver' = 'postgresql') => {
    const conditions = conditionsOf(sql, dialect);
    return conditions !== null && filtersOnlyWhatIsKnown(conditions, { ...PARTIAL, asked }, { values: [], planFilters: [], timeWindow: null, measures: ['amount'] });
  };
  const PLAIN = 'Revenue by region of clients with a gold loyalty tier';
  const TOTAL = 'SELECT o.region_id, SUM(o.amount) AS revenue FROM s.orders o';
  const GROUP = 'GROUP BY o.region_id';

  it.each([
    ['an average', `${TOTAL} WHERE o.amount > (SELECT AVG(amount) FROM s.orders) ${GROUP}`],
    ['two columns', `${TOTAL} WHERE o.amount > o.quantity ${GROUP}`],
    ['two columns of one table that are equal', `${TOTAL} WHERE o.bill_to = o.ship_to ${GROUP}`],
    ['two aggregates', `${TOTAL} ${GROUP} HAVING SUM(o.amount) > AVG(o.amount)`],
    ['EXISTS', `${TOTAL} WHERE EXISTS (SELECT 1 FROM s.members m WHERE m.id = o.client_id) ${GROUP}`],
    ['IN a list of another table', `${TOTAL} WHERE o.client_id IN (SELECT id FROM s.members) ${GROUP}`],
    ['IS NOT NULL', `${TOTAL} WHERE o.member_since IS NOT NULL ${GROUP}`],
    ['a function', `${TOTAL} WHERE is_member(o.client_id) ${GROUP}`],
    ['a value of a CTE', `WITH p AS (SELECT 1000 AS lim) ${TOTAL} CROSS JOIN p WHERE o.amount > p.lim ${GROUP}`],
    ['a value of a CTE through another', `WITH p AS (SELECT 1000 AS lim), q AS (SELECT lim AS cut FROM p) ${TOTAL} CROSS JOIN q WHERE o.amount > q.cut ${GROUP}`],
    ['a join on a value of a CTE', `WITH p AS (SELECT 'vip' AS seg) ${TOTAL} JOIN p ON p.seg = o.segment ${GROUP}`],
    ['a join on a list of values', `${TOTAL} JOIN (VALUES ('vip')) AS v(seg) ON v.seg = o.segment ${GROUP}`],
    ['an average of a CTE', `WITH a AS (SELECT AVG(amount) AS mean FROM s.orders) ${TOTAL} CROSS JOIN a WHERE o.amount > a.mean ${GROUP}`],
    ['the largest of a CTE', `WITH a AS (SELECT MAX(amount) AS most FROM s.orders) ${TOTAL} JOIN a ON a.most = o.amount ${GROUP}`],
    ['a cut', `${TOTAL} ${GROUP} ORDER BY revenue DESC LIMIT 10`],
    ['a cut in a CTE', `WITH c AS (SELECT id FROM s.clients ORDER BY points DESC LIMIT 100) ${TOTAL} JOIN c ON c.id = o.client_id ${GROUP}`],
    ['a rank', `SELECT * FROM (SELECT o.region_id, ROW_NUMBER() OVER (ORDER BY o.amount DESC) AS rn FROM s.orders o) x WHERE x.rn <= 10`],
    ['the first row of each', `SELECT DISTINCT ON (o.region_id) o.region_id, o.amount FROM s.orders o ORDER BY o.region_id, o.amount DESC`],
    ['a query taken away', `SELECT o.client_id FROM s.orders o EXCEPT SELECT m.id FROM s.members m`],
    ['today', `${TOTAL} WHERE o.valid_until >= CURRENT_DATE ${GROUP}`],
    ['IF', `SELECT SUM(IF(o.points > 5, o.amount, 0)) FROM s.orders o`],
  ])('is refused: %s', (_what, sql) => expect(statement(sql, PLAIN)).toBe(false));

  it('ends for a column of a subquery that is made from one of the same name', () => {
    expect(statement('WITH c AS (SELECT o.id, NOT o.vip AS vip FROM s.orders o) SELECT COUNT(*) FROM c WHERE c.vip', PLAIN)).toBe(false);
    expect(statement('WITH c AS (SELECT o.id, o.amount + 1 AS amount FROM s.orders o) SELECT COUNT(*) FROM c WHERE c.amount > c.amount', PLAIN)).toBe(false);
    expect(statement(`WITH a AS (SELECT o.id AS b FROM s.orders o), d AS (SELECT a.b AS id FROM a) SELECT COUNT(*) FROM d WHERE d.id`, PLAIN)).toBe(false);
  });

  it.each([
    ['NOT', 'WITH t AS (SELECT id, NOT active AS active FROM s.c) SELECT id FROM t WHERE active'],
    ['AND', 'WITH t AS (SELECT id, active AND vip AS active FROM s.c) SELECT id FROM t WHERE active'],
    ['CASE', 'WITH t AS (SELECT id, CASE WHEN active THEN true ELSE false END AS active FROM s.c) SELECT id FROM t WHERE active'],
    ['two that define each other', 'WITH a AS (SELECT id, y AND z AS x FROM s.c), b AS (SELECT id, x OR z AS y FROM a) SELECT id FROM b WHERE y'],
  ])('ends for a boolean made from a column of the same name: %s', (_what, sql) => {
    const conditions = conditionsOf(sql, 'postgresql');
    expect(conditions?.some((c) => c.kind === 'boolean')).toBe(true);
    expect(statement(sql, PLAIN)).toBe(false);
  });

  it('gives up on a statement that is too much to read', () => {
    const level = (k: number) => `t${k} AS (SELECT ${[0, 1, 2, 3].map((i) => `${[0, 1, 2, 3].map((j) => `c${k - 1}_${j}`).join(' + ')} AS c${k}_${i}`).join(', ')} FROM t${k - 1})`;
    const sql = `WITH t0 AS (SELECT ${[0, 1, 2, 3].map((i) => `v${i} + 1 AS c0_${i}`).join(', ')} FROM s.c), ${Array.from({ length: 13 }, (_, k) => level(k + 1)).join(', ')} SELECT 1 FROM t13 WHERE c13_0 > 5`;
    const from = performance.now();
    expect(conditionsOf(sql, 'postgresql')).toBeNull();
    expect(performance.now() - from).toBeLessThan(2000);
  });

  it('is refused: TOP and QUALIFY', () => {
    expect(statement(`SELECT TOP 10 o.region_id FROM s.orders o ORDER BY o.amount DESC`, PLAIN, 'sqlserver')).toBe(false);
    expect(statement(`SELECT o.region_id FROM s.orders o QUALIFY ROW_NUMBER() OVER (ORDER BY o.amount) <= 10`, PLAIN, 'snowflake')).toBe(false);
  });

  const TOP = 'Top 10 regions by revenue of clients with a gold loyalty tier';
  it.each([
    ['a cut the question asks for', `${TOTAL} ${GROUP} ORDER BY revenue DESC LIMIT 10`, TOP],
    ['a rank it asks for', `SELECT * FROM (SELECT o.region_id, ROW_NUMBER() OVER (ORDER BY o.amount DESC) AS rn FROM s.orders o) x WHERE x.rn <= 10`, TOP],
    ['the highest', `${TOTAL} ${GROUP} ORDER BY revenue DESC LIMIT 1`, 'The region with the highest revenue of clients with a gold loyalty tier'],
    ['more than the average', `${TOTAL} WHERE o.amount > (SELECT AVG(amount) FROM s.orders) ${GROUP}`, 'Revenue by region of orders above average, clients with a gold loyalty tier'],
    ['a period of a CTE', `WITH p AS (SELECT DATE '2025-01-01' AS since) ${TOTAL} CROSS JOIN p WHERE o.day >= p.since ${GROUP}`, QUESTION],
    ['a value that is not empty in what is added up or grouped', `${TOTAL} WHERE o.amount IS NOT NULL AND o.region_id IS NOT NULL ${GROUP}`, PLAIN],
    ['joins between CTEs', `WITH a AS (SELECT o.region_id, SUM(o.amount) AS revenue FROM s.orders o GROUP BY 1) SELECT r.name, a.revenue FROM a JOIN s.regions r ON a.region_id = r.id`, PLAIN],
  ])('is accepted: %s', (_what, sql, asked) => expect(statement(sql, asked)).toBe(true));

  it.each([
    ['another column', `${TOTAL} ${GROUP} ORDER BY AVG(o.points) DESC LIMIT 10`],
    ['another column that is shown', `SELECT o.region_id, SUM(o.amount) AS revenue, AVG(o.points) AS points FROM s.orders o ${GROUP} ORDER BY points DESC LIMIT 10`],
    ['another column by its place', `SELECT o.region_id, AVG(o.points) FROM s.orders o ${GROUP} ORDER BY 2 DESC LIMIT 10`],
    ['what the rows are grouped by', `${TOTAL} ${GROUP} ORDER BY o.region_id LIMIT 10`],
    ['nothing', `${TOTAL} ${GROUP} LIMIT 10`],
    ['another column, in a CTE', `WITH c AS (SELECT id FROM s.clients ORDER BY points DESC LIMIT 10) ${TOTAL} JOIN c ON c.id = o.client_id ${GROUP}`],
    ['another column, after a UNION', `${TOTAL} ${GROUP} UNION ALL ${TOTAL} ${GROUP} ORDER BY points LIMIT 10`],
    ['another column, in a rank', `SELECT x.region_id, x.rn FROM (SELECT o.region_id, ROW_NUMBER() OVER (ORDER BY o.points DESC) AS rn FROM s.orders o) x WHERE x.rn <= 10`],
    ['a count that is not shown', `${TOTAL} ${GROUP} ORDER BY COUNT(*) DESC LIMIT 10`],
  ])('the first rows are refused in the order of %s', (_what, sql) => expect(statement(sql, TOP)).toBe(false));

  it.each([
    ['the measure', `${TOTAL} ${GROUP} ORDER BY SUM(o.amount) DESC, o.region_id LIMIT 10`],
    ['the measure by its place', `${TOTAL} ${GROUP} ORDER BY 2 DESC LIMIT 10`],
    ['the measure of a CTE', `WITH t AS (${TOTAL} ${GROUP}) SELECT t.region_id, t.revenue FROM t ORDER BY t.revenue DESC LIMIT 10`],
  ])('and accepted in the order of %s', (_what, sql) => expect(statement(sql, TOP)).toBe(true));

  it('in the order of a column the question names, or of a count it shows', () => {
    expect(statement(`SELECT o.region_id, SUM(o.points) AS points FROM s.orders o ${GROUP} ORDER BY 2 DESC LIMIT 10`, 'Top 10 regions by points of clients with a gold loyalty tier')).toBe(true);
    const counted = conditionsOf(`SELECT o.region_id, COUNT(*) AS n FROM s.orders o ${GROUP} ORDER BY COUNT(*) DESC LIMIT 10`, 'postgresql')!;
    expect(filtersOnlyWhatIsKnown(counted, { ...PARTIAL, asked: 'Top 10 regions by orders' }, { values: [], planFilters: [], timeWindow: null })).toBe(true);
  });

  describe('a calculation', () => {
    const shows = (expression: string, asked = PLAIN) => statement(`SELECT o.region_id, ${expression} AS revenue FROM s.orders o JOIN s.clients c ON c.id = o.client_id ${GROUP}`, asked);

    it.each([
      'SUM(o.amount * c.is_vip)',
      'SUM(o.amount * c.is_vip::int)',
      'SUM(GREATEST(o.amount - 1000, 0))',
      'SUM(GREATEST(o.amount, 0))',
      'SUM(LEAST(o.amount, c.cap))',
      'SUM(NULLIF(o.amount, c.floor))',
      'SUM(o.amount - 1000)',
      'SUM(o.amount) - SUM(c.vip_amount)',
      'SUM(o.amount) * MAX(c.is_vip)',
      'SUM(COALESCE(c.vip_amount, o.amount))',
      'SUM(o.amount * EXTRACT(YEAR FROM c.since))',
      'SUM(o.amount % 7)',
      'SUM(CASE WHEN o.region_id = o.region_id THEN o.amount * c.score END)',
    ])('that puts something else in is refused: %s', (expression) => expect(shows(expression)).toBe(false));

    it('nor in a CTE', () => {
      expect(statement(`WITH t AS (SELECT o.region_id, o.amount * o.is_vip AS amount FROM s.orders o) SELECT t.region_id, SUM(t.amount) AS revenue FROM t GROUP BY t.region_id`, PLAIN)).toBe(false);
    });

    it('nor by a condition in IF', () => {
      const conditions = conditionsOf('SELECT SUM(IFF(o.vip, o.amount, NULL)) FROM s.orders o', 'snowflake')!;
      expect(filtersOnlyWhatIsKnown(conditions, { ...PARTIAL, asked: PLAIN }, { values: [], planFilters: [], timeWindow: null, measures: ['amount'] })).toBe(false);
    });

    it.each([
      'SUM(o.amount)',
      'ROUND(SUM(o.amount) / 1000, 2)',
      'SUM(COALESCE(o.amount, 0))',
      'SUM(o.amount) / NULLIF(COUNT(DISTINCT o.id), 0)',
      '100.0 * SUM(o.amount) / SUM(SUM(o.amount)) OVER ()',
      'SUM(o.amount) / NULLIF(LAG(SUM(o.amount)) OVER (ORDER BY o.region_id), 0) - 1',
    ])('of the measure alone is accepted: %s', (expression) => expect(shows(expression)).toBe(true));

    it('of the columns of the metric is accepted, and one the metric has as it is stored', () => {
      const pack = {
        datasets: [{ name: 'orders', source: 'shop.s.orders', yaml: 'name: orders\nfields:\n  - name: total\n    expression:\n      dialects:\n        - dialect: ANSI_SQL\n          expression: price + tax' }],
        metrics: [{ name: 'net_sales', expression: 'SUM(orders.quantity * orders.price * (1 - orders.discount))' }, { name: 'capped', expression: 'SUM(LEAST(orders.price, orders.cap))' }, { name: 'vip_sales', expression: 'SUM(orders.price * orders.vip)' }],
      } as any;
      const run = (expression: string, ...objects: string[]) => {
        const { columns, expressions } = measuresOf(pack, objects, 'postgresql');
        const conditions = conditionsOf(`SELECT ${expression} FROM s.orders o`, 'postgresql', { datasets: pack.datasets, formulas: expressions });
        return conditions !== null && filtersOnlyWhatIsKnown(conditions, { ...PARTIAL, asked: PLAIN }, { values: [], planFilters: [], timeWindow: null, measures: columns });
      };
      expect(run('SUM(o.quantity * o.price * (1 - o.discount))', 'net_sales')).toBe(true);
      expect(run('SUM(o.price * o.quantity)', 'net_sales')).toBe(true);
      expect(run('SUM(LEAST(o.price, o.cap))', 'capped')).toBe(true);
      expect(run('SUM(LEAST(o.price, o.cap))', 'net_sales')).toBe(false);
      // A metric nobody asked for
      expect(run('SUM(o.price * o.vip)', 'net_sales')).toBe(false);
      expect(run('SUM(o.price + o.tax)', 'orders.total')).toBe(true);
    });
  });

  describe('two columns that are equal', () => {
    const datasets = [{ name: 'orders', source: 'shop.s.orders' }, { name: 'clients', source: 'shop.s.clients' }, { name: 'regions', source: 'shop.s.regions' }];
    const relationships = [
      { fromDataset: 'orders', toDataset: 'clients', fromColumns: ['client_id'], toColumns: ['id'] },
      { fromDataset: 'orders', toDataset: 'regions', fromColumns: ['region_id'], toColumns: ['id'] },
      { fromDataset: 'clients', toDataset: 'regions', fromColumns: ['home_region_id'], toColumns: ['id'] },
    ];
    const reads = (sql: string) => conditionsOf(sql, 'postgresql', { datasets, relationships })?.map((c) => `${c.kind}:${c.value}`);
    const FROM = 'SELECT COUNT(*) FROM s.orders o JOIN s.clients c ON o.client_id = c.id';

    it.each([
      ['a declared join', FROM],
      ['one written in WHERE', 'SELECT COUNT(*) FROM s.orders o, s.clients c WHERE c.id = o.client_id'],
      ['two keys of one table', 'SELECT COUNT(*) FROM s.orders o JOIN s.clients c ON o.region_id = c.home_region_id'],
      ['the key of a CTE', 'WITH t AS (SELECT client_id FROM s.orders GROUP BY 1) SELECT COUNT(*) FROM t JOIN s.clients c ON t.client_id = c.id'],
      ['the renamed key of a CTE', 'WITH t AS (SELECT client_id AS cid FROM s.orders GROUP BY 1) SELECT COUNT(*) FROM t JOIN s.clients c ON t.cid = c.id'],
      ['the same column of two CTEs', 'WITH a AS (SELECT city FROM s.clients GROUP BY 1), b AS (SELECT city FROM s.clients GROUP BY 1) SELECT COUNT(*) FROM a JOIN b ON a.city = b.city'],
    ])('are a join: %s', (_what, sql) => expect(reads(sql)).toEqual([]));

    it.each([
      ['columns of no relationship', `${FROM} WHERE o.ship_country = c.country`],
      ['a pair of no relationship', `${FROM} AND o.owner_id = c.manager_id`],
      ['a column of a CTE that is no key', 'WITH t AS (SELECT owner_id FROM s.orders GROUP BY 1) SELECT COUNT(*) FROM t JOIN s.clients c ON t.owner_id = c.manager_id'],
      ['a table of no dataset', 'SELECT COUNT(*) FROM s.orders o JOIN s.members m ON o.client_id = m.id'],
    ])('are a condition: %s', (_what, sql) => expect(reads(sql)).toEqual(['other:columns']));
  });

  it('a cut is not asked for by another number, nor by a word that says the left-out attribute', () => {
    const cut = (n: number) => `${TOTAL} ${GROUP} ORDER BY revenue DESC LIMIT ${n}`;
    expect(statement(cut(20), TOP)).toBe(false);
    const highest = { ...PARTIAL, phrases: ['highest loyalty tier'], asked: 'Revenue by region of clients with the highest loyalty tier' };
    expect(filtersOnlyWhatIsKnown(conditionsOf(cut(10), 'postgresql')!, highest, { values: [], planFilters: [], timeWindow: null })).toBe(false);
    const loose = { ...PARTIAL, phrases: ['loyalty tier'], asked: 'Revenue by region of clients with the highest loyalty tier' };
    expect(filtersOnlyWhatIsKnown(conditionsOf(cut(10), 'postgresql')!, loose, { values: [], planFilters: [], timeWindow: null })).toBe(false);
  });
});

describe('the same thing written another way', () => {
  const today = '2026-12-27';
  const says = (asked: string, condition: string, dialect: 'postgresql' | 'snowflake' = 'postgresql') => {
    const conditions = conditionsOf(`SELECT SUM(o.amount) FROM s.orders o WHERE ${condition}`, dialect, { today });
    return conditions !== null && filtersOnlyWhatIsKnown(conditions, { ...PARTIAL, asked: `Revenue ${asked} of clients with a gold loyalty tier` }, { values: [], planFilters: [], timeWindow: null, today });
  };

  it.each<[string, string]>([
    ['over 10k', 'o.amount > 10000'],
    ['over 1 million', 'o.amount > 1000000'],
    ['over 1.5 million', 'o.amount > 1500000'],
    ['de más de 2 millones', 'o.amount > 2000000'],
    ['de diez mil', 'o.amount > 10000'],
    ['with more than ten lines', 'o.lines > 10'],
    ['last year', 'EXTRACT(YEAR FROM o.day) = EXTRACT(YEAR FROM CURRENT_DATE) - 1'],
    ['last year', "DATE_TRUNC('year', o.day) = DATE_TRUNC('year', CURRENT_DATE) - INTERVAL '1 year'"],
    ['in the first half of 2025', 'EXTRACT(MONTH FROM o.day) <= 6 AND EXTRACT(YEAR FROM o.day) = 2025'],
    ['in Q2 2025', 'EXTRACT(MONTH FROM o.day) BETWEEN 4 AND 6'],
    ['in Q2 2025', 'EXTRACT(QUARTER FROM o.day) = 2'],
    ['del segundo trimestre de 2025', 'EXTRACT(MONTH FROM o.day) BETWEEN 4 AND 6'],
    ['in the last 30 days', 'o.day >= CURRENT_DATE - 30'],
    ['de los últimos 3 meses', "o.day >= CURRENT_DATE - INTERVAL '3 months'"],
  ])('%s: %s', (asked, condition) => expect(says(asked, condition)).toBe(true));

  it('DATEADD', () => {
    expect(says('in the last 90 days', 'o.day >= DATEADD(day, -90, CURRENT_DATE())', 'snowflake')).toBe(true);
    expect(says('in the last 90 days', 'o.day >= DATEADD(day, -30, CURRENT_DATE())', 'snowflake')).toBe(false);
  });

  it.each<[string, string]>([
    ['over 10k', 'o.amount > 10'],
    ['over 10k', 'o.amount > 100000'],
    ['in the first half of 2025', 'EXTRACT(MONTH FROM o.day) >= 7'],
    ['in Q2 2025', 'EXTRACT(MONTH FROM o.day) = 9'],
    ['in Q2 2025', 'o.points BETWEEN 4 AND 6'],
    ['last year', 'EXTRACT(YEAR FROM o.day) = EXTRACT(YEAR FROM CURRENT_DATE) - 5'],
    ['by region', 'o.day >= CURRENT_DATE'],
  ])('but not %s: %s', (asked, condition) => expect(says(asked, condition)).toBe(false));
});

describe('an expression of the semantic model', () => {
  const datasets = [{ name: 'orders', source: 'shop.s.orders' }, { name: 'clients', source: 'shop.s.clients' }];
  const expression = "SUM(CASE WHEN orders.status <> 'cancelled' THEN orders.amount END)";
  const left = (sql: string, stored = expression) => conditionsOf(sql, 'postgresql', { datasets, expressions: [{ dataset: null, expression: stored }] })?.map((c) => c.value);

  it('is left alone when the statement has it as it is stored', () => {
    expect(left("SELECT SUM(CASE WHEN o.status <> 'cancelled' THEN o.amount END) FROM s.orders o")).toEqual([]);
    expect(left("SELECT o.region_id FROM s.orders o GROUP BY 1 HAVING SUM(CASE WHEN o.status <> 'cancelled' THEN o.amount END) > 5")).toEqual(['5']);
  });

  it.each([
    ['another value', "SELECT SUM(CASE WHEN o.status <> 'returned' THEN o.amount END) FROM s.orders o"],
    ['another table', "SELECT SUM(CASE WHEN o.status <> 'cancelled' THEN o.amount END) FROM s.clients o"],
    ['only its condition', "SELECT SUM(o.amount) FROM s.orders o WHERE o.status <> 'cancelled'"],
  ])('is checked with %s', (_what, sql) => expect(left(sql)).toHaveLength(1));

  it('a field that is a condition never explains a filter', () => {
    expect(left("SELECT SUM(o.amount) FROM s.orders o WHERE o.segment = 'vip'", "orders.segment = 'vip'")).toEqual(['vip']);
  });
});

describe('shownFields: the fields of the data a statement returns under their own names', () => {
  const field = (...names: string[]) => `fields:\n${names.map((n) => `  - name: ${n}`).join('\n')}`;
  const pack = { datasets: [{ name: 'clients', source: 'shop.s.clients', yaml: field('id', 'name', 'city') }, { name: 'regions', source: 'shop.s.regions', yaml: field('id', 'country') }] } as any;
  const shown = (sql: string) => shownFields({ sql, expectedColumns: ['name', 'id', 'city'] } as any, pack, 'postgresql');

  it('reads the statement, never what the model says of it', () => {
    expect(shown('SELECT c.name, c.city AS city, r.country AS place FROM s.clients c JOIN s.regions r ON r.id = c.region_id')).toEqual(['name', 'city']);
    expect(shown('SELECT COUNT(*) FROM s.clients c')).toEqual([]);
    expect(shown("SELECT COUNT(*) FROM s.clients c WHERE c.name = 'x'")).toEqual([]);
    expect(shown('SELECT c.state AS name FROM s.clients c')).toEqual([]);
    expect(shown('WITH t AS (SELECT state AS name FROM s.clients) SELECT t.name FROM t')).toEqual([]);
    // A field of two datasets, and a statement that cannot be read
    expect(shown('SELECT c.id FROM s.clients c')).toEqual([]);
    expect(shown('SELECT c.name FROM FROM')).toEqual([]);
  });
});
