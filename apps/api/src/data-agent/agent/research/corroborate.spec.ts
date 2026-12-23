/**
 * DA4.13 (#346): the status rule, the corroboration SQL builders and the
 * second route, without a warehouse (the fixture runs are in
 * corroborate.graph.spec.ts).
 */
import { ResearchBudget } from './budget';
import { compareTotals, corroborateFindings, decideFindingStatus, numericCell, pickPrimaryFinding, type StatusInput } from './corroborate';
import { buildSecondRoute, buildTotalCheck, findSecondRoute, restoreQuoting, tableRefOfSource } from './corroboration-sql';
import type { ResearchFindingRaw, ResearchLimits } from './types';
import { SqlErrorLog } from '../../diagnostics/sql-error-log';

const passed = { status: 'passed' as const, passed: true, checks: [], diagnosis: '', recommendedTarget: null };
const step = (over: Record<string, unknown> = {}) => ({
  stepId: 1,
  description: 's',
  strategy: 'sql' as const,
  sqlResult: { rowCount: 3, columns: ['segment', 'total'], data: '' },
  ...over,
});

function statusInput(raw: Partial<StatusInput['raw']> = {}, checks: StatusInput['checks'] = []): StatusInput {
  return {
    raw: {
      outcome: 'answered',
      cannotAnswer: null,
      verificationReport: passed,
      stepResults: [step()],
      truncated: false,
      requirementsReport: null,
      ...raw,
    } as StatusInput['raw'],
    checks,
  };
}

describe('decideFindingStatus (DA4.13)', () => {
  it('is not_answerable with the cannotAnswer reason when the sub-run refused', () => {
    expect(
      decideFindingStatus(statusInput({ outcome: 'not_answerable', reason: 'no_data_yet', cannotAnswer: { reason: 'no_data_yet' }, stepResults: [] })),
    ).toEqual({ status: 'not_answerable', reason: 'no_data_yet' });
  });

  it('is not_answerable with the cap or failure when there is no result', () => {
    expect(decideFindingStatus(statusInput({ outcome: 'abandoned', reason: 'maxQueries', stepResults: [] }))).toEqual({
      status: 'not_answerable',
      reason: 'maxQueries',
    });
    expect(decideFindingStatus(statusInput({ outcome: 'answered', stepResults: [step({ sqlResult: undefined })] })).status).toBe('not_answerable');
  });

  it('is inconclusive when a check failed and the revision did not fix it', () => {
    const report = { ...passed, status: 'failed' as const, passed: false, checks: [{ name: 'grain', passed: false, message: 'm', outcome: 'failed' as const }] };
    expect(decideFindingStatus(statusInput({ verificationReport: report }))).toEqual({ status: 'inconclusive', reason: 'verification: grain failed' });
  });

  it('is inconclusive on a step error, an unmet requirement or a numbers fallback', () => {
    expect(decideFindingStatus(statusInput({ stepResults: [step(), step({ stepId: 2, sqlResult: undefined, error: 'boom' })] })).reason).toMatch(
      /^step_error \(step 2\)/,
    );
    const req = { extracted: 1, dropped: 0, sentBack: true, checked: [{ kind: 'year' as const, phrase: 'p', outcome: 'unmet' as const }] };
    expect(decideFindingStatus(statusInput({ requirementsReport: req })).reason).toBe('requirements_check: the year requirement is not met');
    expect(decideFindingStatus(statusInput({ answerCheck: { outcome: 'fallback', cited: 2, supported: 1 } })).reason).toMatch(/^answer_numbers/);
  });

  it('is inconclusive when a corroboration disagreed, naming the check and the ratio', () => {
    const out = decideFindingStatus(statusInput({}, [{ name: 'total_check', outcome: 'failed', detail: 'ratio 2.000' }]));
    expect(out).toEqual({ status: 'inconclusive', reason: 'total_check: ratio 2.000' });
  });

  it('is inconclusive when the result was truncated', () => {
    expect(decideFindingStatus(statusInput({ truncated: true })).reason).toMatch(/^truncated/);
  });

  it('is inconclusive when a required check could not run', () => {
    expect(decideFindingStatus(statusInput({ verificationReport: null })).reason).toBe('verification: not run');
    expect(decideFindingStatus(statusInput({ verificationReport: { ...passed, status: 'inconclusive', passed: false } })).reason).toBe(
      'verification: inconclusive',
    );
    expect(
      decideFindingStatus(statusInput({}, [{ name: 'total_check', outcome: 'inconclusive', detail: 'budget: no query left under maxQueries (3)' }])).reason,
    ).toBe('total_check: budget: no query left under maxQueries (3)');
    expect(decideFindingStatus(statusInput({}, [{ name: 'join_check (step 1)', outcome: 'inconclusive', detail: 'declared' }])).status).toBe('inconclusive');
  });

  it('applies the order: a failed check before a disagreement before truncation before a check not run', () => {
    const report = { ...passed, status: 'failed' as const, passed: false, checks: [{ name: 'grain', passed: false, message: 'm' }] };
    const disagree = { name: 'total_check', outcome: 'failed' as const, detail: 'x' };
    const notRun = { name: 'second_route', outcome: 'inconclusive' as const, detail: 'y' };
    expect(decideFindingStatus(statusInput({ verificationReport: report, truncated: true }, [disagree, notRun])).reason).toMatch(/^verification/);
    expect(decideFindingStatus(statusInput({ truncated: true }, [notRun, disagree])).reason).toMatch(/^total_check/);
    expect(decideFindingStatus(statusInput({ truncated: true }, [notRun])).reason).toMatch(/^truncated/);
  });

  it('is confirmed otherwise: not_applicable checks and caveat findings do not block it', () => {
    const out = decideFindingStatus(
      statusInput({}, [
        { name: 'second_route', outcome: 'not_applicable', detail: 'no second route' },
        { name: 'row_count', outcome: 'finding' },
        { name: 'total_check', outcome: 'ok' },
      ]),
    );
    expect(out).toEqual({ status: 'confirmed' });
  });
});

