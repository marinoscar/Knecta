import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger, NotFoundException } from '@nestjs/common';
import { AIMessage, type BaseMessage } from '@langchain/core/messages';
import { parseBusinessLayer } from '../../../benchmarks/suites/business-layer';
import { buildOsiModel } from '../../../benchmarks/packs/knecta-fixture/osi-model';
import {
  describeConcept,
  findConcept,
  type BusinessLayer,
  type StoredConcept,
} from '../../../ontologies/business/business-ontology-read.service';
import { deriveStatus } from '../../../ontologies/business/mapping-status';
import { OVERVIEW_NO_STATUS, OVERVIEW_STATUS_CODES } from '../../../ontologies/business/business-slices';
import type { ConceptDocument, ConceptMapping } from '../../../ontologies/business/business.types';
import { readerOverLayer } from '../../../../test/helpers/business-concept-reads.fake';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import {
  CLARIFICATION_QUESTION,
  MAX_CLARIFICATION_ROUNDS,
  MAX_SCOPE_MODEL_TURNS,
  PERIOD_WORDS_DESCRIPTION,
  ResearchBriefOutputSchema,
  REPEATED_READINGS_CAVEAT,
  createResearchScopeNode,
  type ResearchBriefOutput,
  type ResearchScopeDeps,
} from './scope.node';
import { ResearchBudgetStopError } from './budget';
import { resolveQuestion } from '../conversation/resolve-question';
import type { ConversationMessage } from '../conversation/conversation-context';
import { buildResearchGraph } from './graph';
import { NO_PERIOD_ASSUMPTION } from '../utils/question-period';
import type { FieldTimeRange } from '../../../ontologies/value-index/value-index.types';
import { FIXED_INTERPRETATION_SENTENCE } from './prompts/scope.prompt';
import { CONCEPT_TOOL_LIMIT_TEXT } from './tools';

/**
 * Graph tests of the research scope stage (DA4.9, #342) with a stub model and
 * the curated business layer of the Knecta fixture (business-ontology.yaml and
 * business-mapping.yaml over the gold semantic model). The read services are
 * in-memory stand-ins computed from that layer with the real `describeConcept`
 * and `deriveStatus`.
 */

const ONTOLOGY = 'ont-fixture';
const PACK = join(__dirname, '..', '..', '..', 'benchmarks', 'packs', 'knecta-fixture');
const SEMANTIC_MODEL = buildOsiModel();

function fixtureLayer(): BusinessLayer {
  const parsed = parseBusinessLayer(
    readFileSync(join(PACK, 'business-ontology.yaml'), 'utf8'),
    readFileSync(join(PACK, 'business-mapping.yaml'), 'utf8'),
  );
  const mappings = parsed.mapping.concept_mappings as ConceptMapping[];
  const concepts: StoredConcept[] = (parsed.ontology.concepts as ConceptDocument[]).map((doc, position) => ({
    id: `c-${position}`,
    name: doc.name,
    version: 1,
    origin: 'import',
    reviewStatus: 'reviewed',
    position,
    updatedAt: new Date(0),
    document: doc,
    mapping: mappings.find((m) => m.concept === doc.name) ?? null,
  }));
  return {
    ontology: { id: ONTOLOGY, name: 'fixture', description: null, semanticModelName: 'knecta_benchmark_retail', semanticModel: SEMANTIC_MODEL },
    model: null,
    document: { ...parsed.ontology, concepts: concepts.map((c) => c.document) },
    concepts,
    mappings: concepts.filter((c) => c.mapping).map((c) => c.mapping as ConceptMapping),
  };
}

const FIXTURE = fixtureLayer();

/** 3 entities and 40 value types, one per attribute, all mapped (#851): the shape of a layer seeded from wide tables. */
function wideLayer(): BusinessLayer {
  const entities = ['Well', 'Production', 'Invoice'];
  const attributes = Array.from({ length: 40 }, (_, i) => ({ owner: entities[i % 3], name: `Attribute${i}` }));
  const documents: ConceptDocument[] = [
    ...entities.map((name) => ({
      name,
      type: 'EntityType' as const,
      description: `One ${name.toLowerCase()} of the business.`,
      annotations: { 'knecta:domain': 'Operations' },
      relationships: attributes.filter((a) => a.owner === name).map((a) => ({ name: `has_${a.name}`, roles: [{ concept: a.name }], verbalizes: [`{${name}} has {${a.name}}`] })),
    })),
    ...attributes.map((a) => ({ name: a.name, type: 'ValueType' as const, extends: ['Decimal'] })),
  ];
  const column = (owner: string, field: string) => `${owner.toLowerCase()}s.${field.toLowerCase()}`;
  const mappings = entities.map((name) => ({
    concept: name,
    object_mappings: [{ concept: name, expression: column(name, 'id') }],
    link_mappings: [
      {
        object_mapping: { concept: name, expression: column(name, 'id') },
        children: attributes
          .filter((a) => a.owner === name)
          .map((a) => ({ relationship: `has_${a.name}`, object_mapping: { concept: a.name, expression: column(name, a.name) } })),
      },
    ],
  })) as unknown as ConceptMapping[];
  const concepts: StoredConcept[] = documents.map((document, position) => ({
    id: `w-${position}`,
    name: document.name,
    version: 1,
    origin: 'seeded',
    reviewStatus: 'draft',
    position,
    updatedAt: new Date(0),
    document,
    mapping: mappings.find((m) => m.concept === document.name) ?? null,
  }));
  const datasets = entities.map((name) => ({
    name: `${name.toLowerCase()}s`,
    source: `db.s.${name.toLowerCase()}s`,
    fields: ['id', ...attributes.filter((a) => a.owner === name).map((a) => a.name.toLowerCase())].map((field) => ({ name: field })),
  }));
  return {
    ontology: { id: ONTOLOGY, name: 'wide', description: null, semanticModelName: 'wide', semanticModel: { semantic_model: [{ name: 'wide', datasets }] } as never },
    model: null,
    document: { version: '0.3.0.dev0', name: 'wide', concepts: documents } as BusinessLayer['document'],
    concepts,
    mappings,
  };
}
const domainOf = (doc: ConceptDocument) => (doc.annotations?.['knecta:domain'] as string | undefined) ?? 'Unassigned';

function makeServices(startingNames: string[], layer: BusinessLayer = FIXTURE) {
  const entities = layer.concepts.filter((c) => c.document.type === 'EntityType');
  const domains = [...new Set(entities.map((c) => domainOf(c.document)))];
  const reader = readerOverLayer(layer);
  const readService = {
    getConceptOverview: jest.fn((id: string) => reader.getConceptOverview(id)),
    getSemanticModelIndex: jest.fn((id: string) => reader.getSemanticModelIndex(id)),
    getConceptStatuses: jest.fn((...args: Parameters<typeof reader.getConceptStatuses>) => reader.getConceptStatuses(...args)),
    getConcept: jest.fn(async (_ontologyId: string, name: string) => describeConcept(layer, findConcept(layer, name))),
  };
  const slices = {
    summary: jest.fn(async () => ({
      concepts: entities.length,
      valueTypes: layer.concepts.length - entities.length,
      attributes: 0,
      links: 0,
      domains: domains.map((d) => ({
        name: d,
        concepts: entities.filter((c) => domainOf(c.document) === d).length,
        attention: { none: 0, partial: 0, conflicting: 0 },
      })),
      domainLinks: [],
      status: { mapped: 0, partial: 0, conflicting: 0, none: 0 },
      notConnected: 0,
      calculated: 0,
    })),
    overview: jest.fn(async () => ({
      names: entities.map((c) => c.name),
      domain: entities.map((c) => domains.indexOf(domainOf(c.document))),
      degree: entities.map(() => 1),
      status: entities.map((c) => {
        const s = deriveStatus(c.document, c.mapping, SEMANTIC_MODEL, layer.document.concepts).status;
        return s ? OVERVIEW_STATUS_CODES[s] : OVERVIEW_NO_STATUS;
      }),
      domains,
      links: [],
    })),
    neighbourhood: jest.fn(async (_o: string, name: string) => {
      if (!layer.concepts.some((c) => c.name === name)) throw new NotFoundException('not found');
      return { center: name, concepts: [{ name, displayName: null, status: 'mapped' }], relationships: [], groups: [], truncated: false, total: 1 };
    }),
    hierarchy: jest.fn(async () => ({ rows: [], total: 0 })),
  };
  const isValue = (name: string) => layer.concepts.find((c) => c.name === name)?.document.type === 'ValueType';
  const embedded = { vector: [1], degraded: null };
  const search = {
    embedQuery: jest.fn(async () => embedded),
    search: jest.fn(async (_o: string, query: { q: string; limit: number; conceptKind?: 'entity' | 'value' }, embedding?: unknown) => ({
      mode: 'hybrid' as const,
      tookMs: 1,
      // The starting searches (one embedding for both) return the names the test chooses, by kind; a tool search finds by name.
      results: (embedding === embedded
        ? startingNames.filter((n) => isValue(n) === (query.conceptKind === 'value'))
        : layer.concepts.filter((c) => c.name.toLowerCase() === query.q.toLowerCase()).map((c) => c.name)
      )
        .slice(0, query.limit)
        .map((key) => ({ type: 'concept' as const, key, title: key, subtitle: 'Entity · Sales', snippet: 'x', score: 1, matchedBy: 'meaning' as const, concept: key, conceptKind: isValue(key) ? ('value' as const) : ('entity' as const) })),
    })),
  };
  return { readService, slices, search };
}

