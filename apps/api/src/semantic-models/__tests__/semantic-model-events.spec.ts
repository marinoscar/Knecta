/**
 * OD.13 (#581): every write that raises `modelVersion` announces the change
 * exactly once, after it has committed, and not when it fails or changes
 * nothing. A listener that throws does not fail the write. In-memory Prisma.
 */
import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { announceModelChange, SEMANTIC_MODEL_CHANGED_EVENT } from '../semantic-model-events';
import { SemanticModelsService } from '../semantic-models.service';
import { SemanticModelElementsService } from '../elements/semantic-model-elements.service';
import { MetricRecheckService } from '../elements/metric-recheck.service';
import { RelationshipRecheckService } from '../elements/relationship-recheck.service';
import { SemanticModelDomainsService } from '../domains/semantic-model-domains.service';
import { SemanticModelInterchangeService } from '../interchange/semantic-model-interchange.service';
import { GenerationContextService } from '../context/generation-context.service';
import { createRegenerationPersistNode } from '../regeneration/persist-regeneration';
import { AgentService } from '../agent/agent.service';
import { buildAgentGraph } from '../agent/graph';
import { createFakePrisma } from '../elements/__tests__/fake-prisma';
import { expr, field, shopModel } from '../elements/__tests__/fixtures';
import { validateAndFixModel } from '../agent/validation/structural-validator';
import { checkOssieDocument } from '../agent/osi/ossie-document';
import { inlineKnectaDocument } from '../agent/osi/knecta-extensions';
import { inMemoryProofRunner } from '../agent/__tests__/helpers/in-memory-proof-runner';
import { asAdmin } from '../../../test/helpers/people';

jest.mock('../agent/graph', () => ({ buildAgentGraph: jest.fn(() => ({ invoke: jest.fn(), stream: jest.fn() })) }));

const USER = '00000000-0000-4000-8000-000000000001';

function ossieShop() {
  const raw = shopModel();
  validateAndFixModel(raw);
  return checkOssieDocument(raw).document as any;
}

interface Announced {
  semanticModelId: string;
  userId: string | null;
  /** Whether a transaction was still open when the event arrived. */
  inTransaction: boolean;
  /** The stored model version when the event arrived. */
  version: number;
}

interface World {
  prisma: any;
  id: string;
  events: EventEmitter2;
  announced: Announced[];
  version: () => number;
  elements: SemanticModelElementsService;
  row: (kind: string, key: string) => any;
}

async function world(document: any = ossieShop()): Promise<World> {
  const prisma = createFakePrisma();
  let open = 0;
  const transaction = prisma.$transaction;
  prisma.$transaction = async (fn: any) => {
    open += 1;
    try {
      return await transaction(fn);
    } finally {
      open -= 1;
    }
  };
  prisma.user = { findMany: async () => [] };
  prisma.dataConnection = { findUnique: async () => ({ dbType: 'postgresql' }) };
  prisma.ontology = { findMany: async () => [] };
  const model = await prisma.semanticModel.create({
    data: { name: 'shop', model: document, modelVersion: 1, connectionId: 'conn', databaseName: 'db', sources: [{ key: 'main', connectionId: 'conn', databaseName: 'db', connection: { name: 'Main', dbType: 'postgresql' } }] },
  });
  const events = new EventEmitter2();
  const announced: Announced[] = [];
  const version = () => prisma.models[0].modelVersion as number;
  events.on(SEMANTIC_MODEL_CHANGED_EVENT, (e: any) => announced.push({ ...e, inTransaction: open > 0, version: version() }));
  const elements = new SemanticModelElementsService(prisma, events);
  await elements.ensureRows(model.id);
  const row = (kind: string, key: string) => prisma.elements.find((e: any) => e.kind === kind && e.key === key);
  return { prisma, id: model.id, events, announced, version, elements, row };
}

/** The writes another request made in between: every guarded update matches no row. */
function concurrentChange(w: World): void {
  w.prisma.semanticModel.updateMany = async () => ({ count: 0 });
}

interface WritePath {
  name: string;
  /** Arranges what the write needs; the returned function performs it. */
  arrange: (w: World) => Promise<() => Promise<unknown>>;
  /** Makes the write itself fail; a concurrent change by default. */
  break?: (w: World) => void;
  userId?: string | null;
}

const nextDocument = (w: World) => {
  const next = JSON.parse(JSON.stringify(w.prisma.models[0].model));
  next.semantic_model[0].metrics.push({ name: 'avg_amount', expression: expr('AVG(orders.amount)') });
  return next;
};