describe('pickPrimaryFinding, compareTotals, numericCell', () => {
  it('prefers the last confirmed finding, then the last inconclusive one', () => {
    expect(pickPrimaryFinding([{ id: 'f1', status: 'confirmed' }, { id: 'f2', status: 'inconclusive' }])).toBe('f1');
    expect(pickPrimaryFinding([{ id: 'f1', status: 'inconclusive' }, { id: 'f2', status: 'inconclusive' }, { id: 'f3', status: 'not_answerable' }])).toBe('f2');
    expect(pickPrimaryFinding([{ id: 'f1', status: 'not_answerable' }])).toBeNull();
  });

  it('agrees within 0.5% and reports the ratio', () => {
    expect(compareTotals(100.4, 100)).toEqual({ agree: true, ratio: 1.004 });
    expect(compareTotals(200, 100)).toEqual({ agree: false, ratio: 2 });
    expect(compareTotals(0, 0)).toEqual({ agree: true, ratio: 1 });
    expect(compareTotals(5, 0)).toEqual({ agree: false, ratio: null });
  });

  it('reads numbers, numeric strings and bigints; NULL is null; text is NaN', () => {
    expect(numericCell('12.5')).toBe(12.5);
    expect(numericCell(BigInt(3))).toBe(3);
    expect(numericCell(null)).toBeNull();
    expect(numericCell('abc')).toBeNaN();
  });
});

