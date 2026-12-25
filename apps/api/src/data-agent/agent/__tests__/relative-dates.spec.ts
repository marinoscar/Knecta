/**
 * #855: a relative period is counted from today in every prompt, and when the
 * data has nothing for it the answer says so. Nothing moves the period to
 * match the data: not the SQL, not a repair, not a probe.
 */
import { Logger } from '@nestjs/common';
import { dump } from 'js-yaml';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { DEFAULT_GUARD_SETTINGS } from '../../../common/schemas/settings.schema';
import { buildControlPrompt } from '../../../benchmarks/control/control-prompt';
import { buildExplainerPrompt } from '../prompts/explainer.prompt';
import { todayLine } from '../prompts/output-rules.prompt';
import { buildResearchBriefPrompt, buildResearchScopePrompt } from '../research/prompts/scope.prompt';
import { coverageOfFindings } from '../research/graph';
import { analytical, answer, buildPack, grounding, planOf, queriesOf, routerQuery, simple } from './shop-world.fixture';

const TODAY = '2026-10-08';
const QUESTION = 'Total amount of the orders of each customer last quarter';
const RANGE = { min: '2023-01-02', max: '2026-05-31' };
// Last quarter counted from today: July to September 2026
const PERIOD = `o.order_date >= DATE '2026-07-01' AND o.order_date < DATE '2026-10-01'`;
const SQL = `SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o WHERE ${PERIOD} GROUP BY o.customer_id`;
const SENTENCE = 'There is no data for 2026-07-01 to 2026-09-30. The data for orders covers 2023-01-02 to 2026-05-31.';

async function world(ranges: ContextPack['timeRanges']) {
  const { service, resolver } = grounding();
  const pack = await buildPack(service, QUESTION);
  pack.datasets = pack.datasets.map((d) =>
    d.name === 'orders'
      ? {
          ...d,
          yaml: dump({
            name: 'orders',
            source: 'public.orders',
            fields: ['id', 'customer_id', 'amount', 'order_date'].map((name) => ({
              name,
              expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
              ...(name === 'order_date' ? { dimension: { is_time: true }, ai_context: { data_type: 'date' } } : {}),
            })),
          }),
        }
      : d,
  );
  return { pack: { ...pack, timeRanges: ranges }, resolver };
}

const KNOWN = [{ dataset: 'orders', field: 'order_date', ...RANGE, refreshedAt: `${TODAY}T01:00:00.000Z` }];

async function ask(
  over: Partial<Parameters<typeof answer>[0]> = {},
  { ranges = KNOWN as ContextPack['timeRanges'], sql = SQL }: { ranges?: ContextPack['timeRanges']; sql?: string } = {},
) {
  const { pack, resolver } = await world(ranges);
  return answer({
    question: QUESTION,
    pack,
    resolver,
    replies: { route: simple(routerQuery({ sql })), text: 'Nothing was sold.' },
    rows: [],
    state: { today: TODAY },
    ...over,
  });
}

/** Every date literal of the statements sent: only those the question led to. */
const datesSent = (statements: Array<{ sql: string }>) => new Set(statements.flatMap((s) => s.sql.match(/\d{4}-\d{2}-\d{2}/g) ?? []));

describe('today in the prompts', () => {
  const LINE = todayLine(TODAY);

  it('says what today is and that a period never moves', () => {
    expect(LINE).toBe(
      'Today is 2026-10-08 (UTC). A relative period (last month, last quarter, this year, last 12 months) is counted from today. ' +
        'A month or quarter named without a year is the most recent one that has ended, counted from today. Never move a period to match the data. ' +
        // #962
        'When the question names no period, do not add one: use all the data, and say that no period was applied.',
    );
  });

  it('is in the router, planner and SQL builder prompts, once each', async () => {
    const run = await ask({
      replies: { route: analytical(), plan: planOf(['orders']), queries: queriesOf({ sql: SQL, datasets: ['orders'] }), text: 'Nothing was sold.' },
    });
    for (const purpose of ['route', 'plan_generation', 'query_generation']) {
      const call = run.calls.find((c) => c.purpose === purpose);
      expect({ purpose, found: call?.messages.join('\n').split(LINE).length }).toEqual({ purpose, found: 2 });
    }
  });

  it('is in both research scope prompts and in the control prompt; absent without a date', () => {
    const scope: any = { summary: null, startingConcepts: [], conversation: '', preferences: [], maxConceptToolCalls: 5, maxSubQuestions: 3 };
    expect(buildResearchScopePrompt({ ...scope, today: TODAY })).toContain(LINE);
    expect(buildResearchBriefPrompt({ ...scope, today: TODAY })).toContain(LINE);
    expect(buildResearchScopePrompt(scope)).not.toContain('Today is');
    const control = { databaseType: 'postgresql', schemaDump: 'TABLE s.t\n  id INTEGER' };
    expect(buildControlPrompt({ ...control, today: TODAY }).system).toContain(LINE);
    expect(buildControlPrompt(control).system).not.toContain('Today is');
  });
});

