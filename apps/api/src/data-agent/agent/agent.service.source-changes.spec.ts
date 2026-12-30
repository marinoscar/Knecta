/**
 * OD.17 (#585): what `DataAgentAgentService.executeAgent` stores for the source
 * changes guard: the outcome at `metadata.guards.sourceChanges`, the caveat,
 * the refusal; with the guard off nothing is read and nothing is added. The
 * real Standard graph runs; the model, grounding and the warehouse are fakes.
 */
import { Test } from '@nestjs/testing';
import { DataAgentAgentService } from './agent.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService } from '../../llm/llm.service';
import { GroundingService } from '../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../ontologies/join-paths/join-path-resolver.service';
import { NeoOntologyService } from '../../ontologies/neo-ontology.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { SandboxService } from '../../sandbox/sandbox.service';
import { DataAgentService } from '../data-agent.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { DoctorReadService, type BreakingSubject } from '../../ontologies/doctor/doctor-read.service';
import { createMockPrismaService } from '../../../test/mocks/prisma.mock';
import { testAnswerModel } from '../../../test/helpers/answer-model';

const chat = {
  id: 'chat-1',
  ontologyId: 'ont-1',
  ownerId: 'user-1',
  ontology: {
    id: 'ont-1',
    name: 'O',
    status: 'ready',
    semanticModelId: 'sm-1',
    semanticModel: { id: 'sm-1', model: { semantic_model: [{ datasets: [{ name: 'orders', source: 'public.orders', fields: [] }] }] }, sources: [{ key: 'main', connectionId: 'conn-1', databaseName: null, connection: { name: 'Main', dbType: 'postgresql' } }] },
  },
};

const orders = {
  name: 'orders',
  source: 'public.orders',
  description: '',
  yaml: 'name: orders\nfields:\n  - name: amount\n  - name: region\n',
};

const pack = {
  ontologyId: 'ont-1',
  datasets: [{ ...orders, role: 'candidate', matchedFields: [], score: 1, reasons: [], trimmed: false }],
  joins: { status: 'ok', tree: { datasets: ['orders'], bridgeDatasets: [], edges: [] } },
  relationships: [],
  metrics: [],
  modelContext: null,
  model: null,
  graphVersion: 1,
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

const REGION: BreakingSubject = {
  kind: 'column',
  name: 'orders.region',
  dataset: 'orders',
  field: 'region',
  findingCode: 'column_removed',
  cause: { kind: 'column', name: 'orders.region', dataset: 'orders', field: 'region' },
};

const ROUTE = {
  route: 'simple',
  intent: 'Revenue by region',
  ambiguities: [],
  confidenceLevel: 'high',
  clarificationQuestions: [],
  followUpOf: null,
  query: {
    sql: 'SELECT region, SUM(amount) AS revenue FROM public.orders GROUP BY region',
    description: 'Revenue by region',
    datasetsUsed: ['orders'],
    relationshipsUsed: [],
    measureDatasets: ['orders'],
    groupByColumns: ['region'],
    expectedColumns: ['region', 'revenue'],
    reconcileSql: null,
    chart: null,
    assumptions: [],
    timeWindow: null,
    filters: [],
  },
};

const raw = { usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } };
const timings = { connectMs: 0, elapsedMs: 1, reused: true, pooled: true };

async function setup(guards: Record<string, unknown>, subjects: BreakingSubject[] | null | Error = [REGION]) {
  const prisma = createMockPrismaService();
  prisma.dataChat.findFirst.mockResolvedValue(chat as any);
  prisma.dataChatMessage.findMany.mockResolvedValue([] as any);
  const dataAgentService = {
    updateAssistantMessage: jest.fn().mockResolvedValue(undefined),
    getEffectivePreferences: jest.fn().mockResolvedValue([]),
    createPreference: jest.fn(),
    persistTraces: jest.fn().mockResolvedValue(undefined),
  };
  const model = {
    withStructuredOutput: jest.fn(() => ({ invoke: jest.fn(async () => ({ parsed: structuredClone(ROUTE), raw })) })),
    invoke: jest.fn(async () => ({ content: 'North leads.', ...raw })),
    stream: undefined,
    bindTools: jest.fn(),
  };
  const llm = {
    getPhaseModels: jest.fn().mockResolvedValue({ models: { default: model }, info: { default: { model: 'm' } } }),
    getDefaultProvider: jest.fn().mockReturnValue('openai'),
    modelFacts: jest.fn().mockResolvedValue([]),
    resolveModelName: jest.fn().mockResolvedValue('m'),
  };
  const doctor = {
    openBreakingSubjects: jest.fn(async () => {
      if (subjects instanceof Error) throw subjects;
      return subjects && { runId: 'run-1', checkedAt: new Date().toISOString(), subjects };
    }),
  };
  const discovery = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings }),
    executeQuery: jest.fn().mockResolvedValue({
      data: { rowCount: 1, columns: ['region', 'revenue'], rows: [['North', 10]], truncated: false },
      timings,
    }),
  };
  const module = await Test.createTestingModule({
    providers: [
      DataAgentAgentService,
      { provide: PrismaService, useValue: prisma },
      { provide: LlmService, useValue: llm },
      { provide: GroundingService, useValue: { buildContextPack: jest.fn().mockResolvedValue(pack) } },
      {
        provide: JoinPathResolverService,
        useValue: {
          getTopology: jest.fn().mockResolvedValue({ datasets: ['orders'], edges: [] }),
          resolve: jest.fn().mockResolvedValue({ status: 'ok', tree: { datasets: ['orders'], bridgeDatasets: [], edges: [] } }),
        },
      },
      {
        provide: NeoOntologyService,
        useValue: { listDatasets: jest.fn().mockResolvedValue([{ name: 'orders' }]), getDatasetsByNames: jest.fn().mockResolvedValue([]) },
      },
      { provide: DiscoveryService, useValue: discovery },
      { provide: SandboxService, useValue: {} },
      { provide: DataAgentService, useValue: dataAgentService },
      { provide: SystemSettingsService, useValue: { getSettings: jest.fn(async () => ({ dataAgent: { guards } })) } },
      { provide: DoctorReadService, useValue: doctor },
    ],
  }).compile();
  const events: any[] = [];
  await module.get(DataAgentAgentService).executeAgent('chat-1', 'msg-1', 'Revenue by region?', 'user-1', (e) => events.push(e), testAnswerModel());
  const [, content, metadata, status] = dataAgentService.updateAssistantMessage.mock.calls.at(-1)!;
  return { content, metadata, status, events, doctor, discovery, model };
}

