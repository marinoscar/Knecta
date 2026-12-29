/**
 * #1389: whole answers of the Data Agent with a model server of one's own. The
 * graph, the nodes, the model service and the chat client are the real ones;
 * the server is a stub on 127.0.0.1, and grounding, Neo4j, PostgreSQL and the
 * warehouse are fakes. Public addresses, keys and a proxy stand in the
 * environment: none may be used.
 */
import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { mockDeep } from 'jest-mock-extended';
import { PrismaClient } from '@prisma/client';
import { encrypt, getEncryptionKey } from '../../../common/utils/encryption.util';
import { LlmProviderService } from '../../../llm/llm-provider.service';
import { LlmService } from '../../../llm/llm.service';
import {
  PUBLIC_ENVIRONMENT,
  recordConnections,
  startModelServer,
  structuredReply,
  useEnvironment,
  type StubReply,
  type StubRequest,
} from '../../../../test/helpers/model-server.stub';
import { makeBusinessLayer } from '../../../../test/fixtures/business-layer.fixture';
import { readerOverLayer } from '../../../../test/helpers/business-concept-reads.fake';
import { DataAgentAgentService } from '../agent.service';

const KEY = 'own-server-key-1234';
const HEADER = 'own-header-value-5678';
const ONTOLOGY_ID = '0b5a7a2e-6f43-4a4c-9a39-6f4c7d6e8a11';
const SQL = 'SELECT o.region, SUM(o.amount) AS revenue FROM public.orders o GROUP BY o.region';

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const MODEL = { semantic_model: [{ name: 'shop', datasets: [{ name: 'orders', source: 'db.public.orders', fields: [field('region'), field('amount')] }] }] };
const SOURCES = [{ key: 'main', connectionId: 'conn-1', databaseName: 'db', connection: { name: 'Shop', dbType: 'postgresql' } }];
const DATASET = { name: 'orders', source: 'db.public.orders', description: 'Orders', yaml: 'name: orders\nfields:\n  - name: region\n  - name: amount\n' };
const JOINS = { status: 'ok', tree: { datasets: ['orders'], bridgeDatasets: [], edges: [] } };
const PACK = {
  ontologyId: ONTOLOGY_ID,
  datasets: [{ ...DATASET, role: 'candidate', matchedFields: [], score: 1, reasons: ['retrieved'], trimmed: false }],
  joins: JOINS,
  relationships: [],
  metrics: [],
  modelContext: null,
  model: null,
  graphVersion: 2,
  valueMatches: [],
  verifiedExamples: [],
  preferences: [],
  timings: { embeddingMs: 1, retrievalMs: 1, resolveMs: 1, yamlFetchMs: 1, totalMs: 4 },
  retrieval: [],
  retrievalMode: 'datasets',
  trimming: { applied: false, budgetTokens: 30000, estimatedTokensBefore: 1, estimatedTokensAfter: 1, trimmedDatasets: [] },
  ontologyDatasetCount: 1,
  warnings: [],
};
const SHAPE = {
  relationshipsUsed: [],
  datasetsUsed: ['orders'],
  measureDatasets: ['orders'],
  groupByColumns: ['region'],
  reconcileSql: null,
  chart: null,
  expectedColumns: ['region', 'revenue'],
};
const requiredConcepts = [
  { phrase: 'revenue', kind: 'measure', mappedTo: 'orders.amount', derivedFrom: [] },
  { phrase: 'region', kind: 'attribute', mappedTo: 'orders.region', derivedFrom: [] },
];
const REPLIES: Record<string, unknown> = {
  create_plan: {
    complexity: 'simple',
    intent: 'Revenue by region',
    metrics: ['revenue'],
    dimensions: ['region'],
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
    steps: [{ id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'region, revenue', chartType: null, measureDatasets: ['orders'], groupByDatasets: ['orders'] }],
  },
  generate_queries: { queries: [{ stepId: 1, description: 'd', fullSql: SQL, notes: '', ...SHAPE }] },
};
const routed = (route: string) => ({
  route,
  intent: 'Revenue by region',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  requiredConcepts,
  query: route === 'simple' ? { sql: SQL, description: 'Revenue by region', assumptions: [], timeWindow: null, filters: [], ...SHAPE } : null,
});

/** Which structured reply is asked for: by name, or in `json_object` by the schema in the prompt. */
function asksFor({ body }: StubRequest): string | null {
  const name = body.response_format?.json_schema?.name ?? body.tool_choice?.function?.name;
  if (name) return name;
  if (body.response_format?.type !== 'json_object') return null;
  const schema = JSON.stringify(body.messages.at(-1).content).split('JSON schema:')[1];
  if (schema.includes('fullSql')) return 'generate_queries';
  return schema.includes('acceptanceChecks') ? 'create_plan' : 'route_question';
}