describe('buildTotalCheck (DA4.13)', () => {
  const base = { dialect: 'postgresql' as const, resultColumns: ['region', 'revenue'] };
  const build = (sql: string, over: Partial<Parameters<typeof buildTotalCheck>[0]> = {}) => buildTotalCheck({ ...base, sql, ...over });

  it('takes the total on the measure table with its filters, without joins and grouping', () => {
    const out = build(
      "SELECT c.region, ROUND(SUM(o.amount), 2) AS revenue FROM public.orders o JOIN public.customers c ON o.customer_id = c.id WHERE o.status = 'paid' AND o.order_date >= DATE '2024-01-01' GROUP BY c.region ORDER BY 2 DESC",
      { datasets: [{ name: 'orders', source: 'db.public.orders' }] },
    );
    expect(out).toEqual({
      ok: true,
      plan: {
        sql: "SELECT ROUND(SUM(o.amount), 2) AS corroborate_total_1 FROM public.orders AS o WHERE o.status = 'paid' AND o.order_date >= DATE '2024-01-01'",
        measures: [{ resultIndex: 1, column: 'revenue' }],
        table: 'orders',
      },
    });
  });

  it('keeps identifiers the statement quoted', () => {
    const out = build('SELECT "Region", SUM(amount) AS revenue FROM sales."Orders" GROUP BY "Region"');
    expect(out.ok && out.plan.sql).toBe('SELECT SUM(amount) AS corroborate_total_1 FROM sales."Orders"');
  });

  it.each([
    ['SELECT SUM(amount) AS revenue FROM orders', 'not grouped', ['revenue']],
    ['SELECT region, SUM(amount) AS revenue FROM orders GROUP BY region ORDER BY 2 DESC LIMIT 5', 'row limit', undefined],
    ['SELECT region, SUM(amount) AS revenue FROM orders GROUP BY region HAVING SUM(amount) > 10', 'HAVING', undefined],
    ['SELECT region, AVG(amount) AS revenue FROM orders GROUP BY region', 'no additive measure', undefined],
    ['SELECT region, COUNT(DISTINCT id) AS revenue FROM orders GROUP BY region', 'no additive measure', undefined],
    [
      "SELECT c.region, SUM(o.amount) AS revenue FROM orders o JOIN customers c ON o.cid = c.id WHERE c.region = 'EU' GROUP BY c.region",
      'another table',
      undefined,
    ],
    [
      "SELECT c.region, SUM(o.amount) AS revenue FROM orders o JOIN customers c ON o.cid = c.id AND c.active = true GROUP BY c.region",
      'join condition',
      undefined,
    ],
    ['WITH x AS (SELECT * FROM orders) SELECT region, SUM(amount) AS revenue FROM x GROUP BY region', 'common table', undefined],
  ])('is not_applicable for %s', (sql, detail, cols) => {
    const out = build(sql, cols ? { resultColumns: cols } : {});
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.outcome).toBe('not_applicable');
      expect(out.detail).toContain(detail);
    }
  });

  it('is inconclusive when the statement cannot be parsed or the dialect is unknown', () => {
    const bad = build('SELECT region, SUM(amount FROM orders GROUP BY');
    expect(bad).toMatchObject({ ok: false, outcome: 'inconclusive' });
    expect(build('SELECT region, SUM(amount) AS revenue FROM orders GROUP BY region', { dialect: null })).toMatchObject({ ok: false, outcome: 'inconclusive' });
  });

  it('places COUNT(*) of a join on the single declared measure dataset, else skips it', () => {
    const sql = 'SELECT c.region, COUNT(*) AS revenue FROM s.orders o JOIN s.customers c ON o.cid = c.id GROUP BY c.region';
    const datasets = [
      { name: 'orders', source: 'db.s.orders' },
      { name: 'customers', source: 'db.s.customers' },
    ];
    const placed = build(sql, { measureDatasets: ['orders'], datasets });
    expect(placed.ok && placed.plan.sql).toBe('SELECT COUNT(*) AS corroborate_total_1 FROM s.orders AS o');
    expect(build(sql, { datasets })).toMatchObject({ ok: false, outcome: 'not_applicable' });
  });

  it('prints for other dialects with their quoting restored', () => {
    const out = buildTotalCheck({
      sql: 'SELECT o.REGION, SUM(o.AMOUNT) AS REVENUE FROM ANALYTICS.PUBLIC.ORDERS o GROUP BY o.REGION',
      dialect: 'snowflake',
      resultColumns: ['REGION', 'REVENUE'],
    });
    expect(out.ok && out.plan.sql).toBe('SELECT SUM(o.AMOUNT) AS corroborate_total_1 FROM ANALYTICS.PUBLIC.ORDERS AS o');
  });
});

