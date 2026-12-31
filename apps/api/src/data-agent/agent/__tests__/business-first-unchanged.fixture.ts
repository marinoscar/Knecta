/**
 * Harness of the `business-first-unchanged*.spec.ts` files (BF.0, #1227): a
 * small shop with a semantic model and a business layer, run through the real
 * `DataAgentAgentService.executeAgent`, grounding service, join path resolver,
 * graphs, nodes and tracer. Only the models (scripted), Neo4j, PostgreSQL, the
 * embeddings and the warehouse are fakes.
 *
 * What is captured, and what is left out, is described in
 * `business-first-unchanged.spec.ts`.
 */
import * as path from 'path';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import { Logger } from '@nestjs/common';
import { dump } from 'js-yaml';
import { mockDeep } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import type { ZodTypeAny } from 'zod';
import { DATA_AGENT_PHASES } from '../../../common/types/agent-phases';
import { GroundingService } from '../../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../../ontologies/join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../../../ontologies/join-paths/fake-graph-versions.fixture';
import type { BusinessTermsCatalog, CatalogConcept } from '../../../ontologies/grounding/business-terms';
import type { OSIDataset } from '../../../semantic-models/agent/osi/types';
import { queryDatasetView } from '../../../semantic-models/sources/dataset-statement';
import { dataset, field, twoSourceDatasets, twoSourceModel } from '../../../semantic-models/sources/__tests__/two-sources.fixture';
import { DataAgentAgentService } from '../agent.service';
import { testAnswerModel } from '../../../../test/helpers/answer-model';

export const FIXTURE_MODEL = testAnswerModel();

/** The recorded calls are older than #1388: a run whose chat named no provider was traced as `default`, not by its type. */
const recordedProvider = (event: any) => (event.provider === FIXTURE_MODEL.provider.type ? { ...event, provider: 'default' } : event);

// The conversion `@langchain/openai` runs on a Zod schema: what the provider is sent.
const { interopZodResponseFormat } = require(
  path.join(path.dirname(require.resolve('@langchain/openai')), 'utils', 'output.cjs'),
) as { interopZodResponseFormat: (schema: ZodTypeAny, name: string) => { json_schema: unknown } };

export const NOW = new Date('2026-01-15T12:00:00Z');
export const ONTOLOGY_ID = 'ont-1';

/**
 * A fixed clock. `performance` and `hrtime` are faked too, so every duration
 * the run records is 0; the timers stay real, so nothing waits for a test to
 * move them.
 */
export function useFixedClock(): void {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'],
  });
}

export function silenceAndFix(): void {
  const sha = process.env.KNECTA_GIT_SHA;
  beforeAll(() => {
    delete process.env.KNECTA_GIT_SHA;
    useFixedClock();
  });
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => {
    jest.useRealTimers();
    if (sha !== undefined) process.env.KNECTA_GIT_SHA = sha;
  });
}

// ─── The shop ───

export interface World {
  /** The stored semantic model. */
  model: unknown;
  datasets: OSIDataset[];
  sources: Array<{ key: string; connectionId: string; databaseName: string; dbType: string }>;
  edges: Array<{ relationshipName: string; fromDataset: string; toDataset: string; fromColumns: string[]; toColumns: string[] }>;
  metrics: Array<{ name: string; description: string; expression: string; datasets: string[]; synonyms?: string[] }>;
  concepts: CatalogConcept[];
  relationships: BusinessTermsCatalog['relationships'];
  /** Review state of the model's relationships (read with several connections only). */
  elements?: unknown[];
  /** The value index: matches of the question, stored values and date ranges. Absent: the index is not wired. */
  valueIndex?: { matches: unknown[]; lists: unknown[]; ranges: unknown[] };
  /** What the verified-query search returns. Absent: not wired. */
  verified?: unknown[];
  /** Embedding hits of the data graph, by label. Absent: none, so retrieval is lexical. */
  vector?: Partial<Record<'Dataset' | 'Field' | 'Metric', unknown[]>>;
  /** Embedding hits of the business layer. */
  businessVector?: { concepts: unknown[]; relationships: unknown[] };
}

