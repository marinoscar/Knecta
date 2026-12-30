import { Logger } from '@nestjs/common';
import { PROCUREMENT_MODEL, SUPPLIER_CONCEPTS } from '../../../../test/helpers/supplier-mapping.fixture';
import { runWithRequestBudget } from '../../../common/request-budget';
import { MappingMatcher, matchConcepts } from './mapping-matcher';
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

  it('builds the tables once, and a pass with similar fields changes only what they touch', async () => {
    const answers = [
      [{ key: 'Supplier', hits: [{ name: 'vendor_master', score: 0.9 }] }],
      [{ key: 'SupplierRiskLevel', hits: [{ name: 'vendor_master.created_at', score: 0.95 }] }],
    ];
    const tx: { run: jest.Mock } = { run: jest.fn(async () => ({ records: answers[tx.run.mock.calls.length - 1].map((x: any) => ({ get: (k: string) => x[k] })) })) };
    const { service } = build(jest.fn((work: any) => work(tx)));
    const { items } = await service.suggest(ID, { page: 1, pageSize: 50 }, 'user-1');
    const input = { semanticModel: PROCUREMENT_MODEL, concepts: SUPPLIER_CONCEPTS, mappings: [], names: items.map((i) => i.concept) };
    const similarities = {
      datasets: new Map([['Supplier', new Map([['vendor_master', 0.9]])]]),
      fields: new Map([['SupplierRiskLevel', new Map([['vendor_master.created_at', 0.95]])]]),
    };
    expect(tx.run).toHaveBeenCalledTimes(2);
    expect(items.map(({ status: _status, ...i }) => i)).toEqual(matchConcepts(input, similarities));
  });

  it('stops between two concepts when the request has used its time', async () => {
    const { service, create } = build(jest.fn().mockResolvedValue({ records: [] }));
    const next = jest.spyOn(MappingMatcher.prototype, 'match').mockImplementation(function* () {
      for (;;) yield;
    });
    await expect(runWithRequestBudget(100, () => service.suggest(ID, { page: 1, pageSize: 50 }, 'user-1'))).rejects.toMatchObject({ status: 504 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(create).not.toHaveBeenCalled();
    next.mockRestore();
  });

  it('allows a number of requests per user and minute', async () => {
    const { service } = build(jest.fn());
    for (let i = 0; i < MAPPING_SUGGESTION_RATE_LIMIT; i++) await service.checkRateLimit('user-1');
    let error: any;
    try {
      await service.checkRateLimit('user-1');
    } catch (e) {
      error = e;
    }
    expect(error.getStatus()).toBe(429);
    expect(error.getResponse()).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: expect.any(Number) } });
    await expect(service.checkRateLimit('user-2')).resolves.toBeUndefined();
  });
});