describe('restoreQuoting and tableRefOfSource', () => {
  it('drops quotes the printer added, keeps quoted ones and strings', () => {
    expect(restoreQuoting(`SELECT "a", "Mixed", 'x "y"' FROM "t"`, 'SELECT a, "Mixed" FROM t')).toBe(`SELECT a, "Mixed", 'x "y"' FROM t`);
    expect(restoreQuoting('SELECT [a] FROM [dbo].[t]', 'x')).toBe('SELECT a FROM dbo.t');
  });

  it('names schema.table for PostgreSQL and the full source elsewhere', () => {
    expect(tableRefOfSource('db.public.orders', 'postgresql')).toBe('public.orders');
    expect(tableRefOfSource('DB.PUBLIC.ORDERS', 'snowflake')).toBe('DB.PUBLIC.ORDERS');
  });
});

// ─── Second route ───

const METRICS = [
  { name: 'revenue', expression: 'SUM(public.orders.amount)', datasets: ['orders'], synonyms: [] },
  { name: 'line_revenue', expression: 'SUM(public.order_items.line_total)', datasets: ['order_items'], synonyms: ['revenue'] },
];
const PACK_DATASETS = [
  { name: 'orders', source: 'db.public.orders' },
  { name: 'order_items', source: 'db.public.order_items' },
];

describe('buildSecondRoute (DA4.13)', () => {
  const sql = 'SELECT public.orders.region, SUM(public.orders.amount) AS revenue FROM public.orders GROUP BY public.orders.region';

  it('finds the measure defined at another grain (same name or synonym on another dataset)', () => {
    expect(findSecondRoute(sql, METRICS)).toMatchObject({ used: { name: 'revenue' }, other: { name: 'line_revenue' } });
    expect(findSecondRoute(sql, [METRICS[0]])).toBeNull();
  });

  it('builds SELECT <other metric> FROM <its dataset> and finds the result column', () => {
    const out = buildSecondRoute({ sql, dialect: 'postgresql', resultColumns: ['region', 'revenue'], metrics: METRICS, datasets: PACK_DATASETS });
    expect(out).toEqual({
      ok: true,
      plan: {
        sql: 'SELECT SUM(public.order_items.line_total) AS corroborate_second_route FROM public.order_items',
        resultIndex: 1,
        column: 'revenue',
        metric: 'revenue',
        otherMetric: 'line_revenue',
        otherDataset: 'order_items',
      },
    });
  });

  it('is not_applicable with no second route, or when filters cannot be carried over', () => {
    const none = buildSecondRoute({ sql, dialect: 'postgresql', resultColumns: ['region', 'revenue'], metrics: [METRICS[0]], datasets: PACK_DATASETS });
    expect(none).toMatchObject({ ok: false, outcome: 'not_applicable' });
    const filtered = buildSecondRoute({
      sql: "SELECT SUM(public.orders.amount) AS revenue FROM public.orders WHERE public.orders.status = 'paid'",
      dialect: 'postgresql',
      resultColumns: ['revenue'],
      metrics: METRICS,
      datasets: PACK_DATASETS,
    });
    expect(filtered).toMatchObject({ ok: false, outcome: 'not_applicable' });
  });
});

// ─── corroborateFindings with a stub warehouse ───

const LIMITS: ResearchLimits = {
  maxSubQuestions: 8,
  maxQueries: 20,
  maxLlmCalls: 40,
  maxConceptToolCalls: 15,
  maxDurationSeconds: 300,
  maxParallel: 3,
  budgetUsd: 2,
  intermediateRowCap: 10000,
};