const edge = (relationshipName: string, fromDataset: string, toDataset: string, from = 'customer_id', to = 'id') => ({
  relationshipName,
  fromDataset,
  toDataset,
  fromColumns: [from],
  toColumns: [to],
});

const concept = (
  name: string,
  status: CatalogConcept['status'],
  mapsTo: string[],
  over: Partial<CatalogConcept> = {},
): CatalogConcept => ({ name, type: 'entity', displayName: name, description: null, synonyms: [], status, mapsTo, ...over });

export const CLIENT = concept('Client', 'mapped', ['customers'], {
  description: 'A person or company that buys from the shop.',
  synonyms: ['buyer'],
});
export const SALE = concept('Sale', 'mapped', ['orders'], { description: 'An order a client placed.' });
export const SUPPLIER = concept('Supplier', 'none', [], {
  description: 'A company the shop buys goods from.',
  synonyms: ['vendor'],
});
export const LOYALTY_TIER = concept('LoyaltyTier', 'none', [], {
  type: 'value',
  displayName: 'Loyalty tier',
  description: 'The level of a client in the loyalty programme.',
});
export const HAS_TIER: BusinessTermsCatalog['relationships'][number] = {
  key: 'Client.has_loyalty_tier',
  owner: 'Client',
  name: 'has_loyalty_tier',
  kind: 'attribute',
  description: null,
  verbalizes: ['{Client} has {LoyaltyTier}'],
  roleConcepts: ['Client', 'LoyaltyTier'],
};

const SHOP_SOURCES = [{ key: 'main', connectionId: 'conn-shop', databaseName: 'shop', dbType: 'postgresql' }];

const shopDatasets = (): OSIDataset[] => [
  dataset('orders', 'shop.public.orders', null, [field('id'), field('customer_id'), field('order_date', 'date'), field('amount', 'numeric')], { primary_key: ['id'] }),
  dataset('customers', 'shop.public.customers', null, [field('id'), field('name', 'text'), field('region_id')], { primary_key: ['id'] }),
  dataset('regions', 'shop.public.regions', null, [field('id'), field('region_name', 'text')], { primary_key: ['id'] }),
];

const SHOP_EDGES = [edge('orders_customers', 'orders', 'customers'), edge('customers_regions', 'customers', 'regions', 'region_id')];

const modelOf = (datasets: OSIDataset[], edges: World['edges'], metrics: World['metrics']) => ({
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets,
      relationships: edges.map((e) => ({ name: e.relationshipName, from: e.fromDataset, to: e.toDataset, from_columns: e.fromColumns, to_columns: e.toColumns })),
      metrics: metrics.map((m) => ({ name: m.name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: m.expression }] } })),
    },
  ],
});

const REVENUE = { name: 'revenue', description: 'Sum of order amounts', expression: 'SUM(orders.amount)', datasets: ['orders'], synonyms: ['sales'] };

export function shop(over: Partial<World> = {}): World {
  const datasets = over.datasets ?? shopDatasets();
  const edges = over.edges ?? SHOP_EDGES;
  const metrics = over.metrics ?? [REVENUE];
  return {
    model: modelOf(datasets, edges, metrics),
    datasets,
    sources: SHOP_SOURCES,
    edges,
    metrics,
    concepts: [CLIENT, SALE, SUPPLIER, LOYALTY_TIER],
    relationships: [HAS_TIER],
    ...over,
  };
}

/** The shop as an ontology with no business concepts. */
export const shopWithoutConcepts = (): World => shop({ concepts: [], relationships: [] });

export const BIG_QUERY = "SELECT c.id, c.state FROM sales.customers_raw c WHERE c.segment <> 'retired'";

/** A shop with one dataset that is a query (#674). */
export function queryShop(): World {
  const datasets = [
    shopDatasets()[0],
    dataset('big_customers', BIG_QUERY, null, [field('id'), field('state', 'text')], { primary_key: ['id'] }),
  ];
  return shop({ datasets, edges: [edge('orders_big_customers', 'orders', 'big_customers')], concepts: [], relationships: [] });
}

