/**
 * #853 — ask which dataset to use when several hold the measure of a question.
 *
 * Unit tests of the guard (`utils/competing-measures.ts`) and the real graph
 * with the model's answers mocked: two production datasets both hold an oil
 * volume, and nothing in the question says which.
 */
import { buildDataAgentGraph } from '../graph';
import { buildExplainerPrompt } from '../prompts/explainer.prompt';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import {
  checkCompetingMeasures,
  MAX_COMPETING_CANDIDATES,
  runCompetingMeasures,
  type CompetingMeasuresInput,
  type MeasureCatalog,
} from '../utils/competing-measures';
import type { CoveredConcept } from '../utils/concept-coverage';
import { buildResultCaveats } from '../utils/result-caveats';
import { DEFAULT_GUARD_SETTINGS } from '../../../common/schemas/settings.schema';

const field = (name: string, label = '', synonyms: string[] = [], isTime = false) => ({ name, label, synonyms, isTime });
const dataset = (name: string, label: string, description: string, fields: ReturnType<typeof field>[], synonyms: string[] = [], primaryKey: string[] = []) => ({
  name,
  label,
  description,
  synonyms,
  primaryKey,
  fields,
});

const DAILY = dataset('daily_production', 'Daily production', 'One row per well and day. Is loaded each night.', [
  field('well_id'),
  field('production_date', 'Production date', [], true),
  field('oil_volume', 'Oil volume'),
]);
const MONTHLY = dataset('monthly_production', 'Monthly production', 'One row per well and month, has corrections.', [
  field('well_id'),
  field('production_month', 'Production month', [], true),
  field('oil_volume', 'Oil volume'),
]);
const WELLS = dataset('wells', 'Wells', '', [field('well_id'), field('well_name')], [], ['well_id']);
const CATALOG: MeasureCatalog = {
  datasets: [DAILY, MONTHLY, WELLS],
  metrics: [],
  relationships: [
    { fromDataset: 'daily_production', toDataset: 'wells', fromColumns: ['well_id'], toColumns: ['well_id'] },
    { fromDataset: 'monthly_production', toDataset: 'wells', fromColumns: ['well_id'], toColumns: ['well_id'] },
  ],
};

const measure = (phrase: string, object = 'daily_production.oil_volume'): CoveredConcept => ({ phrase, kind: 'measure', mappedTo: object, coveredBy: 'mapped', object });

function input(overrides: Partial<CompetingMeasuresInput> = {}): CompetingMeasuresInput {
  return {
    concepts: [measure('oil volume')],
    catalog: CATALOG,
    question: 'What was the oil volume in October?',
    packDatasets: ['daily_production', 'wells'],
    preferences: [],
    previousDatasets: [],
    usedDatasets: [],
    ...overrides,
  };
}

const CANDIDATES = [
  { dataset: 'daily_production', field: 'oil_volume' },
  { dataset: 'monthly_production', field: 'oil_volume' },
];