function rawFinding(over: Partial<ResearchFindingRaw> = {}): ResearchFindingRaw {
  const sql = 'SELECT public.orders.region, SUM(public.orders.amount) AS revenue FROM public.orders GROUP BY public.orders.region';
  return {
    subQuestionId: 'sq1',
    findingId: 'f1',
    subQuestion: { id: 'sq1', text: 'Revenue by region', purpose: 'p', dependsOn: [], concepts: ['Order'] },
    outcome: 'answered',
    located: null,
    querySpecs: [{ stepId: 1, description: 'd', fullSql: sql, expectedColumns: [], notes: '', measureDatasets: ['orders'], groupByColumns: ['region'] }],
    stepResults: [{ stepId: 1, description: 'd', strategy: 'sql', sqlResult: { rowCount: 2, columns: ['region', 'revenue'], data: '' } }],
    verificationReport: passed,
    routing: null,
    caveats: [],
    cannotAnswer: null,
    assumptions: [],
    resultData: { 1: { columns: ['region', 'revenue'], rows: [['EU', '60.00'], ['US', 40]], rowCount: 2, truncated: false } },
    rowCap: 500,
    truncated: false,
    dependencyIssues: [],
    queries: 1,
    llmCalls: 1,
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
    durationMs: 1,
    pack: { datasets: PACK_DATASETS.map((d) => ({ ...d, description: '', yaml: '' })), metrics: METRICS, relationships: [], valueMatches: [] } as any,
    ...over,
  };
}

function stubDiscovery(answers: Record<string, unknown>, opts: { dryRunError?: string } = {}) {
  return {
    validateQuery: jest.fn(async () => ({ data: opts.dryRunError ? { ok: false, error: opts.dryRunError } : { ok: true }, timings: undefined })),
    executeQuery: jest.fn(async (_c: string, sql: string) => {
      const key = Object.keys(answers).find((k) => sql.includes(k));
      return { data: { columns: ['x'], rows: [[key ? answers[key] : null]], rowCount: 1, truncated: false }, timings: undefined };
    }),
  } as any;
}

const corroborate = (raws: ResearchFindingRaw[], discovery: any, budget = new ResearchBudget(LIMITS)) =>
  corroborateFindings(raws, { discoveryService: discovery, connectionId: 'c', databaseType: 'postgresql', budget, now: () => new Date(0) });