export const CROSS_EDGE = edge('ops_orders_erp_customers', 'ops_orders', 'customers');

/** Two connections (#649), the datasets of the two-source fixture, one relationship across them that passed its check. */
export function twoConnections(): World {
  const datasets = twoSourceDatasets();
  return {
    model: twoSourceModel(),
    datasets,
    sources: [
      { key: 'ventas', connectionId: 'conn-ventas', databaseName: 'erp', dbType: 'postgresql' },
      { key: 'ops', connectionId: 'conn-ops', databaseName: 'ops', dbType: 'snowflake' },
    ],
    edges: [edge('orders_customers', 'orders', 'customers'), edge('ops_orders_customers', 'ops_orders', 'ops_customers'), CROSS_EDGE],
    metrics: [],
    concepts: [],
    relationships: [],
    elements: [
      { kind: 'relationship', key: CROSS_EDGE.relationshipName, reviewStatus: 'needs_review', checkStatus: 'passed', reasonCode: null, inModel: true, decidedAt: null },
    ],
  };
}

// ─── Grounding over the world ───

function nodeSource(world: World, d: OSIDataset): { source: string; sourceKind?: 'query'; sourceTables?: string[] } {
  const view = queryDatasetView(d, world.sources);
  return view ? { source: '', ...view } : { source: String(d.source) };
}

function groundingOf(world: World, settings: unknown) {
  const catalog = world.datasets.map((d) => ({
    name: d.name,
    label: d.name.replace(/_/g, ' '),
    ...nodeSource(world, d),
    description: `${d.name.replace(/_/g, ' ')} of the shop`,
    synonyms: [],
    primaryKey: ['id'],
    embedded: true,
    fields: (d.fields ?? []).map((f) => ({ name: f.name, label: f.name.replace(/_/g, ' '), synonyms: [], isTime: f.name.endsWith('_date') })),
  }));
  const fieldCount = catalog.reduce((n, d) => n + d.fields.length, 0);
  const yamlOf = (d: OSIDataset) =>
    dump({
      name: d.name,
      ...(nodeSource(world, d).sourceKind ? {} : { source: d.source }),
      primary_key: ['id'],
      fields: (d.fields ?? []).map((f) => ({ name: f.name, description: `The ${f.name.replace(/_/g, ' ')} column of ${d.name}` })),
    });
  const neo: any = {
    getGroundingCatalog: async () => ({ datasets: catalog, fieldCount, embeddedFieldCount: fieldCount }),
    getModelContext: async () => ({ name: 'Shop', description: 'A shop.', aiContext: 'Amounts are in USD.', graphVersion: 2 }),
    listMetrics: async () =>
      world.metrics.map((m) => ({
        name: m.name,
        description: m.description,
        expressions: { ANSI_SQL: m.expression },
        synonyms: m.synonyms ?? [],
        aiContext: '',
        datasets: m.datasets,
        unresolved: false,
      })),
    getDatasetsByNames: async (_id: string, names: string[]) =>
      names.flatMap((n) => {
        const d = world.datasets.find((x) => x.name === n);
        return d ? [{ name: n, description: `${n.replace(/_/g, ' ')} of the shop`, ...nodeSource(world, d), yaml: yamlOf(d) }] : [];
      }),
  };
  const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
  const sourceKeys = Object.fromEntries(
    world.datasets.flatMap((d) => {
      const own = world.sources.length > 1 ? String(d.custom_extensions?.[0]?.data ?? '').match(/"source_key":"(\w+)"/) : null;
      return own ? [[d.name, own[1]]] : [];
    }),
  );
  const topology = { datasets: world.datasets.map((d) => d.name).sort(), edges: world.edges, ...(world.sources.length > 1 ? { sourceKeys } : {}) };
  resolver.getTopology = async () => topology;
  const layer = { concepts: world.concepts, relationships: world.relationships };
  const businessTerms: any = {
    loadCatalog: async () => layer,
    searchVector: async () => world.businessVector ?? { concepts: [], relationships: [] },
    loadRules: async () => new Map(),
    loadMappingFields: async (_id: string, names: string[]) =>
      new Map(
        world.concepts
          .filter((c) => names.includes(c.name) && c.mapsTo.length > 0)
          .map((c) => [c.name, c.mapsTo.map((d) => ({ dataset: d, fields: ['id'] }))]),
      ),
  };
  const service = new (GroundingService as any)(
    neo,
    { searchScoped: async (_id: string, label: 'Dataset' | 'Field' | 'Metric') => world.vector?.[label] ?? [] },
    { getProvider: () => ({ generateEmbedding: async () => [1, 0] }) },
    resolver,
    { getSettings: async () => settings },
    world.valueIndex && {
      getSettings: async () => ({ enabled: true }),
      matchQuestion: async () => world.valueIndex!.matches,
      fieldValueLists: async () => world.valueIndex!.lists,
    },
    world.verified && { findSimilar: async () => world.verified },
    businessTerms,
    world.valueIndex && { timeRanges: async () => world.valueIndex!.ranges },
  ) as GroundingService;
  return { service, resolver, neo };
}

