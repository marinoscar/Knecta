import { Prisma } from '@prisma/client';
import { prismaMock, resetPrismaMock } from './mocks/prisma.mock';
import { installBusinessStore, BusinessStore } from './helpers/business-store.fake';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessOntologyReadService, LAYER_PAGE_SIZE } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { diffLayers, diffLayersYielding } from '../src/ontologies/business/business-edit';
import { validateBusinessModel } from '../src/ontologies/business/business-validator';
import type { ConceptDocument, ConceptMapping } from '../src/ontologies/business/business.types';

/**
 * #712: a large layer is read in pages and written in batches, and the result
 * is the same as for a small one. The tables are the in-memory store; the SQL
 * of the bulk inserts runs in the *.pg.integration specs.
 */
describe('Business layer at scale (#712)', () => {
  const ontologyId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000712';
  const user = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000712';
  const count = 2 * LAYER_PAGE_SIZE + 3;
  const semanticModel = {
    semantic_model: [
      {
        name: 'm',
        datasets: [
          {
            name: 'orders',
            source: 'db.public.orders',
            primary_key: ['id'],
            fields: [{ name: 'id', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'id' }] } }],
          },
        ],
      },
    ],
  };
  const name = (i: number) => `Concept${i}`;
  // Names do not sort like positions, and every concept links across a page border.
  const documents = (): ConceptDocument[] =>
    Array.from({ length: count }, (_, i) => ({
      name: name(i),
      type: 'EntityType' as const,
      description: `Concept number ${i}`,
      annotations: { 'x:index': i },
      relationships: [
        { name: 'next', roles: [{ concept: name((i + LAYER_PAGE_SIZE) % count) }], verbalizes: [`{${name(i)}} precedes {${name((i + LAYER_PAGE_SIZE) % count)}}`] },
        { name: 'code', roles: [{ concept: 'String' }], verbalizes: [`{${name(i)}} has {String}`] },
      ],
    }));
  const mappings = (): ConceptMapping[] =>
    documents()
      .filter((_, i) => i % 3 === 0)
      .map((c) => ({ concept: c.name, object_mappings: [{ expression: 'orders.id' }] }));

  let store: BusinessStore;
  let reader: BusinessOntologyReadService;
  let writer: BusinessOntologyService;
  let refresh: jest.Mock;

  beforeEach(() => {
    resetPrismaMock();
    store = installBusinessStore(prismaMock);
    store.ontologies.set(ontologyId, { id: ontologyId, name: 'Large', description: null, semanticModel: { name: 'm', model: semanticModel } });
    refresh = jest.fn().mockResolvedValue(null);
    reader = new BusinessOntologyReadService(prismaMock as any);
    writer = new BusinessOntologyService(prismaMock as any, reader, { refresh } as any);
  });

  const importAll = () =>
    writer.importLayer(
      ontologyId,
      {
        mode: 'replace',
        ontology: { version: '0.3.0.dev0', name: 'Large', concepts: documents() },
        mapping: { version: '0.3.0.dev0', name: 'Large_mapping', ontology_ref: { name: 'Large' }, semantic_model_ref: { name: 'm' }, concept_mappings: mappings() },
      } as any,
      undefined,
      user,
      async () => true,
    );

  it('loadLayer returns every concept, relationship and mapping in order across page borders', async () => {
    await importAll();
    // The rows come back from the database in any order.
    store.relationships.reverse();
    store.mappings.reverse();
    prismaMock.ontologyConcept.findMany.mockClear();
    const layer = await reader.loadLayer(ontologyId);

    expect(layer.document.concepts).toEqual(documents());
    expect(layer.mappings).toEqual(mappings());
    expect(layer.concepts.map((c) => c.position)).toEqual(documents().map((_, i) => i));
    expect(layer.concepts[LAYER_PAGE_SIZE]).toMatchObject({ name: name(LAYER_PAGE_SIZE), version: 1, origin: 'import', reviewStatus: 'reviewed' });

    // The order, then three pages; no query names more ids than a page or nests another table.
    const queries = prismaMock.ontologyConcept.findMany.mock.calls.map((c: any[]) => c[0]);
    expect(queries).toHaveLength(4);
    for (const q of queries) expect(q.include).toBeUndefined();
    expect(queries.slice(1).map((q: any) => q.where.id.in.length)).toEqual([LAYER_PAGE_SIZE, LAYER_PAGE_SIZE, 3]);
  });

  it('starts the read again when a write changed the layer between pages', async () => {
    await importAll();
    const read = prismaMock.ontologyConceptMapping.findMany.getMockImplementation()!;
    let written = false;
    prismaMock.ontologyConceptMapping.findMany.mockImplementation((async (args: any) => {
      if (!written) {
        written = true;
        store.models[0].version += 1;
        store.concepts[0].description = 'Changed meanwhile';
      }
      return read(args);
    }) as any);
    const layer = await reader.loadLayer(ontologyId);
    expect(layer.model?.version).toBe(2);
    expect(layer.document.concepts[0].description).toBe('Changed meanwhile');
  });

  it('a replacing seed stores over the version the caller read, and by default only over an empty layer (#733)', async () => {
    await importAll();
    const seed = (options?: { expectedLayerVersion?: number }) =>
      writer.seed(ontologyId, { ontology: { name: 'Seed', concepts: [documents()[0], { name: 'Well', type: 'EntityType' }].map((c) => ({ ...c, relationships: [] })) as ConceptDocument[] } }, 'replace', null, options);

    const refused = { status: 409, response: { details: { reason: 'stale', currentVersion: 1 } } };
    await expect(seed()).rejects.toMatchObject(refused);
    await expect(seed({ expectedLayerVersion: 2 })).rejects.toMatchObject(refused);
    expect(store.concepts).toHaveLength(count);

    const result = await seed({ expectedLayerVersion: 1 });
    expect(result.layerVersion).toBe(2);
    expect(result.diff.added).toEqual(['Well']);
    expect(result.diff.removed).toHaveLength(count - 1);
    expect(store.concepts.map((c) => c.name).sort()).toEqual([name(0), 'Well'].sort());
  });

  it('an edit of one concept writes that concept only and reads the layer once', async () => {
    await importAll();
    const load = jest.spyOn(reader, 'loadLayer');
    prismaMock.$executeRaw.mockClear();
    prismaMock.ontologyConcept.update.mockClear();
    const edited = { ...documents()[5], description: 'Edited' };
    const result = await writer.replaceConcept(ontologyId, edited.name, edited as any, 1, user);

    expect(load).toHaveBeenCalledTimes(1);
    expect(result.concept).toMatchObject({ name: edited.name, version: 2, document: edited });
    expect(result.layerVersion).toBe(2);
    expect(prismaMock.ontologyConcept.update).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(ontologyId, [edited.name]);
    const layer = await reader.loadLayer(ontologyId);
    expect(layer.document.concepts).toEqual(documents().map((c, i) => (i === 5 ? edited : c)));
    expect(layer.mappings).toEqual(mappings());
  });

  it('the answer to an edit is the concept a later read returns', async () => {
    await importAll();
    const created = await writer.createConcept(
      ontologyId,
      { name: 'Special', type: 'EntityType', extends: ['Concept0'], identify_by: [], relationships: [] } as any,
      user,
    );
    expect(created.concept).toEqual(await reader.getConcept(ontologyId, 'Special'));
    const renamed = await writer.replaceConcept(ontologyId, 'Concept0', { ...documents()[0], name: 'Origin' } as any, 1, user);
    expect(renamed.concept).toEqual(await reader.getConcept(ontologyId, 'Origin'));
  });

  it('refreshes the projection even when the written concept cannot be read back', async () => {
    await importAll();
    refresh.mockClear();
    jest.spyOn(reader, 'loadStoredConcept').mockRejectedValue(new Error('connection lost'));
    await expect(writer.createConcept(ontologyId, { name: 'Extra', type: 'EntityType' } as any, user)).rejects.toThrow('connection lost');
    expect(refresh).toHaveBeenCalledWith(ontologyId, ['Extra']);
  });

  it('answers 409 when a concurrent write inserted the same concept', async () => {
    const duplicate = new Prisma.PrismaClientKnownRequestError('Raw query failed', { code: 'P2010', clientVersion: 'test', meta: { code: '23505' } });
    prismaMock.$executeRaw.mockRejectedValue(duplicate);
    await expect(writer.createConcept(ontologyId, { name: 'Order', type: 'EntityType' } as any, user)).rejects.toMatchObject({
      status: 409,
      response: { details: { reason: 'concurrent_write' } },
    });
    expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('the seed at creation reads the semantic model once and writes before it projects', async () => {
    const seeder = new BusinessSeedService(prismaMock as any, writer, reader, { refresh } as any);
    refresh.mockImplementation(async () => {
      expect(store.concepts.length).toBeGreaterThan(0);
      expect(prismaMock.auditEvent.create).toHaveBeenCalledTimes(1);
      return null;
    });
    const load = jest.spyOn(reader, 'loadLayer');
    const result = await seeder.seedAtCreation(ontologyId, user);
    expect(result).toEqual({ status: 'seeded', conceptCount: store.concepts.length });
    expect(load.mock.calls.filter(([, options]) => options?.withSemanticModel)).toHaveLength(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh.mock.calls[0][1].sort()).toEqual(store.concepts.map((c) => c.name).sort());
  });

  it('validation and diff give the same result in slices as in one go', async () => {
    const broken = documents();
    broken[7] = { ...broken[7], extends: ['Nowhere'] };
    const input = {
      ontology: { name: 'Large', concepts: broken },
      mapping: { version: '0.3.0.dev0', name: 'x', ontology_ref: { name: 'Large' }, semantic_model_ref: { name: 'm' }, concept_mappings: [...mappings(), { concept: 'Missing' }] },
      semanticModel,
    };
    const once = validateBusinessModel(input);
    expect(once.problems.map((p) => p.code)).toEqual(expect.arrayContaining(['unknown_reference', 'unknown_mapping_target']));
    expect(await validateBusinessModel(input, 'yielding')).toEqual(once);

    const before = { concepts: documents(), mappings: mappings() };
    const shared = { concepts: before.concepts.map((c, i) => (i === 7 ? broken[7] : c)), mappings: before.mappings.slice(1) };
    const copied = JSON.parse(JSON.stringify(shared));
    expect(diffLayers(before, shared)).toEqual({ added: [], changed: [name(0), name(7)], removed: [] });
    expect(diffLayers(before, copied)).toEqual(diffLayers(before, shared));
    expect(await diffLayersYielding(before, copied)).toEqual(diffLayers(before, shared));
  });
});