describe('corroborateFindings (DA4.13)', () => {
  it('confirms when the total and the second route agree, and records both statements', async () => {
    const discovery = stubDiscovery({ corroborate_total_1: 100, corroborate_second_route: '100.2' });
    const out = await corroborate([rawFinding()], discovery);
    expect(out.findings[0]).toMatchObject({ status: 'confirmed', primary: true, statement: 'Revenue by region', rowCount: 2 });
    expect(out.corroboration[0].secondRoute).toMatchObject({ outcome: 'ok', detail: 'revenue matches line_revenue on order_items (within 0.5%)' });
    expect(out.queries.map((q) => q.check)).toEqual(['total_check', 'second_route']);
    expect(out.queries.every((q) => q.kind === 'corroboration' && q.origin === 'code' && q.executedAt === new Date(0).toISOString())).toBe(true);
    // Statements go through the dry run first (runValidatedQuery)
    expect(discovery.validateQuery).toHaveBeenCalledTimes(2);
  });

  it('is inconclusive when the second route disagrees, with the ratio', async () => {
    const out = await corroborate([rawFinding()], stubDiscovery({ corroborate_total_1: 100, corroborate_second_route: 50 }));
    expect(out.findings[0].status).toBe('inconclusive');
    expect(out.findings[0].reason).toBe('second_route: revenue is 2.000 times line_revenue on order_items (ratio 2.000)');
  });

  it('is inconclusive when the dry run fails (no repair), and the statement is not recorded as executed', async () => {
    const budget = new ResearchBudget(LIMITS);
    const discovery = stubDiscovery({}, { dryRunError: 'column does not exist' });
    const out = await corroborate([rawFinding()], discovery, budget);
    expect(out.corroboration[0].totalCheck).toMatchObject({ outcome: 'inconclusive', detail: 'the corroborating statement failed its dry run' });
    expect(out.findings[0].status).toBe('inconclusive');
    expect(discovery.executeQuery).not.toHaveBeenCalled();
    expect(out.queries).toHaveLength(0);
    expect(budget.queries).toBe(0);
  });

  it('records the category of a statement that failed its dry run, and the outcome stays the same (DIAG2.2, #544)', async () => {
    const log = new SqlErrorLog();
    const deps = { connectionId: 'c', databaseType: 'postgresql' as const, now: () => new Date(0) };
    const make = () => stubDiscovery({}, { dryRunError: 'relation "public.orders" does not exist' });
    const plain = await corroborateFindings([rawFinding()], { ...deps, discoveryService: make(), budget: new ResearchBudget(LIMITS) });
    const out = await corroborateFindings([rawFinding()], { ...deps, discoveryService: make(), budget: new ResearchBudget(LIMITS), sqlErrors: log });
    // Everything but the measured times
    const untimed = (v: unknown) => JSON.parse(JSON.stringify(v), (key, value) => (key === 'durationMs' ? undefined : value));
    expect(untimed(out)).toEqual(untimed(plain));
    expect(log.list()[0]).toMatchObject({
      kind: 'corroboration', subQuestionId: 'sq1', attempt: 'final', stage: 'validate', category: 'unknown_table', identifiers: ['orders'],
    });
  });

  it('runs no query when maxQueries has no room: both checks are inconclusive with reason budget', async () => {
    const budget = new ResearchBudget({ ...LIMITS, maxQueries: 2 });
    budget.recordQuery();
    budget.recordQuery();
    const discovery = stubDiscovery({});
    const out = await corroborate([rawFinding()], discovery, budget);
    expect(discovery.validateQuery).not.toHaveBeenCalled();
    expect(out.corroboration[0].totalCheck.detail).toMatch(/^budget/);
    expect(out.corroboration[0].secondRoute.detail).toMatch(/^budget/);
    expect(out.findings[0].reason).toMatch(/^total_check: budget/);
  });

  it('still corroborates after a latched stop ("Answer now") while maxQueries has room', async () => {
    const controller = new AbortController();
    const budget = new ResearchBudget(LIMITS, { signal: controller.signal });
    controller.abort();
    expect(budget.check('query')?.cap).toBe('user');
    const out = await corroborate([rawFinding()], stubDiscovery({ corroborate_total_1: 100, corroborate_second_route: 100 }), budget);
    expect(out.findings[0].status).toBe('confirmed');
    expect(budget.queries).toBe(2);
  });

  it('gives no finding to a not_run sub-question and not_answerable to one with no result, without queries', async () => {
    const discovery = stubDiscovery({});
    const out = await corroborate(
      [
        rawFinding({ outcome: 'not_answerable', reason: 'no_data_yet', stepResults: [], resultData: {} }),
        rawFinding({ subQuestionId: 'sq2', findingId: 'f2', outcome: 'not_run', reason: 'maxQueries', stepResults: [] }),
      ],
      discovery,
    );
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ status: 'not_answerable', reason: 'no_data_yet', primary: false });
    expect(out.corroboration[0].totalCheck.outcome).toBe('not_applicable');
    expect(discovery.validateQuery).not.toHaveBeenCalled();
  });

  it('records the requirements check outcome on the evidence', async () => {
    const req = { extracted: 1, dropped: 0, sentBack: false, checked: [{ kind: 'year' as const, phrase: 'p', outcome: 'met' as const }] };
    const out = await corroborate([rawFinding({ requirementsReport: req })], stubDiscovery({ corroborate_total_1: 100, corroborate_second_route: 100 }));
    expect(out.findings[0].evidence.checks.find((c) => c.name === 'requirements_check')).toMatchObject({ outcome: 'ok' });
  });

  it('does not take a truncated result total: the check is inconclusive and runs nothing', async () => {
    const raw = rawFinding({ truncated: true });
    raw.resultData[1].truncated = true;
    const discovery = stubDiscovery({});
    const out = await corroborate([raw], discovery);
    expect(out.corroboration[0].totalCheck.outcome).toBe('inconclusive');
    expect(out.findings[0].reason).toMatch(/^truncated/);
    expect(discovery.executeQuery).not.toHaveBeenCalled();
  });
});