interface StubModel {
  llm: any;
  loopInvoke: jest.Mock;
  briefInvoke: jest.Mock;
  bindTools: jest.Mock;
}

/** A stub chat model: `turns` are the tool-loop replies in order, `brief` the structured output. */
function stubModel(turns: AIMessage[], brief: ResearchBriefOutput | (() => ResearchBriefOutput)): StubModel {
  const queue = [...turns];
  const loopInvoke = jest.fn(async (_messages: BaseMessage[]) => queue.shift() ?? new AIMessage('ready'));
  const briefInvoke = jest.fn(async (_messages: BaseMessage[]) => ({
    parsed: typeof brief === 'function' ? brief() : brief,
    raw: new AIMessage({ content: '', usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } }),
  }));
  const bindTools = jest.fn(() => ({ invoke: loopInvoke }));
  return { llm: { bindTools, withStructuredOutput: jest.fn(() => ({ invoke: briefInvoke })) }, loopInvoke, briefInvoke, bindTools };
}

function toolCall(name: string, args: Record<string, unknown>, id: string) {
  return { name, args, id, type: 'tool_call' as const };
}

function callsTurn(...calls: Array<ReturnType<typeof toolCall>>): AIMessage {
  return new AIMessage({ content: '', tool_calls: calls });
}

function brief(overrides: Partial<ResearchBriefOutput> = {}): ResearchBriefOutput {
  return {
    interpretation: 'Net revenue by region in 2023 and 2024, and the change.',
    concepts: [],
    population: null,
    timeScope: null,
    subQuestions: [],
    noData: [],
    assumptions: [],
    alternatives: [],
    ...overrides,
  };
}

function setup(options: {
  starting: string[];
  turns?: AIMessage[];
  brief: ResearchBriefOutput;
  maxConceptToolCalls?: number;
  maxSubQuestions?: number;
  /** DA5.1: activity on for the run's tracer. */
  activity?: boolean;
  layer?: BusinessLayer;
  /** #848: the tool loop's client and its fallback; default the stub model, no fallback. */
  toolLlm?: { model: unknown; withoutReasoning: unknown };
  /** #962: the stored date ranges of the concepts' time fields. */
  timeRanges?: ResearchScopeDeps['timeRanges'];
}) {
  const services = makeServices(options.starting, options.layer);
  const model = stubModel(options.turns ?? [], options.brief);
  const events: Array<{ type: string; [key: string]: any }> = [];
  const emit = (e: { type: string; [key: string]: any }) => events.push(e);
  const tracer = new DataAgentTracer(
    'msg-1',
    'openai',
    'test-model',
    0,
    emit,
    undefined,
    options.activity ? { enabled: true, startedAt: Date.now(), slowCallMs: 30_000, callTimeoutMs: 0, maxRetries: 0, reasoningSummary: false } : undefined,
  );
  const deps: ResearchScopeDeps = {
    llm: model.llm,
    toolLlm: (options.toolLlm ?? { model: model.llm, withoutReasoning: null }) as never,
    emit,
    tracer,
    ontologyId: ONTOLOGY,
    readService: services.readService as never,
    slices: services.slices as never,
    search: services.search as never,
    limits: { maxConceptToolCalls: options.maxConceptToolCalls ?? 15, maxSubQuestions: options.maxSubQuestions ?? 8 },
    ...(options.timeRanges ? { timeRanges: options.timeRanges } : {}),
  };
  return { node: createResearchScopeNode(deps), model, events, tracer, services };
}

const REVENUE_QUESTION = 'How did net revenue change from 2023 to 2024 in each region of our stores, by order date?';