// ─── The scripted model ───

export interface Script {
  /** Structured replies by call name, in order; the last one repeats. */
  structured?: Record<string, unknown[]>;
  /** Plain and streamed replies, chosen by the system prompt. */
  text?: (system: string) => string;
  /** The outcomes of the acceptance check the sandbox prints, in order; the last one repeats. */
  checks?: Array<'passed' | 'failed'>;
  /** The turns of the research investigation loop, in order. */
  tools?: Array<{ name: string; args: Record<string, unknown> }>;
}

export interface Warehouse {
  /** An error the warehouse answers this statement with, on the dry run or the execution. */
  fail?: (sql: string, call: 'dry_run' | 'execute') => string | null;
  rows?: (connectionId: string, sql: string) => { columns: string[]; rows: unknown[][]; truncated?: boolean };
}

const usage = () => ({ usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } });
const timings = () => ({ connectMs: 0, elapsedMs: 0, reused: true, pooled: true });

function promptOf(messages: any): unknown[] {
  return (Array.isArray(messages) ? messages : [messages]).map((m: any) => ({
    role: typeof m._getType === 'function' ? m._getType() : typeof m,
    content: m.content ?? m,
    ...(m.tool_calls?.length ? { toolCalls: m.tool_calls.map((c: any) => ({ name: c.name, args: c.args })) } : {}),
    ...(m.tool_call_id ? { toolCallId: m.tool_call_id, name: m.name } : {}),
  }));
}

function scriptedModels(script: Script, calls: unknown[]) {
  const queues = new Map(Object.entries(script.structured ?? {}).map(([k, v]) => [k, [...v]]));
  const textOf = (messages: any) => {
    const system = String(messages?.[0]?.content ?? '');
    if (system.startsWith('You are a Python code generator')) return 'print("checks")';
    return (script.text ?? (() => 'Summary of the result.'))(system);
  };
  const toolTurns = [...(script.tools ?? [])];
  const modelOf = (phase: string): any => ({
    withStructuredOutput: (schema: ZodTypeAny, opts: { name: string }) => ({
      invoke: async (messages: unknown) => {
        calls.push({
          phase,
          method: 'structured',
          name: opts.name,
          schema: interopZodResponseFormat(schema, opts.name).json_schema,
          messages: promptOf(messages),
        });
        const queue = queues.get(opts.name);
        if (!queue?.length) throw new Error(`no scripted reply for ${opts.name}`);
        return { parsed: queue.length > 1 ? queue.shift() : queue[0], raw: usage() };
      },
    }),
    invoke: async (messages: unknown) => {
      calls.push({ phase, method: 'invoke', messages: promptOf(messages) });
      return new AIMessage({ content: textOf(messages), ...usage() });
    },
    stream: async (messages: unknown) => {
      calls.push({ phase, method: 'stream', messages: promptOf(messages) });
      const content = textOf(messages);
      const half = Math.ceil(content.length / 2);
      return (async function* () {
        yield new AIMessageChunk({ content: content.slice(0, half) });
        yield new AIMessageChunk({ content: content.slice(half), ...usage() });
      })();
    },
    bindTools: (tools: any[]) => ({
      invoke: async (messages: unknown) => {
        calls.push({ phase, method: 'tools', tools: tools.map((t) => convertToOpenAITool(t)), messages: promptOf(messages) });
        if (!tools.some((t) => t.name === 'submit')) return new AIMessage({ content: 'ready', ...usage() });
        const turn = toolTurns.shift();
        if (!turn) return new AIMessage({ content: 'done', ...usage() });
        const id = `call_${toolTurns.length}`;
        return new AIMessage({ content: '', tool_calls: [{ ...turn, id, type: 'tool_call' as const }], ...usage() });
      },
    }),
  });
  const keys = ['default', ...DATA_AGENT_PHASES];
  const models = Object.fromEntries(keys.map((k) => [k, modelOf(k)]));
  const info = Object.fromEntries(keys.map((k) => [k, { model: `model-${k}`, reasoningEffort: 'low' }]));
  return { models, info };
}

