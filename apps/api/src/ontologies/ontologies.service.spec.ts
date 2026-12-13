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
