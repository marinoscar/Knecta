import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { markBuiltVersion } from '../change-history/built-version';
import { OntologiesService } from './ontologies.service';
import { fakeGraphFence } from '../../test/helpers/graph-fence';
import { openAccess } from '../../test/helpers/open-access';

jest.mock('../change-history/built-version', () => ({ markBuiltVersion: jest.fn(async () => null) }));

/** Every text of the graph got its vector. */
const embedGraph = jest.fn(async () => ({ total: 3, stored: 3, failed: 0, noProvider: false, errorCode: null }));

describe('OntologiesService.rebuild', () => {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };

  let prisma: any;
  let neo: any;
  let resolver: any;
  let service: OntologiesService;

  beforeEach(() => {
    prisma = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', semanticModelId: 'sm-1', status: 'ready' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ontologyId, name: 'O', ...data })),
      },
      semanticModel: {
        findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }),
      },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    neo = {
      fence: fakeGraphFence(),
      deleteGraph: jest.fn().mockResolvedValue(undefined),
      loadGraph: jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 }),
      embedGraph,
    };
    resolver = { invalidate: jest.fn() };
    service = new OntologiesService(prisma, neo, resolver);
  });

  it('invalidates the join path resolver cache after a successful rebuild', async () => {
    const result = await service.rebuild(ontologyId, 'user-1');

    expect(result.status).toBe('ready');
    expect(resolver.invalidate).toHaveBeenCalledWith(ontologyId);
    expect(resolver.invalidate.mock.invocationCallOrder[0]).toBeGreaterThan(
      neo.loadGraph.mock.invocationCallOrder[0],
    );
    expect(prisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'ontology.rebuilt', targetId: ontologyId }),
    });
  });

  it('invalidates the cache when the reload fails too', async () => {
    neo.loadGraph.mockRejectedValue(new Error('down'));

    const result = await service.rebuild(ontologyId, 'user-1');

    expect(result.status).toBe('failed');
    expect(resolver.invalidate).toHaveBeenCalledWith(ontologyId);
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('raises the graph version with the outcome, after the graph is written (SRV.1)', async () => {
    await service.rebuild(ontologyId, 'user-1');

    const [sql, id] = prisma.$executeRaw.mock.calls.at(-1)!;
    expect(sql.join('?')).toContain('graph_version = graph_version + 1');
    expect(id).toBe(ontologyId);
    expect(prisma.$executeRaw.mock.invocationCallOrder.at(-1)).toBeGreaterThan(neo.loadGraph.mock.invocationCallOrder[0]);
  });

  it('does not touch the graph or the cache when a build is already running', async () => {
    prisma.ontology.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.rebuild(ontologyId, 'user-1')).rejects.toBeInstanceOf(ConflictException);
    expect(neo.deleteGraph).not.toHaveBeenCalled();
    expect(resolver.invalidate).not.toHaveBeenCalled();
  });
});

describe('OntologiesService grounding cache (DA2.6)', () => {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };

  it('drops the grounding catalog on rebuild', async () => {
    const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', semanticModelId: 'sm-1', status: 'ready' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ontologyId, name: 'O', ...data })),
      },
      semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const neo: any = {
      fence: fakeGraphFence(),
      deleteGraph: jest.fn().mockResolvedValue(undefined),
      loadGraph: jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 }),
      embedGraph,
    };
    const grounding: any = { invalidate: jest.fn() };
    const service = new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any, grounding);

    await service.rebuild(ontologyId, 'user-1');
    expect(grounding.invalidate).toHaveBeenCalledWith(ontologyId);
    expect(grounding.invalidate.mock.invocationCallOrder[0]).toBeGreaterThan(neo.loadGraph.mock.invocationCallOrder[0]);
  });
});

