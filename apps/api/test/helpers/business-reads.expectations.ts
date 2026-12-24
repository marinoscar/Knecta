import { describeConcept, type BusinessOntologyReadService, type ConceptSummary } from '../../src/ontologies/business/business-ontology-read.service';

type Reader = BusinessOntologyReadService;

/**
 * Every single-concept read of an ontology against the same answer built from
 * the whole layer (#713). Returns the names, for assertions on the fixture.
 */
export async function expectReadsMatchLayer(reader: Reader, ontologyId: string): Promise<string[]> {
  const layer = await reader.loadLayer(ontologyId, { withSemanticModel: true });
  const details = layer.concepts.map((c) => describeConcept(layer, c));
  const loadLayer = jest.spyOn(reader, 'loadLayer');
  try {
    for (const [i, stored] of layer.concepts.entries()) {
      const read = await reader.getConcept(ontologyId, stored.name);
      expect(read).toEqual(details[i]);
      // The JSON as sent, key order included.
      expect(JSON.stringify(read)).toBe(JSON.stringify(details[i]));
      expect(await reader.getConceptMapping(ontologyId, stored.name)).toEqual({ concept: stored.name, version: stored.version, mapping: stored.mapping });
      expect(await reader.exportConcept(ontologyId, stored.name)).toEqual({ document: stored.document, version: stored.version });
    }

    const summaries = details.map(({ kindOf: _k, subtypes: _s, inherited: _i, referencedBy: _r, ...own }): ConceptSummary => own);
    const filters = [{}, { domain: ' SALES' }, { query: 'ORDER' }, { query: 'order ' }, { domain: 'sales', query: 'web' }, { domain: 'none' }, { query: ' ' }];
    for (const filter of filters as Array<{ domain?: string; query?: string }>) {
      const domain = filter.domain?.trim().toLowerCase();
      const query = filter.query?.trim().toLowerCase();
      const expected = summaries.filter(
        (d) =>
          (!domain || (d.domain ?? '').toLowerCase() === domain) &&
          (!query || d.name.toLowerCase().includes(query) || (d.displayName ?? '').toLowerCase().includes(query)),
      );
      for (const [offset, limit] of [[0, 100], [0, 3], [2, 3], [expected.length, 5]]) {
        expect(await reader.listConcepts(ontologyId, { ...filter, offset, limit })).toEqual({
          total: expected.length,
          concepts: expected.slice(offset, offset + limit),
        });
      }
    }
    expect(loadLayer).not.toHaveBeenCalled();
  } finally {
    loadLayer.mockRestore();
  }
  return layer.concepts.map((c) => c.name);
}

/** Who refers to `Order` in the reference fixture. */
export const ORDER_REFERRERS = [
  'ByFormula',
  'ByLinkMapping',
  'ByObjectMapping',
  'ByPlaceholder',
  'ByReferent',
  'ByRelationshipFormula',
  'ByRelationshipRule',
  'ByRole',
  'ByRule',
  'WebOrder',
];