describe('research scope node (DA4.9)', () => {
  it.each([
    ['null', null],
    [',', null],
    ['Q3 2025', 'Q3 2025'],
  ])('the time scope %j is %j in the brief (#952)', async (timeScope, expected) => {
    const { node } = setup({
      starting: ['Region', 'LineAmount'],
      turns: [new AIMessage('ready')],
      brief: brief({ timeScope, subQuestions: [{ id: 'sq1', text: 'Net revenue per region', purpose: 'Answer', dependsOn: [], concepts: ['LineAmount', 'Region'] }] }),
    });
    // #962: a time scope is kept only when the question states the period
    const question = expected ? `Net revenue per region in ${expected}` : 'Net revenue per region';
    expect((await node({ question })).brief!.timeScope).toBe(expected);
  });

  it('writes a brief with three sub-questions, statuses and definitions from the read service', async () => {
    const { node, model, events } = setup({
      starting: ['Region', 'Order', 'OrderLine', 'LineAmount', 'OrderDate', 'OrderStatus'],
      turns: [callsTurn(toolCall('get_concept', { name: 'Store' }, 'c1')), new AIMessage('ready')],
      brief: brief({
        concepts: [
          { name: 'LineAmount', role: 'measure' },
          { name: 'Region', role: 'entity' },
          { name: 'Store', role: 'entity' },
          { name: 'OrderDate', role: 'filter' },
          { name: 'OrderStatus', role: 'filter' },
        ],
        timeScope: '2023 and 2024, by order date',
        subQuestions: [
          { id: 'sq1', text: 'Net revenue per region in 2023', purpose: 'Baseline', dependsOn: [], concepts: ['LineAmount', 'Region', 'OrderDate'] },
          { id: 'sq2', text: 'Net revenue per region in 2024', purpose: 'Current', dependsOn: [], concepts: ['LineAmount', 'Region', 'OrderDate'] },
          { id: 'sq3', text: 'Change and growth per region', purpose: 'Compare', dependsOn: ['sq1', 'sq2'], concepts: ['Region'] },
        ],
        assumptions: ['Net revenue leaves out cancelled orders.'],
      }),
    });

    const result = await node({ question: REVENUE_QUESTION });

    expect(result.outcome).toBe('brief');
    const b = result.brief!;
    expect(b.subQuestions.map((s) => s.id)).toEqual(['sq1', 'sq2', 'sq3']);
    expect(b.subQuestions[2].dependsOn).toEqual(['sq1', 'sq2']);
    expect(b.dropped).toEqual({ concepts: 0, subQuestions: 0 });
    expect(b.toolCalls).toBe(1);
    expect(b.noData).toEqual([]);
    const store = b.concepts.find((c) => c.name === 'Store')!;
    expect(store).toMatchObject({ role: 'entity', status: 'full', source: 'business_model', displayName: 'Store' });
    expect(store.definition).toEqual(expect.any(String));
    // A value type takes the status of the attribute that uses it
    expect(b.concepts.find((c) => c.name === 'LineAmount')!.status).toBe('full');
    expect(model.loopInvoke).toHaveBeenCalledTimes(2);
    expect(model.briefInvoke).toHaveBeenCalledTimes(1);
    expect(result.llmCalls).toBe(3);
    expect(events.filter((e) => e.type === 'research_brief')).toEqual([{ type: 'research_brief', brief: b }]);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['phase_start', 'tool_start', 'tool_end', 'phase_complete']));
  });

  it('drops a concept and a sub-question that name a concept no tool returned', async () => {
    const { node } = setup({
      starting: ['Order', 'OrderLine', 'LineAmount'],
      brief: brief({
        concepts: [
          { name: 'LineAmount', role: 'measure' },
          { name: 'NetProfitMargin', role: 'measure' }, // invented
          { name: 'Promotion', role: 'entity' }, // exists, but nothing returned it
        ],
        subQuestions: [
          { id: 'sq1', text: 'Revenue', purpose: 'p', dependsOn: [], concepts: ['LineAmount'] },
          { id: 'sq2', text: 'Margin by promotion', purpose: 'p', dependsOn: ['sq1'], concepts: ['NetProfitMargin', 'Promotion'] },
          { id: 'sq3', text: 'Share', purpose: 'p', dependsOn: ['sq2', 'sq1'], concepts: ['LineAmount'] },
        ],
      }),
    });

    const result = await node({ question: 'What is the net profit margin of promoted orders?' });

    expect(result.outcome).toBe('brief');
    expect(result.brief!.dropped).toEqual({ concepts: 2, subQuestions: 1 });
    // The kept concept is a value type: its owner is added in code (#851)
    expect(result.brief!.concepts.map((c) => c.name)).toEqual(['LineAmount', 'OrderLine']);
    expect(result.brief!.subQuestions.map((s) => [s.id, s.dependsOn])).toEqual([
      ['sq1', []],
      ['sq2', ['sq1']],
    ]);
  });

  it('ends with no_data_yet when every measure and entity concept has no data', async () => {
    const { node } = setup({
      starting: ['CustomerSatisfaction', 'SatisfactionScore', 'Store'],
      brief: brief({
        concepts: [
          { name: 'SatisfactionScore', role: 'measure' },
          { name: 'CustomerSatisfaction', role: 'entity' },
          { name: 'Store', role: 'attribute' },
        ],
        subQuestions: [
          { id: 'sq1', text: 'Average satisfaction per store', purpose: 'p', dependsOn: [], concepts: ['SatisfactionScore', 'Store'] },
        ],
        noData: ['CustomerSatisfaction'],
      }),
    });

    const result = await node({ question: 'What is the average customer satisfaction per store?' });

    expect(result.outcome).toBe('cannot_answer');
    expect(result.cannotAnswer!.reason).toBe('no_data_yet');
    expect(result.cannotAnswer!.concepts!.map((c) => c.name).sort()).toEqual(['CustomerSatisfaction', 'SatisfactionScore']);
    expect(result.cannotAnswer!.concepts![0].definition).toEqual(expect.any(String));
    expect(result.brief!.noData.sort()).toEqual(['CustomerSatisfaction', 'SatisfactionScore']);
    // A none concept is never a sub-question's data
    for (const sq of result.brief!.subQuestions) expect(sq.concepts).not.toContain('SatisfactionScore');
  });

  it('ends with no_matching_data when the measure is not in the business model', async () => {
    const { node } = setup({
      starting: [],
      brief: brief({ concepts: [{ name: 'WebsiteVisits', role: 'measure' }] }),
    });
    const result = await node({ question: 'How many website visits did we have?' });
    expect(result.outcome).toBe('cannot_answer');
    expect(result.cannotAnswer).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['WebsiteVisits'] });
  });

  it('respects the concept tool cap', async () => {
    const { node, model, tracer } = setup({
        starting: ['Order'],
        maxConceptToolCalls: 2,
        turns: [
          callsTurn(
            toolCall('get_concept', { name: 'Store' }, 'a'),
            toolCall('get_concept', { name: 'Region' }, 'b'),
            toolCall('get_concept', { name: 'Customer' }, 'c'),
          ),
          callsTurn(toolCall('get_concept', { name: 'Product' }, 'd')),
        ],
        brief: brief({ concepts: [{ name: 'Order', role: 'entity' }, { name: 'Customer', role: 'entity' }] }),
      });

    const result = await node({ question: 'How many orders per customer?' });

    expect(result.brief!.toolCalls).toBe(2);
    expect(result.toolCalls.map((r) => r.outcome)).toEqual(['ok', 'ok', 'limit_reached']);
    // The loop stops once the cap is used: one model turn, then the brief
    expect(model.loopInvoke).toHaveBeenCalledTimes(1);
    expect(result.caveats).toContain('Concept exploration was cut at the cap (maxConceptToolCalls = 2).');
    // Customer came back only over the cap: dropped
    expect(result.brief!.dropped.concepts).toBe(1);
    const toolMessages = (model.briefInvoke.mock.calls[0][0] as BaseMessage[])[1].content as string;
    expect(toolMessages).not.toContain(CONCEPT_TOOL_LIMIT_TEXT);
    expect(tracer.getTraces().filter((t) => t.purpose === 'research_scope')).toHaveLength(1);
  });

  it(`stops the loop after ${MAX_SCOPE_MODEL_TURNS} model turns`, async () => {
    const turns = Array.from({ length: 10 }, (_, i) => callsTurn(toolCall('get_concept', { name: 'Store' }, `t${i}`)));
    const { node, model } = setup({ starting: ['Store'], maxConceptToolCalls: 50, turns, brief: brief({ concepts: [{ name: 'Store', role: 'entity' }] }) });
    const result = await node({ question: 'How many stores?' });
    expect(model.loopInvoke).toHaveBeenCalledTimes(MAX_SCOPE_MODEL_TURNS);
    expect(result.brief!.toolCalls).toBe(MAX_SCOPE_MODEL_TURNS);
    expect(result.caveats).toContain(`Concept exploration was cut at ${MAX_SCOPE_MODEL_TURNS} model turns.`);
  });

  it('pauses as a clarification when the question has several readings', async () => {
    const alternatives = [
      { label: 'Net revenue', interpretation: 'Revenue without cancelled orders' },
      { label: 'Gross revenue', interpretation: 'Revenue including cancelled orders' },
    ];
    const b = brief({
      concepts: [{ name: 'LineAmount', role: 'measure' }, { name: 'Region', role: 'entity' }],
      alternatives,
      assumptions: ['Most likely: net revenue.'],
    });
    const { node } = setup({ starting: ['LineAmount', 'Region'], brief: b });
    const result = await node({ question: 'What was revenue per region?' });

    expect(result.outcome).toBe('clarification');
    expect(result.brief!.alternatives).toEqual(alternatives);
    expect(result.clarificationQuestions).toEqual([
      { question: CLARIFICATION_QUESTION, assumption: alternatives[0].interpretation, options: alternatives },
    ]);

    // After the round limit, the run continues on the most likely reading
    const again = await setup({ starting: ['LineAmount', 'Region'], brief: b }).node({ question: 'What was revenue per region?', clarificationRound: 3 });
    expect(again.outcome).toBe('brief');
    expect(again.brief!.alternatives).toBeUndefined();
    expect(again.brief!.assumptions).toContain(`Read as: ${alternatives[0].interpretation}`);
  });

  it('makes no tool call when the starting concepts cover the question, and puts them in the prompt', async () => {
    const { node, model } = setup({
      starting: ['Store'],
      turns: [new AIMessage('ready')],
      brief: brief({ concepts: [{ name: 'Store', role: 'entity' }] }),
    });
    const result = await node({ question: 'How many stores do we have?' });

    expect(result.outcome).toBe('brief');
    expect(result.brief!.toolCalls).toBe(0);
    expect(result.toolCalls).toEqual([]);
    expect(result.brief!.subQuestions).toEqual([
      { id: 'sq1', text: 'How many stores do we have?', purpose: 'Answer the question as asked', dependsOn: [], concepts: ['Store'] },
    ]);
    const systemPrompt = (model.loopInvoke.mock.calls[0][0] as BaseMessage[])[0].content as string;
    expect(systemPrompt).toMatch(/^- Store \(.*status full\): A retail store\./m);

    // With maxConceptToolCalls 0 the loop does not run at all
    const zero = setup({ starting: ['Store'], maxConceptToolCalls: 0, brief: brief({ concepts: [{ name: 'Store', role: 'entity' }] }) });
    const r0 = await zero.node({ question: 'How many stores do we have?' });
    expect(zero.model.bindTools).not.toHaveBeenCalled();
    expect(r0.brief!.toolCalls).toBe(0);
    expect(r0.llmCalls).toBe(1);
  });

  it('F1 (#850): a clarification reply searches with the original question, and the brief starts with it', async () => {
    const original = `${REVENUE_QUESTION} ${'Leave out cancelled orders. '.repeat(8)}`.trim();
    const question = `${original}\n\nAssumptions to use: by order date`;
    const run = (extra: object) => {
      const s = setup({ starting: ['Region'], brief: brief({ concepts: [{ name: 'Region', role: 'entity' }] }) });
      return s.node({ question, ...extra }).then(() => s);
    };
    const { model, services } = await run({ searchText: original, clarificationReply: 'use your assumptions; by order date' });

    expect(services.search.search.mock.calls[0][1]).toMatchObject({ q: original.slice(0, 200) });
    const loop = model.loopInvoke.mock.calls[0][0] as BaseMessage[];
    const briefCall = model.briefInvoke.mock.calls[0][0] as BaseMessage[];
    expect((loop[1].content as string).startsWith(original)).toBe(true);
    expect((briefCall[1].content as string).startsWith(`Question: ${original}`)).toBe(true);
    for (const system of [loop[0], briefCall[0]]) {
      expect(system.content).toContain('## Conversation so far\n\nThe user answered a clarification: use your assumptions; by order date');
      expect(system.content).toContain('- Scope the original question; the reply only settles the reading.');
    }

    // Any other message: no line, no rule
    const other = await run({});
    expect((other.model.briefInvoke.mock.calls[0][0] as BaseMessage[])[0].content).not.toMatch(/answered a clarification|only settles the reading/);
  });

  it('starts from the entities of the matched value types, with the attributes the question matched (#851)', async () => {
    const { node, model, services } = setup({
      layer: wideLayer(),
      // Attribute0, 3, 6 and 9 belong to Well, Attribute1 to Production; no hit names an entity
      starting: ['Attribute0', 'Attribute3', 'Attribute1', 'Attribute6', 'Attribute9'],
      brief: brief({ concepts: [{ name: 'Well', role: 'entity' }, { name: 'Attribute1', role: 'measure' }, { name: 'Attribute9', role: 'attribute' }] }),
    });
    const result = await node({ question: 'What is the netback per barrel?' });

    const prompt = (model.loopInvoke.mock.calls[0][0] as BaseMessage[])[0].content as string;
    expect(prompt).toContain(
      [
        '- Well (Operations, status full): One well of the business.',
        '  matched attributes: Attribute0, Attribute3, Attribute6',
        '- Production (Operations, status full): One production of the business.',
        '  matched attributes: Attribute1',
      ].join('\n'),
    );
    expect(prompt).not.toMatch(/^- (Invoice|Attribute)/m);
    // One embedding call for the two searches
    expect(services.search.embedQuery).toHaveBeenCalledTimes(1);
    expect(services.search.search.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ types: ['concept'], conceptKind: 'entity', limit: 8 }),
      expect.objectContaining({ types: ['concept'], conceptKind: 'value', limit: 6 }),
    ]);
    // An attribute listed in the prompt can be named in the brief; the fourth of Well was not listed
    expect(result.brief!.concepts.map((c) => c.name)).toEqual(['Well', 'Attribute1']);
    expect(result.brief!.dropped.concepts).toBe(1);
  });

  it('lists at most 10 starting entities and leaves out a value type no entity uses (#851)', async () => {
    const layer = wideLayer();
    const extra = Array.from({ length: 9 }, (_, i) => ({ ...layer.concepts[0], id: `x-${i}`, name: `Extra${i}`, mapping: null, document: { name: `Extra${i}`, type: 'EntityType' as const } }));
    const orphan = { ...layer.concepts[3], id: 'orphan', name: 'Orphan', document: { ...layer.concepts[3].document, name: 'Orphan' } };
    layer.concepts.push(...extra, orphan);
    const { node, model } = setup({
      layer,
      starting: [...extra.map((e) => e.name), 'Orphan', 'Attribute0', 'Attribute1', 'Attribute2'],
      brief: brief({ concepts: [{ name: 'Well', role: 'entity' }] }),
    });
    await node({ question: 'What is the netback per barrel?' });
    const prompt = (model.loopInvoke.mock.calls[0][0] as BaseMessage[])[0].content as string;
    // 8 entity hits, then the owners of the value hits up to 10
    expect([...prompt.matchAll(/^- (\w+) \(.*status/gm)].map((m) => m[1])).toEqual([...extra.slice(0, 8).map((e) => e.name), 'Well', 'Production']);
    expect(prompt).not.toContain('Orphan');
  });

  it('adds the owner of a brief that names only value types, and not when their data is missing (#851)', async () => {
    const run = (starting: string[], concepts: ResearchBriefOutput['concepts'], layer?: BusinessLayer) =>
      setup({ layer, starting, brief: brief({ concepts }) }).node({ question: 'Netback per barrel?' });

    const added = await run(['Attribute1', 'Attribute0'], [{ name: 'Attribute1', role: 'measure' }], wideLayer());
    expect(added.outcome).toBe('brief');
    expect(added.brief!.concepts.map((c) => [c.name, c.role, c.status])).toEqual([
      ['Attribute1', 'measure', 'full'],
      ['Production', 'entity', 'full'],
    ]);

    // With an entity in the brief, nothing is added
    const kept = await run(['Attribute1', 'Attribute0'], [{ name: 'Attribute1', role: 'measure' }, { name: 'Well', role: 'entity' }], wideLayer());
    expect(kept.brief!.concepts.map((c) => c.name)).toEqual(['Attribute1', 'Well']);

    // The owner never turns a refusal into an answer
    const refused = await run(['SatisfactionScore'], [{ name: 'SatisfactionScore', role: 'measure' }]);
    expect(refused.outcome).toBe('cannot_answer');
    expect(refused.brief!.concepts.map((c) => c.name)).toEqual(['SatisfactionScore']);
  });

  it('puts no table, column or SQL in the scope prompts', async () => {
    const { node, model } = setup({
      starting: ['Region', 'Store', 'Order', 'OrderLine', 'LineAmount', 'OrderDate', 'OrderStatus', 'Customer', 'Product', 'Category'],
      turns: [
        callsTurn(toolCall('get_concept', { name: 'OrderLine' }, 'a'), toolCall('concept_neighbourhood', { name: 'Order' }, 'b')),
        new AIMessage('ready'),
      ],
      brief: brief({ concepts: [{ name: 'LineAmount', role: 'measure' }, { name: 'Region', role: 'entity' }] }),
    });
    const conversationContext = [
      '### Previous data turns (oldest first; the last one is the most recent answer)',
      '#### Turn 1 (most recent)',
      'Question: What was revenue last year?',
      'Datasets: order_items, orders',
      'Metric definition: total_revenue = SUM(order_items.line_total)',
      'Result: columns total_revenue; 1 rows',
      'SQL:\n```sql\nSELECT SUM(oi.line_total) FROM knecta_bench.order_items oi\n```',
    ].join('\n');

    await node({ question: REVENUE_QUESTION, conversationContext, userPreferences: [{ key: 'currency', value: 'USD' }] });

    const prompts = [
      ...(model.loopInvoke.mock.calls as Array<[BaseMessage[]]>).flatMap(([m]) => m),
      ...(model.briefInvoke.mock.calls as Array<[BaseMessage[]]>).flatMap(([m]) => m),
    ].map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
    const text = prompts.join('\n');

    expect(text).toContain('What was revenue last year?'); // the conversation stays, without structure
    expect(text).not.toMatch(/\bSELECT\b|\bFROM\s+\w+\.\w+/);
    const datasets = SEMANTIC_MODEL.semantic_model[0].datasets as Array<{ name: string; source: string; fields?: Array<{ name: string }> }>;
    for (const ds of datasets) {
      expect(text).not.toContain(ds.source);
      // Plain-word dataset names (orders, stores) are business words too; names with an underscore are structure.
      if (ds.name.includes('_')) expect(text).not.toContain(ds.name);
      for (const f of ds.fields ?? []) expect(text).not.toContain(`${ds.name}.${f.name}`);
    }
    expect(text).not.toContain('knecta_bench');
  });

  it('records tool calls on the trace by name, never with their arguments', async () => {
    const searchText = 'zz unique search text';
    const { node, tracer, events } = setup({
      starting: ['Order'],
      turns: [
        callsTurn(toolCall('search_concepts', { query: searchText, limit: 5 }, 'a'), toolCall('get_concept', { name: 'Store' }, 'b')),
        new AIMessage('ready'),
      ],
      brief: brief({ concepts: [{ name: 'Order', role: 'entity' }, { name: 'Store', role: 'entity' }] }),
    });

    const result = await node({ question: 'Orders per store?' });

    const traces = tracer.getTraces();
    expect(traces.map((t) => t.purpose)).toEqual(['research_scope', 'research_scope', 'research_brief']);
    expect(traces.every((t) => t.phase === 'research_scope')).toBe(true);
    expect(traces[0].toolCalls!.map((c) => c.name)).toEqual(['search_concepts', 'get_concept']);
    expect(traces[0].toolCalls![1].args).toMatchObject({ outcome: 'ok', concepts: ['Store'] });
    expect(traces[0].toolCalls![0].args).not.toHaveProperty('query');
    expect(JSON.stringify(traces)).not.toContain(searchText);
    expect(JSON.stringify(events)).not.toContain(searchText);
    expect(result.toolCalls.map((r) => r.tool)).toEqual(['search_concepts', 'get_concept']);
  });

  it('caps sub-questions at maxSubQuestions', async () => {
    const subQuestions = Array.from({ length: 5 }, (_, i) => ({
      id: `sq${i + 1}`,
      text: `Part ${i + 1}`,
      purpose: 'p',
      dependsOn: [],
      concepts: ['Store'],
    }));
    const { node } = setup({ starting: ['Store'], maxSubQuestions: 3, brief: brief({ concepts: [{ name: 'Store', role: 'entity' }], subQuestions }) });
    const result = await node({ question: 'Stores?' });
    expect(result.brief!.subQuestions).toHaveLength(3);
    expect(result.caveats).toContain('The plan had 5 sub-questions; only the first 3 are kept (maxSubQuestions).');
  });

  it('fails without an invented brief when the brief call fails twice', async () => {
    const { node, model } = setup({ starting: ['Store'], brief: brief() });
    model.briefInvoke.mockResolvedValue({ parsed: null, raw: new AIMessage('') });
    const result = await node({ question: 'Stores?' });
    expect(result.outcome).toBe('failed');
    expect(result.brief).toBeNull();
    expect(model.briefInvoke).toHaveBeenCalledTimes(2);
  });

  it('keeps the sentence of a retired model as the reason of the failure (#1569)', async () => {
    const sentence = 'Anthropic does not offer the model "claude-sonnet-4-5-20250929": it is retired or its name is not known.';
    const { node, model } = setup({ starting: ['Store'], brief: brief() });
    model.briefInvoke.mockRejectedValue(new Error(sentence));
    const result = await node({ question: 'Stores?' });
    expect(result.outcome).toBe('failed');
    expect(result.error).toBe(`Research scope failed: ${sentence}`);
  });

  it('keeps any other provider error to its kind (#1569)', async () => {
    const { node, model } = setup({ starting: ['Store'], brief: brief() });
    model.briefInvoke.mockRejectedValue(new Error('the key k-secret was refused'));
    const result = await node({ question: 'Stores?' });
    expect(result.error).toBe('Research scope failed: Error');
  });

  it('shows the second try of the brief as llm_retry invalid_output (DA6.2, #846)', async () => {
    const { node, model, events } = setup({
      starting: ['Order'],
      activity: true,
      turns: [new AIMessage('ready')],
      brief: brief({ concepts: [{ name: 'Order', role: 'entity' }] }),
    });
    model.briefInvoke.mockResolvedValueOnce({ parsed: null, raw: new AIMessage('') } as never);
    await node({ question: 'How many orders?' });
    expect(model.briefInvoke).toHaveBeenCalledTimes(2);
    expect(events.filter((e) => e.kind === 'llm_retry').map((e) => [e.phase, e.detail.reason, e.detail.attempt])).toEqual([
      ['research_scope', 'invalid_output', 2],
    ]);
  });

  it('emits concept_lookup per tool call with the tool, the concept looked at and counts only (DA5.1)', async () => {
    const { node, events } = setup({
      starting: ['Order'],
      activity: true,
      maxConceptToolCalls: 5,
      turns: [
        callsTurn(toolCall('get_concept', { name: 'Store' }, 'a'), toolCall('search_concepts', { query: 'secret search words' }, 'b')),
        new AIMessage('ready'),
      ],
      brief: brief({ concepts: [{ name: 'Order', role: 'entity' }, { name: 'Store', role: 'entity' }] }),
    });
    await node({ question: 'How many orders per store?' });
    const lookups = events.filter((e) => e.type === 'activity' && e.kind === 'concept_lookup');
    expect(lookups).toHaveLength(2);
    expect(lookups[0]).toMatchObject({ phase: 'research_scope', detail: { tool: 'get_concept', concept: 'Store', used: 1, limit: 5 } });
    expect(lookups[1].detail).toMatchObject({ tool: 'search_concepts', used: 2, limit: 5 });
    expect(lookups[1].detail).not.toHaveProperty('concept');
    const text = JSON.stringify(lookups);
    // Never a search text, a definition, a relationship sentence, a dataset, a column or SQL
    expect(text).not.toContain('secret search words');
    for (const key of ['definition', 'description', 'sentence', 'dataset', 'column', 'sql']) expect(text).not.toContain(`"${key}"`);
    // The scope model calls are reported too (the brief call streamed when the model can)
    expect(events.filter((e) => e.type === 'activity' && e.kind === 'llm_sent').map((e) => e.phase)).toEqual([
      'research_scope',
      'research_scope',
      'research_scope',
    ]);
  });

  describe('when the provider refuses the tool call (#848)', () => {
    const REFUSAL = Object.assign(
      new Error(
        "400 On this model, function tools conflict with the requested 'reasoning_effort' in Chat Completions. To disable reasoning in Chat, set 'reasoning_effort' to 'none'. For reasoning across tool turns, check whether /v1/responses supports your model and settings.",
      ),
      { status: 400 },
    );
    const failing = (...errors: Error[]) => {
      const queue = [...errors];
      const invoke = jest.fn(async () => {
        throw queue.shift() ?? errors[errors.length - 1];
      });
      return { invoke, llm: { bindTools: jest.fn(() => ({ invoke })) } };
    };
    const storeBrief = () => brief({ concepts: [{ name: 'Store', role: 'entity' }] });
    const unavailable = (code: string) =>
      `The business concepts could not be explored (code: ${code}); the brief was written from the starting concepts only.`;

    it('starts the loop again once without reasoning, and records it', async () => {
      const first = failing(REFUSAL);
      const retry = stubModel([callsTurn(toolCall('get_concept', { name: 'Store' }, 'c1'))], storeBrief());
      const { node, tracer, events } = setup({ starting: [], brief: storeBrief(), toolLlm: { model: first.llm, withoutReasoning: retry.llm } });

      const result = await node({ question: REVENUE_QUESTION });

      expect(first.invoke).toHaveBeenCalledTimes(1);
      expect(retry.loopInvoke).toHaveBeenCalledTimes(2);
      expect(result.outcome).toBe('brief');
      expect(result.brief).toMatchObject({ toolCalls: 1, toolsFallback: 'no_reasoning', dropped: { concepts: 0 } });
      // The concept only the tool returned is allowed in the brief
      expect(result.brief?.concepts.map((c) => c.name)).toEqual(['Store']);
      expect(events.find((e) => e.type === 'research_brief')?.brief.toolsFallback).toBe('no_reasoning');
      expect(result.toolsUnavailable).toBeUndefined();
      expect(result.caveats).toEqual(['The model does not accept tools together with reasoning; the business concepts were explored without reasoning.']);
      expect(result.llmCalls).toBe(4);
      const loop = tracer.getTraces().filter((t) => t.purpose === 'research_scope');
      expect(loop.map((t) => t.reasoningEffort)).toEqual([null, 'none', 'none']);
    });

    it('says tools_not_supported when the retry fails too, and still writes the brief', async () => {
      const first = failing(REFUSAL);
      const retry = failing(REFUSAL);
      const { node, model } = setup({ starting: ['Store'], brief: storeBrief(), toolLlm: { model: first.llm, withoutReasoning: retry.llm } });

      const result = await node({ question: REVENUE_QUESTION });

      expect(first.invoke).toHaveBeenCalledTimes(1);
      expect(retry.invoke).toHaveBeenCalledTimes(1);
      expect(model.briefInvoke).toHaveBeenCalledTimes(1);
      expect(result.outcome).toBe('brief');
      expect(result.brief?.toolCalls).toBe(0);
      expect(result.brief?.toolsFallback).toBeUndefined();
      expect(result.toolsUnavailable).toEqual({ code: 'tools_not_supported' });
      expect(result.caveats).toEqual([unavailable('tools_not_supported')]);
    });

    it('says tools_not_supported for a model that cannot bind tools', async () => {
      const { node } = setup({ starting: ['Store'], brief: storeBrief(), toolLlm: { model: {}, withoutReasoning: null } });
      const result = await node({ question: REVENUE_QUESTION });
      expect(result.toolsUnavailable).toEqual({ code: 'tools_not_supported' });
    });

    it('says model_error for any other error, with no retry', async () => {
      const first = failing(Object.assign(new Error('500 server error'), { status: 500 }));
      const retry = failing(REFUSAL);
      const { node } = setup({ starting: ['Store'], brief: storeBrief(), toolLlm: { model: first.llm, withoutReasoning: retry.llm } });

      const result = await node({ question: REVENUE_QUESTION });

      expect(retry.invoke).not.toHaveBeenCalled();
      expect(result.outcome).toBe('brief');
      expect(result.toolsUnavailable).toEqual({ code: 'model_error' });
      expect(result.caveats).toEqual([unavailable('model_error')]);
    });

    it('does not say the concepts were not explored when a later turn fails', async () => {
      const { node, model } = setup({
        starting: [],
        turns: [callsTurn(toolCall('get_concept', { name: 'Store' }, 'c1'))],
        brief: storeBrief(),
      });
      const firstTurn = model.loopInvoke.getMockImplementation()!;
      let calls = 0;
      model.loopInvoke.mockImplementation(async (messages: BaseMessage[]) => {
        if (++calls > 1) throw new Error('server error');
        return firstTurn(messages);
      });

      const result = await node({ question: REVENUE_QUESTION });

      expect(result.brief?.toolCalls).toBe(1);
      expect(result.toolsUnavailable).toBeUndefined();
      expect(result.caveats).toEqual(['Concept exploration stopped after a model error (code: model_error); the brief was written with what was found.']);
    });

    it('does not call a limit of the run a model error', async () => {
      const stop = new ResearchBudgetStopError({ cap: 'maxDurationSeconds', limit: 1, used: 1, message: 'x' });
      const { node } = setup({ starting: ['Store'], brief: storeBrief(), toolLlm: { model: failing(stop).llm, withoutReasoning: null } });
      const result = await node({ question: REVENUE_QUESTION });
      expect(result.toolsUnavailable).toBeUndefined();
      // In a run the brief call then stops too, with its own caveat (#847)
      expect(result.caveats).toEqual([]);
    });
  });
});

