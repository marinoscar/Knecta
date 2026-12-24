import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import {
  classifyRelationship,
  closestName,
  isValid,
  knectaAnnotations,
  validateBusinessModel,
} from './business-validator';
import { expressionFieldRefs, indexSemanticModel } from './business-expressions';
import type { ConceptDocument, OntologyDocument, MappingDocument, Problem } from './business.types';

const FIXTURES = join(__dirname, '../../../test/fixtures/ossie');
const loadFixture = (file: string): unknown => load(readFileSync(join(FIXTURES, file), 'utf8'));

/** A small valid ontology; each failing case changes one thing. */
function base(): OntologyDocument {
  return {
    version: '0.3.0.dev0',
    name: 'Upstream',
    prefixes: { osdu: 'https://w3id.org/osdu#' },
    concepts: [
      { name: 'Uwi', type: 'ValueType', extends: ['String'] },
      { name: 'SpudDate', type: 'ValueType', extends: ['Date'] },
      {
        name: 'Field',
        type: 'EntityType',
        identify_by: ['name'],
        relationships: [
          { name: 'name', roles: [{ concept: 'String' }], multiplicity: 'OneToOne', verbalizes: ['{Field} is named {String}'] },
        ],
      },
      {
        name: 'Well',
        type: 'EntityType',
        iri: 'osdu:Well',
        identify_by: ['uwi'],
        annotations: { 'knecta:domain': 'Wells' },
        relationships: [
          { name: 'uwi', roles: [{ concept: 'Uwi' }], multiplicity: 'OneToOne', verbalizes: ['{Well} is identified by {Uwi}'] },
          { name: 'spud_date', roles: [{ concept: 'SpudDate' }], multiplicity: 'ManyToOne', verbalizes: ['{Well} was spudded on {SpudDate}'] },
          {
            name: 'belongs_to',
            roles: [{ concept: 'Field' }],
            multiplicity: 'ManyToOne',
            verbalizes: ['{Well} belongs to {Field}', '{Field} contains {Well}'],
          },
          { name: 'offshore', verbalizes: ['{Well} is offshore'] },
        ],
      },
    ],
  };
}

function baseMapping(): MappingDocument {
  return {
    version: '0.3.0.dev0',
    name: 'upstream_mapping',
    ontology_ref: { name: 'Upstream' },
    semantic_model_ref: { name: 'warehouse' },
    concept_mappings: [
      {
        concept: 'Well',
        object_mappings: [{ referent_mappings: [{ relationship: 'uwi', expression: 'well_master.uwi' }] }],
        link_mappings: [
          {
            object_mapping: { referent_mappings: [{ relationship: 'uwi', expression: 'well_master.uwi' }] },
            children: [
              { relationship: 'spud_date', object_mapping: { concept: 'SpudDate', expression: 'well_master.spud_dt' } },
              {
                relationship: 'belongs_to',
                object_mapping: { referent_mappings: [{ relationship: 'name', expression: 'well_master.field_name' }] },
              },
            ],
          },
        ],
      },
    ],
  };
}

/** The stored Knecta 0.1.1 shape. */
const semanticModel = {
  semantic_model: [
    {
      name: 'warehouse',
      datasets: [
        { name: 'well_master', source: 'db.public.well_master', fields: [{ name: 'uwi' }, { name: 'spud_dt' }, { name: 'field_name' }] },
      ],
    },
  ],
};

function concept(doc: OntologyDocument, name: string): ConceptDocument {
  return doc.concepts.find((c) => c.name === name) as ConceptDocument;
}

function only(problems: Problem[], code: string): Problem[] {
  return problems.filter((p) => p.code === code);
}