describe('OntologiesService value index (DA2.14)', () => {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };

  function setup(loadGraph: jest.Mock) {
    const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', semanticModelId: 'sm-1', status: 'ready' }),
        create: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', status: 'creating' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ontologyId, name: 'O', ...data })),
      },
      semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([{ status: 'ready' }]),
      $transaction: jest.fn((work: any) => work(prisma)),
    };
    const neo: any = { fence: fakeGraphFence(), deleteGraph: jest.fn().mockResolvedValue(undefined), loadGraph, embedGraph };
    const valueIndex: any = { scheduleRefresh: jest.fn().mockResolvedValue(undefined) };
    const service = new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any, { invalidate: jest.fn() } as any, valueIndex);
    Object.assign(service, { access: openAccess(prisma) });
    return { service, valueIndex, prisma };
  }

  it('schedules a value index build after a successful create and rebuild', async () => {
    const { service, valueIndex, prisma } = setup(jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 }));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, { id: 'user-1', roles: [] });
    expect(valueIndex.scheduleRefresh).toHaveBeenCalledWith(ontologyId);
    expect(prisma.ontology.create.mock.calls[0][0].data).toMatchObject({ createdByUserId: 'user-1', ownerUserId: 'user-1' });
    valueIndex.scheduleRefresh.mockClear();
    await service.rebuild(ontologyId, 'user-1');
    expect(valueIndex.scheduleRefresh).toHaveBeenCalledWith(ontologyId);
  });

  it('does not schedule one when the graph build failed', async () => {
    const { service, valueIndex } = setup(jest.fn().mockRejectedValue(new Error('down')));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, { id: 'user-1', roles: [] });
    await service.rebuild(ontologyId, 'user-1');
    expect(valueIndex.scheduleRefresh).not.toHaveBeenCalled();
  });
});

describe('OntologiesService model hash (BM.6, "ontology out of date")', () => {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };

  function setup(loadGraph: jest.Mock) {
    const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', semanticModelId: 'sm-1', status: 'ready' }),
        create: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', status: 'creating' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ontologyId, name: 'O', ...data })),
      },
      semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
      $queryRaw: jest.fn().mockResolvedValue([{ status: 'ready' }]),
      $transaction: jest.fn((work: any) => work(prisma)),
    };
    const neo: any = { fence: fakeGraphFence(), deleteGraph: jest.fn().mockResolvedValue(undefined), loadGraph, embedGraph };
    const service = new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any);
    Object.assign(service, { access: openAccess(prisma) });
    return { prisma, service };
  }

  it('stores the hash of the model the graph was built from on create and rebuild', async () => {
    const { hashSemanticModel } = await import('../semantic-models/utils/semantic-model-hash');
    const { prisma, service } = setup(jest.fn().mockResolvedValue({ nodeCount: 1, relationshipCount: 0 }));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, { id: 'user-1', roles: [] });
    await service.rebuild(ontologyId, 'user-1');
    const ready = prisma.ontology.update.mock.calls.filter((c: any) => c[0].data.status === 'ready');
    expect(ready).toHaveLength(2);
    for (const c of ready) expect(c[0].data.sourceModelHash).toBe(hashSemanticModel(model));
  });

  describe('and the version of that model (CH.9, #1170)', () => {
    const loaded = (modelVersion: number) => ({ id: 'sm-1', status: 'ready', model, modelVersion });
    const mark = markBuiltVersion as jest.Mock;
    let warn: jest.SpyInstance;
    beforeEach(() => {
      mark.mockReset().mockResolvedValue(null);
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
      warn.mockRestore();
      mark.mockReset().mockResolvedValue(null);
    });

    it('is the one read with the document, also when the model is edited while the graph is built', async () => {
      const t = setup(jest.fn(async () => {
        t.prisma.semanticModel.findUnique.mockResolvedValue(loaded(9));
        return { nodeCount: 1, relationshipCount: 0 };
      }));
      t.prisma.semanticModel.findUnique.mockResolvedValue(loaded(4));
      expect(await t.service.create({ name: 'O', semanticModelId: 'sm-1' } as any, { id: 'user-1', roles: [] })).toMatchObject({ status: 'ready', sourceModelVersion: 4 });
      expect(mark.mock.calls).toEqual([[t.prisma, 'sm-1', 4]]);
      t.prisma.semanticModel.findUnique.mockResolvedValue(loaded(6));
      expect(await t.service.rebuild(ontologyId, 'user-1')).toMatchObject({ status: 'ready', sourceModelVersion: 6 });
      expect(mark.mock.calls[1]).toEqual([t.prisma, 'sm-1', 6]);
    });

    it('is marked before the ontology is ready', async () => {
      const t = setup(jest.fn().mockResolvedValue({ nodeCount: 1, relationshipCount: 0 }));
      mark.mockImplementation(async () => (expect(t.prisma.ontology.update).not.toHaveBeenCalled(), null));
      await t.service.create({ name: 'O', semanticModelId: 'sm-1' } as any, { id: 'user-1', roles: [] });
      expect(t.prisma.ontology.update).toHaveBeenCalledTimes(1);
      expect(mark).toHaveBeenCalledTimes(1);
    });

    it('is neither stored nor marked when the graph could not be built', async () => {
      const t = setup(jest.fn().mockRejectedValue(new Error('down')));
      t.prisma.semanticModel.findUnique.mockResolvedValue(loaded(4));
      await t.service.create({ name: 'O', semanticModelId: 'sm-1' } as any, { id: 'user-1', roles: [] });
      await t.service.rebuild(ontologyId, 'user-1');
      expect(mark).not.toHaveBeenCalled();
      for (const c of t.prisma.ontology.update.mock.calls) expect(c[0].data).not.toHaveProperty('sourceModelVersion');
    });

    it.each([
      ['has no full copy', () => mark.mockResolvedValue('HISTORY_UNREADABLE'), 'HISTORY_UNREADABLE'],
      ['could not be marked', () => mark.mockRejectedValue(new TypeError('SECRET expression')), 'TypeError'],
    ])('does not fail a build when it %s, and says so without a message', async (_, fail, code) => {
      const t = setup(jest.fn().mockResolvedValue({ nodeCount: 1, relationshipCount: 0 }));
      t.prisma.semanticModel.findUnique.mockResolvedValue(loaded(4));
      fail();
      expect(await t.service.rebuild(ontologyId, 'user-1')).toMatchObject({ status: 'ready', sourceModelVersion: 4 });
      expect(warn).toHaveBeenCalledWith(`Build of ontology ${ontologyId}: version 4 of semantic model sm-1 may not be kept in its history (${code})`);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('SECRET');
    });
  });

  it('does not store one when the build failed', async () => {
    const { prisma, service } = setup(jest.fn().mockRejectedValue(new Error('down')));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, { id: 'user-1', roles: [] });
    await service.rebuild(ontologyId, 'user-1');
    for (const c of prisma.ontology.update.mock.calls) expect(c[0].data.sourceModelHash).toBeUndefined();
  });
});

