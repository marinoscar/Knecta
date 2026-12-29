/**
 * The three modes of `dataAgent.guards.partialAnswer` (BF.6, #1233), run
 * through the real agent service, grounding, graph and nodes on the shop of
 * the business-first safety net. Models, warehouse and databases are fakes.
 */
import * as leftOutFilter from '../partial-answer/left-out-filter';
import * as partialAnswer from '../partial-answer/partial-answer';
import { attribute, CLIENT_NAMES } from '../partial-answer/partial-answer.fixture';
import { DataGapsService } from '../partial-answer/data-gaps.service';
import { type Case, HAS_TIER, shop, shopWithoutConcepts, silenceAndFix, wire } from './business-first-unchanged.fixture';
import { testAnswerModel } from '../../../../test/helpers/answer-model';

/** As it is, but open to a spy. */
jest.mock('../partial-answer/partial-answer', () => ({ __esModule: true, ...jest.requireActual('../partial-answer/partial-answer') }));
/** As it is, but open to a spy. */
jest.mock('../partial-answer/left-out-filter', () => ({ __esModule: true, ...jest.requireActual('../partial-answer/left-out-filter') }));

silenceAndFix();

type Mode = 'off' | 'observe' | 'on';

const SQL =
  'SELECT r.region_name, SUM(o.amount) AS revenue FROM public.orders o JOIN public.customers c ON o.customer_id = c.id JOIN public.regions r ON c.region_id = r.id GROUP BY r.region_name';
const where = (condition: string) => SQL.replace(' GROUP BY', ` WHERE ${condition} GROUP BY`);

const concept = (phrase: string, kind: string, mappedTo: string | null, essential?: boolean) => ({
  phrase,
  kind,
  mappedTo,
  derivedFrom: [],
  ...(essential === undefined ? {} : { essential }),
});
const KNOWN = [concept('revenue', 'measure', 'revenue', true), concept('clients', 'entity', 'customers', true), concept('region', 'attribute', 'regions.region_name', true)];
const TIER = concept('loyalty tier', 'attribute', null, false);

