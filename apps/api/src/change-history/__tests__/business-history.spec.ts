import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import type { StoredConcept } from '../../ontologies/business/business-ontology-read.service';
import { normalizeConcept, normalizeConceptMapping } from '../../ontologies/business/business-edit';
import { ontologyToBusinessModelRow } from '../../ontologies/business/business-rows';
import type { ConceptMapping, MappingDocument, OntologyDocument } from '../../ontologies/business/business.types';
import {
  businessDocumentsOf,
  businessStateOf,
  conceptFromState,
  mappingLineage,
  relationshipLineage,
  relationshipsOrder,
  rootFromState,
} from '../business-history';
import { emptyState } from '../change-types';
import { diffStates } from '../diff';
import { stateHash } from '../rebuild';
import { packState, unpackState } from '../snapshot';

const fixture = (file: string) => load(readFileSync(join(__dirname, '../../../test/fixtures/ossie', file), 'utf8'));
const ontology = { ...(fixture('flights.ontology.yaml') as OntologyDocument), version: '0.3.0.dev0' } as OntologyDocument;
const mappings = (fixture('flights.mapping.yaml') as MappingDocument).concept_mappings;

/** A layer as it reads back from the database. */
function layerOf(doc: OntologyDocument, conceptMappings: ConceptMapping[], idOf = (_name: string) => randomUUID() as string) {
  const mappingOf = new Map(conceptMappings.map((m) => [m.concept, normalizeConceptMapping(m)]));
  const { specVersion, ...row } = ontologyToBusinessModelRow(doc);
  return {
    model: { id: idOf(''), version: 3, updatedAt: new Date(), projectionStale: false, specVersion: specVersion!, ...row },
    concepts: doc.concepts.map((c, position): StoredConcept => ({
      id: idOf(c.name),
      name: c.name,
      version: 1,
      origin: 'import',
      reviewStatus: 'reviewed',
      position,
      updatedAt: new Date(),
      document: normalizeConcept(c),
      mapping: mappingOf.get(c.name) ?? null,
    })),
  };
}

describe('the state of a business layer (#1165)', () => {
  const layer = layerOf(ontology, mappings);

  it('gives the documents of the layer back', async () => {
    const state = await unpackState((await packState(businessStateOf(layer))).data);
    const back = businessDocumentsOf(state);
    expect(back.ontology).toEqual({ ...ontology, concepts: ontology.concepts.map(normalizeConcept) });
    expect(back.mappings).toEqual(layer.concepts.flatMap((c) => c.mapping ?? []));
    expect(back.mappings).toHaveLength(mappings.length);
    expect(back.concepts.map((c) => [c.lineageId, c.origin, c.reviewStatus])).toEqual(layer.concepts.map((c) => [c.id, 'import', 'reviewed']));
    // And that of those documents is the same state
    const ids = new Map([['', layer.model.id], ...layer.concepts.map((c): [string, string] => [c.name, c.id])]);
    const again = businessStateOf(layerOf(back.ontology!, back.mappings, (name) => ids.get(name)!));
    expect(stateHash(again)).toBe(stateHash(state));
    expect(diffStates(state, again)).toMatchObject({ items: [], order: null });
  });

  it('has one item per concept, relationship and mapping, and one for the root', () => {
    const state = businessStateOf(layer);
    const relationships = ontology.concepts.flatMap((c) => c.relationships ?? []);
    expect(state.items.size).toBe(1 + ontology.concepts.length + relationships.length + mappings.length);
    const concept = layer.concepts.find((c) => c.mapping && (c.document.relationships ?? []).length > 1)!;
    const [first, second] = concept.document.relationships!;
    expect(state.items.get(concept.id)).toMatchObject({ kind: 'concept', key: concept.name, elementId: concept.id, side: { row: null } });
    expect(state.items.get(concept.id)!.side.fragment).not.toHaveProperty('relationships');
    expect(state.items.get(relationshipLineage(concept.id, first.name))).toMatchObject({ kind: 'concept_relationship', key: first.name, parentLineageId: concept.id });
    expect(state.order[relationshipsOrder(concept.id)].slice(0, 2)).toEqual([first, second].map((r) => relationshipLineage(concept.id, r.name)));
    expect(state.items.get(mappingLineage(concept.id))).toMatchObject({ kind: 'mapping', key: concept.name, parentLineageId: concept.id });
  });

  it('hands out copies, and says when lists and items differ', () => {
    const state = businessStateOf(layer);
    const { id } = layer.concepts.find((c) => c.document.relationships?.length)!;
    conceptFromState(state, id)!.document.relationships![0].name = 'changed';
    businessDocumentsOf(state).ontology!.name = 'changed';
    expect(stateHash(state)).toBe(stateHash(businessStateOf(layer)));
    expect(conceptFromState(state, randomUUID())).toBeNull();
    expect(conceptFromState(state, state.order[relationshipsOrder(id)][0])).toBeNull();

    state.items.delete(state.order[relationshipsOrder(id)][0]);
    expect(() => conceptFromState(state, id)).toThrow('lists_and_items_differ');
    state.items.delete(id);
    expect(() => businessDocumentsOf(state)).toThrow('lists_and_items_differ');
  });

  it('of an ontology without a layer is empty', () => {
    const state = businessStateOf({ model: null, concepts: [] });
    expect(state).toEqual(emptyState());
    expect(rootFromState(state)).toBeNull();
    expect(businessDocumentsOf(state)).toEqual({ ontology: null, mappings: [], concepts: [] });
  });
});
