/**
 * The three modes of `dataAgent.guards.partialAnswer` (BF.6, #1233), run
 * through the real agent service, grounding, graph and nodes on the shop of
 * the business-first safety net. Models, warehouse and databases are fakes.
 */
import { CLIENT_NAMES } from '../partial-answer/partial-answer.fixture';
import { DataGapsService } from '../partial-answer/data-gaps.service';
import { type Case, HAS_TIER, shop, shopWithoutConcepts, silenceAndFix, wire } from './business-first-unchanged.fixture';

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
  await w.service.executeAgent('chat-1', 'msg-1', spec.question ?? QUESTION, 'user-1', (e) => void w.events.push(e), undefined, undefined, false, spec.mode ? { mode: spec.mode } : {});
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

  it('gives nothing to look up when everything has data, for a clarification, for a benchmark and with an unread business model', async () => {
    expect((await ask('observe', simple(KNOWN))).needed).toEqual([undefined]);
    const asks = { ...route([...KNOWN, TIER], {}, 'clarify'), confidenceLevel: 'low', clarificationQuestions: [{ question: 'Which clients?', assumption: 'All' }] };
    expect((await ask('observe', { route_question: [asks] })).needed).toEqual([undefined]);
    expect((await ask('observe', simple([...KNOWN, TIER]), { benchmark: true })).needed).toEqual([undefined]);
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
  });

  it('keeps the decision of the Router when the Planner forgets the attribute', async () => {
    const run = await ask('on', analytical(KNOWN));
    expect(run.answer.metadata.partialGaps).toMatchObject([{ name: 'Client.has_loyalty_tier' }]);
    expect(run.answer.content).toMatch(/^The loyalty tier is not shown/);
  });

  it('answers as today when the business model cannot be read in time, and when nothing matches it', async () => {
    const script = simple([...KNOWN, TIER]);
    const today = await ask('observe', script);
    for (const read of [() => new Promise<never>(() => undefined), async () => { throw new Error('down'); }, async () => []]) {
      const run = await ask('on', script, { read });
      expect(run.answer.content).toBe(today.answer.content);
      expect(run.answer.metadata).not.toHaveProperty('partialGaps');
    }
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