describe('validateBusinessModel', () => {
  describe('Apache Ossie examples', () => {
    it.each(['flights', 'people', 'sap_business_partner'])('accepts %s (ontology, mapping, semantic model) with no problem', (name) => {
      const ontology = loadFixture(`${name}.ontology.yaml`) as { version?: unknown };
      const result = validateBusinessModel({
        ontology,
        givenVersion: { version: ontology.version },
        mapping: loadFixture(`${name}.mapping.yaml`),
        semanticModel: loadFixture(`${name}.semantic_model.yaml`),
      });
      expect(result.problems).toEqual([]);
      expect(isValid(result)).toBe(true);
    });
  });

  it('accepts the base fixture with its mapping and the stored 0.1.1 semantic model', () => {
    expect(validateBusinessModel({ ontology: base(), mapping: baseMapping(), semanticModel }).problems).toEqual([]);
  });

  describe('the version of a given document (#767)', () => {
    const problemsFor = (version: unknown) => validateBusinessModel({ ontology: base(), givenVersion: { version } }).problems;

    it('must be there and be the spec version', () => {
      expect(problemsFor(undefined)).toEqual([expect.objectContaining({ code: 'shape', path: '', severity: 'error' })]);
      expect(problemsFor('0.2.0')).toEqual([expect.objectContaining({ code: 'shape', path: '/version' })]);
      expect(problemsFor('0.3.0.dev0')).toEqual([]);
    });

    it('is not required of a document put together in code', () => {
      const { version: _dropped, ...ontology } = base();
      expect(validateBusinessModel({ ontology }).problems).toEqual([]);
    });
  });

  describe('shape', () => {
    it('reports a missing concept type', () => {
      const doc = base() as unknown as { concepts: Array<Record<string, unknown>> };
      delete doc.concepts[0].type;
      const [p] = validateBusinessModel({ ontology: doc }).problems;
      expect(p).toMatchObject({ severity: 'error', code: 'shape', path: '/concepts/0', document: 'ontology' });
    });

    it('reports a relationship without verbalizes', () => {
      const doc = base() as unknown as { concepts: Array<{ relationships?: Array<Record<string, unknown>> }> };
      delete doc.concepts[3].relationships![3].verbalizes;
      const problems = validateBusinessModel({ ontology: doc }).problems;
      expect(problems).toContainEqual(expect.objectContaining({ code: 'shape', path: '/concepts/3/relationships/3' }));
    });

    it('reports an empty name, a repeated list entry, an unknown key and a wrong version', () => {
      const doc = base() as unknown as Record<string, unknown> & OntologyDocument;
      doc.version = '0.1.1';
      (doc as unknown as Record<string, unknown>).colour = 'red';
      concept(doc, 'Well').identify_by = ['uwi', 'uwi'];
      concept(doc, 'Field').relationships![0].roles = [{ concept: '' }];
      const paths = only(validateBusinessModel({ ontology: doc }).problems, 'shape').map((p) => p.path);
      expect(paths).toEqual(
        expect.arrayContaining([
          '/version',
          '/colour',
          '/concepts/3/identify_by/1',
          '/concepts/2/relationships/0/roles/0/concept',
        ]),
      );
    });

    it('escapes JSON pointer tokens', () => {
      const doc = base();
      concept(doc, 'Well').annotations = { 'knecta:synonyms': 'bore/hole' };
      const [p] = validateBusinessModel({ ontology: doc }).problems;
      expect(p).toMatchObject({ code: 'shape', path: '/concepts/3/annotations/knecta:synonyms' });
      const doc2 = base() as unknown as Record<string, unknown>;
      doc2['a/b~c'] = 1;
      expect(validateBusinessModel({ ontology: doc2 }).problems[0].path).toBe('/a~1b~0c');
    });

    it('rejects a non-object document', () => {
      expect(validateBusinessModel({ ontology: 'nope' }).problems[0]).toMatchObject({ code: 'shape', path: '' });
    });
  });

  describe('duplicate_name', () => {
    it('reports a repeated concept name', () => {
      const doc = base();
      doc.concepts.push({ name: 'Field', type: 'EntityType' });
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'duplicate_name');
      expect(p).toMatchObject({ severity: 'error', path: '/concepts/4/name' });
    });

    it('reports a repeated relationship name within a concept', () => {
      const doc = base();
      concept(doc, 'Well').relationships!.push({ name: 'offshore', verbalizes: ['{Well} is at sea'] });
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'duplicate_name');
      expect(p).toMatchObject({ path: '/concepts/3/relationships/4/name' });
    });

    it('reports a concept named after a built-in', () => {
      const doc = base();
      doc.concepts.push({ name: 'String', type: 'ValueType', extends: ['String'] });
      expect(only(validateBusinessModel({ ontology: doc }).problems, 'duplicate_name')[0].path).toBe('/concepts/4/name');
    });
  });

  describe('unknown_reference', () => {
    it('reports an unknown supertype with the closest name', () => {
      const doc = base();
      doc.concepts.push({ name: 'OilWell', type: 'EntityType', extends: ['Wel'] });
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'unknown_reference');
      expect(p).toMatchObject({ path: '/concepts/4/extends/0', suggestion: 'Well' });
      expect(p.message).toContain('Did you mean "Well"?');
    });

    it('reports an unknown role player', () => {
      const doc = base();
      concept(doc, 'Well').relationships![2].roles = [{ concept: 'Feild' }];
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'unknown_reference');
      expect(p).toMatchObject({ path: '/concepts/3/relationships/2/roles/0/concept', suggestion: 'Field' });
    });

    it('reports an unknown identifying relationship, and accepts an inherited one', () => {
      const doc = base();
      concept(doc, 'Well').identify_by = ['uwii'];
      doc.concepts.push({ name: 'OilWell', type: 'EntityType', extends: ['Well'], identify_by: ['uwi'] });
      const problems = only(validateBusinessModel({ ontology: doc }).problems, 'unknown_reference');
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatchObject({ path: '/concepts/3/identify_by/0', suggestion: 'uwi' });
    });
  });

  describe('bad_extends', () => {
    it('reports an entity type extending a value type', () => {
      const doc = base();
      concept(doc, 'Field').extends = ['Uwi'];
      expect(only(validateBusinessModel({ ontology: doc }).problems, 'bad_extends')[0]).toMatchObject({ path: '/concepts/2/extends/0' });
    });

    it('reports a value type that never reaches a built-in value type', () => {
      const doc = base();
      delete concept(doc, 'Uwi').extends;
      expect(only(validateBusinessModel({ ontology: doc }).problems, 'bad_extends')[0]).toMatchObject({ path: '/concepts/0' });
    });

    it('reports a cycle in extends', () => {
      const doc = base();
      doc.concepts.push({ name: 'A', type: 'EntityType', extends: ['B'] }, { name: 'B', type: 'EntityType', extends: ['A'] });
      const problems = only(validateBusinessModel({ ontology: doc }).problems, 'bad_extends');
      expect(problems).toHaveLength(1);
      expect(problems[0].path).toMatch(/^\/concepts\/(4|5)\/extends\/0$/);
      expect(problems[0].message).toContain('cycle');
    });
  });

  describe('bad_verbalization', () => {
    it('reports a placeholder that names no role', () => {
      const doc = base();
      concept(doc, 'Well').relationships![2].verbalizes = ['{Well} belongs to {Basin}'];
      const problems = validateBusinessModel({ ontology: doc }).problems;
      expect(only(problems, 'bad_verbalization')).toContainEqual(
        expect.objectContaining({ severity: 'error', path: '/concepts/3/relationships/2/verbalizes/0' }),
      );
    });

    it('warns when a role appears in no pattern', () => {
      const doc = base();
      concept(doc, 'Well').relationships![2].verbalizes = ['{Well} belongs somewhere'];
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'bad_verbalization');
      expect(p).toMatchObject({ severity: 'warning', path: '/concepts/3/relationships/2/verbalizes' });
    });

    it('accepts {Concept:role} for a named role', () => {
      const doc = base();
      concept(doc, 'Field').relationships!.push({
        name: 'adjacent_to',
        roles: [{ concept: 'Field', name: 'neighbour' }],
        verbalizes: ['{Field} is next to {Field:neighbour}'],
      });
      expect(validateBusinessModel({ ontology: doc }).problems).toEqual([]);
    });
  });

  describe('ambiguous_role', () => {
    it('reports a second role of the same concept without a name', () => {
      const doc = base();
      concept(doc, 'Field').relationships!.push({
        name: 'adjacent_to',
        roles: [{ concept: 'Field' }],
        verbalizes: ['{Field} is next to {Field}'],
      });
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'ambiguous_role');
      expect(p).toMatchObject({ severity: 'error', path: '/concepts/2/relationships/1/roles/0' });
    });
  });

  describe('bad_multiplicity', () => {
    it('reports OneToOne on a relationship without exactly one additional role', () => {
      const doc = base();
      concept(doc, 'Well').relationships![3].multiplicity = 'OneToOne';
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'bad_multiplicity');
      expect(p).toMatchObject({ severity: 'error', path: '/concepts/3/relationships/3/multiplicity' });
    });
  });

  describe('bad_iri', () => {
    it('reports a QName whose prefix is not declared', () => {
      const doc = base();
      concept(doc, 'Well').iri = 'osdx:Well';
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'bad_iri');
      expect(p).toMatchObject({ path: '/concepts/3/iri', suggestion: 'osdu' });
    });

    it('reports a value that is neither an IRI nor a QName, and accepts a full IRI', () => {
      const doc = base();
      concept(doc, 'Well').iri = 'Well';
      concept(doc, 'Field').iri = 'http://example.com/ns#Field';
      const problems = only(validateBusinessModel({ ontology: doc }).problems, 'bad_iri');
      expect(problems.map((p) => p.path)).toEqual(['/concepts/3/iri']);
    });
  });

  describe('bad_identifier', () => {
    it('reports an identifying relationship that is not binary', () => {
      const doc = base();
      concept(doc, 'Well').identify_by = ['offshore'];
      const [p] = only(validateBusinessModel({ ontology: doc }).problems, 'bad_identifier');
      expect(p).toMatchObject({ severity: 'error', path: '/concepts/3/identify_by/0' });
    });
  });

  describe('unknown_mapping_target', () => {
    it('reports a mapped concept the ontology does not declare', () => {
      const mapping = baseMapping();
      mapping.concept_mappings[0].concept = 'Wel';
      const [p] = only(validateBusinessModel({ ontology: base(), mapping }).problems, 'unknown_mapping_target');
      expect(p).toMatchObject({ severity: 'error', document: 'mapping', path: '/concept_mappings/0/concept', suggestion: 'Well' });
    });

    it('reports an unknown relationship, resolved in the context of the role player', () => {
      const mapping = baseMapping();
      mapping.concept_mappings[0].link_mappings![0].children![1].object_mapping.referent_mappings![0].relationship = 'title';
      const [p] = only(validateBusinessModel({ ontology: base(), mapping }).problems, 'unknown_mapping_target');
      expect(p).toMatchObject({
        severity: 'error',
        path: '/concept_mappings/0/link_mappings/0/children/1/object_mapping/referent_mappings/0/relationship',
      });
      expect(p.message).toContain('"Field" has no relationship "title"');
    });

    it('warns about a dataset.field the semantic model does not have', () => {
      const mapping = baseMapping();
      mapping.concept_mappings[0].object_mappings![0].referent_mappings![0].expression = 'well_master.uwii';
      const [p] = only(validateBusinessModel({ ontology: base(), mapping, semanticModel }).problems, 'unknown_mapping_target');
      expect(p).toMatchObject({
        severity: 'warning',
        path: '/concept_mappings/0/object_mappings/0/referent_mappings/0/expression',
        suggestion: 'uwi',
      });
    });

    it('does not check fields when no semantic model is given', () => {
      const mapping = baseMapping();
      mapping.concept_mappings[0].object_mappings![0].referent_mappings![0].expression = 'nowhere.nothing';
      expect(validateBusinessModel({ ontology: base(), mapping }).problems).toEqual([]);
    });

    it('reports two concept mappings of one concept as duplicate_name', () => {
      const mapping = baseMapping();
      mapping.concept_mappings.push({ concept: 'Well', object_mappings: [{ expression: 'well_master.uwi' }] });
      expect(only(validateBusinessModel({ ontology: base(), mapping }).problems, 'duplicate_name')[0]).toMatchObject({
        document: 'mapping',
        path: '/concept_mappings/1/concept',
      });
    });

    it('reports mapping shape problems', () => {
      const mapping = baseMapping() as unknown as Record<string, unknown>;
      delete mapping.ontology_ref;
      (mapping.concept_mappings as Array<Record<string, unknown>>)[0].object_mappings = [{ concept: 'Well' }];
      const problems = only(validateBusinessModel({ ontology: base(), mapping }).problems, 'shape');
      expect(problems.map((p) => p.path)).toEqual(expect.arrayContaining(['', '/concept_mappings/0/object_mappings/0']));
    });
  });
});

