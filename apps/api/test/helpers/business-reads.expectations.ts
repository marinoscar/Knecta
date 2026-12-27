import { indexSemanticModel } from '../../src/ontologies/business/business-expressions';
import { composedConcept, layerContext } from '../../src/ontologies/business/business-compose';
import {
  describeConcept,
  type BusinessOntologyReadService,
  type ConceptDetail,
  type ConceptSummary,
} from '../../src/ontologies/business/business-ontology-read.service';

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
      if (stored.document.type !== 'EntityType') continue;
      expect(await reader.getComposedConcept(ontologyId, stored.name)).toEqual({
        ...composedConcept(stored.document, layerContext(layer.document, layer.mappings, stored.document)),
        layerVersion: layer.model?.version ?? 0,
      });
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
    await expectOverviewAndStatuses(reader, ontologyId, details, indexSemanticModel(layer.ontology.semanticModel));
    expect(loadLayer).not.toHaveBeenCalled();
  } finally {
    loadLayer.mockRestore();
  }
  return layer.concepts.map((c) => c.name);
}

/**
 * The reads of #732 against `describeConcept` of every concept of the whole
 * layer: the counts and domains of `get_ontology`, the names of the semantic
 * model, and the status and users of the concepts the research scope asks for.
 */
async function expectOverviewAndStatuses(
  reader: Reader,
  ontologyId: string,
  details: ConceptDetail[],
  index: ReturnType<typeof indexSemanticModel>,
): Promise<void> {
  expect(await reader.getConceptOverview(ontologyId)).toEqual({
    conceptCount: details.length,
    // Distinct, by first use in layer order
    domains: [...new Set(details.map((d) => d.domain).filter((d): d is string => !!d))],
  });
  const semanticModel = await reader.getSemanticModelIndex(ontologyId);
  expect(semanticModel).toEqual(index);

  const names = details.map((d) => d.name);
  const read = await reader.getConceptStatuses(ontologyId, [...names, 'Nowhere', 'Or\0der', names[0] ?? 'Nowhere'], semanticModel);
  expect([...read.keys()]).toEqual(names);
  for (const detail of details) {
    const concept = read.get(detail.name)!;
    expect(concept.stored.document).toEqual(detail.document);
    expect(concept.stored.origin).toBe(detail.origin);
    expect(concept.status).toBe(detail.status);
    // A value type's users: the entity concepts with a relationship it plays a role in, in layer order
    const users = (detail.type === 'ValueType' ? details : [])
      .filter((d) => d.type !== 'ValueType')
      .map((d) => ({
        name: d.name,
        statuses: [...d.attributes, ...d.links, ...d.flags].filter((r) => r.concepts.includes(detail.name)).map((r) => r.status),
      }))
      .filter((u) => u.statuses.length > 0);
    const sorted = (list: typeof users) => list.map((u) => ({ name: u.name, statuses: [...u.statuses].map(String).sort() }));
    expect(sorted(concept.users as typeof users)).toEqual(sorted(users));
  }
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