describe('checkCompetingMeasures (#853)', () => {
  it('two datasets hold the measure and the question names neither: ambiguous, also for a dataset outside the pack', () => {
    const { outcome, clarifications } = checkCompetingMeasures(input({ usedDatasets: ['monthly_production'] }));
    expect(outcome).toEqual({ checked: true, phrases: 1, candidates: CANDIDATES, resolvedBy: null, resolvedTo: [], clarified: false });
    expect(clarifications).toEqual([
      {
        question:
          'Which data should I use for oil volume: Daily production (One row per well and day) or Monthly production (One row per well and month)?',
        assumption: 'Use Monthly production (monthly_production.oil_volume) for oil volume.',
        assumed: 'monthly_production',
      },
    ]);
  });

  it('a phrase that takes a word from the dataset competes too ("oil production")', () => {
    const { clarifications } = checkCompetingMeasures(input({ concepts: [measure('oil production')], question: 'What was oil production in October?' }));
    expect(clarifications).toHaveLength(1);
  });

  it.each(['What was the monthly oil volume?', 'Oil volume in October from monthly production', 'Oil volume in October\n\nClarification: Monthly production'])(
    'the question chooses: %s',
    (question) => {
      const { outcome, clarifications } = checkCompetingMeasures(input({ question }));
      expect(clarifications).toEqual([]);
      expect(outcome).toMatchObject({ resolvedBy: 'question', resolvedTo: ['monthly_production'], candidates: CANDIDATES });
    },
  );

  it('the assumption, sent back as the reply, chooses', () => {
    const [{ assumption }] = checkCompetingMeasures(input()).clarifications;
    const { outcome } = checkCompetingMeasures(input({ question: `What was the oil volume in October?\n\nAssumptions to use: ${assumption}` }));
    expect(outcome).toMatchObject({ resolvedBy: 'question', resolvedTo: ['daily_production'] });
  });

  it('a dataset whose name is inside another name can be chosen', () => {
    const plain = { ...DAILY, name: 'production', label: 'Production' };
    const catalog = { ...CATALOG, datasets: [plain, MONTHLY] };
    const ask = (question: string) => checkCompetingMeasures(input({ catalog, question })).outcome.resolvedTo;
    expect(ask('oil volume of production')).toEqual(['production']);
    expect(ask('oil volume of monthly production')).toEqual(['monthly_production']);
  });

  it('a metric of the model that matches wins', () => {
    const catalog = { ...CATALOG, metrics: [{ name: 'net_oil', synonyms: ['total oil volume'] }] };
    const { outcome, clarifications } = checkCompetingMeasures(input({ catalog }));
    expect(clarifications).toEqual([]);
    expect(outcome).toMatchObject({ resolvedBy: 'metric', resolvedTo: ['net_oil'] });
  });

  it('a saved preference chooses by its value; its key, which lists every dataset, does not', () => {
    const [{ question }] = checkCompetingMeasures(input()).clarifications;
    expect(checkCompetingMeasures(input({ preferences: [{ key: 'production data', value: 'use the monthly one' }] })).outcome).toMatchObject({
      resolvedBy: 'preference',
      resolvedTo: ['monthly_production'],
    });
    expect(checkCompetingMeasures(input({ preferences: [{ key: `${question} (other)`, value: '' }] })).clarifications).toHaveLength(1);
    // Answered in words that name no dataset: not asked again
    expect(checkCompetingMeasures(input({ preferences: [{ key: question, value: 'the finer one' }] })).outcome).toMatchObject({ resolvedBy: 'preference', resolvedTo: [] });
    expect(checkCompetingMeasures(input({ preferences: [{ key: 'currency', value: 'USD' }] })).clarifications).toHaveLength(1);
  });

  it('the previous answer chooses', () => {
    expect(checkCompetingMeasures(input({ previousDatasets: ['monthly_production', 'wells'] })).outcome).toMatchObject({
      resolvedBy: 'previous_turn',
      resolvedTo: ['monthly_production'],
    });
  });

  it('a synonym in one dataset competes with a name in another', () => {
    const catalog: MeasureCatalog = {
      datasets: [
        dataset('downtime_events', 'Downtime events', '', [field('downtime_hours')], [], ['event_id']),
        dataset('npt_log', 'NPT log', '', [field('hours', 'Hours', ['downtime'])]),
      ],
      metrics: [],
      relationships: [],
    };
    const { clarifications } = checkCompetingMeasures(input({ catalog, concepts: [measure('downtime', 'npt_log.hours')], question: 'Show downtime by type.' }));
    expect(clarifications[0].question).toBe('Which data should I use for downtime: NPT log or Downtime events (one row per event id)?');
  });

  it('key fields, time fields and one candidate are not ambiguous', () => {
    for (const phrase of ['well id', 'production date', 'well name']) {
      expect(checkCompetingMeasures(input({ concepts: [measure(phrase)] }))).toMatchObject({ clarifications: [], outcome: { checked: true, candidates: [] } });
    }
  });

  it('only measures are looked at', () => {
    const concepts: CoveredConcept[] = [
      { ...measure('oil volume'), kind: 'derived' },
      { ...measure('oil volume'), kind: 'attribute' },
    ];
    expect(checkCompetingMeasures(input({ concepts })).outcome).toMatchObject({ phrases: 0, candidates: [] });
  });

  it(`offers at most ${MAX_COMPETING_CANDIDATES} datasets, those of the pack first`, () => {
    const many = Array.from({ length: 8 }, (_, i) => dataset(`set_${i}`, `Set ${i}`, '', [field('oil_volume')]));
    const { outcome } = checkCompetingMeasures(input({ catalog: { ...CATALOG, datasets: many }, packDatasets: ['set_7'] }));
    expect(outcome.candidates).toHaveLength(MAX_COMPETING_CANDIDATES);
    expect(outcome.candidates[0].dataset).toBe('set_7');
  });

  it('the outcome holds no phrase', () => {
    expect(JSON.stringify(checkCompetingMeasures(input()).outcome)).not.toContain('oil volume');
  });
});