describe('classifyRelationship', () => {
  const concepts = base().concepts;
  const rel = (name: string) => concept(base(), 'Well').relationships!.find((r) => r.name === name)!;

  it('classifies flags, attributes and links', () => {
    expect(classifyRelationship(rel('offshore'), concepts)).toBe('flag');
    expect(classifyRelationship(rel('spud_date'), concepts)).toBe('attribute');
    expect(classifyRelationship(rel('belongs_to'), concepts)).toBe('link');
    expect(classifyRelationship({ roles: [{ concept: 'String' }] }, concepts)).toBe('attribute');
    expect(classifyRelationship({ roles: [{ concept: 'DateTime' }, { concept: 'Field' }] }, concepts)).toBe('link');
    expect(classifyRelationship({ roles: [{ concept: 'Any' }] }, [])).toBe('link');
  });

  it('accepts a map of concept types', () => {
    expect(classifyRelationship({ roles: [{ concept: 'Field' }] }, new Map([['Field', 'EntityType' as const]]))).toBe('link');
  });
});

describe('knectaAnnotations', () => {
  it('reads the knecta: keys and ignores the rest', () => {
    expect(
      knectaAnnotations({
        annotations: {
          'knecta:domain': ' Wells ',
          'knecta:display_name': 'Well',
          'knecta:synonyms': ['borehole', 'bore', 'borehole', 3, ''],
          'knecta:preferred_source': 'well_master',
          'rdfs:label': 'Well',
        },
      }),
    ).toEqual({ domain: 'Wells', displayName: 'Well', synonyms: ['borehole', 'bore'], preferredSource: 'well_master' });
  });

  it('returns empty synonyms when there are no annotations', () => {
    expect(knectaAnnotations({})).toEqual({ synonyms: [] });
    expect(knectaAnnotations({ annotations: { 'knecta:domain': 5 } })).toEqual({ synonyms: [] });
  });
});