describe('a clarification is asked once (#961)', () => {
  const net = { label: 'Net revenue', interpretation: 'Revenue without cancelled orders' };
  const gross = { label: 'Gross revenue', interpretation: 'Revenue including cancelled orders' };
  const paid = { label: 'Paid revenue', interpretation: 'Revenue already paid' };
  const QUESTION = 'What was revenue per region?';

  /** The stub model returns these alternatives on every call. */
  const ambiguous = (alternatives = [net, gross]) =>
    brief({
      concepts: [{ name: 'LineAmount', role: 'measure' }, { name: 'Region', role: 'entity' }],
      alternatives,
      assumptions: [],
    });
  const stubbed = (alternatives?: Array<typeof net>, activity = false) =>
    setup({ starting: ['LineAmount', 'Region'], brief: ambiguous(alternatives), activity });

  it.each(['option', 'ordinal', 'proceed'] as const)(
    'a reply matched in code (%s) gives a brief on round 1 and drops the alternatives',
    async (how) => {
      const { node, model } = stubbed();
      const result = await node({
        question: QUESTION,
        clarificationReply: 'the second',
        clarificationRound: 1,
        chosenReading: gross,
        chosenHow: how,
        shownOptions: [net, gross],
      });

      expect(result.outcome).toBe('brief');
      expect(result.clarificationResolved).toBe(how);
      expect(result.clarificationQuestions).toBeUndefined();
      expect(result.brief!.alternatives).toBeUndefined();
      expect(result.brief!.assumptions).toContain(`Read as: ${gross.interpretation}`);
      expect(result.caveats).not.toContain(REPEATED_READINGS_CAVEAT);
      const system = (model.briefInvoke.mock.calls[0][0] as BaseMessage[])[0].content as string;
      expect(system).toContain(FIXED_INTERPRETATION_SENTENCE);
    },
  );

  it('an unmatched reply followed by the readings already shown goes on with the first, with a caveat', async () => {
    const { node } = stubbed([{ label: 'net revenue (selected)', interpretation: net.interpretation }, gross]);
    const result = await node({ question: QUESTION, clarificationReply: 'only the north', clarificationRound: 1, shownOptions: [net, gross] });

    expect(result.outcome).toBe('brief');
    expect(result.clarificationResolved).toBe('repeated');
    expect(result.clarificationQuestions).toBeUndefined();
    expect(result.brief!.alternatives).toBeUndefined();
    expect(result.brief!.assumptions).toContain(`Read as: ${net.interpretation}`);
    expect(result.caveats).toContain(REPEATED_READINGS_CAVEAT);
    expect(REPEATED_READINGS_CAVEAT).toBe('Your reply did not pick one of the readings, so the first was used.');
  });

  it('an unmatched reply followed by at least one new reading asks once more', async () => {
    const { node } = stubbed([net, paid]);
    const result = await node({ question: QUESTION, clarificationReply: 'only what was paid', clarificationRound: 1, shownOptions: [net, gross] });

    expect(result.outcome).toBe('clarification');
    expect(result.clarificationResolved).toBeUndefined();
    expect(result.clarificationQuestions).toEqual([{ question: CLARIFICATION_QUESTION, assumption: net.interpretation, options: [net, paid] }]);
    expect(result.caveats).not.toContain(REPEATED_READINGS_CAVEAT);
  });

  it('the round limit still ends the asking, even with new readings', async () => {
    const { node } = stubbed([net, paid]);
    const result = await node({ question: QUESTION, clarificationRound: MAX_CLARIFICATION_ROUNDS, shownOptions: [gross] });

    expect(result.outcome).toBe('brief');
    expect(result.clarificationResolved).toBeUndefined();
    expect(result.brief!.assumptions).toContain(`Read as: ${net.interpretation}`);
  });

  /** The graph with the real scope stage; the stages after it are stubs. */
  function graphRun() {
    const services = makeServices(['LineAmount', 'Region']);
    const model = stubModel([], ambiguous());
    const events: Array<Record<string, any>> = [];
    const emit = (e: Record<string, any>) => events.push(e);
    const investigate = jest.fn(async (input: any) => ({
      research: { findingsRaw: [], located: [], reflections: [], brief: input.brief, droppedSubQuestions: [], stoppedBy: null },
      caveats: [],
      durationMs: 1,
    }));
    const report = jest.fn(async () => ({
      report: { findings: [], unanswered: [] },
      evidence: null,
      caveats: [],
      cannotAnswer: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      llmCalls: 0,
      durationMs: 0,
    }));
    const graph = buildResearchGraph({
      graph: {
        llm: model.llm,
        structuredLlm: model.llm,
        emit,
        tracer: new DataAgentTracer('msg-1', 'openai', 'test-model', 0, emit),
        ontologyId: ONTOLOGY,
        connectionId: 'conn-1',
        databaseType: 'postgresql',
        discoveryService: {},
      } as any,
      limits: {
        maxSubQuestions: 8,
        maxQueries: 20,
        maxLlmCalls: 40,
        maxConceptToolCalls: 15,
        maxDurationSeconds: 300,
        maxParallel: 1,
        budgetUsd: 2,
        intermediateRowCap: 10000,
      },
      business: services as any,
      grounding: {} as any,
      stages: { investigate: investigate as any, corroborate: (async () => ({ findings: [], corroboration: [] })) as any, report: report as any },
    });
    /** One message as the agent service sends it to the graph. */
    const send = (latest: string, history: ConversationMessage[]) => {
      const r = resolveQuestion(latest, history);
      return graph.invoke({
        question: r.question,
        ...(r.original ? { searchText: r.original } : {}),
        ...(r.reply ? { clarificationReply: r.reply.answer || ['use your assumptions', ...r.assumptions].join('; ') } : {}),
        ...(r.choice ? { chosenReading: r.choice.option, chosenHow: r.choice.how } : {}),
        ...(r.shownOptions.length ? { shownOptions: r.shownOptions } : {}),
        clarificationRound: r.rounds,
        chatId: 'c-1',
        messageId: 'm-1',
        userId: 'u-1',
        userPreferences: [],
        ontologyDatasetNames: [],
      });
    };
    return { send, investigate, events };
  }

  const userSays = (content: string): ConversationMessage => ({ role: 'user', content, status: 'complete' });
  const asked = (questions: unknown): ConversationMessage => ({
    role: 'assistant',
    content: 'I have a question',
    status: 'clarification_needed',
    metadata: { clarificationQuestions: questions } as any,
  });

  it.each([
    ['Use your assumptions.', 'proceed', net],
    ['Use the first option.', 'ordinal', net],
    [`${gross.label}: ${gross.interpretation}`, 'option', gross],
    ['only the north', 'repeated', net],
  ])('graph: one round, then the run starts after the reply %j', async (reply, resolved, reading) => {
    const { send, investigate } = graphRun();
    const first = await send(QUESTION, [userSays(QUESTION)]);
    expect(first.outcome).toBe('clarification');
    expect(investigate).not.toHaveBeenCalled();

    const second = await send(reply, [userSays(QUESTION), asked(first.clarificationQuestions), userSays(reply)]);

    expect(second.outcome).toBe('report');
    expect(second.scope.clarificationResolved).toBe(resolved);
    expect(second.brief!.alternatives).toBeUndefined();
    expect(second.brief!.assumptions).toContain(`Read as: ${reading.interpretation}`);
    expect(investigate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['resolved', 'Use the first option, amarillo.', gross],
    ['repeated', 'amarillo, only the north', undefined],
  ])('no log line or activity event holds the reply or an option label (%s)', async (_name, reply, chosenReading) => {
    const logs: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(JSON.stringify(args))),
    );
    try {
      const { node, events } = stubbed([net, gross], true);
      await node({
        question: QUESTION,
        clarificationReply: reply,
        clarificationRound: 1,
        shownOptions: [net, gross],
        ...(chosenReading ? { chosenReading, chosenHow: 'option' as const } : {}),
      });

      // The brief event is the answer's own content; `responsePreview` of llm_call_end is the
      // model's reply shown to the chat owner, as for every stage. Everything else is progress.
      const progress = events.filter((e) => e.type !== 'research_brief').map(({ responsePreview: _preview, ...e }) => e);
      expect(progress.some((e) => e.type === 'activity')).toBe(true);
      expect(logs.join('\n')).toContain('clarificationResolved=');
      const written = `${logs.join('\n')}\n${JSON.stringify(progress)}`.toLowerCase();
      for (const text of ['amarillo', net.label, gross.label, net.interpretation, gross.interpretation]) {
        expect(written).not.toContain(text.toLowerCase());
      }
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe('a question that names no period (#962)', () => {
  const TODAY = '2026-12-25';
  const WINDOW = 'Use November 2026 as a recent complete comparison window because no period was specified; do not substitute a different period merely to match available data.';
  const OTHER = 'Peers are the wells of the same field.';
  const F1 = 'Which wells are underperforming?';
  const invented = (over: Partial<ResearchBriefOutput> = {}) =>
    brief({
      concepts: [
        { name: 'LineAmount', role: 'measure' },
        { name: 'Region', role: 'entity' },
      ],
      timeScope: 'November 2026',
      assumptions: [WINDOW, OTHER],
      subQuestions: [{ id: 'sq1', text: 'Production per well', purpose: 'Answer', dependsOn: [], concepts: ['LineAmount', 'Region'] }],
      ...over,
    });
  const stored = (min: string, max: string): FieldTimeRange[] => [{ dataset: 'orders', field: 'order_date', min, max, refreshedAt: '2026-12-24T03:00:00.000Z' }];
  const scoped = (output: ResearchBriefOutput, timeRanges?: ResearchScopeDeps['timeRanges']) =>
    setup({ starting: ['Region', 'LineAmount'], brief: output, ...(timeRanges ? { timeRanges } : {}) });

  it('F1: the invented time scope and window assumption are removed, and the brief says all data is used', async () => {
    const timeRanges = jest.fn(async () => stored('2023-01-02', '2026-05-31'));
    const { node, events } = scoped(invented(), timeRanges);
    const result = await node({ question: F1, today: TODAY });

    expect(result.outcome).toBe('brief');
    expect(result.periodDropped).toBe(true);
    expect(result.brief!.timeScope).toBeNull();
    expect(result.brief!.periodSource).toBe('none');
    expect(result.brief!.assumptions).toEqual([OTHER, NO_PERIOD_ASSUMPTION]);
    expect(events.find((e) => e.type === 'research_brief')!.brief).toEqual(result.brief);
    // The data's coverage never picks a period for a question with no time words
    expect(timeRanges).not.toHaveBeenCalled();
  });

  it('a brief that had no period is told so without periodDropped', async () => {
    const { node } = scoped(invented({ timeScope: null, assumptions: [OTHER] }));
    const result = await node({ question: F1, today: TODAY });
    expect(result).not.toHaveProperty('periodDropped');
    expect(result.brief).toMatchObject({ timeScope: null, periodSource: 'none', assumptions: [OTHER, NO_PERIOD_ASSUMPTION] });
  });

  it.each([
    'Which wells underperformed last quarter?',
    'Which wells underperformed last month?',
    'Which wells underperform this year?',
    'Which wells underperformed in October?',
    'Which wells underperformed in Q3 2025?',
  ])('a stated period is kept as the model wrote it: %j', async (question) => {
    const timeRanges = jest.fn(async () => stored('2023-01-02', '2026-05-31'));
    const { node } = scoped(invented(), timeRanges);
    const result = await node({ question, today: TODAY });

    expect(result.brief!.timeScope).toBe('November 2026');
    expect(result.brief!.assumptions).toEqual([WINDOW, OTHER]);
    expect(result.brief).not.toHaveProperty('periodSource');
    expect(result).not.toHaveProperty('periodDropped');
    expect(timeRanges).not.toHaveBeenCalled();
  });

  it.each([
    ['the original question before a clarification', { question: F1, searchText: 'Which wells underperformed last quarter?' }],
    ['the conversation', { question: F1, conversationContext: '## Previous turn\nQuestion: production per well in 2025' }],
    ['a saved preference', { question: F1, userPreferences: [{ key: 'reporting period', value: 'last quarter' }] }],
  ])('a period stated in %s keeps the time scope', async (_name, input) => {
    const { node } = scoped(invented());
    const result = await node({ today: TODAY, ...input });
    expect(result.brief!.timeScope).toBe('November 2026');
    expect(result.brief).not.toHaveProperty('periodSource');
    expect(result).not.toHaveProperty('periodDropped');
  });

  // The detector is a word list: these were dropped before it was widened
  it.each([
    'Which wells underperformed in May?',
    'sales in May',
    'sales last May',
    'Which wells underperformed in the last few days?',
    'revenue last Friday',
    'Which wells tripped last night?',
    'Which wells underperformed this summer?',
    'Which wells underperformed in the first half?',
    'Which wells underperformed in H1?',
    '¿Ventas del último trimestre?',
    'Ventas en octubre',
    'ventas del mes pasado',
  ])('a stated period the old word list missed is kept, with no quote from the model: %j', async (question) => {
    const timeRanges = jest.fn(async () => stored('2023-01-02', '2026-05-31'));
    const { node } = scoped(invented({ periodWords: null }), timeRanges);
    const result = await node({ question, today: TODAY });

    expect(result.brief!.timeScope).toBe('November 2026');
    expect(result.brief!.assumptions).toEqual([WINDOW, OTHER]);
    expect(result.brief).not.toHaveProperty('periodSource');
    expect(result).not.toHaveProperty('periodDropped');
    expect(timeRanges).not.toHaveBeenCalled();
  });

  describe('the words the model quotes as the period (periodWords)', () => {
    const TURNAROUND = 'Which wells underperformed during the turnaround?';
    const kept = (result: Awaited<ReturnType<ReturnType<typeof scoped>['node']>>) => {
      expect(result.brief!.timeScope).toBe('November 2026');
      expect(result.brief!.assumptions).toEqual([WINDOW, OTHER]);
      expect(result.brief).not.toHaveProperty('periodSource');
      expect(result.brief).not.toHaveProperty('periodWords');
      expect(result).not.toHaveProperty('periodDropped');
    };
    const dropped = (result: Awaited<ReturnType<ReturnType<typeof scoped>['node']>>) => {
      expect(result.periodDropped).toBe(true);
      expect(result.brief!.timeScope).toBeNull();
      expect(result.brief!.periodSource).toBe('none');
      expect(result.brief!.assumptions).toEqual([OTHER, NO_PERIOD_ASSUMPTION]);
    };

    it.each(['during the turnaround', 'During the  TURNAROUND?', 'the turnaround'])(
      'a period code cannot read is kept when the quote %j is in the question',
      async (periodWords) => {
        const { node } = scoped(invented({ periodWords }));
        kept(await node({ question: TURNAROUND, today: TODAY }));
      },
    );

    it('without the quote the same question loses the period: the two signals agree that none was stated', async () => {
      const { node } = scoped(invented({ periodWords: null }));
      dropped(await node({ question: TURNAROUND, today: TODAY }));
    });

    it.each([
      ['null', null],
      ['absent', undefined],
      ['empty', '  '],
      ['words that are not in the question', 'in November 2026'],
      ['words close to the question but not in it', 'during the shutdown'],
      ['a part of a word of the question', 'well'],
    ])('F1 still loses the invented period when the quote is %s', async (_name, periodWords) => {
      const { node } = scoped(invented(periodWords === undefined ? {} : { periodWords }));
      dropped(await node({ question: F1, today: TODAY }));
    });

    it.each([
      ['the original question before a clarification', { question: F1, searchText: TURNAROUND }],
      ['the reply to a clarification', { question: F1, searchText: F1, clarificationReply: 'I mean during the turnaround' }],
      ['the conversation', { question: F1, conversationContext: '## Previous turn\nQuestion: downtime during the turnaround' }],
      ['a saved preference', { question: F1, userPreferences: [{ key: 'scope', value: 'during the turnaround' }] }],
    ])('a quote found in %s keeps the period', async (_name, input) => {
      const { node } = scoped(invented({ periodWords: 'during the turnaround' }));
      kept(await node({ today: TODAY, ...input }));
    });

    it('a time grouping alone loses an invented window, whatever the model quotes', async () => {
      for (const periodWords of [null, 'per month']) {
        const { node } = scoped(invented({ timeScope: 'The last 12 months', periodWords }));
        dropped(await node({ question: 'Net revenue per month', today: TODAY }));
      }
    });

    it('a time grouping with a stated window keeps it', async () => {
      const { node } = scoped(invented({ periodWords: null }));
      kept(await node({ question: 'Net revenue per month in 2025', today: TODAY }));
    });

    it('a quoted recency word leaves the recency reading as it is', async () => {
      const timeRanges = jest.fn(async () => stored('2023-01-02', '2026-05-31'));
      const { node } = scoped(invented({ periodWords: 'recently' }), timeRanges);
      const result = await node({ question: 'Which wells underperformed recently?', today: TODAY });
      expect(result.brief!.timeScope).toBe('May 2026 (2026-05-01 to 2026-05-31)');
      expect(result.brief!.periodSource).toBe('data');
    });

    it('a recency word beside a quoted period keeps what the model wrote', async () => {
      const timeRanges = jest.fn(async () => stored('2023-01-02', '2026-05-31'));
      const { node } = scoped(invented({ periodWords: 'during the turnaround' }), timeRanges);
      kept(await node({ question: 'Which wells underperformed recently, during the turnaround?', today: TODAY }));
      expect(timeRanges).not.toHaveBeenCalled();
    });

    it('never logs or emits the quote', async () => {
      const logs: string[] = [];
      const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(JSON.stringify(args))),
      );
      try {
        for (const [question, periodWords] of [
          [TURNAROUND, 'during the turnaround'],
          [F1, 'during the shutdown'],
        ]) {
          const { node, events } = scoped(invented({ periodWords }));
          const result = await node({ question, today: TODAY });
          expect(JSON.stringify(result)).not.toMatch(/periodWords|during the (turnaround|shutdown)/);
          expect(JSON.stringify(events.filter((e) => e.type !== 'llm_call' && e.type !== 'llm_trace'))).not.toMatch(/periodWords/);
        }
        const written = logs.join('\n');
        expect(written).toContain('Research scope');
        expect(written).not.toMatch(/turnaround|shutdown|periodWords/i);
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
    });
  });

  it('both prompts and the schema ask for the words of the question that state the period', async () => {
    const { node, model } = scoped(invented());
    await node({ question: F1, today: TODAY });
    const loopPrompt = String(model.loopInvoke.mock.calls[0][0][0].content);
    const briefPrompt = String(model.briefInvoke.mock.calls[0][0][0].content);
    for (const prompt of [loopPrompt, briefPrompt]) {
      expect(prompt).toContain('copy the words that state it into periodWords exactly as the user wrote them');
      expect(prompt).toContain('A grouping by time (per month, by year, a trend) is not a period.');
    }
    expect(briefPrompt).toContain('- periodWords: the exact words of the question that state that period, copied letter for letter, or null when it names none.');
    expect(ResearchBriefOutputSchema.shape.periodWords.description).toBe(PERIOD_WORDS_DESCRIPTION);
    expect(ResearchBriefOutputSchema.safeParse(invented()).success).toBe(true);
  });

  describe('a recency word', () => {
    const question = 'Which wells underperformed recently?';

    it('is read as the last complete month the data of the measure covers', async () => {
      const timeRanges = jest.fn(async (_names: string[]) => stored('2023-01-02', '2026-05-31'));
      const { node } = scoped(invented(), timeRanges);
      const result = await node({ question, today: TODAY });

      expect(timeRanges).toHaveBeenCalledTimes(1);
      expect(timeRanges).toHaveBeenCalledWith(['LineAmount']);
      expect(result.brief!.timeScope).toBe('May 2026 (2026-05-01 to 2026-05-31)');
      expect(result.brief!.periodSource).toBe('data');
      expect(result.brief!.assumptions).toEqual([OTHER, 'Recently was read as May 2026, the last complete month the data covers.']);
      expect(result.periodDropped).toBe(true);
    });

    it('takes the dates of every concept of the brief when the measure has none', async () => {
      const timeRanges = jest.fn(async (names: string[]) => (names.includes('Region') ? stored('2023-01-02', '2026-06-17') : []));
      const { node } = scoped(invented({ timeScope: null, assumptions: [] }), timeRanges);
      const result = await node({ question, today: TODAY });

      expect(timeRanges.mock.calls.map((c) => c[0])).toEqual([['LineAmount'], ['LineAmount', 'Region']]);
      expect(result.brief!.timeScope).toBe('May 2026 (2026-05-01 to 2026-05-31)');
      expect(result).not.toHaveProperty('periodDropped');
    });

    it.each([
      ['no stored range', jest.fn(async () => [] as FieldTimeRange[])],
      ['no range reader', undefined],
      ['a failed read', jest.fn(async (): Promise<FieldTimeRange[]> => { throw new Error('SECRET 2026-05-31'); })],
    ])('with %s uses all the data and says the word could not be read', async (_name, timeRanges) => {
      const { node } = scoped(invented(), timeRanges);
      const result = await node({ question, today: TODAY });

      expect(result.outcome).toBe('brief');
      expect(result.brief!.timeScope).toBeNull();
      expect(result.brief!.periodSource).toBe('none');
      expect(result.brief!.assumptions).toEqual([
        OTHER,
        'Recently could not be read as a period, because the dates the data covers are not known; all available data is used.',
      ]);
    });

    it.each([
      ['read', jest.fn(async () => stored('2023-01-02', '2026-05-17'))],
      ['read failure', jest.fn(async (): Promise<FieldTimeRange[]> => { throw new Error('range 2023-01-02 to 2026-05-17'); })],
    ])('logs no date of the ranges (%s)', async (_name, timeRanges) => {
      const logs: string[] = [];
      const spies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logs.push(JSON.stringify(args))),
      );
      try {
        const { node } = scoped(invented(), timeRanges);
        await node({ question, today: TODAY });

        expect(timeRanges).toHaveBeenCalled();
        const written = logs.join('\n');
        expect(written).toContain('periodSource=');
        expect(written).toContain('periodDropped=true');
        expect(written).not.toMatch(/2023-01-02|2026-05-17|2026-04-01|2026-04-30|April 2026/);
      } finally {
        spies.forEach((s) => s.mockRestore());
      }
    });
  });

  it('the graph reads the ranges through the grounding service of the run', async () => {
    const services = makeServices(['LineAmount', 'Region']);
    const model = stubModel([], invented());
    const loadConceptTimeRanges = jest.fn(async () => stored('2023-01-02', '2026-05-31'));
    const investigate = jest.fn(async (input: any) => ({
      research: { findingsRaw: [], located: [], reflections: [], brief: input.brief, droppedSubQuestions: [], stoppedBy: null },
      caveats: [],
      durationMs: 1,
    }));
    const report = jest.fn(async () => ({
      report: { findings: [], unanswered: [] },
      evidence: null,
      caveats: [],
      cannotAnswer: null,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      llmCalls: 0,
      durationMs: 0,
    }));
    const graph = buildResearchGraph({
      graph: { llm: model.llm, structuredLlm: model.llm, emit: () => undefined, tracer: new DataAgentTracer('msg-1', 'openai', 'test-model', 0, () => undefined), ontologyId: ONTOLOGY, connectionId: 'conn-1', databaseType: 'postgresql', discoveryService: {} } as any,
      limits: { maxSubQuestions: 8, maxQueries: 20, maxLlmCalls: 40, maxConceptToolCalls: 15, maxDurationSeconds: 300, maxParallel: 1, budgetUsd: 2, intermediateRowCap: 10000 },
      business: services as any,
      grounding: { loadConceptTimeRanges } as any,
      stages: { investigate: investigate as any, corroborate: (async () => ({ findings: [], corroboration: [] })) as any, report: report as any },
    });
    const out = await graph.invoke({ question: 'Which wells underperformed recently?', chatId: 'c-1', messageId: 'm-1', userId: 'u-1', userPreferences: [], ontologyDatasetNames: [] });

    expect(loadConceptTimeRanges).toHaveBeenCalledWith(ONTOLOGY, ['LineAmount']);
    expect(out.brief!.periodSource).toBe('data');
    expect(out.scope.periodDropped).toBe(true);
  });
});

describe('when the business layer cannot be read (#732)', () => {
  const fail = async () => {
    throw new Error('connection lost');
  };
  const expectLayerUnavailable = (result: Awaited<ReturnType<ReturnType<typeof setup>['node']>>, events: Array<{ type: string }>) => {
    expect(result).toMatchObject({ outcome: 'failed', brief: null, error: 'business_layer_unavailable' });
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['phase_start', 'phase_complete']));
    expect(events.map((e) => e.type)).not.toContain('research_brief');
  };
  const named = brief({ concepts: [{ name: 'Store', role: 'entity' }] });

  it('at the start: no search and no model call', async () => {
    const { node, model, services, events } = setup({ starting: ['Order'], brief: named });
    services.readService.getConceptOverview.mockImplementation(fail);
    expectLayerUnavailable(await node({ question: 'Stores?' }), events);
    expect(services.search.search).not.toHaveBeenCalled();
    expect(model.loopInvoke).not.toHaveBeenCalled();
    expect(model.briefInvoke).not.toHaveBeenCalled();
  });

  it.each(['getSemanticModelIndex', 'getConceptStatuses'] as const)('during the starting search (%s): not a search caveat, no model call', async (read) => {
    const { node, model, services, events } = setup({ starting: ['Order'], brief: named });
    services.readService[read].mockImplementation(fail);
    const result = await node({ question: 'Stores?' });
    expectLayerUnavailable(result, events);
    expect(result.caveats).toEqual([]);
    expect(model.loopInvoke).not.toHaveBeenCalled();
    expect(model.briefInvoke).not.toHaveBeenCalled();
  });

  it('before the brief check: no invented brief', async () => {
    // Store comes from a tool, so its facts are first read after the brief
    const { node, model, services, events } = setup({
      starting: ['Order'],
      turns: [callsTurn(toolCall('get_concept', { name: 'Store' }, 'c1')), new AIMessage('ready')],
      brief: named,
    });
    services.readService.getConceptStatuses.mockImplementation(async (ontology, names, model_) => {
      if (names.includes('Store')) return fail();
      return readerOverLayer(FIXTURE).getConceptStatuses(ontology, names, model_);
    });
    expectLayerUnavailable(await node({ question: 'Stores?' }), events);
    expect(model.briefInvoke).toHaveBeenCalledTimes(1);
  });

  it('a failure of the search itself stays a caveat, and the brief is written', async () => {
    const { node, services } = setup({
      starting: ['Order'],
      turns: [callsTurn(toolCall('get_concept', { name: 'Store' }, 'c1')), new AIMessage('ready')],
      brief: named,
    });
    services.search.search.mockImplementation(fail);
    const result = await node({ question: 'Stores?' });
    expect(result.outcome).toBe('brief');
    expect(result.brief!.concepts.map((c) => c.name)).toEqual(['Store']);
    expect(result.caveats).toContain('The business search for starting concepts failed; scope relied on the concept tools.');
  });
});