describe('a period the data does not have', () => {
  it('the answer says so first, in code; the SQL stays on the quarter counted from today', async () => {
    const run = await ask();

    expect(run.state.explainerOutput.narrative).toBe(`${SENTENCE}\n\nNothing was sold.`);
    expect(run.events.find((e) => e.type === 'message_chunk').content).toBe(`${SENTENCE}\n\n`);
    expect(run.state.explainerOutput.caveats[0]).toBe(SENTENCE);
    expect(run.state.cannotAnswer ?? null).toBeNull();
    const [step] = run.state.stepResults;
    expect(step.periodCoverage).toEqual({
      overlap: 'none',
      filters: [{ dataset: 'orders', field: 'order_date', requested: { from: '2026-07-01', to: '2026-09-30' }, covered: RANGE, overlap: 'none' }],
    });
    // The statement that answered is the one that was generated, and no other date was ever sent
    expect(run.state.executedQueries.find((q: any) => q.kind === 'answer').sql).toBe(SQL);
    expect(datesSent(run.statements)).toEqual(new Set(['2026-07-01', '2026-10-01']));
    expect(run.purposes.some((p) => /repair/.test(p))).toBe(false);

    const explainer = run.calls[run.calls.length - 1].messages[0];
    expect(explainer).toContain(`do not repeat it:\n> ${SENTENCE}`);
    expect(explainer).toContain('Do not present a zero or an empty value as a real result');
  });

  it.each([
    ['one row of zero', [[null, 0]]],
    ['zeros per customer', [[1, 0], [2, null]]],
  ])('%s is no result either', async (_name, rows) => {
    const run = await ask({ rows });
    expect(run.state.stepResults[0].periodCoverage.overlap).toBe('none');
    expect(run.state.explainerOutput.narrative.startsWith(SENTENCE)).toBe(true);
  });

  it('reads the range from the warehouse when it is not known; a reply that moves the period is never asked for', async () => {
    const run = await ask(
      {
        replies: { route: simple(routerQuery({ sql: SQL })), text: SQL.replace('2026-07-01', '2026-01-01').replace('2026-10-01', '2026-04-01') },
        result: (_c, sql) => (/MIN\(/i.test(sql) ? { columns: ['lo', 'hi'], rows: [[RANGE.min, RANGE.max]] } : { columns: ['customer_id', 'total'], rows: [] }),
      },
      { ranges: [] },
    );
    const [step] = run.state.stepResults;
    expect(step.emptyResultProbe.ranges).toEqual([{ column: 'order_date', ...RANGE }]);
    expect(step.periodCoverage.overlap).toBe('none');
    expect(step.sqlResult.rowCount).toBe(0);
    expect(run.state.explainerOutput.narrative.startsWith(SENTENCE)).toBe(true);
    expect(datesSent(run.statements)).toEqual(new Set(['2026-07-01', '2026-10-01']));
    expect(run.purposes).not.toContain('empty_result_repair');
  });

  it('is inconclusive when no range can be read: said, and never a pass', async () => {
    const run = await ask({ guards: { ...DEFAULT_GUARD_SETTINGS, emptyResultProbe: { enabled: false, maxFilters: 4 } } }, { ranges: [] });
    expect(run.state.stepResults[0].periodCoverage).toMatchObject({ overlap: 'inconclusive', filters: [{ reason: 'range_unknown' }] });
    expect(run.state.explainerOutput.narrative).toBe('Nothing was sold.');
    expect(run.state.explainerOutput.caveats).toContain('Whether the data has the requested period could not be checked.');
  });

  it('a placeholder end is not given as what the data covers', async () => {
    const run = await ask({}, { ranges: [{ ...KNOWN[0], max: '9999-12-31' }] });
    expect(run.state.stepResults[0].periodCoverage).toMatchObject({ overlap: 'inconclusive', filters: [{ covered: { min: RANGE.min, max: null }, reason: 'implausible_range' }] });
    expect(JSON.stringify(run.state.explainerOutput)).not.toContain('9999');
  });

  it('a part of the period: the answer stands, with the part it covers', async () => {
    const sql = SQL.replace(PERIOD, `o.order_date >= DATE '2026-01-01' AND o.order_date < DATE '2026-10-01'`);
    const run = await ask({ rows: [[1, 100]] }, { sql });
    expect(run.state.stepResults[0].periodCoverage.overlap).toBe('partial');
    const caveat = 'The data covers only 2026-01-01 to 2026-05-31 of the requested period (2026-01-01 to 2026-09-30).';
    expect(run.state.explainerOutput.caveats).toContain(caveat);
    expect(run.calls[run.calls.length - 1].messages[0]).toContain(caveat);
    expect(run.state.explainerOutput.narrative).toBe('Nothing was sold.');
  });

  it('a result with data is never said to have none', async () => {
    const run = await ask({ rows: [[1, 100]] });
    expect(run.state.stepResults[0].periodCoverage.overlap).not.toBe('none');
    expect(run.state.explainerOutput.narrative).toBe('Nothing was sold.');
  });

  it('with the switch off nothing is recorded or said', async () => {
    const run = await ask({ guards: { ...DEFAULT_GUARD_SETTINGS, periodCoverage: { enabled: false } } });
    expect(run.state.stepResults[0]).not.toHaveProperty('periodCoverage');
    expect(run.state.explainerOutput.narrative).toBe('Nothing was sold.');
  });

  it('logs no date of the data and no date asked for', async () => {
    const lines: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void lines.push(JSON.stringify(args))),
    );
    try {
      const run = await ask();
      expect(run.state.stepResults[0].periodCoverage.overlap).toBe('none');
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(lines.length).toBeGreaterThan(0);
    for (const date of [RANGE.min, RANGE.max, '2026-07-01', '2026-09-30']) expect(lines.join('\n')).not.toContain(date);
  });
});