describe('runCompetingMeasures (#853)', () => {
  const rest = () => {
    const { catalog: _catalog, concepts: _concepts, ...others } = input();
    return others;
  };

  it('asks once per message, for the first of two measures', async () => {
    const catalog = { ...CATALOG, datasets: CATALOG.datasets.map((d) => ({ ...d, fields: [...d.fields, field('gas_volume')] })) };
    const r = await runCompetingMeasures(async () => catalog, [measure('oil volume'), measure('gas volume')], rest(), true);
    expect(r.ask?.question).toContain('for oil volume');
    expect(r).toMatchObject({ assumptions: [], outcome: { clarified: true, phrases: 2 } });
  });

  it('at the round limit it assumes instead of asking', async () => {
    const r = await runCompetingMeasures(async () => CATALOG, [measure('oil volume')], rest(), false);
    expect(r.ask).toBeNull();
    expect(r.assumptions).toHaveLength(1);
    expect(r.outcome).toMatchObject({ clarified: false, roundLimitReached: true, assumed: 'daily_production' });
  });

  it('a check that cannot run is not a pass, and the answer says so', async () => {
    const failed = await runCompetingMeasures(async () => Promise.reject(new Error('down')), [measure('oil volume')], rest(), true);
    expect(failed).toMatchObject({ ask: null, outcome: { checked: false, reason: 'catalog_unavailable' } });
    expect((await runCompetingMeasures(async () => CATALOG, null, rest(), true)).outcome).toMatchObject({ checked: false, reason: 'no_concepts' });
    expect(buildResultCaveats([], null, { fastPath: true, route: 'simple', tier: 'simple', escalated: false, repairs: 0, competingMeasures: failed.outcome })).toContain(
      'It was not checked whether several datasets hold the measure of this question.',
    );
  });
});

// ─── The graph ───

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
const QUESTION = 'What was oil production in October?';
const CONCEPTS = [{ phrase: 'oil production', kind: 'measure', mappedTo: 'daily_production.oil_volume' }];
const yamlOf = (d: MeasureCatalog['datasets'][number]) =>
  `name: ${d.name}\nfields:\n${d.fields.map((f) => `  - name: ${f.name}${f.isTime ? '\n    dimension: { is_time: true }' : ''}`).join('\n')}\n`;
const PACK = CATALOG.datasets.map((d) => ({ name: d.name, source: `p.${d.name}`, description: d.description, yaml: yamlOf(d), role: 'candidate', matchedFields: [], score: 1, reasons: [], trimmed: false }));

const ROUTE = {
  route: 'simple',
  intent: 'Oil in October',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  requiredConcepts: CONCEPTS,
  query: {
    sql: 'SELECT SUM(oil_volume) AS "oil" FROM p.daily_production',
    description: 'Oil',
    datasetsUsed: ['daily_production'],
    relationshipsUsed: [],
    measureDatasets: ['daily_production'],
    groupByColumns: [],
    expectedColumns: ['oil'],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
  },
};
const PLAN = {
  complexity: 'analytical',
  intent: 'Oil in October',
  metrics: [],
  dimensions: [],
  timeWindow: null,
  filters: [],
  grain: '',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  followUpOf: null,
  requiredConcepts: CONCEPTS,
  steps: [{ id: 1, description: 'Sum oil', strategy: 'sql', dependsOn: [], datasets: ['monthly_production'], expectedOutput: 'oil', measureDatasets: ['monthly_production'], groupByDatasets: [] }],
};

async function run(options: { route?: object; plan?: object; enabled?: boolean; fastPath?: boolean; round?: number }) {
  const narrativePrompts: string[] = [];
  const llm = {
    withStructuredOutput: jest.fn((_schema: unknown, opts: { name: string }) => ({
      invoke: jest.fn(async () => {
        if (opts.name === 'route_question') return { parsed: structuredClone({ ...ROUTE, ...options.route }), raw };
        if (opts.name === 'create_plan') return { parsed: structuredClone({ ...PLAN, ...options.plan }), raw };
        throw new Error(`unexpected structured call ${opts.name}`);
      }),
    })),
    invoke: jest.fn(async (messages: Array<{ content: string }>) => {
      narrativePrompts.push(messages[0].content);
      return { content: 'Oil was 10.', ...raw };
    }),
    bindTools: jest.fn(),
  };
  const emit = jest.fn();
  const tracer = new DataAgentTracer('msg-1', 'openai', 'test-model', undefined, emit);
  const measureCatalog = jest.fn(async () => CATALOG);
  const graph = buildDataAgentGraph({
    llm,
    structuredLlm: llm,
    neoOntologyService: { getDatasetsByNames: jest.fn().mockResolvedValue([]) },
    joinPathResolver: { getTopology: jest.fn().mockResolvedValue({ datasets: PACK.map((d) => d.name), edges: [] }), resolve: jest.fn().mockResolvedValue({ status: 'single' }) },
    discoveryService: {
      validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
      executeQuery: jest.fn().mockResolvedValue({ data: { rowCount: 1, columns: ['oil'], rows: [[10]], truncated: false }, timings: {} }),
    },
    sandboxService: { executeCode: jest.fn() },
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    emit,
    tracer,
    webSearchTool: null,
    fastPath: options.fastPath ?? true,
    guards: { ...DEFAULT_GUARD_SETTINGS, competingMeasures: { enabled: options.enabled ?? true } },
    measureCatalog,
  });
  const state = await graph.invoke({
    userQuestion: QUESTION,
    chatId: 'chat-1',
    messageId: 'msg-1',
    userId: 'user-1',
    ontologyId: 'ont-1',
    connectionId: 'conn-1',
    databaseName: 'db',
    databaseType: 'postgresql',
    conversationContext: '',
    relevantDatasets: PACK.map((d) => d.name),
    relevantDatasetDetails: PACK,
    contextPack: { datasets: PACK, metrics: [], retrieval: [], valueMatches: [], relationships: [], verifiedExamples: [] } as any,
    ontologyDatasetNames: PACK.map((d) => d.name),
    userPreferences: [],
    clarificationRound: options.round ?? 0,
  });
  return { state, measureCatalog, narrativePrompts, purposes: tracer.getTraces().map((t) => t.purpose) };
}

