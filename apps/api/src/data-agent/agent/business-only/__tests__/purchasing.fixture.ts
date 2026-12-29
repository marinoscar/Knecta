/**
 * A purchasing glossary with no data, answered through the real
 * `DataAgentAgentService.executeAgent` (BF.5, #1232). Only the models
 * (scripted), PostgreSQL and the read of the layer are fakes; everything that
 * could reach data is a trap that records its use.
 */
import { AIMessageChunk } from '@langchain/core/messages';
import { Logger } from '@nestjs/common';
import { knectaAnnotations, classifyRelationship } from '../../../../ontologies/business/business-validator';
import type { ConceptDocument, RelationshipDocument } from '../../../../ontologies/business/business.types';
import { rankLexical } from '../../../../ontologies/grounding/lexical';
import { DATA_AGENT_PHASES } from '../../../../common/types/agent-phases';
import { DataAgentAgentService } from '../../agent.service';
import { testAnswerModel } from '../../../../../test/helpers/answer-model';

const knecta = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).map(([k, value]) => [`knecta:${k}`, value]));
export const attribute = (name: string, type: string, over: Partial<RelationshipDocument> = {}): RelationshipDocument =>
  ({ name, roles: [{ concept: type }], verbalizes: [`{X} has {${type}}`], ...over }) as RelationshipDocument;
export const entity = (name: string, description: string | undefined, relationships: RelationshipDocument[] = [], annotations: Record<string, unknown> = {}): ConceptDocument =>
  ({ name, type: 'EntityType', ...(description ? { description } : {}), relationships, annotations: knecta(annotations) }) as unknown as ConceptDocument;
const value = (name: string, displayName: string, description: string): ConceptDocument =>
  ({ name, type: 'ValueType', description, annotations: knecta({ display_name: displayName }) }) as unknown as ConceptDocument;

export const PURCHASING: ConceptDocument[] = [
  entity(
    'Supplier',
    'A company we buy goods or services from.',
    [
      attribute('risk_level', 'SupplierRiskLevel'),
      attribute('name', 'Text'),
      { name: 'signs', roles: [{ concept: 'Contract' }], verbalizes: ['{Supplier} signs {Contract}'] } as RelationshipDocument,
    ],
    { synonyms: ['vendor'] },
  ),
  value('SupplierRiskLevel', 'Risk level', 'How likely the supplier is to fail us, from low to high.'),
  entity('Contract', 'A signed agreement with a supplier.', [attribute('end_date', 'Date', { description: 'The last day the contract is in force.' })]),
  entity('PurchaseOrder', 'An order sent to a supplier.', [], { display_name: 'Purchase order' }),
  entity('Warehouse', undefined),
];

/** A layer far larger than a prompt: the purchasing glossary after 300 other concepts. */
export const LARGE: ConceptDocument[] = [
  ...Array.from({ length: 300 }, (_, i) =>
    entity(`Process${i}`, `Step ${i} of the plant. ${'It is described at length. '.repeat(40)}`, Array.from({ length: 30 }, (_a, a) => attribute(`measure_${a}`, 'Text', { description: 'x'.repeat(500) }))),
  ),
  ...PURCHASING,
];

function layerReads(documents: ConceptDocument[]) {
  const types = new Map(documents.map((d) => [d.name, d.type]));
  const summary = (d: ConceptDocument) => ({ name: d.name, type: d.type, displayName: knectaAnnotations(d).displayName ?? null, document: d });
  return {
    getLayerVersion: jest.fn(async () => 7),
    listConcepts: jest.fn(async (_id: string, { offset, limit }: { offset: number; limit: number }) => ({
      total: documents.length,
      concepts: documents.slice(offset, offset + limit).map(summary),
    })),
    loadStoredConcepts: jest.fn(async (_id: string, names: string[]) => documents.filter((d) => names.includes(d.name)).map((document) => ({ name: document.name, document }))),
    types,
  };
}

function layerSearch(documents: ConceptDocument[]) {
  const types = new Map(documents.map((d) => [d.name, d.type]));
  const owners = new Map(documents.flatMap((d) => (d.relationships ?? []).filter((r) => classifyRelationship(r, types) !== 'link').map((r) => [r.roles?.[0]?.concept, d.name])));
  return {
    search: jest.fn(async (_id: string, query: { q: string; limit: number }, _embedding?: unknown) => ({
      mode: 'lexical',
      tookMs: 0,
      results: rankLexical(query.q, documents.map((d) => ({ key: d.name, terms: [d.name, knectaAnnotations(d).displayName ?? '', ...knectaAnnotations(d).synonyms] })))
        .slice(0, query.limit)
        .map((r) => ({ type: 'concept', key: r.key, concept: r.key, conceptKind: types.get(r.key) === 'ValueType' ? 'value' : 'entity', ownerConcept: owners.get(r.key) ?? null })),
    })),
  };
}

export interface Script {
  /** The reply to the first call: an object, an error to throw, or `hang`. */
  first?: unknown;
  /** The reply to the second call: a text, or an error thrown after its first words. */
  second?: string | Error;
  onCall?: (phase: string) => void;
}