// ─── Metadata over today's keys ───

/** The keys of the message metadata that the Data Agent stores today. A key added later is not compared. */
export const METADATA_KEYS = [
  'activity', 'answerCheck', 'cannotAnswer', 'caveats', 'clarificationQuestions', 'conversation', 'crossSource',
  'dataLineage', 'datasetsUsed', 'diagnostics', 'discovery', 'durationMs', 'error', 'evidence', 'executedQueries', 'failedPhase',
  'fanOut', 'followUps', 'guards', 'joinPlan', 'limitSeconds', 'llmCallCount', 'mode', 'periodCoverage', 'plan', 'reason',
  'requirements', 'research', 'resolvedQuestion', 'revisionsUsed', 'routing', 'sourcesUsed', 'startedAt', 'stepResults',
  'today', 'tokensUsed', 'toolCalls', 'turnSummary', 'verificationReport', 'verifiedExamples', 'verifiedQueryUsed',
];

/** The keys of the context pack today (`timings` is left out: it is a measurement). */
export const PACK_KEYS = [
  'ontologyId', 'datasets', 'joins', 'relationships', 'metrics', 'modelContext', 'model', 'graphVersion', 'valueMatches',
  'verifiedExamples', 'preferences', 'retrieval', 'retrievalMode', 'trimming', 'ontologyDatasetCount', 'warnings', 'concepts',
  'conceptRelationships', 'decisions',
];

const pick = (value: Record<string, any>, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => k in value).map((k) => [k, value[k]]));

/** `object` cut to the leaf paths in `paths` (dot separated). */
function cutToPaths(object: any, paths: string[]): unknown {
  const out: any = {};
  for (const p of paths) {
    const parts = p.split('.');
    let from = object;
    let to = out;
    for (let i = 0; i < parts.length; i++) {
      if (!from || typeof from !== 'object' || !(parts[i] in from)) break;
      if (i === parts.length - 1) to[parts[i]] = from[parts[i]];
      else to = to[parts[i]] ??= {};
      from = from[parts[i]];
    }
  }
  return out;
}

/**
 * `metadata.diagnostics.context.settings.dataAgent` is a copy of the whole
 * settings block, so a setting added later would show up in it. It is compared
 * over the settings of today.
 */