const ASKED = 'Which data should I use for oil production: Daily production (One row per well and day) or Monthly production (One row per well and month)?';

describe('the graph with the competing measures guard (#853)', () => {
  it('a simple question asks which of the two datasets to use, after the one router call', async () => {
    const { state, purposes } = await run({});
    expect(purposes).toEqual(['route']);
    expect(state.routing).toMatchObject({ tier: 'clarify', competingMeasures: { checked: true, clarified: true, candidates: CANDIDATES } });
    expect(state.plan).toMatchObject({
      shouldClarify: true,
      clarificationQuestions: [{ question: ASKED, assumption: 'Use Daily production (daily_production.oil_volume) for oil production.' }],
    });
  });

  it('it comes before what the model asks, and replaces the model\'s own version of it', async () => {
    const year = { question: 'Which year do you mean?', assumption: '2026' };
    const same = { question: 'Do you want daily or monthly numbers?', assumption: 'daily' };
    const { state } = await run({ route: { route: 'clarify', query: null, clarificationQuestions: [year, same] } });
    expect(state.plan?.clarificationQuestions.map((q: { question: string }) => q.question)).toEqual([ASKED, year.question]);
  });

  it.each([true, false])('an analytical question asks from the plan (fast path %s)', async (fastPath) => {
    const { state, purposes } = await run({ fastPath, route: { route: 'analytical', query: null } });
    expect(purposes).toEqual(fastPath ? ['route', 'plan_generation'] : ['plan_generation']);
    expect(state.plan).toMatchObject({
      shouldClarify: true,
      clarificationQuestions: [{ question: ASKED, assumption: 'Use Monthly production (monthly_production.oil_volume) for oil production.' }],
    });
    expect(state.routing).toMatchObject({ fastPath, competingMeasures: { clarified: true } });
  });

  it('at the round limit it answers, and the Explainer and the caveats state the assumption', async () => {
    const { state, purposes, narrativePrompts } = await run({ round: 3 });
    const assumption = 'Use Daily production (daily_production.oil_volume) for oil production.';
    expect(purposes).toEqual(['route', 'narrative']);
    expect(state.routing?.competingMeasures).toMatchObject({ clarified: false, roundLimitReached: true, assumed: 'daily_production' });
    expect(state.explainerOutput?.caveats).toContain(`Assumption: ${assumption}`);
    expect(narrativePrompts[0]).toContain(`## Assumptions made (state each in one short sentence near the top of the answer)\n- ${assumption}`);
  });

  it('switched off, nothing is read, asked or recorded', async () => {
    const { state, measureCatalog, purposes, narrativePrompts } = await run({ enabled: false });
    expect(measureCatalog).not.toHaveBeenCalled();
    expect(purposes).toEqual(['route', 'narrative']);
    expect(state.routing).not.toHaveProperty('competingMeasures');
    expect(narrativePrompts[0]).not.toContain('Assumptions made');
  });
});

describe('the Explainer prompt (#853)', () => {
  it('names each assumption once', () => {
    const plan = { ...PLAN, ambiguities: [{ question: 'Which?', assumption: 'Use net sales.' }, { question: 'Again?', assumption: 'Use net sales.' }] } as any;
    const prompt = buildExplainerPrompt(QUESTION, plan, [], null, '');
    expect(prompt.split('Use net sales.')).toHaveLength(2);
  });
});