/**
 * A stateful ontology table: `update` and `updateMany` change the stored row,
 * and `updateMany` honours its `status` filter, so a test can ask what the row
 * ends as rather than which calls were made.
 */
function creationSetup(options: { loadGraph?: jest.Mock; seed?: jest.Mock } = {}) {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };
  const row: any = {};
  const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
    ontology: {
      create: jest.fn().mockImplementation(async ({ data }: any) => {
        Object.assign(row, { id: ontologyId, nodeCount: 0, relationshipCount: 0, errorMessage: null }, data);
        return { ...row };
      }),
      update: jest.fn().mockImplementation(async ({ data }: any) => {
        Object.assign(row, data);
        return { ...row };
      }),
      updateMany: jest.fn().mockImplementation(async ({ where, data }: any) => {
        if (where.status !== undefined && where.status !== row.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
    $queryRaw: jest.fn().mockResolvedValue([{ status: 'ready' }]),
    $transaction: jest.fn((work: any) => work(prisma)),
  };
  const loadGraph = options.loadGraph ?? jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 });
  const neo: any = { loadGraph, embedGraph, fence: fakeGraphFence(), deleteGraph: jest.fn().mockResolvedValue(undefined) };
  const valueIndex: any = { scheduleRefresh: jest.fn().mockResolvedValue(undefined) };
  const seed = options.seed ?? jest.fn().mockResolvedValue({ status: 'seeded', conceptCount: 4 });
  const service = new OntologiesService(
    prisma,
    neo,
    { invalidate: jest.fn() } as any,
    { invalidate: jest.fn() } as any,
    valueIndex,
    undefined,
    { seedAtCreation: seed } as any,
    { refresh: jest.fn().mockResolvedValue({ embedding: { total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null } }) } as any,
  );
  Object.assign(service, { access: openAccess(prisma) });
  const dto = { name: 'Nómina de Lucía Hernández', semanticModelId: 'sm-1' } as any;
  const running: Set<string> = (service as any).runningBuilds;
  /** Wait for the background build (and its error handling) to end. */
  const settled = async () => {
    for (let i = 0; i < 600 && running.size > 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(running.size).toBe(0);
  };
  return { service, prisma, neo, valueIndex, seed, row, dto, model, ontologyId, settled };
}

/** A loadGraph that stays pending until the test releases it. */
function heldGraph() {
  let release!: (counts: { nodeCount: number; relationshipCount: number }) => void;
  const pending = new Promise<{ nodeCount: number; relationshipCount: number }>((resolve) => (release = resolve));
  return { loadGraph: jest.fn().mockReturnValue(pending), release };
}

describe('OntologiesService.createInBackground (#535)', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('answers with the row in creating before the graph is built, then finishes it', async () => {
    const graph = heldGraph();
    const t = creationSetup({ loadGraph: graph.loadGraph });

    const result = await t.service.createInBackground(t.dto, { id: 'user-1', roles: [] });

    expect(result).toMatchObject({ id: t.ontologyId, status: 'creating', name: t.dto.name });
    expect(result).not.toHaveProperty('businessSeed');
    await new Promise((resolve) => setImmediate(resolve));
    expect(t.neo.loadGraph).toHaveBeenCalledWith(t.ontologyId, t.model, expect.objectContaining({ sources: [] }));
    expect(t.prisma.ontology.update).not.toHaveBeenCalled();
    expect(t.seed).not.toHaveBeenCalled();
    expect(t.prisma.auditEvent.create).not.toHaveBeenCalled();
    expect(t.valueIndex.scheduleRefresh).not.toHaveBeenCalled();

    graph.release({ nodeCount: 12, relationshipCount: 9 });
    await t.settled();

    expect(t.row).toMatchObject({ status: 'ready', nodeCount: 12, relationshipCount: 9 });
    expect(t.seed).toHaveBeenCalledWith(t.ontologyId, 'user-1', { project: false, confirm: expect.any(Function) });
    expect(t.prisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: 'user-1',
        action: 'ontology.created',
        targetId: t.ontologyId,
        meta: expect.objectContaining({ status: 'ready', businessSeed: 'seeded', businessSeedConcepts: 4 }),
      }),
    });
    expect(t.valueIndex.scheduleRefresh).toHaveBeenCalledWith(t.ontologyId);
    expect(t.prisma.ontology.updateMany).not.toHaveBeenCalled();
  });

  it('ends failed with the message when the graph build fails', async () => {
    const t = creationSetup({ loadGraph: jest.fn().mockRejectedValue(new Error('Neo4j down')) });

    const result = await t.service.createInBackground(t.dto, { id: 'user-1', roles: [] });
    await t.settled();

    expect(result.status).toBe('creating');
    expect(t.row).toMatchObject({ status: 'failed', errorMessage: 'Neo4j down' });
    expect(t.seed).not.toHaveBeenCalled();
    expect(t.valueIndex.scheduleRefresh).not.toHaveBeenCalled();
  });

  it('marks a row still creating failed when the build throws outside its own error handling', async () => {
    const t = creationSetup();
    // Both the `ready` write and the `failed` write of the build reject.
    t.prisma.ontology.update.mockRejectedValue(new Error('database gone'));

    await expect(t.service.createInBackground(t.dto, { id: 'user-1', roles: [] })).resolves.toMatchObject({ status: 'creating' });
    await t.settled();

    expect(t.prisma.ontology.updateMany).toHaveBeenCalledWith({
      where: { id: t.ontologyId, status: 'creating' },
      data: { status: 'failed', errorMessage: 'database gone' },
    });
    expect(t.row).toMatchObject({ status: 'failed', errorMessage: 'database gone' });
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining(t.ontologyId));
  });

  it('keeps a ready row ready when the audit write rejects', async () => {
    const t = creationSetup();
    t.prisma.auditEvent.create.mockRejectedValue(new Error('audit broke'));

    await t.service.createInBackground(t.dto, { id: 'user-1', roles: [] });
    await t.settled();

    expect(t.row).toMatchObject({ status: 'ready', nodeCount: 3, errorMessage: null });
    expect(t.prisma.ontology.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: t.ontologyId, status: 'creating' } }),
    );
    expect(errorLog).toHaveBeenCalledWith(`Background build of ontology ${t.ontologyId} failed (Error)`);
  });

  it('only logs when marking the row failed rejects too', async () => {
    const t = creationSetup();
    t.prisma.ontology.update.mockRejectedValue(new Error('database gone'));
    t.prisma.ontology.updateMany.mockRejectedValue(new Error('still gone'));

    await t.service.createInBackground(t.dto, { id: 'user-1', roles: [] });
    await t.settled();

    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('Could not mark'));
  });

  it.each([
    ['an unknown semantic model', null, NotFoundException],
    ['a model that is not ready', { id: 'sm-1', status: 'generating', model: {} }, BadRequestException],
    ['a model with no data', { id: 'sm-1', status: 'ready', model: null }, BadRequestException],
  ])('rejects the call itself for %s and creates no row', async (_label, semanticModel, error) => {
    const t = creationSetup();
    t.prisma.semanticModel.findUnique.mockResolvedValue(semanticModel);

    await expect(t.service.createInBackground(t.dto, { id: 'user-1', roles: [] })).rejects.toBeInstanceOf(error);

    expect(t.prisma.ontology.create).not.toHaveBeenCalled();
    expect(t.neo.loadGraph).not.toHaveBeenCalled();
    expect((t.service as any).runningBuilds.size).toBe(0);
  });
});

