import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '../../services/api';
import {
  ATTRIBUTES_MAX_CONCEPTS,
  getBusinessModel,
  getConcept,
  getConceptAttributes,
  getHierarchy,
  getMostConnectedConcept,
  getNeighbourhood,
  listConcepts,
  mapUnmappedConcepts,
  searchBusiness,
  seedBusinessModel,
} from '../../services/businessOntology';

describe('businessOntology client', () => {
  beforeEach(() => {
    vi.mocked(api.get).mockReset().mockResolvedValue({});
    vi.mocked(api.post).mockReset().mockResolvedValue({});
  });

  it('reads the model and one concept, encoding names', async () => {
    await getBusinessModel('o 1');
    expect(api.get).toHaveBeenCalledWith('/ontologies/o%201/business');
    await getConcept('o1', 'Sales Rep');
    expect(api.get).toHaveBeenLastCalledWith('/ontologies/o1/business/concepts/Sales%20Rep');
  });

  it('asks for a neighbourhood with depth, limit and expand', async () => {
    await getNeighbourhood('o1', 'Order', { depth: 2, limit: 60, expand: 'Order.contains' });
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/concepts/Order/neighbourhood?depth=2&limit=60&expand=Order.contains');
    await getNeighbourhood('o1', 'Order');
    expect(api.get).toHaveBeenLastCalledWith('/ontologies/o1/business/concepts/Order/neighbourhood');
  });

  it('lists concepts with filters, leaving out empty ones', async () => {
    await listConcepts('o1', { connected: false, type: 'entity', pageSize: 5, q: '' });
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/concepts?connected=false&type=entity&pageSize=5');
  });

  it('asks for attributes with one concept parameter per name, never joined', async () => {
    await getConceptAttributes('o 1', ['Sales Rep', 'Profit, net', 'R&D', 'Sales Rep']);
    expect(api.get).toHaveBeenCalledTimes(1);
    const url = vi.mocked(api.get).mock.calls[0][0];
    expect(url).toBe('/ontologies/o%201/business/attributes?concept=Sales+Rep&concept=Profit%2C+net&concept=R%26D');
    expect(new URLSearchParams(url.split('?')[1]).getAll('concept')).toEqual(['Sales Rep', 'Profit, net', 'R&D']);
  });

  it('never asks for more than the most concepts a request may name', async () => {
    const names = Array.from({ length: ATTRIBUTES_MAX_CONCEPTS + 30 }, (_, i) => `C${i}`);
    await getConceptAttributes('o1', names);
    // One request with the first 100; the rest is the caller's to ask.
    expect(api.get).toHaveBeenCalledTimes(1);
    const sent = new URLSearchParams(vi.mocked(api.get).mock.calls[0][0].split('?')[1]).getAll('concept');
    expect(sent).toEqual(names.slice(0, ATTRIBUTES_MAX_CONCEPTS));
  });

  it('sends several statuses comma-separated', async () => {
    await listConcepts('o1', { status: ['none', 'partial'], type: 'entity' });
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/concepts?status=none%2Cpartial&type=entity');
  });

  it('searches by meaning with types and limit, and passes the abort signal', async () => {
    const controller = new AbortController();
    await searchBusiness('o1', { q: 'what do wells produce', types: ['concept', 'relationship'], limit: 30 }, controller.signal);
    expect(api.get).toHaveBeenCalledWith(
      '/ontologies/o1/business/search?q=what+do+wells+produce&types=concept%2Crelationship&limit=30',
      { signal: controller.signal },
    );
  });

  it('finds the most connected concept of a domain', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [{ name: 'Well' }], total: 9, page: 1, pageSize: 1 });
    await expect(getMostConnectedConcept('o1', 'Wells')).resolves.toBe('Well');
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/concepts?sort=degree&pageSize=1&type=entity&domain=Wells');
  });

  it('finds the most connected entity concept', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [{ name: 'Order' }], total: 9, page: 1, pageSize: 1 });
    await expect(getMostConnectedConcept('o1')).resolves.toBe('Order');
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/concepts?sort=degree&pageSize=1&type=entity');
    vi.mocked(api.get).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 });
    await expect(getMostConnectedConcept('o1')).resolves.toBeNull();
  });

  it('reads the hierarchy with its total (X-Total-Count) and seeds the model', async () => {
    vi.mocked(api.get).mockImplementation(async (_path: string, options?: { onResponse?: (r: Response) => void }) => {
      options?.onResponse?.(new Response(null, { headers: { 'X-Total-Count': '1200' } }));
      return [{ name: 'Well', displayName: null, children: 3, descendants: 5, parents: ['Asset'] }];
    });
    await expect(getHierarchy('o1', 'Asset', 1000)).resolves.toMatchObject({ total: 1200, rows: [{ name: 'Well' }] });
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/hierarchy?parent=Asset&limit=1000', expect.anything());
    // Without the header the total is the rows' count.
    vi.mocked(api.get).mockResolvedValue([]);
    await expect(getHierarchy('o1')).resolves.toEqual({ rows: [], total: 0 });
    await seedBusinessModel('o1');
    expect(api.post).toHaveBeenCalledWith('/ontologies/o1/business/seed', {});
  });

  it('reads the layer fields of the hierarchy from its headers (#699)', async () => {
    const totals = { concepts: 142000, entityConcepts: 2000, relationships: 80000 };
    const answer = (headers: Record<string, string>) =>
      vi.mocked(api.get).mockImplementation(async (_path, options) => {
        options?.onResponse?.(new Response(null, { headers }));
        return [{ name: 'Well' }];
      });
    answer({ 'X-Total-Count': '9', 'X-Layer-Truncated': 'true', 'X-Layer-Totals': JSON.stringify(totals) });
    await expect(getHierarchy('o1')).resolves.toEqual({ rows: [{ name: 'Well' }], total: 9, layerTruncated: true, layerTotals: totals });
    answer({ 'X-Total-Count': '9', 'X-Layer-Truncated': 'true', 'X-Layer-Totals': 'not json' });
    await expect(getHierarchy('o1')).resolves.toEqual({ rows: [{ name: 'Well' }], total: 9, layerTruncated: true });
    answer({ 'X-Total-Count': '9' });
    await expect(getHierarchy('o1')).resolves.toEqual({ rows: [{ name: 'Well' }], total: 9 });
  });

  it('maps the unmapped concepts through the seed route (#508)', async () => {
    const result = { mode: 'map_unmapped', mapped: [], skipped: [], layerVersion: 3 };
    vi.mocked(api.post).mockResolvedValue(result);
    await expect(mapUnmappedConcepts('o 1')).resolves.toEqual(result);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/ontologies/o%201/business/seed', { mode: 'map_unmapped' });
  });
});
