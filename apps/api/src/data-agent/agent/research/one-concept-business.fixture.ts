/** Read services over a business layer of one concept, for specs that run the real scope stage (#847). */
export function oneConceptBusiness(): any {
  const document = { name: 'Revenue', type: 'EntityType' };
  const layer = {
    ontology: { id: 'ont-1', semanticModel: {} },
    model: null,
    document: { concepts: [document] },
    concepts: [{ id: 'c-1', name: 'Revenue', version: 1, origin: 'user', reviewStatus: 'reviewed', position: 0, updatedAt: new Date(0), document, mapping: null }],
    mappings: [],
  };
  return {
    readService: { loadLayer: async () => layer },
    slices: { summary: async () => ({ concepts: 1, valueTypes: 0, domains: [] }) },
    search: { search: async () => ({ mode: 'lexical', tookMs: 1, results: [] }) },
  };
}