export interface Ask {
  question: string;
  script?: Script;
  documents?: ConceptDocument[];
  history?: Array<{ role: string; content: string }>;
  dataAgent?: Record<string, unknown>;
  mode?: 'deep_research';
  stop?: AbortController;
  /** Limit of a model call, below the least the settings allow. */
  callTimeoutMs?: number;
  readError?: Error;
  /** The first store of the answer fails. */
  storeError?: Error;
  ontology?: Record<string, unknown>;
}

const usage = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };

export async function ask({ question, script = {}, documents = PURCHASING, history = [], dataAgent = {}, mode, stop, callTimeoutMs, readError, storeError, ontology = {} }: Ask) {
  for (const level of ['warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  const logged: string[] = [];
  jest.spyOn(Logger.prototype, 'log').mockImplementation((m: unknown) => void logged.push(String(m)));

  const touched: string[] = [];
  const trap = (name: string): any =>
    new Proxy({}, {
      get: (_t, prop) => {
        if (typeof prop === 'symbol' || prop === 'then') return undefined;
        return () => {
          touched.push(`${name}.${prop}`);
          throw new Error(`${name}.${prop} was used`);
        };
      },
    });

  const calls: Array<{ phase: string; method: string; messages: string[] }> = [];
  const contents = (messages: any[]) => messages.map((m) => String(m.content));
  const model = (phase: string): any => ({
    withStructuredOutput: () => ({
      invoke: async (messages: any[], options?: { signal?: AbortSignal }) => {
        calls.push({ phase, method: 'structured', messages: contents(messages) });
        script.onCall?.(phase);
        if (script.first === 'hang') {
          return new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
        }
        if (script.first instanceof Error) throw script.first;
        return { parsed: script.first, raw: usage };
      },
    }),
    stream: async (messages: any[]) => {
      calls.push({ phase, method: 'stream', messages: contents(messages) });
      script.onCall?.(phase);
      const reply = script.second ?? 'A supplier is a company we buy from.';
      return (async function* () {
        if (reply instanceof Error) {
          yield new AIMessageChunk({ content: 'A supplier ' });
          throw reply;
        }
        yield new AIMessageChunk({ content: reply, ...usage });
      })();
    },
    invoke: async () => {
      calls.push({ phase, method: 'invoke', messages: [] });
      return new AIMessageChunk({ content: '' });
    },
  });
  const phases = ['default', ...DATA_AGENT_PHASES];
  const llm: any = {
    getMaxRetries: () => 0,
    getPhaseModels: jest.fn(async () => ({
      models: Object.fromEntries(phases.map((p) => [p, model(p)])),
      info: Object.fromEntries(phases.map((p) => [p, { model: `model-${p}`, reasoningEffort: null }])),
    })),
    resolveModelName: async () => 'model-default',
    getDefaultProvider: async () => 'openai',
    getToolCallingModel: () => {
      touched.push('llm.getToolCallingModel');
      throw new Error('tools were asked for');
    },
  };

  const stored: Array<{ content: string; metadata: any; status: string }> = [];
  const traces: any[] = [];
  const messages: any = {
    updateAssistantMessage: jest.fn(async (_id: string, content: string, metadata: any, status: string) => void stored.push({ content, metadata, status })),
    persistTraces: jest.fn(async (_id: string, list: any[]) => void traces.push(...list)),
    storeActivity: jest.fn(async () => undefined),
    failAnswer: jest.fn(async () => undefined),
    getEffectivePreferences: jest.fn(async () => []),
  };
  const prisma: any = {
    dataChat: {
      findFirst: async () => ({
        id: 'chat-1',
        benchmarkId: null,
        ontology: { id: 'ont-1', name: 'Purchasing', status: 'ready', semanticModelId: null, semanticModel: null, sourceModelHash: null, ...ontology },
      }),
    },
    dataChatMessage: { findMany: async () => [...history, { role: 'user', content: question }].reverse(), count: async () => history.length + 1 },
    userSettings: { findUnique: async () => null },
  };
  const reads = layerReads(documents);
  const search = layerSearch(documents);
  const service = new (DataAgentAgentService as any)(
    prisma, llm, trap('grounding'), trap('joinPaths'), trap('neo'), trap('discovery'), trap('sandbox'), messages,
    { getSettings: async () => ({ dataAgent }) }, reads, trap('slices'), search, undefined, trap('doctor'),
    stop && { whileAnswering: (_id: string, work: (signal: AbortSignal) => Promise<void>) => work(stop.signal) },
  ) as DataAgentAgentService;

  if (callTimeoutMs) {
    const options = (service as any).activityOptions.bind(service);
    (service as any).activityOptions = (...args: unknown[]) => ({ ...options(...args), callTimeoutMs });
  }
  if (storeError) messages.updateAssistantMessage.mockRejectedValueOnce(storeError);
  if (readError) reads.listConcepts.mockRejectedValue(readError);

  const events: any[] = [];
  let thrown: unknown = null;
  await service
    .executeAgent('chat-1', 'msg-1', question, 'user-1', (e) => events.push(e), testAnswerModel(), false, mode ? { mode } : {})
    .catch((error) => {
      thrown = error;
    });
  await new Promise((resolve) => setImmediate(resolve));
  return { answer: stored.at(-1)!, stored, events, calls, traces, touched, logged, reads, search, messages, thrown };
}

export const needs = (kind: string, ...pairs: Array<[string, string | null]>) => ({ kind, needs: pairs.map(([phrase, term]) => ({ phrase, term })) });
