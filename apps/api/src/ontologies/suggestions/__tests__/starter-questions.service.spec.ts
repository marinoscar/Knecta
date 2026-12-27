import { NotFoundException } from '@nestjs/common';
import { buildOsiModel } from '../../../benchmarks/packs/knecta-fixture/osi-model';
import { StarterQuestionsService } from '../starter-questions.service';

/** StarterQuestionsService (DA4.22): settings, order, cache per source_model_hash, logging. */
describe('StarterQuestionsService (DA4.22)', () => {
  const ontologyId = 'onto-1';
  let prisma: { ontology: { findUnique: jest.Mock } };
  let verified: { listActiveQuestions: jest.Mock };
  let settings: { getSettings: jest.Mock };
  let service: StarterQuestionsService;

  const ontologyRow = (hash: string | null, model: unknown = buildOsiModel()) => ({
    id: ontologyId,
    sourceModelHash: hash,
    semanticModel: { id: 'sm-1', updatedAt: new Date('2026-12-01T00:00:00Z'), model },
  });

  beforeEach(() => {
    prisma = { ontology: { findUnique: jest.fn().mockResolvedValue(ontologyRow('h1')) } };
    verified = { listActiveQuestions: jest.fn().mockResolvedValue([{ id: 'vq-1', question: 'Gross sales by region of the store' }]) };
    settings = { getSettings: jest.fn().mockResolvedValue({}) };
    service = new StarterQuestionsService(prisma as any, verified as any, settings as any);
  });

  it('returns the verified questions first, then templates, at most 6', async () => {
    const questions = await service.getStarterQuestions(ontologyId);
    expect(questions).toHaveLength(6);
    expect(questions[0]).toEqual({ text: 'Gross sales by region of the store', source: 'verified_query' });
    expect(questions[1]).toEqual({ text: 'Gross revenue by product name', source: 'template' });
    expect(verified.listActiveQuestions).toHaveBeenCalledWith(ontologyId, 6);
  });

  it('returns an empty list and reads nothing when dataAgent.suggestions.enabled is off', async () => {
    settings.getSettings.mockResolvedValue({ dataAgent: { suggestions: { enabled: false } } });
    await expect(service.getStarterQuestions(ontologyId)).resolves.toEqual([]);
    expect(prisma.ontology.findUnique).not.toHaveBeenCalled();
    expect(verified.listActiveQuestions).not.toHaveBeenCalled();
  });

  it('caches the templates per ontology and source_model_hash; reads the verified questions each time', async () => {
    await service.getStarterQuestions(ontologyId);
    // Same hash, a different stored model: the cached templates are kept
    prisma.ontology.findUnique.mockResolvedValue(ontologyRow('h1', null));
    const again = await service.getStarterQuestions(ontologyId);
    expect(again.filter((q) => q.source === 'template')).toHaveLength(5);
    // A new hash: the templates are built again from the (now empty) model
    prisma.ontology.findUnique.mockResolvedValue(ontologyRow('h2', null));
    const rebuilt = await service.getStarterQuestions(ontologyId);
    expect(rebuilt).toEqual([{ text: 'Gross sales by region of the store', source: 'verified_query' }]);
    expect(verified.listActiveQuestions).toHaveBeenCalledTimes(3);
  });

  describe('an ontology without a semantic model (BF.5)', () => {
    const concept = (name: string, description?: string, over: object = {}) => ({ name, type: 'EntityType', displayName: null, document: { description }, ...over });
    const withLayer = (concepts: unknown[] | Error) => {
      const business = { listConcepts: concepts instanceof Error ? jest.fn().mockRejectedValue(concepts) : jest.fn().mockResolvedValue({ total: 9, concepts }) };
      prisma.ontology.findUnique.mockResolvedValue({ ...ontologyRow(null), semanticModel: null });
      verified.listActiveQuestions.mockResolvedValue([]);
      service = new StarterQuestionsService(prisma as any, verified as any, settings as any, business as any);
      return service.getStarterQuestions(ontologyId);
    };

    it('asks what its terms mean: the defined entity concepts, by display name', async () => {
      await expect(
        withLayer([concept('Supplier', 'Who sells to us'), concept('RiskLevel', 'A level', { type: 'ValueType' }), concept('Depot'), concept('PurchaseOrder', 'An order', { displayName: 'Order' })]),
      ).resolves.toEqual([
        { text: 'What is a Supplier?', source: 'template' },
        { text: 'What is an Order?', source: 'template' },
      ]);
    });

    it('gives at most six, and none when the business model cannot be read', async () => {
      await expect(withLayer(Array.from({ length: 9 }, (_, i) => concept(`Term${i}`, 'x')))).resolves.toHaveLength(6);
      await expect(withLayer(new Error('down'))).resolves.toEqual([]);
    });
  });

  describe('display names of the business model (#856)', () => {
    let business: { getLayerVersion: jest.Mock; attributeDisplayNames: jest.Mock };
    const texts = async () => (await service.getStarterQuestions(ontologyId)).map((q) => q.text);

    beforeEach(() => {
      business = {
        getLayerVersion: jest.fn().mockResolvedValue(3),
        attributeDisplayNames: jest.fn().mockResolvedValue(new Map([['products.product_name', 'Article name']])),
      };
      service = new StarterQuestionsService(prisma as any, verified as any, settings as any, business as any);
    });

    it('names a field as the business model does, read once per version of the layer', async () => {
      expect(await texts()).toContain('Gross revenue by product article name');
      await texts();
      expect(business.attributeDisplayNames).toHaveBeenCalledTimes(1);
      // Only the datasets a template groups by, never the whole layer
      expect([...new Set(business.attributeDisplayNames.mock.calls[0][1])].sort()).toEqual(['products', 'stores']);

      business.getLayerVersion.mockResolvedValue(4);
      business.attributeDisplayNames.mockResolvedValue(new Map());
      expect(await texts()).toContain('Gross revenue by product name');
      expect(business.attributeDisplayNames).toHaveBeenCalledTimes(2);
    });

    it.each(['getLayerVersion', 'attributeDisplayNames'] as const)('uses the labels when %s fails, and tries again next time', async (method) => {
      business[method].mockRejectedValueOnce(new Error('down'));
      expect(await texts()).toContain('Gross revenue by product name');
      expect(await texts()).toContain('Gross revenue by product article name');
    });
  });

  it('builds no template when six verified questions fill the list', async () => {
    verified.listActiveQuestions.mockResolvedValue(Array.from({ length: 6 }, (_, i) => ({ id: `v${i}`, question: `Q${i}` })));
    const questions = await service.getStarterQuestions(ontologyId);
    expect(questions.map((q) => q.source)).toEqual(Array(6).fill('verified_query'));
  });

  it('404 for an unknown ontology', async () => {
    prisma.ontology.findUnique.mockResolvedValue(null);
    await expect(service.getStarterQuestions(ontologyId)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('uses the defaults when the settings cannot be read', async () => {
    settings.getSettings.mockRejectedValue(new Error('db down'));
    const questions = await service.getStarterQuestions(ontologyId);
    expect(questions.length).toBeGreaterThan(0);
    // Default deny patterns: no person's name
    expect(questions.some((q) => /customer name|employee name/.test(q.text))).toBe(false);
  });

  it('never logs a question: ids and counts only', async () => {
    const log = jest.spyOn((service as any).logger, 'log');
    await service.getStarterQuestions(ontologyId);
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines).toEqual([`starter_questions ontology=${ontologyId} verified=1 templates=5`]);
  });
});
