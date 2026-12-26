/** Read services over a business layer of one concept, for specs that run the real scope stage (#847). */
export function oneConceptBusiness(): any {
  const document = { name: 'Revenue', type: 'EntityType' };
  const stored = { id: 'c-1', name: 'Revenue', version: 1, origin: 'user', reviewStatus: 'reviewed', position: 0, updatedAt: new Date(0), document, mapping: null };
  return {
    readService: {
      getConceptOverview: async () => ({ conceptCount: 1, domains: [] }),
      getSemanticModelIndex: async () => null,
      getConceptStatuses: async (_ontologyId: string, names: string[]) =>
        new Map(names.includes('Revenue') ? [['Revenue', { stored, status: 'none', users: [] }]] : []),
    },
    slices: { summary: async () => ({ concepts: 1, valueTypes: 0, domains: [] }) },
    search: { search: async () => ({ mode: 'lexical', tookMs: 1, results: [] }) },
  };
}