it('the Explainer prompt has no section on the period without the sentence', () => {
  const args: any[] = ['q', { intent: 'i', grain: 'g' }, [], null, ''];
  const build = buildExplainerPrompt as (...a: any[]) => string;
  expect(build(...args, undefined, false, [], [], undefined)).toBe(build(...args));
  expect(build(...args)).not.toContain('No data for the period');
});

describe('Deep research: the coverage of the run', () => {
  const part = (overlap: string) => ({
    overlap,
    filters: [{ dataset: 'orders', field: 'order_date', requested: { from: '2026-07-01', to: '2026-09-30' }, covered: RANGE, overlap }],
  });
  const raw = (id: string, overlap: string | null, over: object = {}): any => ({
    subQuestionId: id,
    outcome: 'answered',
    stepResults: [{ stepId: 1, sqlResult: { rowCount: 0 }, ...(overlap ? { periodCoverage: part(overlap) } : {}) }],
    ...over,
  });

  it('is none only when every answered sub-question has none, and names the sub-question of each filter', () => {
    const none = coverageOfFindings([raw('sq1', 'none'), raw('sq2', 'none')])!;
    expect(none.overlap).toBe('none');
    expect(none.filters.map((f) => f.subQuestionId)).toEqual(['sq1', 'sq2']);
    expect(coverageOfFindings([raw('sq1', 'none'), raw('sq2', 'full')])!.overlap).toBe('partial');
    expect(coverageOfFindings([raw('sq1', 'none'), raw('sq2', null)])!.overlap).toBe('partial');
  });

  it('leaves out findings that were not answered and results joined from others', () => {
    expect(coverageOfFindings([raw('sq1', 'none'), raw('sq2', null, { outcome: 'failed' }), raw('sq3', null, { combine: { mode: 'duckdb' } })])!.overlap).toBe('none');
    expect(coverageOfFindings([raw('sq1', null)])).toBeNull();
  });
});
