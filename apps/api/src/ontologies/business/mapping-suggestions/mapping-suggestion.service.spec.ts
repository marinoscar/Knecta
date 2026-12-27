import { Logger } from '@nestjs/common';
import { PROCUREMENT_MODEL, SUPPLIER_CONCEPTS } from '../../../../test/helpers/supplier-mapping.fixture';
import { MAPPING_SUGGESTION_RATE_LIMIT, MappingSuggestionService } from './mapping-suggestion.service';

const ID = 'ontology-1';

function build(readTransaction: jest.Mock) {
  const create = jest.fn().mockResolvedValue({});
  const layer = {
    ontology: { semanticModelId: 'model-1', semanticModel: PROCUREMENT_MODEL },
    concepts: SUPPLIER_CONCEPTS.map((document) => ({ name: document.name, document, mapping: null })),
    document: { concepts: SUPPLIER_CONCEPTS },
    mappings: [],
  };
  const service = new MappingSuggestionService(
    { auditEvent: { create } } as never,
    { loadLayer: jest.fn().mockResolvedValue(layer) } as never,
    { readTransaction } as never,
  );
  return { service, create };
}

describe('MappingSuggestionService', () => {
  it('answers from the names when the graph does not answer, and logs no name', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, create } = build(jest.fn().mockRejectedValue(new Error('no route to Supplier graph')));
    const { items } = await service.suggest(ID, { page: 1, pageSize: 50 }, 'user-1');
    expect(items.find((i) => i.concept === 'Supplier')?.suggestion).toMatchObject({ dataset: 'vendor_master', strength: 'strong' });
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify([warn.mock.calls, create.mock.calls])).not.toMatch(/Supplier|vendor/);
    warn.mockRestore();
  });

  it('allows a number of requests per user and minute', () => {
    const { service } = build(jest.fn());
    for (let i = 0; i < MAPPING_SUGGESTION_RATE_LIMIT; i++) service.checkRateLimit('user-1');
    let error: any;
    try {
      service.checkRateLimit('user-1');
    } catch (e) {
      error = e;
    }
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: expect.any(Number) } });
    expect(() => service.checkRateLimit('user-2')).not.toThrow();
  });
});
