import {
  annotateProblems,
  conceptReferences,
  diffLayers,
  mergeMappings,
  mergeOntology,
  renameConcept,
} from './business-edit';
import { parseIfMatch } from './business-ontology.service';
import type { ConceptMapping, OntologyDocument } from './business.types';

const ontology = (): OntologyDocument => ({
  name: 'Upstream',
  requires: ["COUNT[Field] > 0", "Field.name <> 'Field'"],
  concepts: [
    { name: 'Field', type: 'EntityType' },
    {
      name: 'Well',
      type: 'EntityType',
      extends: ['Asset'],
      requires: ['Well.spud_date <= Well.completion_date', 'Well.field IS NOT NULL'],
      relationships: [
        { name: 'belongs_to', roles: [{ concept: 'Field' }], verbalizes: ['{Well} belongs to {Field}', '{Field:owner} contains {Well}'] },
        { name: 'FieldCode', roles: [{ concept: 'String' }], verbalizes: ['{Well} has {String}'] },
      ],
    },
    { name: 'OilField', type: 'EntityType', extends: ['Field'] },
    { name: 'Asset', type: 'EntityType' },
  ],
});

const mappings = (): ConceptMapping[] => [
  { concept: 'Field', object_mappings: [{ expression: 'fields.id' }] },
  {
    concept: 'Well',
    link_mappings: [
      {
        object_mapping: { referent_mappings: [{ relationship: 'Well.uwi', expression: 'w.uwi' }] },
        children: [{ relationship: 'Well.belongs_to', object_mapping: { concept: 'Field', expression: 'w.field_id' } }],
      },
    ],
  },
];