function regenerationState(w: World) {
  const generated = JSON.parse(JSON.stringify(w.prisma.models[0].model));
  generated.semantic_model[0].datasets[0].description = 'Regenerated';
  w.prisma.runs.push({ id: 'run-1', status: 'executing', report: null });
  return {
    runId: 'run-1',
    userId: USER,
    semanticModel: generated,
    regenerationGenerated: generated,
    regenerationOwned: [],
    regeneration: {
      kind: 'regeneration',
      semanticModelId: w.id,
      scope: 'datasets',
      datasets: ['customers'],
      tables: ['public.customers'],
      includeMetrics: false,
      baseModelVersion: 1,
      base: inlineKnectaDocument(w.prisma.models[0].model),
      baseRows: [],
    },
    sources: [],
    tables: [],
    tableProfiles: [],
    datasets: [],
    failedTables: [],
    failedTableDetails: [],
    llmCalls: 0,
    phases: {},
    warnings: [],
    autoFixes: [],
    relationshipCandidates: [],
    relationshipOutcomes: [],
    metricOutcomes: [],
    verifyFindings: [],
    selectedTables: ['public.customers'],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
  } as any;
}

const PATHS: WritePath[] = [
  {
    name: 'PATCH of the model',
    arrange: async (w) => {
      const service = new SemanticModelsService(w.prisma, w.events);
      return () => service.update(w.id, { model: nextDocument(w) } as any, asAdmin(USER));
    },
    break: (w) => {
      w.prisma.semanticModel.update = async () => {
        throw new Error('write failed');
      };
    },
  },
  {
    name: 'PATCH of the model with If-Match',
    arrange: async (w) => {
      const service = new SemanticModelsService(w.prisma, w.events);
      return () => service.update(w.id, { model: nextDocument(w) } as any, asAdmin(USER), 1);
    },
  },
  {
    name: 'review of one element',
    arrange: async (w) => () => w.elements.review(w.id, w.row('metric', 'order_count').id, 'rejected', 1, USER),
  },
  {
    name: 'bulk accept',
    arrange: async (w) => () => w.elements.bulk(w.id, { action: 'accept', ids: [w.row('dataset', 'orders').id] } as any, 1, asAdmin(USER)),
  },
  {
    name: 'bulk reject',
    arrange: async (w) => () => w.elements.bulk(w.id, { action: 'reject', ids: [w.row('metric', 'order_count').id] } as any, 1, asAdmin(USER)),
  },
  ...(['apply', 'dismiss'] as const).map(
    (action): WritePath => ({
      name: `${action} of a regenerated version`,
      arrange: async (w) => {
        Object.assign(w.row('field', 'orders.amount'), {
          reviewStatus: 'accepted',
          proposal: {
            kind: 'field',
            key: 'orders.amount',
            dataset: 'orders',
            index: 2,
            fragment: field('amount', { label: 'Regenerated' }),
            source: 'regeneration',
            runId: 'run-9',
          },
        });
        return () => w.elements.resolveProposal(w.id, w.row('field', 'orders.amount').id, action, 1, asAdmin(USER));
      },
    }),
  ),
  {
    name: 'deleting rejected proposals',
    arrange: async (w) => {
      await w.elements.review(w.id, w.row('metric', 'order_count').id, 'rejected', 1, USER);
      return () => w.elements.bulk(w.id, { action: 'delete_rejected' } as any, 2, asAdmin(USER));
    },
  },
  {
    name: 'adding synonyms',
    arrange: async (w) => () =>
      w.elements.bulk(w.id, { action: 'add_synonyms', items: [{ elementId: w.row('field', 'orders.amount').id, synonyms: ['revenue'] }] } as any, 1, asAdmin(USER)),
  },
  {
    name: 'check again of a metric',
    arrange: async (w) => {
      const discovery: any = {
        validateQuery: async () => ({ data: { ok: true }, timings: { elapsedMs: 1, connectMs: 0, reused: true } }),
        executeQuery: async () => ({ data: { columns: [], rows: [[3]], rowCount: 1 }, timings: { elapsedMs: 1, connectMs: 0, reused: true } }),
      };
      const settings: any = { getSettings: async () => ({ semanticModel: { metrics: { dryRun: { enabled: true } } } }) };
      const service = new MetricRecheckService(w.prisma, discovery, settings, w.events);
      return () => service.recheck(w.id, w.row('metric', 'order_count').id, 1, asAdmin(USER));
    },
  },
  {
    name: 'check again of a relationship',
    arrange: async (w) => {
      const runner = inMemoryProofRunner({
        customers: [{ customer_id: 'c1', name: 'Name', region: 'North' }],
        orders: [{ order_id: 1, customer_id: 'c1', amount: 10 }],
        notes: [],
      });
      class Recheck extends RelationshipRecheckService {
        protected runner() {
          return runner as any;
        }
      }
      const service = new Recheck(w.prisma, {} as any, { getSettings: async () => ({}) } as any, w.events);
      return () => service.recheck(w.id, w.row('relationship', 'orders_to_customers').id, 1, asAdmin(USER));
    },
  },
  {
    name: 'replacing the domains',
    arrange: async (w) => {
      const service = new SemanticModelDomainsService(w.prisma, {} as any, {} as any, {} as any, w.events);
      return () => service.replace(w.id, { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'orders', domain: 'Sales' }] } as any, 1, asAdmin(USER));
    },
  },
  {
    name: 'import of a document',
    arrange: async (w) => {
      const service = new SemanticModelInterchangeService(w.prisma, undefined, w.events);
      return () => service.importDocument(w.id, { document: nextDocument(w), mode: 'replace' }, 1, asAdmin(USER));
    },
  },
  {
    name: 'replacing the generation context',
    arrange: async (w) => {
      const service = new GenerationContextService(w.prisma, w.events);
      return () => service.put(w.id, { context: 'Amounts are in cents.' }, 1, USER);
    },
  },
  {
    name: 'merge of a regeneration run',
    arrange: async (w) => {
      const node = createRegenerationPersistNode(w.prisma, (modelId) => announceModelChange(w.events, modelId, USER));
      const state = regenerationState(w);
      return () => node(state);
    },
    break: (w) => {
      w.prisma.semanticModel.updateMany = async () => {
        throw new Error('write failed');
      };
    },
  },
  {
    name: 'clearing wrong time flags (maintenance command)',
    userId: null,
    arrange: async (w) => {
      const doc = w.prisma.models[0].model;
      const amount = doc.semantic_model[0].datasets.find((d: any) => d.name === 'orders').fields.find((f: any) => f.name === 'amount');
      amount.dimension = { is_time: true };
      return () => w.elements.clearTimeFlags(w.id, ['orders.amount'], 1, { kept: 0, left: 0 });
    },
  },
];

