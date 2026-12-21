import { ConflictException } from '@nestjs/common';
import { OntologiesService } from './ontologies.service';

describe('OntologiesService.rebuild', () => {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };

  let prisma: any;
  let neo: any;
  let resolver: any;
  let service: OntologiesService;

  beforeEach(() => {
    prisma = {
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
      deleteGraph: jest.fn().mockResolvedValue(undefined),
      createGraph: jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 }),
    };
    resolver = { invalidate: jest.fn() };
    service = new OntologiesService(prisma, neo, resolver);
  });

  it('invalidates the join path resolver cache after a successful rebuild', async () => {
    const result = await service.rebuild(ontologyId, 'user-1');

    expect(result.status).toBe('ready');
    expect(resolver.invalidate).toHaveBeenCalledWith(ontologyId);
    expect(resolver.invalidate.mock.invocationCallOrder[0]).toBeGreaterThan(
      neo.createGraph.mock.invocationCallOrder[0],
    );
    expect(prisma.auditEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'ontology.rebuilt', targetId: ontologyId }),
    });
  });

  it('invalidates the cache when the reload fails too', async () => {
    neo.createGraph.mockRejectedValue(new Error('down'));

    const result = await service.rebuild(ontologyId, 'user-1');

    expect(result.status).toBe('failed');
    expect(resolver.invalidate).toHaveBeenCalledWith(ontologyId);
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

  it('drops the grounding catalog on rebuild and on delete', async () => {
    const prisma: any = {
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', semanticModelId: 'sm-1', status: 'ready' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ontologyId, name: 'O', ...data })),
        delete: jest.fn().mockResolvedValue({}),
      },
      semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const neo: any = {
      deleteGraph: jest.fn().mockResolvedValue(undefined),
      createGraph: jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 }),
    };
    const grounding: any = { invalidate: jest.fn() };
    const service = new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any, grounding);

    await service.rebuild(ontologyId, 'user-1');
    expect(grounding.invalidate).toHaveBeenCalledWith(ontologyId);
    expect(grounding.invalidate.mock.invocationCallOrder[0]).toBeGreaterThan(neo.createGraph.mock.invocationCallOrder[0]);

    grounding.invalidate.mockClear();
    await service.delete(ontologyId, 'user-1');
    expect(grounding.invalidate).toHaveBeenCalledWith(ontologyId);
  });

  it('delete removes the business projection too (BO.6), and a Neo4j failure does not block it', async () => {
    const prisma: any = {
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O' }),
        delete: jest.fn().mockResolvedValue({}),
      },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const projection: any = { removeAll: jest.fn().mockRejectedValue(new Error('neo4j down')) };
    const service = new OntologiesService(
      prisma,
      { deleteGraph: jest.fn().mockResolvedValue(undefined) } as any,
      { invalidate: jest.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      projection,
    );
    await service.delete(ontologyId, 'user-1');
    expect(projection.removeAll).toHaveBeenCalledWith(ontologyId);
    expect(prisma.ontology.delete).toHaveBeenCalledWith({ where: { id: ontologyId } });
  });

  it('works without a grounding service (optional dependency)', async () => {
    const prisma: any = {
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O' }),
        delete: jest.fn().mockResolvedValue({}),
      },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const service = new OntologiesService(prisma, { deleteGraph: jest.fn() } as any, { invalidate: jest.fn() } as any);
    await expect(service.delete(ontologyId, 'user-1')).resolves.toBeUndefined();
  });
});

describe('OntologiesService value index (DA2.14)', () => {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };

  function setup(createGraph: jest.Mock) {
    const prisma: any = {
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', semanticModelId: 'sm-1', status: 'ready' }),
        create: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', status: 'creating' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ontologyId, name: 'O', ...data })),
      },
      semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const neo: any = { deleteGraph: jest.fn().mockResolvedValue(undefined), createGraph };
    const valueIndex: any = { scheduleRefresh: jest.fn().mockResolvedValue(undefined) };
    const service = new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any, { invalidate: jest.fn() } as any, valueIndex);
    return { service, valueIndex };
  }

  it('schedules a value index build after a successful create and rebuild', async () => {
    const { service, valueIndex } = setup(jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 }));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, 'user-1');
    expect(valueIndex.scheduleRefresh).toHaveBeenCalledWith(ontologyId);
    valueIndex.scheduleRefresh.mockClear();
    await service.rebuild(ontologyId, 'user-1');
    expect(valueIndex.scheduleRefresh).toHaveBeenCalledWith(ontologyId);
  });

  it('does not schedule one when the graph build failed', async () => {
    const { service, valueIndex } = setup(jest.fn().mockRejectedValue(new Error('down')));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, 'user-1');
    await service.rebuild(ontologyId, 'user-1');
    expect(valueIndex.scheduleRefresh).not.toHaveBeenCalled();
  });
});

describe('OntologiesService model hash (BM.6, "ontology out of date")', () => {
  const ontologyId = 'ont-1';
  const model = { semantic_model: [{ name: 'M', datasets: [{ name: 'a', source: 'db.s.a' }] }] };

  function setup(createGraph: jest.Mock) {
    const prisma: any = {
      ontology: {
        findUnique: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', semanticModelId: 'sm-1', status: 'ready' }),
        create: jest.fn().mockResolvedValue({ id: ontologyId, name: 'O', status: 'creating' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ontologyId, name: 'O', ...data })),
      },
      semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model }) },
      auditEvent: { create: jest.fn().mockResolvedValue({}) },
    };
    const neo: any = { deleteGraph: jest.fn().mockResolvedValue(undefined), createGraph };
    return { prisma, service: new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any) };
  }

  it('stores the hash of the model the graph was built from on create and rebuild', async () => {
    const { hashSemanticModel } = await import('../semantic-models/utils/semantic-model-hash');
    const { prisma, service } = setup(jest.fn().mockResolvedValue({ nodeCount: 1, relationshipCount: 0 }));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, 'user-1');
    await service.rebuild(ontologyId, 'user-1');
    const ready = prisma.ontology.update.mock.calls.filter((c: any) => c[0].data.status === 'ready');
    expect(ready).toHaveLength(2);
    for (const c of ready) expect(c[0].data.sourceModelHash).toBe(hashSemanticModel(model));
  });

  it('does not store one when the build failed', async () => {
    const { prisma, service } = setup(jest.fn().mockRejectedValue(new Error('down')));
    await service.create({ name: 'O', semanticModelId: 'sm-1' } as any, 'user-1');
    await service.rebuild(ontologyId, 'user-1');
    for (const c of prisma.ontology.update.mock.calls) expect(c[0].data.sourceModelHash).toBeUndefined();
  });
});