describe('business edits', () => {
  describe('renameConcept', () => {
    it('rewrites extends, roles, placeholders, rules and mappings, and lists the rewritten concepts', () => {
      const out = renameConcept(ontology(), mappings(), 'Field', 'Reservoir');
      expect(out.ontology.concepts.map((c) => c.name)).toEqual(['Reservoir', 'Well', 'OilField', 'Asset']);
      const well = out.ontology.concepts[1];
      expect(well.relationships![0].roles).toEqual([{ concept: 'Reservoir' }]);
      expect(well.relationships![0].verbalizes).toEqual(['{Well} belongs to {Reservoir}', '{Reservoir:owner} contains {Well}']);
      // A member called "field" and a relationship named FieldCode are not the concept
      expect(well.requires).toEqual(['Well.spud_date <= Well.completion_date', 'Well.field IS NOT NULL']);
      expect(well.relationships![1].name).toBe('FieldCode');
      expect(out.ontology.concepts[2].extends).toEqual(['Reservoir']);
      // Ontology rules: identifiers renamed, string literals untouched
      expect(out.ontology.requires).toEqual(['COUNT[Reservoir] > 0', "Reservoir.name <> 'Field'"]);
      expect(out.mappings[0].concept).toBe('Reservoir');
      expect(out.mappings[1].link_mappings![0].children![0].object_mapping.concept).toBe('Reservoir');
      expect(out.rewritten).toEqual(['OilField', 'Well']);
    });

    it('rewrites qualified relationship names in mappings', () => {
      const out = renameConcept(ontology(), mappings(), 'Well', 'Borehole');
      const lm = out.mappings[1].link_mappings![0];
      expect(out.mappings[1].concept).toBe('Borehole');
      expect(lm.object_mapping.referent_mappings![0].relationship).toBe('Borehole.uwi');
      expect(lm.children![0].relationship).toBe('Borehole.belongs_to');
      expect(out.ontology.concepts[1].requires).toEqual(['Borehole.spud_date <= Borehole.completion_date', 'Borehole.field IS NOT NULL']);
      expect(out.rewritten).toEqual([]);
    });
  });

  describe('conceptReferences', () => {
    it('finds references in other concepts, ontology rules and mappings', () => {
      const refs = conceptReferences(ontology(), mappings(), 'Field');
      expect(refs).toEqual(
        expect.arrayContaining([
          { concept: 'Well', document: 'ontology', path: '/concepts/1/relationships/0/roles/0/concept' },
          { concept: 'Well', document: 'ontology', path: '/concepts/1/relationships/0/verbalizes/0' },
          { concept: 'OilField', document: 'ontology', path: '/concepts/2/extends/0' },
          { document: 'ontology', path: '/requires/0' },
          { concept: 'Well', document: 'mapping', path: '/concept_mappings/1' },
        ]),
      );
    });

    it('finds nothing for an unreferenced concept', () => {
      expect(conceptReferences(ontology(), mappings(), 'OilField')).toEqual([]);
    });
  });

  describe('diffLayers', () => {
    it('reports added, changed (document or mapping) and removed; a rename is a change', () => {
      const before = { concepts: ontology().concepts, mappings: mappings() };
      const renamed = renameConcept(ontology(), mappings(), 'Asset', 'Thing');
      const after = {
        concepts: [...renamed.ontology.concepts.filter((c) => c.name !== 'OilField'), { name: 'Rig', type: 'EntityType' as const }],
        mappings: [{ ...renamed.mappings[0], object_mappings: [{ expression: 'fields.code' }] }, renamed.mappings[1]],
      };
      expect(diffLayers(before, after, { Asset: 'Thing' })).toEqual({
        added: ['Rig'],
        changed: ['Field', 'Well', 'Thing'],
        removed: ['OilField'],
      });
    });

    it('treats empty lists and absent keys as equal', () => {
      const a = { concepts: [{ name: 'X', type: 'EntityType' as const, extends: [] }], mappings: [] };
      const b = { concepts: [{ name: 'X', type: 'EntityType' as const }], mappings: [] };
      expect(diffLayers(a, b)).toEqual({ added: [], changed: [], removed: [] });
    });
  });

  it('mergeOntology keeps the name and order, replaces by name and merges the root', () => {
    const merged = mergeOntology(
      { ...ontology(), prefixes: { a: 'https://a/' }, annotations: { x: 1 } },
      {
        name: 'Other',
        description: 'new',
        prefixes: { b: 'https://b/' },
        annotations: { y: 2 },
        requires: ['COUNT[Field] > 0', 'COUNT[Rig] > 0'],
        concepts: [{ name: 'Rig', type: 'EntityType' }, { name: 'Field', type: 'EntityType', description: 'replaced' }],
      },
    );
    expect(merged.name).toBe('Upstream');
    expect(merged.description).toBe('new');
    expect(merged.prefixes).toEqual({ a: 'https://a/', b: 'https://b/' });
    expect(merged.annotations).toEqual({ x: 1, y: 2 });
    expect(merged.requires).toEqual(["COUNT[Field] > 0", "Field.name <> 'Field'", 'COUNT[Rig] > 0']);
    expect(merged.concepts.map((c) => c.name)).toEqual(['Field', 'Well', 'OilField', 'Asset', 'Rig']);
    expect(merged.concepts[0].description).toBe('replaced');
    expect(mergeMappings(mappings(), [{ concept: 'Rig', object_mappings: [{ expression: 'r.id' }] }]).map((m) => m.concept)).toEqual(['Field', 'Well', 'Rig']);
  });

  it('annotateProblems adds the concept and its relative path', () => {
    const out = annotateProblems(
      [
        { severity: 'error', code: 'unknown_reference', message: 'x', path: '/concepts/1/extends/0', document: 'ontology' },
        { severity: 'warning', code: 'unknown_mapping_target', message: 'y', path: '/concept_mappings/0/object_mappings/0', document: 'mapping' },
        { severity: 'error', code: 'shape', message: 'z', path: '/requires/0', document: 'ontology' },
      ],
      ontology(),
      mappings(),
    );
    expect(out[0]).toMatchObject({ concept: 'Well', conceptPath: '/extends/0' });
    expect(out[1]).toMatchObject({ concept: 'Field', conceptPath: '/object_mappings/0' });
    expect(out[2].concept).toBeUndefined();
  });

  it('parseIfMatch reads 3, "3" and W/"3"', () => {
    expect(parseIfMatch(undefined)).toBeUndefined();
    expect(parseIfMatch('3')).toBe(3);
    expect(parseIfMatch('"3"')).toBe(3);
    expect(parseIfMatch('W/"12"')).toBe(12);
    expect(() => parseIfMatch('abc')).toThrow('If-Match');
  });
});
