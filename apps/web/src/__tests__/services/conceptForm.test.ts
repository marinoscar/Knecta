import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/api', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() }, ApiError: class extends Error {} }));

import { api } from '../../services/api';
import { composeConcept, getConceptForm, recomposeConcept } from '../../services/businessOntology';

const input = { displayName: 'Purchase request', synonyms: [], attributes: [], relationships: [] };

describe('the compose routes (BF.3)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads and writes with encoded names and the layer version as If-Match', async () => {
    await getConceptForm('o1', 'Purchase request');
    expect(api.get).toHaveBeenCalledWith('/ontologies/o1/business/concepts/Purchase%20request/compose');
    await composeConcept('o1', input, 0);
    expect(api.post).toHaveBeenCalledWith('/ontologies/o1/business/concepts/compose', input, { headers: { 'If-Match': '"0"' } });
    await recomposeConcept('o1', 'Purchase request', input, 9);
    expect(api.put).toHaveBeenCalledWith('/ontologies/o1/business/concepts/Purchase%20request/compose', input, { headers: { 'If-Match': '"9"' } });
  });
});