export const SETTING_PATHS: string[] = [
  'activity.enabled',
  'activity.reasoningSummary.enabled',
  'activity.slowCallSeconds',
  'conversation.contextBudgetTokens',
  'conversation.historyMessages',
  'diagnostics.enabled',
  'diagnostics.retentionDays',
  'evidence.inPrompt',
  'fastPath.enabled',
  'feedback.enabled',
  'grounding.maxDatasets',
  'grounding.schemaTokenBudget',
  'guards.ambiguousDate.enabled',
  'guards.answerNumbers.enabled',
  'guards.competingMeasures.enabled',
  'guards.conceptCoverage.enabled',
  'guards.conceptCoverage.lookAgain.enabled',
  'guards.datasetsOnly.enabled',
  'guards.emptyResultProbe.enabled',
  'guards.emptyResultProbe.maxFilters',
  'guards.information.enabled',
  'guards.metricConformance.enabled',
  'guards.metricConformance.repair',
  'guards.periodCoverage.enabled',
  'guards.requirementsCheck.enabled',
  'guards.sourceChanges.enabled',
  'guards.sourceChanges.maxAgeHours',
  'llm.callMaxSeconds',
  'llm.callTimeoutSeconds',
  'llm.degenerateOutputChars',
  'llm.maxOutputTokens',
  'research.budgetUsd',
  'research.intermediateRowCap',
  'research.investigation.maxProbesPerSubQuestion',
  'research.investigation.maxToolCallsPerSubQuestion',
  'research.investigation.mode',
  'research.investigation.probeRowCap',
  'research.maxConceptToolCalls',
  'research.maxDurationSeconds',
  'research.maxLlmCalls',
  'research.maxParallel',
  'research.maxQueries',
  'research.maxSubQuestions',
  'suggestions.enabled',
  'usage.enabled',
  'usage.retentionDays',
  'valueIndex.denyPatternsCount',
  'valueIndex.enabled',
  'valueIndex.maxFieldsPerOntology',
  'valueIndex.maxValuesPerField',
  'verifiedQueries.maxExamples',
  'verifiedQueries.threshold',
];

/** The phases with a model today (`metadata.diagnostics.context.modelsByPhase`). */
export const MODEL_PHASES = [
  'default', 'router', 'planner', 'sql', 'repair', 'verifier', 'explainer', 'chart', 'research_scope', 'research_reflect',
  'research_investigate',
];

/**
 * Number formats (NF.1, #1485) came after the snapshots, so they are left out of
 * the comparison, as every later key is: `format` of a result column and
 * `formats` of a `step_result` event, wherever a run shows them.
 */
function withoutFormats<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutFormats) as T;
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const object = value as Record<string, unknown>;
  const column = 'name' in object && 'label' in object && 'type' in object;
  const stepResult = object.type === 'step_result';
  return Object.fromEntries(
    Object.entries(object)
      .filter(([key]) => !(column && key === 'format') && !(stepResult && key === 'formats'))
      .map(([key, v]) => [key, withoutFormats(v)]),
  ) as T;
}

export function todaysMetadata(metadata: any): any {
  if (!metadata) return metadata;
  const today = pick(metadata, METADATA_KEYS);
  const settings = today.diagnostics?.context?.settings;
  if (!settings) return today;
  const { diagnostics } = today;
  return {
    ...today,
    diagnostics: {
      ...diagnostics,
      context: {
        ...diagnostics.context,
        modelsByPhase: pick(diagnostics.context.modelsByPhase, MODEL_PHASES),
        settings: { ...settings, dataAgent: cutToPaths(settings.dataAgent, SETTING_PATHS) },
      },
    },
  };
}

// ─── One run ───

export interface Case {
  world: () => World;
  question: string;
  script: Script;
  warehouse?: Warehouse;
  mode?: 'deep_research';
  /** `dataAgent` settings of the case, on top of the run's. */
  dataAgent?: Record<string, unknown>;
  /** Context pack keys captured on top of `PACK_KEYS`. */
  packKeys?: string[];
  /** The user's effective preferences. */
  preferences?: unknown[];
  /** Earlier messages of the chat, oldest first. */
  history?: unknown[];
  /** Replaces models of some phases. */
  models?: (models: Record<string, any>, calls: unknown[]) => void;
}

/** `system_settings` of a run: the defaults, or `dataAgent.guards.conceptCoverage.enabled` off. */
export const settingsOf = (coverage: boolean, dataAgent: Record<string, unknown> = {}) => ({
  dataAgent: { ...dataAgent, ...(coverage ? {} : { guards: { conceptCoverage: { enabled: false } } }) },
});

