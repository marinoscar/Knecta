/**
 * QU.2 (#1053): the usage record of an answer, from metadata built by the real
 * `buildEvidence`. Spec: docs/specs/QUESTION-USAGE.md.
 */
import type { UsageElement } from '../usage.types';
import { answer, answerMetadata, baseSql, derive, FROM, MODEL } from './usage.fixture';

const REVENUE = 'SUM(oi.amount) AS revenue';
/** Revenue per the given keys, in the given SELECT expressions. */
const grouped = (select: string, groupBy: string, where = '') => `SELECT ${select}, ${REVENUE} ${FROM}${where} GROUP BY ${groupBy}`;
const MONTH = "date_trunc('month', o.order_date)";
const names = (elements: UsageElement[], kind: string) => elements.filter((e) => e.kind === kind).map((e) => `${e.name}${e.role ? `:${e.role}` : ''}`);

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('deriveAnswerUsage (QU.2)', () => {
  describe('a data answer in business terms', () => {
    it('describes a simple answer in full', () => {
      const usage = answer();
      expect(usage).toMatchObject({
        mode: 'standard',
        tier: 'simple',
        outcome: 'answer',
        cannotAnswerReason: null,
        durationMs: 1200,
        llmCalls: 3,
        tokensTotal: 120,
        evidenceSource: 'parsed_sql',
        statementCount: 1,
        patternStatus: 'complete',
        patternGaps: [],
        periodKind: 'stated',
        deriveVersion: 2,
      });
      expect(usage.pattern).toEqual({
        v: 1,
        metrics: ['revenue'],
        adaptedMetrics: [],
        groupBy: ['customers.region'],
        filters: [{ field: 'orders.status', op: '=' }],
        time: { field: 'orders.order_date', grain: 'month' },
        datasets: ['customers', 'order_items', 'orders'],
        relationships: ['items_order', 'order_customer'],
      });
      expect(usage.patternKey).toMatch(/^[0-9a-f]{64}$/);
      expect(usage.sqlFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(names(usage.elements, 'metric')).toEqual(['revenue:verbatim']);
      expect(names(usage.elements, 'relationship')).toEqual(['items_order', 'order_customer']);
      expect(names(usage.elements, 'field')).toEqual(
        expect.arrayContaining(['customers.region:group_by', 'orders.status:filter', 'orders.order_date:time', 'orders.id:other']),
      );
    });

    it('gives the same key to other wording, another period and other filter values', () => {
      const a = answer(baseSql(), {}, { question: 'revenue by region per month in 2024' });
      const b = answer(baseSql({ year: 2019, status: 'returned' }), { timeWindow: '2019' }, { question: 'Monthly sales for each region during 2019?' });
      expect(b.patternKey).toBe(a.patternKey);
      expect(b.pattern).toEqual(a.pattern);
    });

    it.each([
      ['by position', grouped(`c.region, ${MONTH} AS month`, '1, 2')],
      ['by alias', grouped(`c.region, ${MONTH} AS m`, 'c.region, m')],
      ['by expression, other order', grouped(`c.region, ${MONTH} AS m`, `${MONTH}, c.region`)],
      [
        'through a CTE',
        `WITH t AS (SELECT c.region AS r, ${MONTH} AS m, ${REVENUE} ${FROM} GROUP BY 1, 2) SELECT r, m, revenue FROM t ORDER BY revenue DESC`,
      ],
    ])('reads the group-by %s', (_case, sql) => {
      const usage = answer(sql);
      expect(usage.patternGaps).toEqual([]);
      expect(usage.pattern).toMatchObject({ groupBy: ['customers.region'], time: { field: 'orders.order_date', grain: 'month' } });
    });

    it('gives another group-by another key', () => {
      const byRegion = answer(grouped('c.region', 'c.region'));
      const bySegment = answer(grouped('c.segment', 'c.segment'));
      expect(bySegment.pattern?.groupBy).toEqual(['customers.segment']);
      expect(bySegment.patternKey).not.toBe(byRegion.patternKey);
    });

    it.each(['year', 'quarter', 'month', 'week', 'day', 'hour', 'raw'])('reads the time step %s', (grain) => {
      const key = grain === 'raw' ? 'o.order_date' : `date_trunc('${grain}', o.order_date)`;
      const usage = answer(grouped(`${key} AS t`, '1'));
      expect(usage.pattern?.time).toEqual({ field: 'orders.order_date', grain });
      expect(usage.pattern?.groupBy).toEqual([]);
      expect(usage.patternStatus).toBe('complete');
    });

    it.each([
      ['year', 'EXTRACT(YEAR FROM o.order_date)'],
      ['year', "date_part('year', o.order_date)"],
      ['year', 'YEAR(o.order_date)', 'mysql', 'snowflake', 'databricks', 'sqlserver'],
      ['day', 'o.order_date::date'],
      ['day', 'CAST(o.order_date AS date)', 'postgresql', 'sqlserver'],
      ['day', 'DATE(o.order_date)', 'postgresql', 'mysql'],
      ['day', 'TO_DATE(o.order_date)', 'snowflake'],
      ['month', "date_trunc('month', o.order_date)::date"],
      ['month', "TO_CHAR(o.order_date, 'YYYY-MM')", 'postgresql', 'snowflake'],
      ['month', "DATE_FORMAT(o.order_date, '%Y-%m')", 'mysql'],
      ['month', "DATE_FORMAT(o.order_date, 'yyyy-MM')", 'databricks'],
      ['month', "FORMAT(o.order_date, 'yyyy-MM')", 'sqlserver'],
      ['month', 'EXTRACT(YEAR FROM o.order_date), EXTRACT(MONTH FROM o.order_date)'],
      ['month', 'YEAR(o.order_date), MONTH(o.order_date)', 'mysql', 'snowflake', 'sqlserver'],
    ])('reads the time step %s in %s', (grain, key, ...dialects) => {
      for (const databaseType of dialects.length > 0 ? dialects : ['postgresql']) {
        const usage = answer(grouped(key, key), { databaseType });
        expect(usage).toMatchObject({ patternGaps: [], pattern: { time: { field: 'orders.order_date', grain }, groupBy: [] } });
        expect(usage.patternKey).toBe(answer(grouped(`date_trunc('${grain}', o.order_date) AS t`, '1')).patternKey);
      }
    });

    it.each([
      ['EXTRACT(MONTH FROM o.order_date)'],
      ['EXTRACT(DOW FROM o.order_date)'],
      ["TO_CHAR(o.order_date, 'MM')"],
      ["TO_CHAR(o.order_date, 'YYYY-MI')"],
      ["FORMAT(o.order_date, 'yyyy-mm')", 'sqlserver'],
      ["DATE_FORMAT(o.order_date, '%Y-%M')", 'mysql'],
      ['CAST(o.order_date AS time)'],
      ["date_trunc('day', o.order_date AT TIME ZONE 'UTC')"],
      ["date_trunc('month', o.order_date + INTERVAL '3 months')"],
    ])('says when the time step cannot be read: %s', (key, databaseType = 'postgresql') => {
      const usage = answer(grouped(key, key), { databaseType });
      expect(usage.patternStatus).toBe('partial');
      expect(usage.pattern?.time).toEqual({ field: 'orders.order_date', grain: null });
      expect(usage.patternGaps).toContain('grain_untyped');
    });

    it('keeps a condition on another date field, and only leaves the period out', () => {
      const where = " WHERE o.order_date >= '2024-01-01' AND o.ship_date IS NULL";
      const usage = answer(grouped(`${MONTH} AS m`, '1', where));
      expect(usage.pattern?.time).toEqual({ field: 'orders.order_date', grain: 'month' });
      expect(usage.pattern?.filters.map((f) => f.field)).toEqual(['orders.ship_date']);
      // A filter of the pattern, still a date among the elements
      expect(names(usage.elements, 'field')).toEqual(expect.arrayContaining(['orders.ship_date:time']));
      expect(names(usage.elements, 'field')).not.toContain('orders.ship_date:filter');
      expect(answer(grouped(`${MONTH} AS m`, '1', " WHERE o.order_date >= '2024-01-01'")).patternKey).not.toBe(usage.patternKey);
    });

    it('takes a filtered date as the time, without a step', () => {
      const usage = answer(`SELECT ${REVENUE} ${FROM} WHERE o.order_date >= '2024-01-01'`);
      expect(usage.pattern).toMatchObject({ time: { field: 'orders.order_date', grain: null }, filters: [], groupBy: [] });
      expect(usage.patternStatus).toBe('complete');
    });
  });

  describe('different questions stay apart', () => {
    const byRegion = (where: string) => grouped('c.region', '1', ` WHERE ${where}`);
    const period = answer(byRegion("o.ship_date >= '2024-01-01'"));

    it.each([
      ["o.ship_date = '2024-01-01'"],
      ["o.ship_date < '2025-01-01'"],
      ["o.ship_date <= '2025-01-01'"],
      ["o.ship_date > '2024-01-01'"],
      ["o.ship_date BETWEEN '2024-01-01' AND '2024-12-31'"],
      ["o.ship_date IN ('2024-01-01', '2024-02-01')"],
    ])('takes %s as the period', (where) => {
      const usage = answer(byRegion(where));
      expect(usage.pattern).toMatchObject({ time: { field: 'orders.ship_date', grain: null }, filters: [] });
      expect(usage.patternKey).toBe(period.patternKey);
    });

    it.each([
      ['o.ship_date IS NULL', 'IS'],
      ['o.ship_date IS NOT NULL', 'IS NOT'],
      ["o.ship_date != '2024-01-01'", '!='],
      ["o.ship_date NOT IN ('2024-01-01')", 'NOT IN'],
    ])('keeps %s as a filter, with no time', (where, op) => {
      const usage = answer(byRegion(where));
      expect(usage.pattern?.time).toBeNull();
      expect(usage.pattern?.filters).toEqual([{ field: 'orders.ship_date', op: expect.stringContaining(op) }]);
      expect(usage.patternKey).not.toBe(period.patternKey);
    });

    it('tells a missing date from a present one', () => {
      expect(answer(byRegion('o.ship_date IS NULL')).patternKey).not.toBe(answer(byRegion('o.ship_date IS NOT NULL')).patternKey);
    });

    it('keeps such a condition on a date the answer is also grouped by', () => {
      const usage = answer(grouped(`${MONTH} AS m`, '1', ' WHERE o.order_date IS NOT NULL'));
      expect(usage.pattern?.time).toEqual({ field: 'orders.order_date', grain: 'month' });
      expect(usage.pattern?.filters.map((f) => f.field)).toEqual(['orders.order_date']);
    });

    it('does not read a comparison of two columns as a filter on a value', () => {
      const columns = answer(byRegion('oi.quantity = oi.order_id'));
      expect(columns.patternGaps).toContain('sql_not_parsed');
      expect(columns.patternStatus).toBe('partial');
      expect(columns.patternKey).not.toBe(answer(byRegion('oi.quantity = 5')).patternKey);
    });

    // By design: the order and the limit of a list are not part of the pattern
    it('gives a top five by another total the key of the full list', () => {
      const full = answer(grouped('c.region', '1'));
      const top = answer(`${grouped('c.region', '1')} ORDER BY COUNT(*) DESC LIMIT 5`);
      expect(top.patternStatus).toBe('complete');
      expect(top.patternKey).toBe(full.patternKey);
    });
  });

  // Reproduced by an independent review: each pair had one key (#1079)
  describe('answers that computed different things (#1079)', () => {
    const PLAIN = grouped('c.region', '1');

    describe('joins', () => {
      const BILL_TO = FROM.replace('o.customer_id = c.id', 'o.bill_to_id = c.id');
      const byRegion = (from: string) => answer(`SELECT c.region, ${REVENUE} ${from} GROUP BY 1`);

      it('names the relationship an answer went through, in the pattern and its key', () => {
        const customer = byRegion(FROM);
        const billTo = byRegion(BILL_TO);
        expect(customer.pattern?.relationships).toEqual(['items_order', 'order_customer']);
        expect(billTo.pattern?.relationships).toEqual(['items_order', 'order_bill_to']);
        expect([customer.patternStatus, billTo.patternStatus]).toEqual(['complete', 'complete']);
        expect(billTo.patternKey).not.toBe(customer.patternKey);
        expect(names(billTo.elements, 'relationship')).toEqual(['items_order', 'order_bill_to']);
      });

      it('gives one key whatever the order and the direction of the joins', () => {
        const turned = 'FROM public.customers c JOIN public.orders o ON c.id = o.customer_id JOIN public.order_items oi ON o.id = oi.order_id';
        expect(byRegion(turned).patternKey).toBe(byRegion(FROM).patternKey);
      });

      it.each([
        ['tables', `${FROM} JOIN public.customers b ON o.bill_to_id = b.id`, ''],
        ['named subqueries', 'FROM public.order_items oi JOIN public.orders o ON oi.order_id = o.id JOIN cust c ON o.customer_id = c.id JOIN cust b ON o.bill_to_id = b.id',
          'WITH cust AS (SELECT id, region FROM public.customers) '],
      ])('says when a dataset is joined twice: the pattern cannot tell which one is meant (%s)', (_case, from, before) => {
        const by = (alias: string) => answer(`${before}SELECT ${alias}.region, ${REVENUE} ${from} GROUP BY 1`);
        const [customer, billTo] = [by('c'), by('b')];
        expect(customer.pattern).toMatchObject({ groupBy: ['customers.region'], relationships: ['items_order', 'order_bill_to', 'order_customer'] });
        for (const usage of [customer, billTo]) expect(usage).toMatchObject({ patternStatus: 'partial', patternGaps: ['repeated_dataset'] });
        expect(billTo.patternKey).not.toBe(customer.patternKey);
      });

      it('does not take a named subquery for the table it is called like', () => {
        const usage = answer(`WITH orders AS (SELECT id, customer_id FROM public.orders) SELECT c.region, ${REVENUE} ${FROM.replace('public.orders', 'orders')} GROUP BY 1`);
        expect(usage).toMatchObject({ patternStatus: 'complete', patternGaps: [] });
      });
    });

    describe('a metric inside another', () => {
      const AOV = 'SUM(oi.amount) / COUNT(DISTINCT oi.order_id)';
      const metrics = [
        { name: 'revenue', expression: 'SUM(order_items.amount)' },
        { name: 'average_order_value', expression: 'SUM(order_items.amount) / COUNT(DISTINCT order_items.order_id)' },
      ];
      const values = (select: string) => answer(`SELECT c.region, ${select} ${FROM} GROUP BY 1`, { metrics });

      it('counts only the longer one', () => {
        const usage = values(`${AOV} AS average_order_value`);
        expect(usage).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['average_order_value'] } });
        expect(names(usage.elements, 'metric')).toEqual(['average_order_value:verbatim']);
      });

      it('counts both when both are in the answer, and tells the three answers apart', () => {
        const both = values(`${AOV} AS average_order_value, SUM(oi.amount) AS revenue`);
        expect(both).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['average_order_value', 'revenue'] } });
        expect(names(both.elements, 'metric')).toEqual(['average_order_value:verbatim', 'revenue:verbatim']);
        const keys = [both, values(`${AOV} AS a`), values('SUM(oi.amount) AS revenue')].map((u) => u.patternKey);
        expect(new Set(keys).size).toBe(3);
      });

      it.each([
        ['with a zero guard around its denominator', 'SUM(oi.amount) / NULLIF(COUNT(DISTINCT oi.order_id), 0)', true],
        ['with another guard', 'SUM(oi.amount) / NULLIF(COUNT(DISTINCT oi.order_id), 1)', false],
        ['with another denominator', 'SUM(oi.amount) / NULLIF(COUNT(oi.order_id), 0)', false],
      ])('takes an average %s for the metric: %s', (_case, value, isMetric) => {
        const usage = values(`${value} AS average_order_value`);
        expect(usage.patternKey === values(`${AOV} AS average_order_value`).patternKey).toBe(isMetric);
        expect(names(usage.elements, 'metric')).toContain(`average_order_value:${isMetric ? 'verbatim' : 'adapted'}`);
      });
    });

    describe('metrics that differ only in a literal', () => {
      const [SHIPPED, RETURNED, BIG, SMALL] = ["orders.status = 'shipped'", "orders.status = 'returned'", 'order_items.quantity > 100', 'order_items.quantity > 10'].map(
        (condition) => `SUM(CASE WHEN ${condition} THEN order_items.amount END)`,
      );
      const metrics = Object.entries({ shipped: SHIPPED, returned: RETURNED, big: BIG, small: SMALL }).map(([name, expression]) => ({ name, expression }));
      const sqlOf = (value: string) => `SELECT c.region, ${value} AS x ${FROM} GROUP BY 1`;
      const filtered = (status: string) => `SUM(oi.amount) FILTER (WHERE o.status = '${status}')`;
      const inSql = (expression: string) => expression.replace(/orders\./g, 'o.').replace(/order_items\./g, 'oi.');

      it.each([
        ['a CASE', inSql(SHIPPED), inSql(RETURNED), 'shipped', 'returned'],
        ['a FILTER', filtered('shipped'), filtered('returned'), 'shipped', 'returned'],
        ['a threshold', inSql(BIG), inSql(SMALL), 'big', 'small'],
      ])('are told apart in %s', (_case, first, second, a, b) => {
        const [one, other] = [first, second].map((value) => answer(sqlOf(value), { metrics }));
        expect(one).toMatchObject({ patternStatus: 'complete', pattern: { metrics: [a] } });
        expect(other).toMatchObject({ patternStatus: 'complete', pattern: { metrics: [b] } });
        expect(names(one.elements, 'metric')).toEqual([`${a}:verbatim`]);
        // A verified query for one does not cover the other
        expect(other.sqlFingerprint).not.toBe(one.sqlFingerprint);
      });

      it('are not used with a literal of no metric; under its name one is changed', () => {
        const usage = answer(sqlOf(filtered('lost')), { metrics });
        expect(usage).toMatchObject({ patternStatus: 'partial', patternGaps: ['no_model_metric'], pattern: { metrics: [] } });
        expect(names(usage.elements, 'metric')).toEqual([]);
        const named = answer(sqlOf(filtered('lost')).replace('AS x', 'AS shipped'), { metrics });
        expect(names(named.elements, 'metric')).toEqual(['shipped:adapted']);
        expect(answer(sqlOf(`${filtered('shipped')} AS s, ${filtered('lost')}`), { metrics }).patternGaps).toContain('extra_calculation');
      });
    });

    describe('a column calculated under its own name', () => {
      const through = (amount: string) => answer(`WITH x AS (SELECT oi.order_id, ${amount} AS amount FROM public.order_items oi) SELECT c.region, SUM(x.amount) AS total ${FROM.replace('public.order_items oi', 'x').replace('oi.', 'x.')} GROUP BY 1`);

      it.each([
        'CAST(oi.quantity AS numeric)', 'COALESCE(oi.amount, 0)', 'ROUND(oi.amount)', '1', 'oi.amount::int', 'oi.amount > 5', "oi.amount || '0'",
      ])('is not the column of the metric: %s', (amount) => {
        const usage = through(amount);
        expect(usage.patternStatus).toBe('partial');
        expect(usage.pattern?.metrics).toEqual([]);
        expect(names(usage.elements, 'metric')).toEqual([]);
      });

      it('is found through another subquery and without a qualifier, and a bare column still is the column', () => {
        const nested = (amount: string) => answer(`SELECT SUM(amount) AS total FROM (SELECT * FROM (SELECT ${amount} AS amount FROM public.order_items) a) b`);
        expect(nested('ROUND(amount)').patternStatus).toBe('partial');
        expect(nested('amount')).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['revenue'] } });
        expect(through('oi.amount')).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['revenue'] } });
      });

      it('does not mind a total that is named like its column', () => {
        const usage = answer('WITH t AS (SELECT order_id, SUM(amount) AS amount FROM public.order_items GROUP BY order_id) SELECT order_id, amount FROM t');
        expect(usage).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['revenue'] } });
      });
    });

    describe('what is done with the metric', () => {
      it.each([
        ['SUM(oi.amount) > 100'], ['SUM(oi.amount) <> 0'], ['SUM(oi.amount) BETWEEN 1 AND 5'], ['SUM(oi.amount) IN (1, 2)'], ['SUM(oi.amount) IS NOT NULL'],
        ['CAST(SUM(oi.amount) AS boolean)'], ['-SUM(oi.amount)'],
        ['SUM(oi.amount) DIV 1000', 'mysql'], ['SUM(oi.amount) MOD 4', 'mysql'], ['SUM(oi.amount) & 4', 'mysql'],
      ])('counts %s as a calculation', (value, databaseType = 'postgresql') => {
        const usage = answer(grouped('c.region', 'c.region').replace(REVENUE, `${value} AS revenue`), { databaseType });
        expect(usage).toMatchObject({ patternStatus: 'partial', patternGaps: ['extra_calculation'], pattern: { metrics: ['revenue'] } });
      });

      it('counts a comparison outside the subquery with the metric too', () => {
        expect(answer(`WITH t AS (${PLAIN}) SELECT region, revenue > 100 AS big FROM t`).patternGaps).toEqual(['extra_calculation']);
      });
    });

    describe('what is done with the rows', () => {
      const ITEMS = 'FROM public.order_items oi';
      const total = (from: string, where = '') => `SELECT ${REVENUE} ${from}${where}`;
      const LEFT = `${ITEMS} LEFT JOIN public.orders o ON oi.order_id = o.id`;

      it.each<[string, string, string?]>([
        ['a condition in the ON of a LEFT JOIN', total(`${LEFT} AND o.status = 'shipped'`)],
        ['a RIGHT JOIN', total(LEFT.replace('LEFT', 'RIGHT'))],
        ['a FULL JOIN', total(LEFT.replace('LEFT', 'FULL'))],
        ['random()', total(ITEMS, ' WHERE random() < 0.1')],
        ['random() in a join', total(`${LEFT.replace('LEFT JOIN', 'JOIN')} AND random() < 0.1`)],
        ['a condition that is never true', total(ITEMS, ' WHERE 1 = 0')],
        ['a condition on today', total(ITEMS, ' WHERE EXTRACT(dow FROM CURRENT_DATE) = 1')],
        ['IS TRUE', total(ITEMS, ' WHERE oi.quantity IS TRUE')],
        ['a cast to a truth value', total(ITEMS, ' WHERE CAST(oi.quantity AS boolean) = true')],
        ['LIKE on a date', total(LEFT, " WHERE CAST(o.order_date AS text) LIKE '%-12-%'")],
        ['a time zone', total(LEFT, " WHERE o.order_date AT TIME ZONE 'UTC' >= '2024-01-01'")],
        ['an array element', total(LEFT, " WHERE o.status[1] = 'x'")],
        ['a field of a struct', total(LEFT, " WHERE o.status.code = 'x'"), 'databricks'],
        ['PIVOT', `SELECT * FROM (${grouped('c.region', '1')}) PIVOT (SUM(revenue) FOR region IN ('a', 'b'))`, 'snowflake'],
        ['a table as of a date', total("FROM public.order_items FOR SYSTEM_TIME AS OF '2020-01-01' oi"), 'sqlserver'],
      ])('says that %s is not in the pattern', (_case, sql, databaseType = 'postgresql') => {
        const usage = answer(sql, { databaseType });
        expect(usage.patternStatus).toBe('partial');
        expect(usage.patternGaps).toContain('sql_not_parsed');
      });

      it.each<[string, string, string, string?]>([
        ['1 = 1', total(ITEMS, ' WHERE 1 = 1'), total(ITEMS)],
        ['TRUE', total(ITEMS, ' WHERE TRUE'), total(ITEMS)],
        ['a LEFT JOIN with its condition', total(LEFT), total(LEFT.replace('LEFT ', ''))],
        ['a filter in the ON of an INNER JOIN', total(`${LEFT.replace('LEFT ', '')} AND o.status = 'x'`), total(LEFT, " WHERE o.status = 'y'")],
        ['NOLOCK', total(`${ITEMS} WITH (NOLOCK)`), total(ITEMS), 'sqlserver'],
        ['a collation', grouped('c.region COLLATE "C"', '1'), PLAIN],
        ['the two spellings of not equal', grouped('c.region', '1', " WHERE o.status <> 'a'"), grouped('c.region', '1', " WHERE o.status != 'b'")],
      ])('still reads %s', (_case, sql, same, databaseType = 'postgresql') => {
        const usage = answer(sql, { databaseType });
        expect(usage.patternStatus).toBe('complete');
        expect(usage.patternKey).toBe(answer(same).patternKey);
      });
    });

    describe('partial patterns that differ in a literal of the calculation', () => {
      const key = (value: string, where = '') => {
        const usage = answer(`SELECT c.region, ${REVENUE}, ${value} AS x ${FROM}${where} GROUP BY 1`);
        expect(usage.patternStatus).toBe('partial');
        return usage.patternKey;
      };

      it.each([
        ['a row step', 'LAG(SUM(oi.amount), 1) OVER (ORDER BY c.region)', 'LAG(SUM(oi.amount), 12) OVER (ORDER BY c.region)'],
        ['a number of parts', 'NTILE(4) OVER (ORDER BY c.region)', 'NTILE(10) OVER (ORDER BY c.region)'],
        ['an interval', "MIN(o.order_date) + INTERVAL '3 months'", "MIN(o.order_date) + INTERVAL '6 months'"],
        ['a JSON key', "MIN(o.status)->>'a'", "MIN(o.status)->>'b'"],
        ['a CASE', "SUM(CASE WHEN o.status = 'a' THEN 1 END)", "SUM(CASE WHEN o.status = 'b' THEN 1 END)"],
      ])('have different keys: %s', (_case, a, b) => {
        expect(key(a)).not.toBe(key(b));
      });

      it('have one key when only the value of a condition differs', () => {
        expect(key('COUNT(*)', " WHERE o.status = 'a'")).toBe(key('COUNT(*)', " WHERE o.status = 'b'"));
      });
    });

    describe('a column of the same name in another dataset', () => {
      const AMOUNTS = { ...MODEL, columns: new Map([...MODEL.columns, ['orders.amount', 'orders.amount']]) };
      const both = (value: string, from = FROM) => derive(answerMetadata(`SELECT c.region, ${value} ${from} GROUP BY 1`), { model: AMOUNTS });
      const revenue = both('SUM(oi.amount) AS revenue');

      it('does not take the total of the wrong dataset for the metric', () => {
        const wrong = both('SUM(o.amount) AS total');
        expect(wrong).toMatchObject({ patternStatus: 'partial', patternGaps: ['no_model_metric'], pattern: { metrics: [], adaptedMetrics: [] } });
        expect(names(wrong.elements, 'metric')).toEqual([]);
        expect(names(wrong.elements, 'field')).toContain('orders.amount:other');
      });

      it('calls it an adapted metric when it has the name of the metric', () => {
        const wrong = both('SUM(o.amount) AS revenue');
        expect(wrong).toMatchObject({ patternStatus: 'partial', patternGaps: ['no_model_metric', 'adapted_metric'], pattern: { metrics: [] } });
        expect(names(wrong.elements, 'metric')).toEqual(['revenue:adapted']);
        expect(wrong.patternKey).not.toBe(revenue.patternKey);
      });

      it('says that the answer calculates more when it has the total of both', () => {
        const usage = both('SUM(oi.amount) AS revenue, SUM(o.amount) AS billed');
        expect(usage).toMatchObject({ patternStatus: 'partial', patternGaps: ['extra_calculation'], pattern: { metrics: ['revenue'] } });
        expect(names(usage.elements, 'metric')).toEqual(['revenue:verbatim']);
      });

      it.each([
        ['an alias', 'SUM(oi.amount)', FROM],
        ['another alias', 'SUM(x.amount)', FROM.replace(/\boi\b/g, 'x')],
        ['the name of the table', 'SUM(order_items.amount)', FROM.replace('order_items oi', 'order_items').replace(/\boi\./g, 'order_items.')],
        ['a quoted name', 'SUM("oi"."amount")', FROM],
      ])('keeps the metric read through %s of the right dataset', (_case, value, from) => {
        const usage = both(`${value} AS revenue`, from);
        expect(usage).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['revenue'] }, patternKey: revenue.patternKey });
        expect(names(usage.elements, 'metric')).toEqual(['revenue:verbatim']);
      });

      it('is partial when the column has no dataset and two of them could have it', () => {
        const usage = both('SUM(amount) AS revenue');
        expect(usage.patternStatus).toBe('partial');
        expect(usage.patternGaps).toContain('unmapped_column');
      });

      it('is partial when one alias stands for both datasets', () => {
        const sql =
          'WITH a AS (SELECT x.order_id, SUM(x.amount) AS items FROM public.order_items x GROUP BY 1), b AS (SELECT x.id, SUM(x.amount) AS billed FROM public.orders x GROUP BY 1) ' +
          'SELECT a.items, b.billed FROM a JOIN b ON a.order_id = b.id';
        const usage = derive(answerMetadata(sql), { model: AMOUNTS });
        expect(usage.patternStatus).toBe('partial');
        expect(usage.patternGaps).toContain('unmapped_column');
      });

      it('stays complete with one dataset, the column named or not', () => {
        const one = (value: string) => derive(answerMetadata(`SELECT ${value} AS amount FROM public.order_items oi ORDER BY amount`), { model: AMOUNTS });
        expect(one('SUM(amount)')).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['revenue'], datasets: ['order_items'] } });
        expect(one('SUM(oi.amount)').patternKey).toBe(one('SUM(amount)').patternKey);
      });

      it('stays complete when only one of the joined datasets has the column', () => {
        const usage = answer(`SELECT c.region, SUM(amount) AS revenue ${FROM} GROUP BY 1`);
        expect(usage).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['revenue'] } });
        expect(names(usage.elements, 'metric')).toEqual(['revenue:verbatim']);
      });

      it('does not take the total of the only dataset read for a metric of another', () => {
        const usage = derive(answerMetadata('SELECT SUM(amount) AS total FROM public.orders'), { model: AMOUNTS });
        expect(usage).toMatchObject({ patternStatus: 'partial', patternGaps: ['no_model_metric'], pattern: { metrics: [] } });
      });

      it('follows the column through a CTE', () => {
        const through = (alias: string, column = 'amount') =>
          derive(
            answerMetadata(
              `WITH x AS (SELECT c.region, ${alias}.${column} AS amount ${FROM}) SELECT x.region, SUM(x.amount) AS total FROM x GROUP BY x.region`,
            ),
            { model: AMOUNTS },
          );
        expect(through('oi')).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['revenue'] }, patternKey: revenue.patternKey });
        expect(through('o')).toMatchObject({ patternStatus: 'partial', patternGaps: ['no_model_metric'], pattern: { metrics: [] } });
        // Another column of the right dataset, under the name of the metric's column
        expect(through('oi', 'quantity')).toMatchObject({ patternStatus: 'partial', patternGaps: ['no_model_metric'], pattern: { metrics: [] } });
      });

      it('tells two metrics of the same words apart', () => {
        const metrics = [
          { name: 'order_count', expression: 'COUNT(DISTINCT orders.id)' },
          { name: 'customer_count', expression: 'COUNT(DISTINCT customers.id)' },
        ];
        const count = (value: string) => answer(`SELECT c.region, ${value} ${FROM} GROUP BY 1`, { metrics });
        const [orders, customers] = [count('COUNT(DISTINCT o.id) AS n'), count('COUNT(DISTINCT c.id) AS n')];
        expect(orders).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['order_count'] } });
        expect(customers).toMatchObject({ patternStatus: 'complete', pattern: { metrics: ['customer_count'] } });
        expect(names(customers.elements, 'metric')).toEqual(['customer_count:verbatim']);
        expect(count('COUNT(DISTINCT o.id) AS n, COUNT(DISTINCT c.id) AS m').pattern?.metrics).toEqual(['customer_count', 'order_count']);
      });
    });

    describe('conditions on a computed value', () => {
      const where = (condition: string, databaseType = 'postgresql') => answer(grouped('c.region', '1', ` WHERE ${condition}`), { databaseType });

      it.each([
        ['EXTRACT(month FROM o.order_date) = 3', "o.order_date = '2024-03-01'"],
        ['EXTRACT(dow FROM o.order_date) = 1', "o.order_date = '2024-03-01'"],
        ["date_part('month', o.order_date) = 3", "o.order_date = '2024-03-01'"],
        ["o.order_date::time >= '18:00'", "o.order_date >= '2024-03-01'"],
        ['LENGTH(o.status) = 3', 'o.status = 3'],
        ["COALESCE(o.status, 'open') = 'open'", "o.status = 'open'"],
        ['oi.quantity * 2 = 4', 'oi.quantity = 4'],
        ['oi.quantity < 1 OR oi.quantity > 9', 'oi.quantity > 1 AND oi.quantity < 9'],
        ["o.status = 'a' OR o.status = 'b' AND oi.quantity = 4", "oi.quantity = 4 AND (o.status = 'a' OR o.status = 'b')"],
        ['oi.quantity IN (SELECT quantity FROM public.order_items)', 'oi.quantity IN (4)'],
      ])('does not read %s as a condition on the column', (computed, plain) => {
        const usage = where(computed);
        expect(usage.patternStatus).toBe('partial');
        expect(usage.patternGaps).toContain('sql_not_parsed');
        expect(where(plain).patternStatus).toBe('complete');
        expect(usage.patternKey).not.toBe(where(plain).patternKey);
      });

      it('tells units apart that are written in quotes, also when the pattern is partial', () => {
        const part = (unit: string, value: number) => where(`date_part('${unit}', o.order_date) = ${value}`).patternKey;
        expect(part('month', 3)).not.toBe(part('dow', 3));
        expect(part('month', 3)).toBe(part('MONTH', 4));
        const format = (f: string) => where(`to_char(o.order_date, '${f}') = '03'`).patternKey;
        expect(format('MM')).not.toBe(format('DD'));
        // A date in such a call is a value
        const from = (date: string) => where(`o.order_date >= date_trunc('month', DATE '${date}') AND LENGTH(o.status) = 3`).patternKey;
        expect(from('2024-01-01')).toBe(from('2023-05-01'));
      });

      // The unit is taken for a column, so the evidence has no filter for it
      it.each(['year', 'weekday'])('says that the condition DATEPART(%s, …) is not in the pattern', (unit) => {
        const usage = where(`DATEPART(${unit}, o.order_date) = 1`, 'sqlserver');
        expect(usage).toMatchObject({ patternStatus: 'partial', patternGaps: ['sql_not_parsed'], pattern: { filters: [], time: null } });
      });

      it('reads the conditions of a join in brackets', () => {
        const bracketed = FROM.replace('FROM public.order_items oi JOIN public.orders o ON oi.order_id = o.id', 'FROM (public.order_items oi JOIN public.orders o ON oi.order_id = o.id AND LENGTH(o.status) = 3)');
        expect(answer(`SELECT c.region, ${REVENUE} ${bracketed} GROUP BY 1`).patternGaps).toContain('sql_not_parsed');
      });

      const period = where("o.order_date >= '2024-01-01' AND o.order_date < '2025-01-01'");
      it.each([
        ['EXTRACT(YEAR FROM o.order_date) = 2024'],
        ["date_part('year', o.order_date) = 2023"],
        ['YEAR(o.order_date) = 2024', 'mysql'],
        ["date_trunc('month', o.order_date) = '2024-03-01'"],
        ["o.order_date::date BETWEEN '2024-01-01' AND '2024-12-31'"],
        ["DATE(o.order_date) >= '2024-01-01'", 'mysql'],
        ["o.order_date >= '2023-01-01' AND o.order_date < '2023-04-01' OR o.order_date >= '2024-01-01' AND o.order_date < '2024-04-01'", 'databricks'],
      ])('reads %s as the period', (condition, databaseType = 'postgresql') => {
        const usage = where(condition, databaseType);
        expect(usage).toMatchObject({ patternStatus: 'complete', pattern: { time: { field: 'orders.order_date', grain: null }, filters: [] } });
        expect(usage.patternKey).toBe(period.patternKey);
      });

      it.each(["LOWER(o.status) = 'shipped'", "UPPER(TRIM(o.status)) = 'OPEN'", "CAST(o.status AS text) = 'open'"])('reads %s as a filter on the column', (condition) => {
        expect(where(condition)).toMatchObject({ patternStatus: 'complete', patternKey: where("o.status = 'x'").patternKey });
      });
    });

    describe('rows cut before the calculation', () => {
      const items = (inner: string) => PLAIN.replace('public.order_items oi', `(${inner}) oi`);
      const COLUMNS = 'order_id, amount FROM public.order_items';

      it.each<[string, string, string?]>([
        ['a limit in a subquery', items(`SELECT ${COLUMNS} ORDER BY amount DESC LIMIT 100`)],
        ['an offset in a subquery', items(`SELECT ${COLUMNS} ORDER BY amount DESC OFFSET 100`)],
        ['DISTINCT ON in a subquery', items(`SELECT DISTINCT ON (order_id) ${COLUMNS}`)],
        ['a sample', items(`SELECT ${COLUMNS} TABLESAMPLE BERNOULLI (10)`)],
        ['a limit in a CTE', `WITH t AS (SELECT ${COLUMNS} LIMIT 100) ${PLAIN.replace('public.order_items oi', 't oi')}`],
        ['a limit on the groups before the result', `WITH t AS (${PLAIN} ORDER BY 2 DESC LIMIT 5) SELECT region, revenue FROM t`],
        ['TOP in a subquery', items(`SELECT TOP 100 ${COLUMNS} ORDER BY amount DESC`), 'sqlserver'],
        ['FETCH in a subquery', items(`SELECT ${COLUMNS} ORDER BY amount DESC OFFSET 0 ROWS FETCH NEXT 100 ROWS ONLY`), 'sqlserver'],
      ])('makes the pattern partial for %s', (_case, sql, databaseType = 'postgresql') => {
        const usage = answer(sql, { databaseType });
        expect(usage.patternStatus).toBe('partial');
        expect(usage.patternGaps).toContain('sql_not_parsed');
        expect(usage.pattern?.groupBy).toEqual(['customers.region']);
        expect(usage.patternKey).not.toBe(answer(PLAIN).patternKey);
      });

      it.each<[string, string, string?]>([
        ['LIMIT', `${PLAIN} ORDER BY 2 DESC LIMIT 5`],
        ['LIMIT outside a CTE', `WITH t AS (${PLAIN}) SELECT region, revenue FROM t ORDER BY revenue DESC LIMIT 5`],
        ['TOP', PLAIN.replace('SELECT', 'SELECT TOP 5').replace('GROUP BY 1', 'GROUP BY c.region'), 'sqlserver'],
      ])('still leaves %s on the final result out', (_case, sql, databaseType = 'postgresql') => {
        expect(answer(sql, { databaseType })).toMatchObject({ patternStatus: 'complete', patternKey: answer(PLAIN).patternKey });
      });

      it('reads a condition on a row number as one on a calculated result', () => {
        const inner = 'SELECT order_id, amount FROM public.order_items QUALIFY ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY amount) = 1';
        expect(answer(items(inner), { databaseType: 'snowflake' })).toMatchObject({
          patternStatus: 'partial',
          patternGaps: expect.arrayContaining(['filter_after_aggregation']),
        });
      });
    });
  });

  describe('gaps', () => {
    const DECLARED = 'SELEKT revenue FRM (((';
    const UNDECLARED = `SELECT c.region, ${REVENUE} FROM public.order_items oi JOIN public.customers c ON oi.order_id = c.id GROUP BY 1`;

    it.each<[string, () => ReturnType<typeof answer>, string]>([
      ['an adapted metric', () => answer(`SELECT SUM(oi.amount * oi.quantity) AS revenue ${FROM}`), 'adapted_metric'],
      ['no metric of the model', () => answer(`SELECT COUNT(*) AS n ${FROM}`), 'no_model_metric'],
      ['an undeclared join', () => answer(UNDECLARED), 'undeclared_join'],
      ['declared evidence', () => answer(DECLARED, { datasetsUsed: ['orders'] }), 'sql_not_parsed'],
      ['two statements', () => answer([baseSql(), grouped('c.segment', '1')]), 'several_statements'],
      ['a filter on a total', () => answer(`${grouped('c.region', '1')} HAVING SUM(oi.amount) > 100`), 'filter_after_aggregation'],
      ['a count beside the metric', () => answer(`SELECT c.region, ${REVENUE}, COUNT(*) AS n ${FROM} GROUP BY 1`), 'extra_calculation'],
      ['an average beside the metric', () => answer(`SELECT c.region, ${REVENUE}, AVG(oi.quantity) AS q ${FROM} GROUP BY 1`), 'extra_calculation'],
      [
        'a window over the metric',
        () => answer(`SELECT c.region, ${REVENUE}, SUM(SUM(oi.amount)) OVER () AS total ${FROM} GROUP BY 1`),
        'extra_calculation',
      ],
    ])('marks %s as partial', (_case, make, gap) => {
      const usage = make();
      expect(usage.patternGaps).toContain(gap);
      expect(usage.patternStatus).toBe('partial');
      expect(usage.pattern?.sqlFingerprint).toMatch(/^[0-9a-f]{64}$/);
    });

    it.each([
      ['the metric alone', grouped('c.region', '1')],
      ['the metric also used to order', `${grouped('c.region', '1')} ORDER BY SUM(oi.amount) DESC`],
    ])('finds no extra calculation in %s', (_case, sql) => {
      expect(answer(sql).patternGaps).toEqual([]);
    });

    it('takes a metric with several aggregates as the one metric it is', () => {
      const metrics = [{ name: 'unit_price', expression: 'SUM(order_items.amount) / NULLIF(SUM(order_items.quantity), 0)' }];
      const usage = answer(`SELECT c.region, SUM(oi.amount) / NULLIF(SUM(oi.quantity), 0) AS unit_price ${FROM} GROUP BY 1`, { metrics });
      expect(usage.pattern?.metrics).toEqual(['unit_price']);
      expect(usage.patternGaps).toEqual([]);
    });

    it('says only no_model_metric when no metric is applied as defined', () => {
      expect(answer(`SELECT c.region, COUNT(DISTINCT o.id) AS n ${FROM} GROUP BY 1`).patternGaps).toEqual(['no_model_metric']);
    });

    it('lists the adapted metric and the undeclared join for what they are', () => {
      const adapted = answer(`SELECT SUM(oi.amount * oi.quantity) AS revenue ${FROM}`);
      expect(adapted.pattern?.metrics).toEqual([]);
      expect(adapted.pattern?.adaptedMetrics).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
      expect(names(adapted.elements, 'metric')).toEqual(['revenue:adapted']);
      expect(names(answer(UNDECLARED).elements, 'relationship')).toEqual([]);
    });

    it('keeps no filter of declared evidence', () => {
      const usage = answer(DECLARED, { datasetsUsed: ['orders'], filters: ['status is shipped'] });
      expect(usage.evidenceSource).toBe('declared');
      expect(usage.pattern).toMatchObject({ datasets: ['orders'], filters: [] });
    });

    it('marks a query across connections', () => {
      const usage = answer(baseSql(), { extra: { crossSource: true } });
      expect(usage.patternGaps).toContain('several_connections');
      expect(usage.patternStatus).toBe('partial');
    });

    it('never calls a Deep research answer complete', () => {
      for (const extra of [{ mode: 'deep_research' }, { research: {} }]) {
        const usage = answer(baseSql(), { extra });
        expect(usage.mode).toBe('deep_research');
        expect(usage.patternGaps).toEqual(['deep_research']);
        expect(usage.patternStatus).toBe('partial');
      }
    });

    it('goes on without the model, and says the group-by and the time are not known', () => {
      const usage = derive(answerMetadata(baseSql()), { model: null });
      expect(usage.patternGaps).toEqual(expect.arrayContaining(['time_fields_unknown', 'sql_not_parsed']));
      expect(usage.patternStatus).toBe('partial');
      expect(usage.pattern).toMatchObject({ groupBy: [], time: null, metrics: ['revenue'] });
    });

    it('keeps a column that is no field as written, and says so', () => {
      const columns = new Map(MODEL.columns);
      columns.delete('customers.region');
      columns.set('customers.segment', 'customers.tier');
      const usage = derive(answerMetadata(grouped('c.region, c.segment', '1, 2')), { model: { ...MODEL, columns } });
      expect(usage.pattern?.groupBy).toEqual(['customers.region', 'customers.tier']);
      expect(usage.patternGaps).toContain('unmapped_column');
    });
  });

  describe('keys of partial patterns', () => {
    const count = (column: string) => `SELECT c.region, COUNT(${column}) AS n ${FROM} GROUP BY 1`;

    it('never shares a key between different SQL, and shares it when only values differ', () => {
      const a = answer(count('o.id'));
      const b = answer(count('DISTINCT o.id'));
      expect(a.patternStatus).toBe('partial');
      expect(a.pattern?.groupBy).toEqual(b.pattern?.groupBy);
      expect(b.patternKey).not.toBe(a.patternKey);
      const filtered = (value: string) => answer(`SELECT COUNT(*) AS n ${FROM} WHERE o.status = '${value}'`);
      expect(filtered('a').patternKey).toBe(filtered('b').patternKey);
    });

    it('tells apart cross-connection answers with one combine query and different inputs', () => {
      const combined = (input: string) => {
        const meta = answerMetadata('SELECT region, revenue FROM t1 ORDER BY 2 DESC', { datasetsUsed: ['orders'], extra: { crossSource: true } });
        return derive({
          ...meta,
          executedQueries: [
            { id: 'q1', kind: 'answer', sql: input, sourceKey: 'a' },
            { id: 'q2', kind: 'combine', sql: 'SELECT region, revenue FROM t1 ORDER BY 2 DESC', engine: 'duckdb' },
          ],
        });
      };
      const a = combined('SELECT region FROM public.customers');
      const b = combined('SELECT segment FROM public.customers');
      expect(a.patternStatus).toBe('partial');
      expect(a.sqlFingerprint).toBe(b.sqlFingerprint);
      expect(a.pattern).toMatchObject({ datasets: b.pattern?.datasets });
      expect(a.patternKey).toMatch(/^[0-9a-f]{64}$/);
      expect(b.patternKey).not.toBe(a.patternKey);
    });

    it.each([
      ['every statement failed', [{ id: 'q1', kind: 'answer', sql: 'SELECT 1', error: 'x' }], 0],
      ['a statement has no text', [{ id: 'q1', kind: 'answer' }], 1],
    ])('gives a partial pattern with no SQL a null key (%s)', (_case, executedQueries, statementCount) => {
      const usage = answer(baseSql(), { extra: { executedQueries, crossSource: true } });
      expect(usage.statementCount).toBe(statementCount);
      expect(usage.pattern).not.toBeNull();
      expect(usage.patternKey).toBeNull();
    });

    it('counts the queries of the evidence on an older answer', () => {
      const usage = answer(baseSql(), { extra: { executedQueries: undefined } });
      expect(usage.statementCount).toBe(1);
      expect(usage.patternKey).toBe(answer().patternKey);
    });
  });

  // #1094: aliases, quoting and the names of result columns are the author's choice
  describe('keys of partial patterns whose SQL differs only in chosen names', () => {
    const one = (select: string, from: string) => answer(`SELECT ${select} ${from}`, { metrics: [] });

    it.each([
      ['a table alias and a quoted output name', 'COUNT(*) AS "order_count"', 'FROM public.orders AS o', 'COUNT(*) AS order_count', 'FROM public.orders'],
      ['an output name or none', 'COUNT(*) AS n', 'FROM public.orders o', 'COUNT(*)', 'FROM public.orders'],
      ['how a column is qualified', 'COUNT(o.status)', 'FROM public.orders o', 'COUNT(status)', 'FROM public.orders'],
    ])('are one key: %s', (_case, select, from, otherSelect, otherFrom) => {
      const [a, b] = [one(select, from), one(otherSelect, otherFrom)];
      expect(a).toMatchObject({ patternStatus: 'partial', patternGaps: ['no_model_metric'] });
      expect(a.patternKey).toMatch(/^[0-9a-f]{64}$/);
      expect(b.sqlFingerprint).toBe(a.sqlFingerprint);
      expect(b.patternKey).toBe(a.patternKey);
    });

    it.each([
      ['COUNT(DISTINCT id)', 'COUNT(*)'],
      ['COUNT(id)', 'COUNT(*)'],
      ['COUNT(DISTINCT id)', 'COUNT(id)'],
    ])('stay two keys: %s and %s', (select, otherSelect) => {
      const [a, b] = [one(select, 'FROM public.orders'), one(otherSelect, 'FROM public.orders')];
      expect(b.patternKey).not.toBe(a.patternKey);
    });
  });

  describe('answers with no pattern', () => {
    const NONE = { patternStatus: 'none', pattern: null, patternKey: null, elements: [] };

    it.each([
      ['a cannot-answer', 'complete', { cannotAnswer: { reason: 'no_data_yet' } }, 'cannot_answer'],
      ['a clarification', 'clarification_needed', {}, 'clarification'],
      ['an error', 'failed', {}, 'error'],
      ['a stored error', 'complete', { error: 'boom' }, 'error'],
      ['a stopped answer', 'cancelled', {}, 'stopped'],
    ])('gives %s none', (_case, status, extra, outcome) => {
      const usage = derive(answerMetadata(baseSql(), { extra }), { status });
      expect(usage).toMatchObject({ ...NONE, outcome, patternGaps: [] });
      expect(usage.cannotAnswerReason).toBe(outcome === 'cannot_answer' ? 'no_data_yet' : null);
    });

    it('gives a conversational answer no_sql', () => {
      expect(derive({ durationMs: 10 })).toMatchObject({ ...NONE, outcome: 'answer', patternGaps: ['no_sql'], statementCount: 0 });
    });

    it('reads metadata of an old shape', () => {
      const usage = derive({ turnSummary: { sql: ['SELECT 1'] }, stepResults: [], dataLineage: {} });
      expect(usage).toMatchObject({ ...NONE, outcome: 'answer' });
      expect(usage.sqlFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(usage.patternGaps.length).toBeGreaterThan(0);
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['undefined', undefined],
      ['a text', 'x'],
      ['a number', 3],
      ['an array', []],
    ])('reads %s metadata as unreadable', (_case, metadata) => {
      expect(derive(metadata)).toMatchObject({ ...NONE, patternGaps: ['unreadable'] });
    });

    it.each<[string, unknown]>([
      ['evidence of another type', { evidence: 'x', executedQueries: [{ kind: 'answer', sql: 'SELECT 1' }] }],
      ['evidence lists of other types', { evidence: { datasets: 1, metrics: {}, joins: 'a', filters: [null, 1], columns: [null], queries: [null, 2], concepts: [1] } }],
      ['executed queries of other types', { executedQueries: [null, 1, 'x'], stepResults: 'x' }],
      ['numbers and ids of other types', { tokensUsed: 'x', durationMs: -1, llmCallCount: 'x', verifiedQueryUsed: 1, verifiedExamples: {} }],
    ])('never throws on %s', (_case, metadata) => {
      expect(() => derive(metadata)).not.toThrow();
      expect(derive(metadata).patternStatus).toBe('none');
    });
  });

  describe('a model that cannot be used', () => {
    it('gives the empty record, unreadable, instead of throwing', () => {
      const usage = derive(answerMetadata(baseSql()), { model: { ...MODEL, columns: null as never } });
      expect(usage).toMatchObject({ outcome: 'answer', patternStatus: 'none', pattern: null, patternGaps: ['unreadable'], elements: [] });
    });
  });

  describe('numbers, period and verified queries', () => {
    it.each([
      [{ prompt: 0, completion: 0, total: 0 }, null],
      [{ prompt: 5, completion: 2 }, 7],
      [undefined, null],
      [{ total: 9 }, 9],
    ])('reads tokens %j as %s', (tokensUsed, expected) => {
      expect(answer(baseSql(), { extra: { tokensUsed } }).tokensTotal).toBe(expected);
    });

    it('takes the matched and the nearest verified query', () => {
      const usage = answer(baseSql(), {
        extra: {
          verifiedQueryUsed: { id: UUID_A },
          verifiedExamples: [{ id: UUID_A, score: 0.6 }, { id: UUID_B, score: 0.9 }, { id: 'not-an-id', score: 0.99 }, { id: UUID_A }],
        },
      });
      expect(usage).toMatchObject({ verifiedQueryId: UUID_A, nearestVerifiedQueryId: UUID_B, nearestVerifiedScore: 0.9 });
      expect(answer()).toMatchObject({ verifiedQueryId: null, nearestVerifiedQueryId: null, nearestVerifiedScore: null });
    });

    it.each([
      ['sales in 2024', 'stated'],
      ['the latest sales', 'recency'],
      ['sales by region', 'none'],
      ['', null],
      [null, null],
    ])('reads the period of "%s" as %s', (question, kind) => {
      expect(derive(answerMetadata(baseSql()), { question }).periodKind).toBe(kind);
    });
  });

  // ─── Nothing of the question or the data is in a record ───

  describe('what is never in a record', () => {
    const MARK = 'zzsecreto';
    const marked = [
      `-- ${MARK} comment`,
      `SELECT /* ${MARK} */ c.region, SUM(CASE WHEN o.status = '${MARK}' THEN oi.amount END) AS revenue ${FROM}`,
      `WHERE c.segment = '${MARK}' AND o.order_date >= '2024-01-01' AND oi.quantity > 987654321 GROUP BY 1`,
    ].join('\n');
    const options = {
      timeWindow: `${MARK} window`,
      filters: [`${MARK} filter`],
      metrics: [{ name: 'revenue', expression: `SUM(CASE WHEN order_items.kind = '${MARK}' THEN order_items.amount END)` }],
      concepts: [{ name: 'Sale', description: `${MARK} definition`, rules: [`${MARK} rule`], mapsTo: ['orders'] }],
      extra: {
        verifiedQueryUsed: { id: UUID_A, question: `${MARK} verified` },
        cannotAnswer: undefined,
        clarification: `${MARK} clarification`,
      },
    };

    it.each<[string, () => ReturnType<typeof answer>]>([
      ['a data answer', () => answer(marked, options, { question: `${MARK} question in 2024` })],
      ['without the model', () => derive(answerMetadata(marked, options), { question: MARK, model: null })],
      ['declared evidence', () => answer(`SELEKT '${MARK}' (((`, { ...options, datasetsUsed: ['orders'] }, { question: MARK })],
      [
        'a cannot-answer sentence',
        () => answer(marked, { ...options, extra: { cannotAnswer: { reason: `No ${MARK} here`, detail: MARK } } }, { question: MARK }),
      ],
      ['an error', () => answer(marked, { ...options, extra: { error: MARK } }, { status: 'failed', question: MARK })],
    ])('holds no marker text of %s', (_case, make) => {
      const json = JSON.stringify(make()).toLowerCase();
      expect(json).not.toContain(MARK);
      expect(json).not.toContain('987654321');
    });

    it('was given the markers', () => {
      expect(JSON.stringify(answerMetadata(marked, options)).toLowerCase()).toContain(MARK);
      expect(answer(marked, options).elements.length).toBeGreaterThan(0);
    });
  });
});
