import type { ConceptDocument, ConceptMapping, OntologyDocument } from '../../src/ontologies/business/business.types';

/**
 * A small business layer for the slice tests (BO.7). It has every shape the
 * slices must handle:
 * - a three-role relationship (`Supply.agreement`: Supply, Company, Field)
 * - a loop (`Well.parent_well`, role `parent`)
 * - a flag (`Well.is_active`)
 * - a concept with two parents (`Equipment` is a kind of `Asset` and `Tracked`)
 * - a concept with no link (`Lonely`, no domain)
 * - a fan-out of 20 (`Pump01`..`Pump20` each `located_at` `Site`)
 * - an inherited link (`Well` is a kind of `Asset`, which is `owned_by` `Company`)
 * - a calculated concept (`ProductiveWell`) and a value type (`Depth`)
 */
const pumps: ConceptDocument[] = Array.from({ length: 20 }, (_, i) => {
  const name = `Pump${String(i + 1).padStart(2, '0')}`;
  return {
    name,
    type: 'EntityType',
    description: `Pump number ${i + 1}.`,
    extends: ['Equipment'],
    annotations: { 'knecta:domain': 'Operations' },
    relationships: [{ name: 'located_at', roles: [{ concept: 'Site' }], multiplicity: 'ManyToOne', verbalizes: [`{${name}} is located at {Site}`] }],
  };
});

export const SMALL_BUSINESS_ONTOLOGY: OntologyDocument = {
  name: 'Small',
  concepts: [
    {
      name: 'Asset',
      type: 'EntityType',
      description: 'Anything the company owns.',
      annotations: { 'knecta:domain': 'Operations' },
      relationships: [{ name: 'owned_by', roles: [{ concept: 'Company' }], multiplicity: 'ManyToOne', verbalizes: ['{Asset} is owned by {Company}'] }],
    },
    { name: 'Tracked', type: 'EntityType', description: 'Something with a serial number.', annotations: { 'knecta:domain': 'Operations' } },
    {
      name: 'Equipment',
      type: 'EntityType',
      description: 'A machine.',
      extends: ['Asset', 'Tracked'],
      annotations: { 'knecta:domain': 'Operations', 'knecta:synonyms': ['Machinery'] },
    },
    { name: 'Site', type: 'EntityType', description: 'A place.', annotations: { 'knecta:domain': 'Operations', 'knecta:display_name': 'Site' } },
    ...pumps,
    { name: 'Depth', type: 'ValueType', description: 'A measured depth.' },
    {
      name: 'Well',
      type: 'EntityType',
      description: 'W'.repeat(400),
      extends: ['Asset'],
      annotations: { 'knecta:domain': 'Wells', 'knecta:display_name': 'Oil well', 'knecta:synonyms': ['Borehole'] },
      relationships: [
        { name: 'depth', roles: [{ concept: 'Depth' }], verbalizes: ['{Well} has {Depth}'] },
        { name: 'name', roles: [{ concept: 'String' }], verbalizes: ['{Well} is named {String}'] },
        { name: 'is_active', verbalizes: ['{Well} is active'] },
        { name: 'belongs_to', roles: [{ concept: 'Field' }], multiplicity: 'ManyToOne', verbalizes: ['{Well} belongs to {Field}'] },
        { name: 'parent_well', roles: [{ concept: 'Well', name: 'parent' }], multiplicity: 'ManyToOne', verbalizes: ['{Well} branches from {Well:parent}'] },
      ],
    },
    {
      name: 'ProductiveWell',
      type: 'EntityType',
      description: 'A well that produced last month.',
      extends: ['Well'],
      derived_by: ['Well.is_active'],
      annotations: { 'knecta:domain': 'Wells' },
    },
    { name: 'Field', type: 'EntityType', description: 'An oil field.', annotations: { 'knecta:domain': 'Wells' } },
    { name: 'Company', type: 'EntityType', description: 'A business.', annotations: { 'knecta:domain': 'Commercial' } },
    {
      name: 'Supply',
      type: 'EntityType',
      description: 'A supply agreement.',
      annotations: { 'knecta:domain': 'Commercial' },
      relationships: [
        {
          name: 'agreement',
          roles: [{ concept: 'Company', name: 'supplier' }, { concept: 'Field', name: 'field' }],
          verbalizes: ['{Supply} binds {Company:supplier} to supply {Field:field}'],
        },
      ],
    },
    {
      name: 'Lonely',
      type: 'EntityType',
      description: 'A concept nothing links to.',
      relationships: [{ name: 'code', roles: [{ concept: 'String' }], verbalizes: ['{Lonely} has code {String}'] }],
    },
  ],
};

export const SMALL_BUSINESS_MAPPINGS: ConceptMapping[] = [
  {
    concept: 'Well',
    object_mappings: [{ expression: 'well_master.uwi' }],
    link_mappings: [
      { relationship: 'depth', object_mapping: { expression: 'well_master.depth' } },
      { relationship: 'name', object_mapping: { expression: 'well_master.name' } },
      { relationship: 'belongs_to', object_mapping: { expression: 'well_master.field_id' } },
      { relationship: 'parent_well', object_mapping: { expression: 'well_master.parent_uwi' } },
    ],
  },
  { concept: 'Field', object_mappings: [{ expression: 'fields.id' }] },
  { concept: 'Company', object_mappings: [{ expression: 'companies.id' }, { expression: 'vendors.id' }] },
];
