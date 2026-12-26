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
        deriveVersion: 1,
      });
      expect(usage.pattern).toEqual({
        v: 1,
        metrics: ['revenue'],
        adaptedMetrics: [],
        groupBy: ['customers.region'],
        filters: [{ field: 'orders.status', op: '=' }],
        time: { field: 'orders.order_date', grain: 'month' },
        datasets: ['customers', 'order_items', 'orders'],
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

    it('says when the time step cannot be read', () => {
      const usage = answer(grouped('EXTRACT(YEAR FROM o.order_date) AS y', '1'));
      expect(usage.pattern?.time).toEqual({ field: 'orders.order_date', grain: null });
      expect(usage.patternGaps).toContain('grain_untyped');
      expect(usage.patternStatus).toBe('partial');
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