describe('DataAgentAgentService: source changes guard (OD.17)', () => {
  const on = { sourceChanges: { enabled: true } };

  it('stores the refusal, the guard outcome and the caveat on the message', async () => {
    const r = await setup(on);

    expect(r.status).toBe('complete');
    expect(r.content).toContain('I cannot answer this now: region on orders changed in the source (the column was removed).');
    expect(r.metadata.cannotAnswer).toMatchObject({
      reason: 'source_changed',
      changedElements: [{ kind: 'column', name: 'orders.region', findingCode: 'column_removed' }],
    });
    expect(r.metadata.guards).toEqual({
      sourceChanges: {
        checked: true,
        matched: ['orders.region'],
        findingCodes: ['column_removed'],
        runId: 'run-1',
        ageHours: 0,
      },
    });
    expect(r.metadata.caveats).toEqual([
      'The Ontology Doctor reports a breaking problem on data this question needs, so it was not used: orders.region (column_removed).',
    ]);
    expect(r.metadata.diagnostics.signals).toContainEqual(expect.objectContaining({ code: 'guard_fired', name: 'sourceChanges' }));
    expect(r.metadata.diagnostics.signals).toContainEqual(expect.objectContaining({ code: 'cannot_answer' }));
    // The same metadata is what the stream (and so MCP) receives
    expect(r.events.at(-1)).toMatchObject({ type: 'message_complete', metadata: { cannotAnswer: { reason: 'source_changed' } } });
    expect(r.doctor.openBreakingSubjects).toHaveBeenCalledWith('ont-1');
    expect(r.discovery.executeQuery).not.toHaveBeenCalled();
    expect(r.model.invoke).not.toHaveBeenCalled();
  });

  it('with the guard off (the default) reads nothing and adds nothing', async () => {
    const r = await setup({});

    expect(r.doctor.openBreakingSubjects).not.toHaveBeenCalled();
    expect(r.metadata).not.toHaveProperty('guards.sourceChanges');
    expect(r.metadata.cannotAnswer).toBeUndefined();
    // The run context records the setting; nothing else of the metadata names the guard
    const { diagnostics, ...rest } = r.metadata;
    expect(JSON.stringify(rest)).not.toContain('sourceChanges');
    expect(JSON.stringify(diagnostics.signals)).not.toContain('sourceChanges');
    expect(r.discovery.executeQuery).toHaveBeenCalled();
    expect(r.content).toBe('North leads.');
  });

  it.each([
    ['no_diagnosis', null, 'the Ontology Doctor has not checked this ontology yet'],
    ['diagnosis_unavailable', new Error('down'), 'the last check-up of the Ontology Doctor could not be read'],
  ])('%s: answers, records checked false and says it was not checked', async (reason, subjects, words) => {
    const r = await setup(on, subjects as null | Error);

    expect(r.content).toBe('North leads.');
    expect(r.metadata.cannotAnswer).toBeUndefined();
    expect(r.metadata.guards.sourceChanges).toMatchObject({ checked: false, reason, matched: [] });
    expect(r.metadata.caveats).toContain(`It was not checked whether the data this question needs changed in the source: ${words}.`);
    expect(r.metadata.diagnostics.signals).toContainEqual(expect.objectContaining({ code: 'check_inconclusive', name: 'sourceChanges' }));
  });

  it('a check that found nothing adds the outcome and no caveat', async () => {
    const r = await setup(on, []);
    expect(r.metadata.guards.sourceChanges).toMatchObject({ checked: true, matched: [] });
    expect((r.metadata.caveats ?? []).join(' ')).not.toContain('Ontology Doctor');
  });
});