describe('expressionFieldRefs', () => {
  it('reads dataset.field references and skips string literals and numbers', () => {
    expect(expressionFieldRefs("EMPLOYEE.EMPLOYEE_ID WHERE ( EMPLOYEE.MANAGER_ID IS NOT NULL AND x.y <> 'a.b' AND 1.5 > 0 )")).toEqual([
      { dataset: 'EMPLOYEE', field: 'EMPLOYEE_ID' },
      { dataset: 'EMPLOYEE', field: 'MANAGER_ID' },
      { dataset: 'x', field: 'y' },
    ]);
    expect(expressionFieldRefs('"Well Master"."Spud Date"')).toEqual([{ dataset: 'Well Master', field: 'Spud Date' }]);
  });

  it('indexes the stored and the bare semantic model shapes', () => {
    expect(indexSemanticModel(semanticModel)?.get('well_master')?.fields.has('spud_dt')).toBe(true);
    expect(indexSemanticModel({ datasets: [{ name: 'A', fields: [{ name: 'B' }] }] })?.get('a')?.fields.get('b')).toBe('B');
    expect(indexSemanticModel(null)).toBeNull();
  });
});

describe('closestName', () => {
  it('suggests only close names', () => {
    expect(closestName('Feild', ['Field', 'Well'])).toBe('Field');
    expect(closestName('Customer', ['Field', 'Well'])).toBeUndefined();
  });
});