async function run(route: 'simple' | 'analytical', structuredOutput: string) {
  const stub = await startModelServer((asked): StubReply => {
    const name = asksFor(asked);
    return name ? structuredReply(asked, name === 'route_question' ? routed(route) : (REPLIES[name] ?? null)) : { text: 'The North leads revenue.' };
  });
  // A stored provider with its encrypted config and one registered model, the default (#1388)
  const config = { baseUrl: stub.baseUrl, apiKey: KEY, headers: { 'X-Team': HEADER }, structuredOutput };
  const row = { id: '7d0c3c0e-3f0f-4f0b-9d53-0a3f5f1b7c21', type: 'openai_compatible', name: 'Own server', enabled: true, isDefault: true, encryptedConfig: encrypt(JSON.stringify(config), getEncryptionKey()) };
  const registered = { id: 'm1', model: 'local-model', name: 'Local model', steps: null, provider: { id: row.id, type: row.type, name: row.name } };
  const environment: any = { get: (key: string) => (key === 'llm.openai.apiKey' ? 'sk-env-public-key' : undefined) };
  const providers = new LlmProviderService(
    {
      llmProvider: { findMany: async () => [row], findFirst: async () => row, findUnique: async () => row },
      llmModel: { findMany: async () => [{ model: 'local-model' }], findFirst: async () => registered },
    } as any,
    environment,
  );
  const llmService = new LlmService(environment, providers);
  const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };
  const prisma = mockDeep<PrismaClient>();
  prisma.dataChat.findFirst.mockResolvedValue({
    id: 'chat-1',
    ownerId: 'user-1',
    ontologyId: ONTOLOGY_ID,
    ontology: { id: ONTOLOGY_ID, name: 'Shop', status: 'ready', sourceModelHash: 'h', semanticModel: { id: 'sm-1', modelVersion: 1, updatedAt: new Date(0), model: MODEL, sources: SOURCES } },
  } as any);
  prisma.dataChatMessage.findMany.mockResolvedValue([]);

  const stored: any[] = [];
  const traces: any[] = [];
  const service = new DataAgentAgentService(
    prisma as any,
    llmService as any,
    {
      buildContextPack: async () => PACK,
      loadBusinessCatalog: async () => ({ concepts: [], relationships: [] }),
      loadConceptMappingFields: async () => new Map(),
      buildContextPackForSubQuestion: async () => PACK,
    } as any,
    { getTopology: async () => ({ datasets: ['orders'], edges: [] }), resolve: async () => JOINS } as any,
    { listDatasets: async () => [DATASET], getDatasetsByNames: async () => [] } as any,
    {
      validateQuery: async () => ({ data: { ok: true }, timings }),
      executeQuery: async () => ({ data: { columns: ['region', 'revenue'], rows: [['North', 100], ['South', 80]], rowCount: 2, truncated: false }, timings }),
    } as any,
    { executeCode: jest.fn() } as any,
    {
      updateAssistantMessage: async (_id: string, content: string, metadata: unknown, status: string) => void stored.push({ content, metadata, status }),
      getEffectivePreferences: async () => [],
      createPreference: async () => undefined,
      failAnswer: async (_id: string, code: string) => void stored.push({ status: code }),
      persistTraces: async (_id: string, t: unknown) => void traces.push(t),
    } as any,
    { getSettings: async () => ({ dataAgent: {} }) } as any,
    readerOverLayer(makeBusinessLayer(ONTOLOGY_ID)),
    {} as any,
    {} as any,
  );

  const events: any[] = [];
  const connections = recordConnections();
  const restore = useEnvironment(PUBLIC_ENVIRONMENT);
  try {
    await service.executeAgent('chat-1', 'msg-1', 'Revenue by region', 'user-1', (e) => void events.push(e), await service.resolveAnswerModel(null, {}), false, {});
  } finally {
    restore();
    connections.stop();
    await stub.close();
  }
  return { stub, events, stored, traces, hosts: [...connections.hosts] };
}

const logged: string[] = [];
beforeAll(() => {
  process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
});
beforeEach(() => {
  logged.length = 0;
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
  }
});
afterEach(() => jest.restoreAllMocks());

describe.each(['json_schema', 'tool', 'json_object'])('an answer with structured replies asked for by %s', (way) => {
  it.each(['simple', 'analytical'] as const)('%s question: answered, with the configured server alone contacted', async (route) => {
    const { stub, events, stored, traces, hosts } = await run(route, way);
    expect(events.find((e) => e.type === 'message_complete')).toBeDefined();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ status: 'complete', content: expect.stringContaining('The North leads revenue.') });
    expect(stored[0].metadata.answerModel).toEqual({ id: 'm1', name: 'Local model', provider: 'Own server' });
    expect(stored[0].metadata.cannotAnswer ?? null).toBeNull();

    expect(hosts).toEqual([`127.0.0.1:${stub.port}`]);
    expect(new Set(stub.requests.map(({ path }) => path))).toEqual(new Set(['/v1/chat/completions']));
    expect(stub.requests.every(({ headers }) => headers.authorization === `Bearer ${KEY}`)).toBe(true);

    expect(traces.flat().length).toBeGreaterThan(0);
    expect([...new Set(traces.flat().map((trace: any) => `${trace.provider} ${trace.model}`))]).toEqual(['openai_compatible local-model']);
    expect(JSON.stringify([events, stored, traces, logged])).not.toMatch(new RegExp(`${KEY}|${HEADER}`));
  });
});
