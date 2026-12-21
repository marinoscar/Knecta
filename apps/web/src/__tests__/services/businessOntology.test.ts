import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '../../services/api';
import {
  getBusinessModel,
  getConcept,
  getHierarchy,
  getMostConnectedConcept,
  getNeighbourhood,
  listConcepts,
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

  it('finds the most connected entity concept', async () => {
    vi.mocked(api.get).mockResolvedValue({ items: [{ name: 'Order' }], total: 9, page: 1, pageSize: 1 });
    await expect(getMostConnectedConcept('o1')).resolves.toBe('Order');
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/concepts?sort=degree&pageSize=1&type=entity');
    vi.mocked(api.get).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 });
    await expect(getMostConnectedConcept('o1')).resolves.toBeNull();
  });

  it('reads the hierarchy and seeds the model', async () => {
    await getHierarchy('o1', 'Asset');
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/hierarchy?parent=Asset');
    await seedBusinessModel('o1');
    expect(api.post).toHaveBeenCalledWith('/ontologies/o1/business/seed', {});
  });
});