describe('a write that raises the model version announces the change (OD.13)', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe.each(PATHS)('$name', ({ arrange, break: breakWrite = concurrentChange, userId = USER }) => {
    it('announces it once, after the write has committed', async () => {
      const w = await world();
      const write = await arrange(w);
      const before = w.version();
      w.announced.length = 0;

      await write();

      expect(w.version()).toBe(before + 1);
      expect(w.announced).toEqual([{ semanticModelId: w.id, userId, inTransaction: false, version: before + 1 }]);
    });

    it('announces nothing when the write fails', async () => {
      const w = await world();
      const write = await arrange(w);
      const before = w.version();
      w.announced.length = 0;
      breakWrite(w);

      await expect(write()).rejects.toThrow();

      expect(w.version()).toBe(before);
      expect(w.announced).toEqual([]);
    });

    it('succeeds when a listener throws', async () => {
      const w = await world();
      const write = await arrange(w);
      const before = w.version();
      const listener = jest.fn(() => {
        throw new Error('listener failed');
      });
      w.events.prependListener(SEMANTIC_MODEL_CHANGED_EVENT, listener);

      await expect(write()).resolves.toBeDefined();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(w.version()).toBe(before + 1);
    });
  });

  describe('a write that changes nothing announces nothing', () => {
    async function unchanged(w: World, write: () => Promise<unknown>) {
      const before = w.version();
      w.announced.length = 0;
      await write();
      expect(w.version()).toBe(before);
      expect(w.announced).toEqual([]);
    }

    it('PATCH without a model', async () => {
      const w = await world();
      const service = new SemanticModelsService(w.prisma, w.events);
      await unchanged(w, () => service.update(w.id, { name: 'Shop' } as any, asAdmin(USER)));
    });

    it('a review decision an element already has', async () => {
      const w = await world();
      const { id } = w.row('dataset', 'orders');
      await w.elements.review(w.id, id, 'accepted', 1, USER);
      await unchanged(w, () => w.elements.review(w.id, id, 'accepted', 2, USER));
      await unchanged(w, () => w.elements.bulk(w.id, { action: 'accept', ids: [id] } as any, 2, asAdmin(USER)));
    });

    it('a bulk dry run', async () => {
      const w = await world();
      await unchanged(w, () => w.elements.bulk(w.id, { action: 'accept', kind: ['dataset'], filter: {}, dryRun: true } as any, 1, asAdmin(USER)));
    });

    it('deleting rejected proposals when there are none', async () => {
      const w = await world();
      await unchanged(w, () => w.elements.bulk(w.id, { action: 'delete_rejected' } as any, 1, asAdmin(USER)));
    });

    it('synonyms the field already has', async () => {
      const w = await world();
      const { id } = w.row('field', 'orders.amount');
      await unchanged(w, () => w.elements.bulk(w.id, { action: 'add_synonyms', items: [{ elementId: id, synonyms: ['AMOUNT'] }] } as any, 1, asAdmin(USER)));
    });

    it('the domains the model already has', async () => {
      const w = await world();
      const service = new SemanticModelDomainsService(w.prisma, {} as any, {} as any, {} as any, w.events);
      const body = { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'orders', domain: 'Sales' }] } as any;
      await service.replace(w.id, body, 1, asAdmin(USER));
      await unchanged(w, () => service.replace(w.id, body, 2, asAdmin(USER)));
    });

    it('an import dry run, and an import of the stored document', async () => {
      const w = await world();
      const service = new SemanticModelInterchangeService(w.prisma, undefined, w.events);
      await unchanged(w, () => service.importDocument(w.id, { document: nextDocument(w), mode: 'replace', dryRun: true }, 1, asAdmin(USER)));
      await unchanged(w, () => service.importDocument(w.id, { document: w.prisma.models[0].model, mode: 'replace' }, 1, asAdmin(USER)));
    });

    it('the context the model already has', async () => {
      const w = await world();
      const service = new GenerationContextService(w.prisma, w.events);
      await unchanged(w, () => service.put(w.id, { context: '' }, 1, USER));
    });

    it('a cancelled regeneration run', async () => {
      const w = await world();
      const node = createRegenerationPersistNode(w.prisma, (modelId) => announceModelChange(w.events, modelId, USER));
      const state = regenerationState(w);
      w.prisma.runs[0].status = 'cancelled';
      await unchanged(w, () => node(state));
    });

    it('a regeneration whose merge is refused', async () => {
      const w = await world();
      const node = createRegenerationPersistNode(w.prisma, (modelId) => announceModelChange(w.events, modelId, USER));
      const state = regenerationState(w);
      w.prisma.semanticModel.updateMany = async () => ({ count: 0 });
      await unchanged(w, () => node(state));
      expect(w.prisma.runs[0].status).toBe('failed');
    });

    it('clearing time flags no field holds', async () => {
      const w = await world();
      await unchanged(w, () => w.elements.clearTimeFlags(w.id, ['orders.order_id'], 1, { kept: 0, left: 0 }));
    });

    it('the context a regeneration run saves: its merge announces instead', async () => {
      const w = await world();
      const service = new GenerationContextService(w.prisma, w.events);
      w.announced.length = 0;
      await expect(service.saveFromRun(w.id, 'Amounts are in cents.', USER)).resolves.toBe(2);
      expect(w.version()).toBe(2);
      expect(w.announced).toEqual([]);
    });
  });

  it('a generation graph is given a callback that announces the merged model for the person who started the run', async () => {
    const events = new EventEmitter2();
    const listener = jest.fn();
    events.on(SEMANTIC_MODEL_CHANGED_EVENT, listener);
    const prisma: any = { dataConnection: { findMany: async () => [] } };
    const llm: any = { getSemanticModelPhaseModels: async () => ({ models: {}, info: {} }) };
    const settings: any = { getSettings: async () => ({}) };
    const service = new AgentService({} as any, prisma, llm, settings, { getSpecText: async () => '' } as any, events);
    jest.spyOn(service, 'resolveAgentConfig').mockResolvedValue({ provider: 'openai', agentConfig: {}, client: {} } as any);

    await service.createAgentGraph([{ connectionId: 'conn', database: 'db', schema: 'public', table: 'orders' }], USER, 'run-1', {} as any, () => undefined);
    expect(listener).not.toHaveBeenCalled();
    const onModelMerged = jest.mocked(buildAgentGraph).mock.calls.at(-1)!.at(-2) as (id: string) => void;
    onModelMerged('model-1');

    expect(listener.mock.calls).toEqual([[{ semanticModelId: 'model-1', userId: USER }]]);
  });
});