/** Everything a run is wired with, for the service and for the MCP tools over it. */
export function wire(spec: Case, coverage: boolean) {
  const world = spec.world();
  const settings = settingsOf(coverage, spec.dataAgent);
  const calls: unknown[] = [];
  const statements: unknown[] = [];
  const packs: unknown[] = [];
  const events: any[] = [];
  const stored: Array<{ content: string; metadata: any; status: string }> = [];
  const traces: any[] = [];

  const { service: grounding, resolver, neo } = groundingOf(world, settings);
  for (const method of ['buildContextPack', 'extendContextPack', 'buildContextPackForSubQuestion'] as const) {
    const real = (grounding[method] as (...args: any[]) => Promise<any>).bind(grounding);
    (grounding as any)[method] = async (...args: any[]) => {
      const pack = await real(...args);
      // `buildContextPackForSubQuestion` and a second look end here too; each pack is captured once per call made
      packs.push({ from: method, pack: pick(pack, [...PACK_KEYS, ...(spec.packKeys ?? [])]) });
      return pack;
    };
  }

  const { models, info } = scriptedModels(spec.script, calls);
  spec.models?.(models, calls);
  const llmService: any = {
    modelFacts: async () => [],
    getPhaseModels: async () => ({ models, info }),
    getToolCallingModel: async (_p: unknown, _c: unknown, phase: string) => ({ model: models[phase], withoutReasoning: null }),
    getDefaultProvider: async () => 'openai',
    resolveModelName: async () => 'model-default',
    getMaxRetries: () => 3,
  };

  const prisma = mockDeep<PrismaClient>();
  prisma.dataChat.findFirst.mockResolvedValue({
    id: 'chat-1',
    ownerId: 'user-1',
    ontologyId: ONTOLOGY_ID,
    ontology: {
      id: ONTOLOGY_ID,
      name: 'Shop',
      status: 'ready',
      sourceModelHash: 'hash-1',
      semanticModel: {
        id: 'sm-1',
        modelVersion: 1,
        updatedAt: new Date(0),
        model: world.model,
        sources: world.sources.map((s) => ({
          key: s.key,
          connectionId: s.connectionId,
          databaseName: s.databaseName,
          connection: { name: s.key, dbType: s.dbType },
        })),
      },
    },
  } as any);
  // Newest first, as the service reads them
  prisma.dataChatMessage.findMany.mockImplementation((async () => [...(spec.history ?? [])].reverse()) as any);
  prisma.dataChatMessage.count.mockResolvedValue(spec.history?.length ?? 0);
  prisma.userSettings.findUnique.mockResolvedValue(null);
  prisma.semanticModel.findUniqueOrThrow.mockResolvedValue({ model: world.model } as any);
  prisma.semanticModelElement.findMany.mockResolvedValue((world.elements ?? []) as any);
  prisma.ontology.findUnique.mockResolvedValue({ id: ONTOLOGY_ID, name: 'Shop', description: 'A shop.', status: 'ready' } as any);
  prisma.auditEvent.create.mockResolvedValue({} as any);

  const outcomes = [...(spec.script.checks ?? [])];
  const rows = spec.warehouse?.rows ?? (() => ({ columns: ['region_name', 'revenue'], rows: [['North', 180], ['South', 75]] }));
  const discovery: any = {
    validateQuery: async (connectionId: string, sql: string, database?: string) => {
      statements.push({ call: 'dry_run', connectionId, database, sql });
      const failure = spec.warehouse?.fail?.(sql, 'dry_run');
      if (failure) return { data: { ok: false, error: failure }, timings: timings() };
      return { data: { ok: true }, timings: timings() };
    },
    executeQuery: async (connectionId: string, sql: string, maxRows: number, database?: string) => {
      statements.push({ call: 'execute', connectionId, database, maxRows, sql });
      const failure = spec.warehouse?.fail?.(sql, 'execute');
      if (failure) throw new Error(failure);
      const data = rows(connectionId, sql);
      return { data: { truncated: false, ...data, rowCount: data.rows.length }, timings: timings() };
    },
  };

  const dataAgentService: any = {
    updateAssistantMessage: async (_id: string, content: string, metadata: unknown, status: string) =>
      void stored.push({ content, metadata, status }),
    getEffectivePreferences: async () => spec.preferences ?? [],
    createPreference: async () => undefined,
    persistTraces: async (_id: string, t: any[]) => void traces.push(...t),
    storeActivity: async () => undefined,
    failAnswer: async () => undefined,
    createChat: async () => ({ id: 'chat-1' }),
    createMessagePair: async () => ({ assistantMessage: { id: 'msg-1' } }),
    claimMessage: async () => true,
  };

  const conceptDocument = (c: CatalogConcept) => ({
    name: c.name,
    type: c.type === 'value' ? 'ValueType' : 'EntityType',
    ...(c.description ? { description: c.description } : {}),
  });
  const businessRead: any = {
    getConceptOverview: async () => ({ conceptCount: world.concepts.length, domains: [] }),
    getSemanticModelIndex: async () => null,
    getConceptStatuses: async (_id: string, names: string[]) =>
      new Map(
        world.concepts
          .filter((c) => names.includes(c.name))
          .map((c) => [
            c.name,
            {
              stored: { id: c.name, name: c.name, version: 1, origin: 'user', reviewStatus: 'reviewed', position: 0, updatedAt: new Date(0), document: conceptDocument(c), mapping: null },
              status: c.status,
              users: [],
            },
          ]),
      ),
    attributeDisplayNames: async () => new Map(),
  };
  const businessSlices: any = { summary: async () => ({ concepts: world.concepts.length, valueTypes: 0, domains: [] }) };
  const businessSearch: any = {
    embedQuery: async () => ({ vector: null, degraded: 'no_embedding_provider' }),
    search: async (_id: string, query: { conceptKind?: string }) => ({
      mode: 'lexical',
      tookMs: 0,
      results: world.concepts
        .filter((c) => !query.conceptKind || c.type === query.conceptKind)
        .map((c) => ({ type: 'concept', key: c.name, title: c.name, subtitle: '', snippet: '', score: 1, matchedBy: 'name', concept: c.name })),
    }),
  };

  const service = new DataAgentAgentService(
    prisma as any,
    llmService,
    grounding,
    resolver,
    neo,
    discovery,
    {
      // The acceptance check the verifier writes: its code is part of the capture
      executeCode: async (code: string) => {
        statements.push({ call: 'python', code });
        const outcome = (outcomes.length > 1 ? outcomes.shift() : outcomes[0]) ?? 'passed';
        const message = outcome === 'passed' ? 'The totals are positive' : 'The regions do not add up to the total';
        return { stdout: JSON.stringify({ checks: [{ name: 'acceptance', outcome, message }] }) };
      },
    } as any,
    dataAgentService,
    { getSettings: async () => settings } as any,
    businessRead,
    businessSlices,
    businessSearch,
  );

  /** What the run did, in the form the snapshots hold. */
  const captured = () => {
    const answers = stored.map((s) => ({ status: s.status, content: s.content, metadata: todaysMetadata(s.metadata) }));
    return withoutFormats({
      contextPacks: packs,
      calls,
      statements,
      events: events.map((e) => {
        if (e.type !== 'message_complete') return recordedProvider(e);
        const metadata = todaysMetadata(e.metadata);
        // The same object is stored; it is printed once
        const same = answers.length > 0 && JSON.stringify(metadata) === JSON.stringify(answers[answers.length - 1].metadata);
        return { ...e, metadata: same ? '<the stored metadata>' : metadata };
      }),
      answers,
      tracePurposes: traces.map((t) => t.purpose),
    });
  };

  return { service, prisma, dataAgentService, events, stored, captured };
}

export async function run(spec: Case, coverage: boolean) {
  const w = wire(spec, coverage);
  await w.service.executeAgent(
    'chat-1',
    'msg-1',
    spec.question,
    'user-1',
    (e) => void w.events.push(e),
    FIXTURE_MODEL,
    false,
    spec.mode ? { mode: spec.mode } : {},
  );
  return w.captured();
}
