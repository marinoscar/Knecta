import { NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { mockDeep } from 'jest-mock-extended';
import { fillStore } from '../../../test/helpers/business-concept-reads.fake';
import { expectReadsMatchLayer, ORDER_REFERRERS } from '../../../test/helpers/business-reads.expectations';
import { installBusinessStore, type BusinessStore } from '../../../test/helpers/business-store.fake';
import { makeReferenceLayer, REFERENCE_CONCEPTS } from '../../../test/fixtures/business-references.fixture';
import { BusinessOntologyReadService } from './business-ontology-read.service';

const ID = '11111111-1111-4111-8111-111111111111';

/** The SQL behind these reads is covered by test/business-reads.pg.integration.spec.ts. */
describe('single-concept reads and concept pages (#713)', () => {
  let prisma: any;
  let store: BusinessStore;
  let reader: BusinessOntologyReadService;
  const projection = { retryIfStale: jest.fn().mockResolvedValue(true) };

  beforeEach(() => {
    prisma = mockDeep<PrismaClient>();
    store = installBusinessStore(prisma);
    fillStore(store, makeReferenceLayer(ID));
    reader = new BusinessOntologyReadService(prisma, projection as any);
    projection.retryIfStale.mockClear();
  });

  it('answer as the whole layer does, without loading it', async () => {
    const names = await expectReadsMatchLayer(reader, ID);
    expect(names).toEqual(REFERENCE_CONCEPTS.map((c) => c.name));
  });

  it('finds a reference in every place, and only there', async () => {
    const order = await reader.getConcept(ID, 'Order');
    expect(order.referencedBy).toEqual(ORDER_REFERRERS);
    expect(order.kindOf).toEqual(['Document', 'Ghost', 'Record']);
    expect(order.subtypes).toEqual(['WebOrder']);
    expect(order.inherited.map((r) => r.key)).toEqual(['Document.issuedOn', 'Record.keptBy', 'Record.archived']);
    expect(order.sources.map((s) => [s.dataset, s.known])).toEqual([['orders', true]]);
    expect(order.statusReasons).toContain('unknown_field');
  });

  it('answer without a semantic model as the layer does', async () => {
    for (const model of [null, {}, { semantic_model: [] }, { datasets: [{ name: 'orders', fields: [{ name: 'id' }] }] }]) {
      store.ontologies.get(ID).semanticModel.model = model;
      await expectReadsMatchLayer(reader, ID);
    }
  });

  it('never reads every concept of the ontology whole', async () => {
    await reader.getConcept(ID, 'Order');
    await reader.listConcepts(ID, { offset: 0, limit: 5 });
    await reader.listConcepts(ID, { query: 'order', offset: 0, limit: 5 });
    const whole = prisma.ontologyConcept.findMany.mock.calls.map((c: any[]) => c[0]).filter((a: any) => a.include || !a.select);
    expect(whole.length).toBeGreaterThan(0);
    for (const args of whole) expect(args.where).toEqual({ ontologyId: ID, [args.where.name ? 'name' : 'id']: { in: expect.any(Array) } });
    for (const args of whole) expect((args.where.name ?? args.where.id).in.length).toBeLessThanOrEqual(5);
  });

  it('answers 404 for an unknown ontology and an unknown concept', async () => {
    const other = '22222222-2222-4222-8222-222222222222';
    for (const read of ['getConcept', 'getConceptMapping', 'exportConcept'] as const) {
      await expect(reader[read](other, 'Order')).rejects.toThrow(new NotFoundException(`Ontology with ID ${other} not found`));
      await expect(reader[read](ID, 'order')).rejects.toThrow(new NotFoundException('Concept "order" not found in this ontology'));
      await expect(reader[read](ID, 'Or\0der')).rejects.toBeInstanceOf(NotFoundException);
    }
    await expect(reader.listConcepts(other, { offset: 0, limit: 5 })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('getConcept retries a stale projection, as before', async () => {
    await reader.getConcept(ID, 'Order');
    expect(projection.retryIfStale).not.toHaveBeenCalled();
    store.models.push({ id: 'm', ontologyId: ID, version: 3, projectionStale: true });
    await reader.getConcept(ID, 'Order');
    expect(projection.retryIfStale).toHaveBeenCalledWith(ID, true);
  });
});