describe('OntologiesService.create (#535)', () => {
  it('still waits for the whole build and returns businessSeed', async () => {
    const graph = heldGraph();
    const t = creationSetup({ loadGraph: graph.loadGraph });
    let done = false;

    const pending = t.service.create(t.dto, { id: 'user-1', roles: [] }).then((result) => {
      done = true;
      return result;
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toBe(false);

    graph.release({ nodeCount: 7, relationshipCount: 5 });
    const result: any = await pending;

    expect(result).toMatchObject({ status: 'ready', nodeCount: 7, businessSeed: { status: 'seeded', conceptCount: 4 } });
    expect(t.prisma.auditEvent.create).toHaveBeenCalledTimes(1);
    expect(t.valueIndex.scheduleRefresh).toHaveBeenCalledWith(t.ontologyId);
  });
});

describe('OntologiesService passes the sources of the model to the graph load (#648)', () => {
  const sourceRow = (key: string, dbType: string) => ({
    key,
    connectionId: `connection-${key}`,
    databaseName: key,
    connection: { name: `Conexión ${key}`, dbType },
  });
  const rows = [sourceRow('shop', 'postgresql'), sourceRow('ops', 'snowflake')];
  const sources = rows.map(({ key, connectionId, databaseName, connection }) => ({
    key,
    connectionId,
    databaseName,
    connectionName: connection.name,
    dbType: connection.dbType,
  }));

  function setup() {
    const t = creationSetup();
    t.prisma.semanticModel.findUnique.mockResolvedValue({ id: 'sm-1', status: 'ready', model: t.model, sources: rows });
    t.prisma.ontology.findUnique = jest.fn().mockImplementation(async () => ({ ...t.row, semanticModelId: 'sm-1' }));
    return t;
  }

  const expectSources = (t: ReturnType<typeof setup>, times: number) => {
    expect(t.neo.loadGraph).toHaveBeenCalledTimes(times);
    for (const [id, model, options] of t.neo.loadGraph.mock.calls) {
      expect([id, model]).toEqual([t.ontologyId, t.model]);
      expect(options.sources).toEqual(sources);
    }
    for (const [query] of t.prisma.semanticModel.findUnique.mock.calls) expect(query.include.sources).toBeDefined();
  };

  it('create', async () => {
    const t = setup();
    await t.service.create(t.dto, { id: 'user-1', roles: [] });
    expectSources(t, 1);
  });

  it('createInBackground', async () => {
    const t = setup();
    await t.service.createInBackground(t.dto, { id: 'user-1', roles: [] });
    await t.settled();
    expectSources(t, 1);
  });

  it('rebuild', async () => {
    const t = setup();
    Object.assign(t.row, { id: t.ontologyId, status: 'ready' });
    // The claim of a rebuild filters on `status: { not: 'creating' }`
    t.prisma.ontology.updateMany.mockResolvedValue({ count: 1 });
    await t.service.rebuild(t.ontologyId, 'user-1');
    expectSources(t, 1);
  });
});

describe('OntologiesService recorded builds (OB.4, #694)', () => {
  const steps = [
    { key: 'load_graph', state: 'done', done: 10501, total: 10501, errorCode: null },
    { key: 'embed_graph', state: 'running', done: 6400, total: 10500, errorCode: null },
  ];
  const build = { kind: 'create', status: 'running', steps, report: null, startedAt: new Date(), finishedAt: null };

  function setup() {
    const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      ontology: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        count: jest.fn().mockResolvedValue(2),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new OntologiesService(prisma, {} as any, {} as any);
    return { prisma, service };
  }

  it('list and get return the build, null without a row; the list reads them in its one query', async () => {
    const { prisma, service } = setup();
    prisma.ontology.findMany.mockResolvedValue([{ id: 'a', build }, { id: 'b', build: null }]);
    const { items } = await service.list({ page: 1, pageSize: 20, sortBy: 'name', sortOrder: 'asc' } as any, {});
    expect(items[0].build).toMatchObject({ kind: 'create', percent: 27, stepIndex: 2, stepCount: 5, report: null });
    expect(items[1].build).toBeNull();
    expect(prisma.ontology.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.ontology.findMany.mock.calls[0][0].include.build).toBeDefined();

    prisma.ontology.findUnique.mockResolvedValue({ id: 'a', build });
    expect((await service.getById('a')).build).toMatchObject({ status: 'running', percent: 27 });
  });
});

describe('OntologiesService: an ontology that is being deleted (#747)', () => {
  const row = { id: 'ont-1', name: 'O', semanticModelId: 'sm-1', status: 'deleting', build: null };
  const deletion = { status: 'running', steps: [], errorCode: null, startedAt: new Date(), stoppedAt: null, startedByUser: null };
  const setup = () => {
    const prisma: any = { $executeRaw: jest.fn().mockResolvedValue(1), ontology: { findUnique: jest.fn(async () => ({ ...row, deletion })), updateMany: jest.fn(), update: jest.fn() } };
    const deletions: any = {
      start: jest.fn(async (_id: string, _user: string, answer: () => unknown) => answer()),
      continue: jest.fn(async (_id: string, _user: string, answer: () => unknown) => answer()),
      deleteAndWait: jest.fn(async () => undefined),
    };
    const none = undefined;
    const service = new OntologiesService(prisma, {} as any, {} as any, none, none, none, none, none, none, none, deletions);
    return { prisma, deletions, service };
  };

  it('delete and continue answer with the ontology and its deletion', async () => {
    const { deletions, service } = setup();
    for (const answer of [await service.delete('ont-1', 'user-1'), await service.continueDeletion('ont-1', 'user-1')]) {
      expect(answer).toMatchObject({ id: 'ont-1', status: 'deleting', deletion: { status: 'running', percent: 0, stepCount: 5 } });
    }
    expect(deletions.start).toHaveBeenCalledWith('ont-1', 'user-1', expect.any(Function));
    await expect(service.deleteAndWait('ont-1', 'user-1')).resolves.toBeUndefined();
  });

  it('is read with its deletion while that runs or is stopped, and is gone without one (#928)', async () => {
    const { prisma, service } = setup();
    await expect(service.getById('ont-1')).resolves.toMatchObject({ status: 'deleting', deletion: { status: 'running' } });

    prisma.ontology.findUnique.mockResolvedValue({ ...row, deletion: { ...deletion, status: 'stopped', errorCode: 'internal', stoppedAt: new Date() } });
    await expect(service.getById('ont-1')).resolves.toMatchObject({ status: 'deleting', deletion: { status: 'stopped' } });

    prisma.ontology.findUnique.mockResolvedValue({ ...row, deletion: null });
    await expect(service.getById('ont-1')).rejects.toMatchObject({ status: 404, message: 'Ontology with ID ont-1 not found' });
  });

  it.each([
    ['the availability switch', (s: OntologiesService) => s.update('ont-1', { dataAgentEnabled: true } as any, 'user-1')],
    ['a rebuild', (s: OntologiesService) => s.rebuild('ont-1', 'user-1')],
    ['a rebuild in the background', (s: OntologiesService) => s.rebuildInBackground('ont-1', 'user-1')],
    ['a retry', (s: OntologiesService) => s.retryBuild('ont-1', 'user-1')],
  ])('refuses %s with 409 ONTOLOGY_DELETING and writes nothing', async (_name, write) => {
    const { prisma, service } = setup();
    await expect(write(service)).rejects.toMatchObject({ status: 409, response: { code: 'ONTOLOGY_DELETING' } });
    expect(prisma.ontology.update).not.toHaveBeenCalled();
    expect(prisma.ontology.updateMany).not.toHaveBeenCalled();
  });
});

describe('OntologiesService: an ontology without a semantic model (BF.1)', () => {
  const row = { id: 'ont-1', name: 'Ventas', description: null, semanticModelId: null, semanticModel: null, status: 'ready', dataAgentEnabled: true, nodeCount: 0, relationshipCount: 0, build: null };
  const setup = () => {
    const prisma: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      ontology: { findUnique: jest.fn(async () => row), create: jest.fn(async () => row), update: jest.fn(async ({ data }: any) => ({ ...row, ...data })), updateMany: jest.fn() },
      semanticModel: { findUnique: jest.fn() },
      auditEvent: { create: jest.fn() },
      $transaction: jest.fn((work: any) => work(prisma)),
    };
    const neo: any = { fence: fakeGraphFence(), deleteGraph: jest.fn(), loadGraph: jest.fn(), embedGraph: jest.fn() };
    return { prisma, neo, service: new OntologiesService(prisma, neo, {} as any) };
  };

  it('is created ready, open to the Data Agent, with nothing built and its audit row', async () => {
    const { prisma, neo, service } = setup();
    await expect(service.createInBackground({ name: 'Ventas' }, { id: 'user-1', roles: [] })).resolves.toMatchObject({ status: 'ready', semanticModelId: null, semanticModel: null, build: null });
    expect(prisma.ontology.create.mock.calls[0][0].data).toEqual({ name: 'Ventas', description: undefined, semanticModelId: null, createdByUserId: 'user-1', ownerUserId: 'user-1', status: 'ready', dataAgentEnabled: true });
    expect(prisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'ontology.created', targetId: 'ont-1', meta: expect.objectContaining({ semanticModelId: null, status: 'ready' }) }),
    });
    expect(prisma.semanticModel.findUnique).not.toHaveBeenCalled();
    expect(neo.loadGraph).not.toHaveBeenCalled();
  });

  it.each([
    ['a rebuild', (s: OntologiesService) => s.rebuildInBackground('ont-1', 'user-1')],
    ['a retry', (s: OntologiesService) => s.retryBuild('ont-1', 'user-1')],
  ])('refuses %s with 409 ONTOLOGY_NO_SEMANTIC_MODEL and writes nothing', async (_name, write) => {
    const { prisma, service } = setup();
    await expect(write(service)).rejects.toMatchObject({ status: 409, response: { code: 'ONTOLOGY_NO_SEMANTIC_MODEL' } });
    expect(prisma.ontology.update).not.toHaveBeenCalled();
    expect(prisma.ontology.updateMany).not.toHaveBeenCalled();
  });

  it.each([true, false])('can be switched on and off: %s', async (dataAgentEnabled) => {
    await expect(setup().service.update('ont-1', { dataAgentEnabled }, 'user-1')).resolves.toMatchObject({ dataAgentEnabled });
  });
});
