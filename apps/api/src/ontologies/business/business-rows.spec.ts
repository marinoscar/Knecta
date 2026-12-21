import { readFileSync } from 'fs';
import { join } from 'path';
import { dump, load } from 'js-yaml';
import {
  buildMappingDocument,
  businessModelRowToOntology,
  conceptMappingToRow,
  conceptToRow,
  ontologyToBusinessModelRow,
  rowToConcept,
  rowToConceptMapping,
} from './business-rows';
import { validateBusinessModel } from './business-validator';
import type { ConceptDocument, MappingDocument, OntologyDocument } from './business.types';

const FIXTURES = join(__dirname, '../../../test/fixtures/ossie');
const loadFixture = <T>(file: string): T => load(readFileSync(join(FIXTURES, file), 'utf8')) as T;

/** Store a whole ontology as rows and read it back, through JSON as the database would. */
function roundTrip(doc: OntologyDocument): OntologyDocument {
  const viaJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const modelRow = viaJson(ontologyToBusinessModelRow(doc));
  const concepts = doc.concepts.map((c) => {
    const { concept, relationships } = viaJson(conceptToRow(c));
    return rowToConcept(concept, [...relationships].reverse());
  });
  return businessModelRowToOntology(modelRow, concepts);
}

describe('business rows', () => {
  it.each(['flights', 'people', 'sap_business_partner'])('round-trips the %s ontology and mapping unchanged', (name) => {
    const doc = loadFixture<OntologyDocument>(`${name}.ontology.yaml`);
    const back = roundTrip(doc);
    expect(back).toEqual({ ...doc, version: '0.3.0.dev0' });
    expect(validateBusinessModel({ ontology: back }).problems).toEqual([]);

    const mapping = loadFixture<MappingDocument>(`${name}.mapping.yaml`);
    const rebuilt = buildMappingDocument({
      name: mapping.name,
      description: mapping.description,
      ontologyRef: mapping.ontology_ref,
      semanticModelRef: mapping.semantic_model_ref,
      conceptMappings: mapping.concept_mappings.map((cm) => rowToConceptMapping(cm.concept, conceptMappingToRow(cm))),
    });
    expect(rebuilt).toEqual(mapping);
  });

  it('keeps unknown annotation keys through a parse and serialise round trip', () => {
    const yaml = `
version: 0.3.0.dev0
name: Upstream
annotations: { vendor:origin: { tool: x, rev: 3 } }
concepts:
  - name: Well
    type: EntityType
    annotations:
      knecta:domain: Wells
      knecta:synonyms: [borehole]
      rdfs:label: Well
      owl:equivalentClass: http://schema.org/Place
      x-custom: { nested: [1, 2, { deep: true }] }
    relationships:
      - name: offshore
        verbalizes: [ "{Well} is offshore" ]
        annotations: { x-flag-source: survey }
      - name: located_in
        roles:
          - concept: Field
            annotations: { x-role-note: kept }
        verbalizes: [ "{Well} is located in {Field}" ]
  - name: Field
    type: EntityType
`;
    const doc = load(yaml) as OntologyDocument;
    const { concept } = conceptToRow(doc.concepts[0]);
    expect(concept).toMatchObject({ domain: 'Wells', synonyms: ['borehole'], displayName: null });

    const back = roundTrip(doc);
    const reparsed = load(dump(back)) as OntologyDocument;
    expect(reparsed.annotations).toEqual({ 'vendor:origin': { tool: 'x', rev: 3 } });
    expect(reparsed.concepts[0].annotations).toEqual(doc.concepts[0].annotations);
    expect(reparsed.concepts[0].relationships![0].annotations).toEqual({ 'x-flag-source': 'survey' });
    expect(reparsed.concepts[0].relationships![1].roles![0].annotations).toEqual({ 'x-role-note': 'kept' });
  });

  it('maps types and multiplicities to the row enums', () => {
    const doc: ConceptDocument = {
      name: 'Field',
      type: 'EntityType',
      relationships: [
        { name: 'name', roles: [{ concept: 'String' }], multiplicity: 'OneToOne', verbalizes: ['{Field} is named {String}'] },
        { name: 'basin', roles: [{ concept: 'Basin' }], multiplicity: 'ManyToOne', verbalizes: ['{Field} lies in {Basin}'] },
        { name: 'near', roles: [{ concept: 'Field', name: 'other' }], verbalizes: ['{Field} is near {Field:other}'] },
      ],
    };
    const { concept, relationships } = conceptToRow(doc);
    expect(concept.type).toBe('entity');
    expect(relationships.map((r) => [r.multiplicity, r.position])).toEqual([
      ['one_to_one', 0],
      ['many_to_one', 1],
      [null, 2],
    ]);
    expect(conceptToRow({ name: 'Uwi', type: 'ValueType', extends: ['String'] }).concept.type).toBe('value');
  });
});