const shape = {
  datasetsUsed: ['orders', 'customers', 'regions'],
  relationshipsUsed: ['orders_customers', 'customers_regions'],
  measureDatasets: ['orders'],
  groupByColumns: ['region_name'],
  expectedColumns: ['region_name', 'revenue'],
  reconcileSql: null,
  chart: null,
};
const route = (requiredConcepts: unknown[], over: Record<string, unknown> = {}, name = 'simple') => ({
  route: name,
  intent: 'Revenue by region',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  query: name === 'simple' ? { sql: SQL, description: 'Revenue by region', assumptions: [], timeWindow: null, filters: [], ...shape, ...over } : null,
  requiredConcepts,
});
const plan = (requiredConcepts: unknown[] | undefined, over: Record<string, unknown> = {}) => ({
  complexity: 'analytical',
  intent: 'Revenue by region',
  metrics: ['revenue'],
  dimensions: ['region_name'],
  timeWindow: null,
  filters: [],
  grain: 'per region',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  requiredConcepts,
  steps: [{ id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: shape.datasetsUsed, expectedOutput: 'region_name, revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: ['regions'] }],
  ...over,
});
const queries = (fullSql = SQL, notes = '') => ({ queries: [{ stepId: 1, description: 'Revenue by region', fullSql, notes, ...shape }] });

const QUESTION = 'What is the revenue of clients by region, with their loyalty tier?';

async function ask(mode: Mode | undefined, structured: Record<string, unknown[]>, over: Partial<Case> & { read?: () => Promise<unknown>; benchmark?: boolean } = {}) {
  const { read = async () => [CLIENT_NAMES], benchmark, ...spec } = over;
  const w = wire(
    { world: shop, question: QUESTION, script: { structured }, dataAgent: mode ? { guards: { partialAnswer: { mode } } } : {}, ...spec },
    true,
  );
  const prisma: any = { $executeRaw: jest.fn(async () => 1) };
  prisma.$transaction = async (work: (tx: unknown) => Promise<unknown>) => work(prisma);
  const business: any = { attributesNamed: jest.fn(read) };
  const gaps = new DataGapsService(prisma, business);
  gaps.limitMs = 50;
  (w.service as any).dataGaps = gaps;
  if (benchmark) {
    const chat = await w.prisma.dataChat.findFirst({});
    w.prisma.dataChat.findFirst.mockResolvedValue({ ...chat, benchmarkId: 'bench-1' } as any);
  }
  const needed: unknown[] = [];
  const store = w.dataAgentService.updateAssistantMessage;
  w.dataAgentService.updateAssistantMessage = async (...args: any[]) => {
    needed.push(args[4]);
    return store(...args.slice(0, 4));
  };
  await w.service.executeAgent('chat-1', 'msg-1', spec.question ?? QUESTION, 'user-1', (e) => void w.events.push(e), testAnswerModel(), false, spec.mode ? { mode: spec.mode } : {});
  const captured = w.captured() as any;
  return {
    captured,
    needed,
    business,
    answer: w.stored[0],
    calls: captured.calls as any[],
    warehouse: (captured.statements as any[]).filter((s) => s.sql).map((s) => s.sql as string),
    record: () => gaps.record('ont-1', 'msg-1', needed[0] as any),
  };
}

const simple = (list: unknown[], over: Record<string, unknown> = {}) => ({ route_question: [route(list, over)] });
const analytical = (list: unknown[] | undefined, sql = SQL, notes = '') => ({
  route_question: [route([...KNOWN, TIER], {}, 'analytical')],
  create_plan: [plan(list)],
  generate_queries: [queries(sql, notes)],
});

describe('modes off and observe', () => {
  const cases: Array<[string, Record<string, unknown[]>]> = [
    ['a simple question', simple([...KNOWN, TIER])],
    ['an analytical question', analytical([...KNOWN, TIER])],
    ['a question that is refused', simple([...KNOWN, TIER, concept('churn rate', 'measure', null)])],
  ];

  it.each(cases)('%s: the same calls, prompts, statements, events and answer in both, and as with no such setting', async (_what, script) => {
    const [off, observe, unset] = [await ask('off', script), await ask('observe', script), await ask(undefined, script)];
    expect(observe.captured).toEqual(off.captured);
    expect(unset.captured).toEqual(off.captured);
    // Nothing is read before the answer, and what is stored names no gap
    for (const run of [off, observe, unset]) {
      expect(run.business.attributesNamed).not.toHaveBeenCalled();
      expect(run.answer.metadata).not.toHaveProperty('dataGaps');
      expect(run.answer.metadata).not.toHaveProperty('partialGaps');
      expect(JSON.stringify(run.calls)).not.toContain('essential');
    }
    expect(off.needed).toEqual([undefined]);
    // The default observes
    expect(unset.needed).toEqual(observe.needed);
    await expect(observe.record()).resolves.toMatchObject([{ kind: 'attribute', name: 'Client.has_loyalty_tier', displayName: 'Client · Loyalty tier' }]);
  });

  it('looks nothing up when everything has data, for a clarification and for a benchmark', async () => {
    const known = await ask('observe', simple(KNOWN));
    await expect(known.record()).resolves.toEqual([]);
    expect(known.business.attributesNamed).not.toHaveBeenCalled();
    const asks = { ...route([...KNOWN, TIER], {}, 'clarify'), confidenceLevel: 'low', clarificationQuestions: [{ question: 'Which clients?', assumption: 'All' }] };
    expect((await ask('observe', { route_question: [asks] })).needed).toEqual([undefined]);
    expect((await ask('observe', simple([...KNOWN, TIER]), { benchmark: true })).needed).toEqual([undefined]);
  });

  it.each(['information', 'conversational'])('looks nothing up for a question that asks for no data: %s', async (tier) => {
    const run = await ask('observe', { route_question: [route([TIER], {}, tier)] }, { question: 'What does loyalty tier mean?' });
    expect(run.answer.metadata.routing.tier).toBe(tier);
    expect(run.needed).toEqual([undefined]);
  });

  it('records the gap of a question that is refused for its measure', async () => {
    const question = `${QUESTION} And their churn rate?`;
    const run = await ask('observe', simple([...KNOWN, TIER, concept('churn rate', 'measure', null)]), { question });
    expect(run.answer.metadata.cannotAnswer).toBeDefined();
    await expect(run.record()).resolves.toHaveLength(1);
  });

  it('reads the list of the Planner when it made one, else the list of the Router; the plan holds only the first', async () => {
    const routed = await ask('observe', simple([...KNOWN, TIER]));
    expect(routed.answer.metadata.plan).not.toHaveProperty('requiredConcepts');
    const planned = await ask('observe', analytical([...KNOWN, concept('advisor', 'attribute', null)]), { question: `${QUESTION} Who is their advisor?` });
    await expect(planned.record()).resolves.toMatchObject([{ kind: 'relationship', name: 'Client.advised_by' }]);
  });

  it('records nothing for an ontology without business concepts', async () => {
    const run = await ask('observe', simple([...KNOWN, TIER]), { world: shopWithoutConcepts, read: async () => [] });
    await expect(run.record()).resolves.toEqual([]);
  });
});

describe('mode on', () => {
  it('answers a simple question without the extra column, and says so first', async () => {
    const run = await ask('on', simple([...KNOWN, TIER]));
    const said = 'The loyalty tier is not shown: it has no data yet.';
    expect(run.answer.content.startsWith(`${said}\n\n`)).toBe(true);
    expect(run.answer.content.split(said)).toHaveLength(2);
    expect(run.answer.metadata.caveats[0]).toBe(said);
    expect(run.answer.metadata.partialGaps).toEqual([
      { kind: 'attribute', name: 'Client.has_loyalty_tier', displayName: 'Client · Loyalty tier', definition: 'The level of a client in the loyalty programme.', leftOut: 'column' },
    ]);
    expect(run.answer.metadata.cannotAnswer).toBeUndefined();
    // Streamed before the first word of the model
    const chunks = run.captured.events.filter((e: any) => e.type === 'message_chunk');
    expect(chunks[0].content).toBe(`${said}\n\n`);
    expect(run.warehouse).toContain(SQL);
    // The same gaps are recorded after the answer
    await expect(run.record()).resolves.toHaveLength(1);
  });

  it('asks the models for `essential` and tells them what is left out in the words of the question', async () => {
    const run = await ask('on', analytical([...KNOWN, TIER]));
    const call = (name: string) => run.calls.find((c) => c.name === name);
    for (const name of ['route_question', 'create_plan']) {
      expect(call(name).schema.schema.properties.requiredConcepts.items.required).toContain('essential');
      expect(call(name).messages[0].content).toContain('## Extras With No Data');
    }
    expect(call('generate_queries').messages[0].content).toContain('## Left Out: No Data');
    expect(run.calls.at(-1).messages[0].content).toContain('## Left out of the answer');
    // Only the words of the question, never the name of the attribute (the terms of the context pack are there in every mode)
    expect(run.calls.at(-1).messages[0].content).toContain('- loyalty tier');
    expect(JSON.stringify(run.calls)).not.toMatch(/Client · Loyalty tier|has_loyalty_tier/);
    expect(run.answer.content).toMatch(/^The loyalty tier is not shown: it has no data yet\.\n\n/);
  });

  it('says that the list is not filtered', async () => {
    const question = 'What is the revenue by region of clients with a gold loyalty tier?';
    const run = await ask('on', simple([...KNOWN, concept('gold loyalty tier', 'filter_value', null, false)]), { question });
    expect(run.answer.content).toMatch(/^This list is not filtered by loyalty tier: it has no data yet\.\n\n/);
    expect(run.answer.metadata.partialGaps).toMatchObject([{ leftOut: 'filter' }]);
  });

  const refused = (run: Awaited<ReturnType<typeof ask>>) => {
    expect(run.answer.status).toBe('complete');
    expect(run.answer.metadata).not.toHaveProperty('partialGaps');
    expect(run.answer.metadata.followUps).toBeUndefined();
    return run.answer.metadata.cannotAnswer;
  };

  it.each<[string, unknown[]]>([
    ['the attribute is essential', [...KNOWN, { ...TIER, essential: true }]],
    ['the model did not say', [...KNOWN, concept('loyalty tier', 'attribute', null)]],
  ])('refuses the whole question before any query when %s', async (_why, list) => {
    const run = await ask('on', simple(list));
    expect(refused(run)).toMatchObject({ reason: 'no_data_yet', concepts: [{ name: 'Client.has_loyalty_tier', displayName: 'Client · Loyalty tier' }] });
    expect(run.warehouse).toEqual([]);
    expect(run.answer.content).toContain('The business model defines Client · Loyalty tier, but no data is mapped to it yet. No query was run.');
    // The Router is the only model call
    expect(run.calls).toHaveLength(1);
  });

  it.each<[string, unknown, string]>([
    ['measure', concept('churn rate', 'measure', null, false), 'no_matching_data'],
    ['main entity', concept('supplier', 'entity', null, false), 'no_data_yet'],
  ])('refuses a missing %s as today, whatever the model calls essential', async (_what, missing, reason) => {
    const question = `What is the revenue of clients by region, with the ${(missing as any).phrase} and loyalty tier?`;
    const script = simple([...KNOWN, TIER, missing]);
    const [on, observe] = [await ask('on', script, { question }), await ask('observe', script, { question })];
    expect(refused(on)).toEqual(observe.answer.metadata.cannotAnswer);
    expect(on.answer.metadata.cannotAnswer.reason).toBe(reason);
    expect(on.answer.content).toBe(observe.answer.content);
    expect(on.warehouse).toEqual([]);
  });

  describe('a substitute is never used', () => {
    it.each<[string, Record<string, unknown[]>]>([
      ['the Router names another column like it', simple([...KNOWN, TIER], { sql: SQL.replace('SELECT', 'SELECT c.name AS loyalty_tier,'), expectedColumns: ['loyalty_tier', 'region_name', 'revenue'] })],
      ['the Router assumes one', simple([...KNOWN, TIER], { assumptions: ['The client name is used as the loyalty tier'] })],
      ['the SQL Builder names one', analytical([...KNOWN, TIER], SQL.replace('SELECT', 'SELECT c.name AS "Loyalty tier",'))],
    ])('refused before the statement is sent: %s', async (_what, script) => {
      const run = await ask('on', script);
      expect(refused(run)).toMatchObject({ reason: 'no_data_yet' });
      expect(run.warehouse).toEqual([]);
    });

    it('nor filtered on another column', async () => {
      const question = 'What is the revenue by region of clients with a gold loyalty tier?';
      const list = [...KNOWN, concept('gold loyalty tier', 'filter_value', null, false)];
      const run = await ask('on', simple(list, { sql: where("c.name = 'gold'") }), { question });
      expect(refused(run)).toMatchObject({ reason: 'no_data_yet' });
      expect(run.warehouse).toEqual([]);
    });

    const question = 'What is the revenue by region of clients with a gold loyalty tier?';
    const list = [...KNOWN, concept('loyalty tier', 'attribute', null, false), concept('gold', 'filter_value', null, false)];
    const run = async (script: Record<string, unknown[]>) => {
      const on = await ask('on', script, { question });
      return { reason: on.answer.metadata.cannotAnswer?.reason, warehouse: on.warehouse, content: on.answer.content as string };
    };

    it.each(['o.amount > 1000', "c.name = 'VIP'", 'c.id < 100', 'c.active = TRUE'])('nor by a value nobody asked for: %s', async (condition) => {
      await expect(run(simple(list, { sql: where(condition) }))).resolves.toMatchObject({ reason: 'no_data_yet', warehouse: [] });
      await expect(run(analytical(list, where(condition)))).resolves.toMatchObject({ reason: 'no_data_yet', warehouse: [] });
    });

    it('nor in the second statement of an answer, nor in Python, nor in a statement that cannot be read', async () => {
      const refusal = { reason: 'no_data_yet', warehouse: [] };
      await expect(run(simple(list, { reconcileSql: where('o.amount > 1000') }))).resolves.toMatchObject(refusal);
      await expect(run(simple(list, { sql: `${SQL} HAVING HAVING` }))).resolves.toMatchObject(refusal);
      const python = analytical(list);
      const step = (python.create_plan[0] as any).steps[0];
      python.create_plan = [plan(list, { steps: [step, { ...step, id: 2, strategy: 'python', dependsOn: [1] }] })];
      await expect(run(python)).resolves.toMatchObject(refusal);
    });

    it('but the rest of the question is answered, and says that it is not filtered', async () => {
      const answered = await run(simple(list));
      expect(answered.reason).toBeUndefined();
      expect(answered.content).toMatch(/^This list is not filtered by loyalty tier: it has no data yet\.\n\n/);
    });
  });

  describe('a value of the question may say the attribute without data: a filter is left out', () => {
    const RISK = { ...CLIENT_NAMES, attributes: [attribute('Client.risk_level', 'Risk level')] };
    const question = 'What is the revenue by region of clients who are high risk?';
    const level = concept('risk level', 'attribute', null, false);
    const high = (mappedTo: string | null = null, essential = false) => concept('high', 'filter_value', mappedTo, essential);
    const stored = { matches: [{ phrase: 'high', value: 'High', dataset: 'orders', field: 'priority', matchType: 'exact', score: 1 }], lists: [], ranges: [] };
    const world = () => shop({ valueIndex: stored } as any);
    const run = async (script: Record<string, unknown[]>, over: Parameters<typeof ask>[2] = {}) => {
      const on = await ask('on', script, { question, read: async () => [RISK], ...over });
      return { reason: on.answer.metadata.cannotAnswer?.reason, warehouse: on.warehouse, content: on.answer.content as string, gaps: on.answer.metadata.partialGaps };
    };
    const refusal = { reason: 'no_data_yet', warehouse: [] };
    const NOT_FILTERED = /^This list is not filtered by risk level: it has no data yet\.\n\n/;

    it.each<[string, unknown[], Parameters<typeof ask>[2]]>([
      ['the value is an extra without data', [level, high()], {}],
      ['the value is essential', [level, high(null, true)], {}],
      ['the value index has the value for another field', [level, high()], { world }],
      ['the value is mapped to a real column', [level, high('orders.amount')], {}],
      ['only the attribute is listed', [level], {}],
      ['the filter is listed as an attribute', [concept('high risk', 'attribute', null, false)], {}],
    ])('%s: it says "not filtered by"', async (_what, extra, over) => {
      const answered = await run(simple([...KNOWN, ...extra]), over);
      expect(answered).toMatchObject({ reason: undefined, gaps: [{ name: 'Client.risk_level', leftOut: 'filter' }] });
      expect(answered.content).toMatch(NOT_FILTERED);
    });

    it.each<[string, unknown[], string, Parameters<typeof ask>[2]]>([
      ['the value index gives a stand-in', [level, high()], "o.priority = 'High'", { world }],
      ['the value index gives one, and only the attribute is listed', [level], "o.priority = 'High'", { world }],
      ['the value is mapped to a real column', [level, high('orders.amount')], 'o.amount > 1000', {}],
      ['the value is essential', [level, high(null, true)], "o.priority = 'High'", {}],
    ])('refused before the statement is sent: %s', async (_what, extra, condition, over) => {
      await expect(run(simple([...KNOWN, ...extra], { sql: where(condition) }), over)).resolves.toMatchObject(refusal);
      await expect(run({ ...analytical([...KNOWN, ...extra], where(condition)), route_question: [route([...KNOWN, ...extra], {}, 'analytical')] }, over)).resolves.toMatchObject(refusal);
    });

    it('refuses when a value that has data may be about something else, but does not say so', async () => {
      const asked = 'What is the revenue by region of high value clients, with their risk level?';
      await expect(run(simple([...KNOWN, level, high('orders.amount')]), { question: asked })).resolves.toMatchObject(refusal);
      const says = 'What is the revenue by region of clients in the region North, with their risk level?';
      const answered = await run(simple([...KNOWN, level, concept('region North', 'filter_value', 'regions.region_name', true)], { sql: where("r.region_name = 'North'") }), { question: says });
      expect(answered).toMatchObject({ reason: undefined, gaps: [{ leftOut: 'column' }] });
    });

    it.each([
      'o.amount > (SELECT AVG(amount) FROM public.orders)',
      'o.amount >= (SELECT PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY amount) FROM public.orders)',
      'o.amount > c.region_id',
      'c.region_id IS NOT NULL',
      'c.id IN (SELECT customer_id FROM public.orders)',
    ])('refuses a stand-in without a value: %s', async (condition) => {
      await expect(run(simple([...KNOWN, level, high()], { sql: where(condition) }))).resolves.toMatchObject(refusal);
      // Also when only a column is left out
      const column = await ask('on', simple([...KNOWN, TIER], { sql: where(condition) }));
      expect(refused(column)).toMatchObject({ reason: 'no_data_yet' });
      expect(column.warehouse).toEqual([]);
    });

    it.each([
      ['a cut nobody asked for', `${SQL} ORDER BY revenue DESC LIMIT 10`],
      ['a value of a CTE', `WITH p AS (SELECT 1000 AS lim) ${SQL.replace(' GROUP BY', ' CROSS JOIN p WHERE o.amount > p.lim GROUP BY')}`],
    ])('refuses %s', async (_what, sql) => {
      await expect(run(simple([...KNOWN, level, high()], { sql }))).resolves.toMatchObject(refusal);
      expect(refused(await ask('on', simple([...KNOWN, TIER], { sql })))).toMatchObject({ reason: 'no_data_yet' });
    });

    it('answers with a cut the question asks for', async () => {
      const asked = 'What are the top 10 regions by revenue of clients who are high risk?';
      const sql = `${SQL} ORDER BY revenue DESC LIMIT 10`;
      expect((await run(simple([...KNOWN, level, high()], { sql }), { question: asked })).content).toMatch(NOT_FILTERED);
    });
  });

  it('refuses a step in Python for a left-out column too', async () => {
    const python = analytical([...KNOWN, TIER]);
    const step = (python.create_plan[0] as any).steps[0];
    python.create_plan = [plan([...KNOWN, TIER], { steps: [step, { ...step, id: 2, strategy: 'python', dependsOn: [1] }] })];
    const run = await ask('on', python);
    expect(refused(run)).toMatchObject({ reason: 'no_data_yet' });
    expect(run.warehouse).toEqual([]);
  });

  describe('nothing is refused without need', () => {
    it('for a period the model lists as an attribute', async () => {
      const question = 'What is the revenue of clients by region last month?';
      const script = simple([...KNOWN, concept('last month', 'attribute', null, false)], { sql: where("o.order_date >= DATE '2025-12-01' AND o.order_date < DATE '2026-01-01'") });
      const [on, observe] = [await ask('on', script, { question }), await ask('observe', script, { question })];
      expect(on.answer.content).toBe(observe.answer.content);
      expect(on.answer.metadata.cannotAnswer).toBeUndefined();
    });

    it('for an attribute that has data and that the query shows, although the model found none', async () => {
      const question = 'What is the revenue of clients by region, with their names?';
      const list = [...KNOWN, concept('names', 'attribute', null, false)];
      const shown = await ask('on', simple(list, { sql: SQL.replace('SELECT', 'SELECT c.name,').replace('GROUP BY', 'GROUP BY c.name,'), expectedColumns: ['name', 'region_name', 'revenue'] }), { question });
      expect(shown.answer.metadata.cannotAnswer).toBeUndefined();
      // Another column under its name
      const other = { sql: SQL.replace('SELECT', 'SELECT c.state AS name,').replace('GROUP BY', 'GROUP BY c.state,'), expectedColumns: ['name', 'region_name', 'revenue'] };
      expect(refused(await ask('on', simple(list, other), { question }))).toMatchObject({ unmatched: true });
      // Only the model says that it is shown
      expect(refused(await ask('on', simple(list, { expectedColumns: ['name', 'region_name', 'revenue'] }), { question }))).toMatchObject({ unmatched: true });
      // Not shown: nothing would say so
      expect(refused(await ask('on', simple(list), { question }))).toMatchObject({ unmatched: true });
    });

    it('for the condition of a metric of the semantic model', async () => {
      const expression = "SUM(CASE WHEN orders.status <> 'cancelled' THEN orders.amount END)";
      const world = () => { const w = shop(); return { ...w, metrics: w.metrics.map((m) => (m.name === 'revenue' ? { ...m, expression } : m)) }; };
      const sql = (status: string) => SQL.replace('SUM(o.amount)', `SUM(CASE WHEN o.status <> '${status}' THEN o.amount END)`);
      const run = (status: string) => ask('on', simple([...KNOWN, TIER], { sql: sql(status) }), { world });
      expect((await run('cancelled')).answer.metadata.cannotAnswer).toBeUndefined();
      expect(refused(await run('returned'))).toMatchObject({ reason: 'no_data_yet' });
    });
  });

  describe('a period is never left out without a word', () => {
    const question = 'What is the revenue of clients by region last month?';
    const MONTH = concept('last month', 'attribute', null, false);
    const dated = where("o.order_date >= DATE '2025-12-01' AND o.order_date < DATE '2026-01-01'");

    it.each<[string, Record<string, unknown[]>]>([
      ['the statement of the Router', simple([...KNOWN, MONTH])],
      ['listed as a value', simple([...KNOWN, { ...MONTH, kind: 'filter_value' }])],
      ['the statement of the SQL Builder', { ...analytical([...KNOWN, MONTH]), route_question: [route([...KNOWN, MONTH], {}, 'analytical')] }],
      ['only the Planner lists it', { ...analytical([...KNOWN, MONTH]), route_question: [route(KNOWN, {}, 'analytical')] }],
    ])('refuses when it is in no statement: %s', async (_what, script) => {
      const run = await ask('on', script, { question });
      expect(refused(run)).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['last month'], unmatched: true });
      expect(run.warehouse).toEqual([]);
      expect((await ask('observe', script, { question })).answer.metadata.cannotAnswer).toBeUndefined();
    });

    it('answers when the SQL Builder keeps to it', async () => {
      const script = { ...analytical([...KNOWN, MONTH], dated), route_question: [route([...KNOWN, MONTH], {}, 'analytical')] };
      expect((await ask('on', script, { question })).answer.metadata.cannotAnswer).toBeUndefined();
    });

    it('also beside an attribute without data', async () => {
      const both = { question: 'What is the revenue of clients by region last month, with their loyalty tier?' };
      expect(refused(await ask('on', simple([...KNOWN, TIER, MONTH]), both))).toMatchObject({ unmatched: true });
      expect((await ask('on', simple([...KNOWN, TIER, MONTH], { sql: dated }), both)).answer.metadata.partialGaps).toHaveLength(1);
    });
  });

  describe('the check itself never fails an answer', () => {
    const question = 'What is the revenue by region of active clients, with their loyalty tier?';
    const LOOP = `WITH t AS (SELECT id, CASE WHEN active THEN true ELSE false END AS active FROM public.customers) ${SQL.replace(' GROUP BY', ' JOIN t ON t.id = c.id WHERE t.active GROUP BY')}`;

    it('for a boolean of a CTE that is made from a column of the same name', async () => {
      for (const script of [simple([...KNOWN, TIER], { sql: LOOP }), simple([...KNOWN, TIER], { sql: LOOP.replace('t.active', 'active') })]) {
        const run = await ask('on', script, { question });
        expect(run.answer.status).toBe('complete');
        expect(run.answer.metadata.error).toBeUndefined();
      }
      // Nobody asked for active clients here
      const run = await ask('on', simple([...KNOWN, TIER], { sql: LOOP }));
      expect(refused(run)).toMatchObject({ reason: 'no_data_yet' });
      expect(run.warehouse).toEqual([]);
    });

    it.each(['usesLeftOut', 'conditionsOf'] as const)('refuses when it throws: %s', async (name) => {
      const spy = jest.spyOn(name === 'usesLeftOut' ? partialAnswer : leftOutFilter, name as never).mockImplementation((() => { throw new RangeError('Maximum call stack size exceeded'); }) as never);
      try {
        for (const script of [simple([...KNOWN, TIER]), analytical([...KNOWN, TIER])]) {
          const run = await ask('on', script);
          expect(refused(run)).toMatchObject({ reason: 'no_data_yet' });
          expect(run.warehouse).toEqual([]);
        }
      } finally {
        spy.mockRestore();
      }
    });

    it('refuses when the decision throws', async () => {
      const spy = jest.spyOn(partialAnswer, 'decidePartialAnswer').mockImplementation(() => { throw new Error('broken'); });
      try {
        const run = await ask('on', simple([...KNOWN, TIER]));
        expect(refused(run)).toMatchObject({ unmatched: true, missingConcepts: ['loyalty tier'] });
        expect(run.warehouse).toEqual([]);
        expect((await ask('on', simple(KNOWN))).answer.metadata.cannotAnswer).toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    });
  });

  it.each([
    ['a column under a name like it', SQL.replace('SELECT', 'SELECT c.name AS tier,')],
    ['a calculation', SQL.replace('SUM(o.amount)', 'SUM(o.amount * c.is_vip)')],
    ['a calculation with a floor', SQL.replace('SUM(o.amount)', 'SUM(GREATEST(o.amount - 1000, 0))')],
    ['two equal columns of no relationship', where('o.ship_country = r.country')],
  ])('refuses %s', async (_what, sql) => {
    const run = await ask('on', simple([...KNOWN, TIER], { sql }));
    expect(refused(run)).toMatchObject({ reason: 'no_data_yet' });
    expect(run.warehouse).toEqual([]);
  });

  it('refuses the first rows in an order nobody asked for', async () => {
    const question = 'What are the top 5 regions by revenue of clients, with their loyalty tier?';
    const top = (order: string) => ask('on', simple([...KNOWN, TIER], { sql: `${SQL} ORDER BY ${order} DESC LIMIT 5` }), { question });
    expect(refused(await top('AVG(c.score)'))).toMatchObject({ reason: 'no_data_yet' });
    for (const order of ['revenue', '2', 'SUM(o.amount)']) expect((await top(order)).answer.metadata.partialGaps).toHaveLength(1);
  });

  it('says that an attribute is not shown and not filtered by when both were asked, or may have been', async () => {
    const question = 'What is the revenue by region of clients in Cartago, with their loyalty tier?';
    const run = await ask('on', simple([...KNOWN, TIER, concept('Cartago', 'filter_value', null, false)]), { question });
    const said = 'The loyalty tier is not shown, and this list is not filtered by it: it has no data yet.';
    expect(run.answer.content.startsWith(`${said}\n\n`)).toBe(true);
    expect(run.answer.metadata.caveats[0]).toBe(said);
    expect(run.answer.metadata.partialGaps).toMatchObject([{ leftOut: 'filter', notShown: true }]);
  });

  it('keeps an item only the Router or only the Planner lists: said first, in the caveats, in the metadata and to the SQL Builder', async () => {
    const question = `${QUESTION} And their advisor?`;
    const advisor = concept('advisor', 'attribute', null, false);
    const script = { ...analytical([...KNOWN, advisor]), route_question: [route([...KNOWN, TIER], {}, 'analytical')] };
    const run = await ask('on', script, { question });
    expect(run.answer.metadata.partialGaps.map((g: any) => g.name).sort()).toEqual(['Client.advised_by', 'Client.has_loyalty_tier']);
    const said = ['The loyalty tier is not shown: it has no data yet.', '"Client is advised by Employee" is not shown: it has no data yet.'];
    expect(run.answer.content.startsWith(`${said.join('\n\n')}\n\n`)).toBe(true);
    expect(run.answer.metadata.caveats.slice(0, 2)).toEqual(said);
    const prompt = run.calls.find((c) => c.name === 'generate_queries').messages[0].content.split('## Left Out: No Data')[1];
    for (const phrase of ['loyalty tier', 'advisor']) expect(prompt).toContain(`- ${phrase}`);
  });

  it('says it in a follow-up too, where the words are only in the turn before', async () => {
    const before = (await ask('observe', simple(KNOWN))).answer;
    const turn = (role: string, content: string, metadata: unknown, at: string) => ({ id: `msg-${role}`, chatId: 'chat-1', role, content, status: 'complete', metadata, createdAt: new Date(`2026-01-15T11:59:0${at}Z`) });
    const history = [turn('user', QUESTION, null, '0'), turn('assistant', before.content, before.metadata, '5')];
    const script = (extra: unknown) => ({ route_question: [{ ...route([...KNOWN, extra]), followUpOf: 'previous' }] });
    const run = await ask('on', script(TIER), { question: 'And for 2025?', history });
    expect(run.answer.content).toMatch(/^The loyalty tier is not shown: it has no data yet\./);
    const colour = await ask('on', script(concept('favourite colour', 'attribute', null, false)), { question: 'And for 2025?', history });
    expect(refused(colour)).toMatchObject({ unmatched: true, missingConcepts: ['favourite colour'] });
    const essential = await ask('on', script({ ...TIER, essential: true }), { question: 'And for 2025?', history });
    expect(refused(essential)).toMatchObject({ reason: 'no_data_yet' });
  });

  it('refuses when only one of them says that the attribute is essential', async () => {
    const essential = { ...TIER, essential: true };
    for (const [router, planner] of [[TIER, essential], [essential, TIER]]) {
      const script = { ...analytical([...KNOWN, planner]), route_question: [route([...KNOWN, router], {}, 'analytical')] };
      const run = await ask('on', script);
      expect(refused(run)).toMatchObject({ reason: 'no_data_yet' });
      expect(run.warehouse).toEqual([]);
    }
  });

  describe('nothing is left out without a word', () => {
    const COLOUR = concept('favourite colour', 'attribute', null, false);
    const question = 'What is the revenue of clients by region, with their favourite colour?';

    it('refuses an extra the business model does not have, and says that it was not matched', async () => {
      const run = await ask('on', simple([...KNOWN, COLOUR]), { question });
      expect(refused(run)).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['favourite colour'], unmatched: true });
      expect(run.answer.content).toContain('I could not match "favourite colour" to the data available to me. No query was run.');
      expect(run.warehouse).toEqual([]);
      // Off and observe answer as before
      const observe = await ask('observe', simple([...KNOWN, COLOUR]), { question });
      expect(observe.answer.metadata.cannotAnswer).toBeUndefined();
    });

    it('also in an ontology without business concepts', async () => {
      const run = await ask('on', simple([...KNOWN, COLOUR]), { question, world: shopWithoutConcepts, read: async () => [] });
      expect(refused(run)).toMatchObject({ unmatched: true });
    });

    it('answers a value alone as today: the models are told to keep it', async () => {
      const gold = { question: 'What is the revenue by region of gold clients?' };
      const script = simple([...KNOWN, concept('gold', 'filter_value', null, false)]);
      const [on, observe] = [await ask('on', script, gold), await ask('observe', script, gold)];
      expect(on.answer.content).toBe(observe.answer.content);
      expect(on.answer.metadata).not.toHaveProperty('partialGaps');
      expect(on.calls[0].messages[0].content).toContain('Never leave out anything else because it has no data: a value alone ("gold clients")');
    });
  });

  it('keeps the decision of the Router when the Planner forgets the attribute', async () => {
    const run = await ask('on', analytical(KNOWN));
    expect(run.answer.metadata.partialGaps).toMatchObject([{ name: 'Client.has_loyalty_tier' }]);
    expect(run.answer.content).toMatch(/^The loyalty tier is not shown/);
  });

  it('refuses when the business model cannot be read in time: nothing could say what is left out', async () => {
    const script = simple([...KNOWN, TIER]);
    for (const read of [() => new Promise<never>(() => undefined), async () => { throw new Error('down'); }, async () => []]) {
      const run = await ask('on', script, { read });
      expect(refused(run)).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['loyalty tier'], unmatched: true });
      expect(run.warehouse).toEqual([]);
    }
  });

  it('is as today when everything has data: the business model is not read', async () => {
    const [on, observe] = [await ask('on', simple(KNOWN)), await ask('observe', simple(KNOWN))];
    expect(on.answer.content).toBe(observe.answer.content);
    expect(on.business.attributesNamed).not.toHaveBeenCalled();
  });

  it('is off with the concept coverage guard off: there is no list', async () => {
    const script = simple([...KNOWN, TIER]);
    const w = (mode: Mode) => ask(mode, script, { dataAgent: { guards: { conceptCoverage: { enabled: false }, partialAnswer: { mode } } } });
    const [on, off] = [await w('on'), await w('off')];
    expect(on.captured).toEqual(off.captured);
    expect(on.needed).toEqual([undefined]);
  });

  it('the harness knows the attribute it asks for', () => {
    expect(HAS_TIER.key).toBe(CLIENT_NAMES.attributes[0].key);
  });
});
