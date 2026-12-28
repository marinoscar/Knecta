/**
 * Concept details in the shape of `GET /business/concepts/:name` (BO.4 with
 * the status of BO.6), for the concept drawer (BO.10): a well-connected
 * "Well" with a flag, inherited relationships, rules and each data status,
 * and an unconnected "WeatherReading" with a 6,000-character description.
 */
import type { ConceptDetail, ConceptMappingResponse, ConceptRelationshipView } from '../../services/businessOntology';

const rel = (r: Partial<ConceptRelationshipView> & { name: string; kind: ConceptRelationshipView['kind'] }, owner = 'Well'): ConceptRelationshipView => ({
  key: `${owner}.${r.name}`,
  concepts: [],
  verbalizes: [],
  multiplicity: null,
  calculated: false,
  status: 'mapped',
  statusReason: null,
  ...r,
});

const PARAGRAPH =
  'A measurement of wind speed, wave height, air temperature or visibility at a site, taken by a station on the site or bought from a weather provider. ';

/** Exactly 6,000 characters, in paragraphs. */
export const LONG_6000 = (() => {
  const paragraphs: string[] = [];
  while (paragraphs.join('\n\n').length < 6000) paragraphs.push(PARAGRAPH.repeat(5).trim());
  return paragraphs.join('\n\n').slice(0, 6000);
})();

export const wellDetail: ConceptDetail = {
  name: 'Well',
  type: 'EntityType',
  version: 3,
  origin: 'user',
  reviewStatus: 'reviewed',
  displayName: 'Well',
  domain: 'Wells',
  synonyms: ['borehole', 'producer'],
  calculated: false,
  document: {
    name: 'Well',
    type: 'EntityType',
    description: 'A hole drilled into the earth to find or produce oil, gas or water.',
    extends: ['Asset'],
    identify_by: ['uwi'],
    requires: ['Well.spud_date <= Well.completion_date', 'TotalDepth > 0', 'Well.status != null'],
    iri: 'osdu:Well',
    relationships: [
      { name: 'uwi', roles: [{ concept: 'Uwi' }], multiplicity: 'OneToOne', verbalizes: ['{Well} is identified by {Uwi}'] },
      { name: 'spud_date', roles: [{ concept: 'SpudDate' }], multiplicity: 'ManyToOne', verbalizes: ['{Well} was spudded on {SpudDate}'] },
      { name: 'status', roles: [{ concept: 'WellStatus' }], multiplicity: 'ManyToOne', verbalizes: ['{Well} has {WellStatus}'] },
      { name: 'depth', roles: [{ concept: 'Decimal' }], verbalizes: ['{Well} reaches {Decimal}'] },
      { name: 'is_offshore', verbalizes: ['{Well} is offshore'] },
      { name: 'belongs_to', roles: [{ concept: 'Field' }], multiplicity: 'ManyToOne', verbalizes: ['{Well} belongs to {Field}', '{Field} has {Well}'] },
      {
        name: 'drilled_by',
        roles: [{ concept: 'Operator' }, { concept: 'Rig' }],
        verbalizes: ['{Well} is drilled by {Operator} with {Rig}'],
        requires: ['Rig.active = true'],
      },
      { name: 'neighbour_of', roles: [{ concept: 'Well', name: 'neighbour' }], verbalizes: ['{Well} is near {Well:neighbour}'], derived_by: ['distance(Well, neighbour) < 1km'] },
    ],
  },
  attributes: [
    rel({ name: 'uwi', kind: 'attribute', concepts: ['Uwi'], multiplicity: 'OneToOne', verbalizes: ['{Well} is identified by {Uwi}'] }),
    rel({ name: 'spud_date', kind: 'attribute', concepts: ['SpudDate'], multiplicity: 'ManyToOne', verbalizes: ['{Well} was spudded on {SpudDate}'], status: 'partial', statusReason: 'unknown_field' }),
    rel({ name: 'status', kind: 'attribute', concepts: ['WellStatus'], multiplicity: 'ManyToOne', verbalizes: ['{Well} has {WellStatus}'] }),
    rel({ name: 'depth', kind: 'attribute', concepts: ['Decimal'], verbalizes: ['{Well} reaches {Decimal}'], status: 'partial', statusReason: 'unknown_dataset' }),
  ],
  flags: [rel({ name: 'is_offshore', kind: 'flag', verbalizes: ['{Well} is offshore'], status: 'none', statusReason: 'no_link_mapping' })],
  links: [
    rel({ name: 'belongs_to', kind: 'link', concepts: ['Field'], multiplicity: 'ManyToOne', verbalizes: ['{Well} belongs to {Field}', '{Field} has {Well}'] }),
    rel({ name: 'drilled_by', kind: 'link', concepts: ['Operator', 'Rig'], verbalizes: ['{Well} is drilled by {Operator} with {Rig}'], status: 'conflicting', statusReason: 'several_sources' }),
    rel({ name: 'neighbour_of', kind: 'link', concepts: ['Well'], verbalizes: ['{Well} is near {Well:neighbour}'], calculated: true, status: null }),
  ],
  rules: ['Well.spud_date <= Well.completion_date', 'TotalDepth > 0', 'Well.status != null'],
  kindOf: ['Asset'],
  subtypes: ['OffshoreWell'],
  inherited: [
    { ...rel({ name: 'owned_by', kind: 'link', concepts: ['Company'], multiplicity: 'ManyToOne', verbalizes: ['{Asset} is owned by {Company}'] }, 'Asset'), owner: 'Asset' },
    { ...rel({ name: 'asset_code', kind: 'attribute', concepts: ['String'], verbalizes: ['{Asset} has {String}'] }, 'Asset'), owner: 'Asset' },
  ],
  referencedBy: ['Field', 'OffshoreWell', 'ProductionVolume'],
  hasMapping: true,
  updatedAt: '2026-12-01T00:00:00Z',
  status: 'partial',
  statusReason: 'unmapped_members',
  statusReasons: ['unmapped_members'],
  sources: [{ dataset: 'well_master', via: ['object'], known: true }],
};

export const wellMapping: ConceptMappingResponse = {
  concept: 'Well',
  version: 3,
  mapping: {
    concept: 'Well',
    object_mappings: [{ referent_mappings: [{ relationship: 'uwi', expression: 'well_master.uwi' }] }],
    link_mappings: [
      {
        object_mapping: { referent_mappings: [{ relationship: 'uwi', expression: 'well_master.uwi' }] },
        children: [
          { relationship: 'spud_date', object_mapping: { concept: 'SpudDate', expression: 'well_master.spud_dt' } },
          { relationship: 'status', object_mapping: { concept: 'WellStatus', expression: 'well_master.status_cd' } },
          { relationship: 'belongs_to', object_mapping: { concept: 'Field', referent_mappings: [{ relationship: 'field_id', expression: 'well_master.field_id' }] } },
          {
            relationship: 'drilled_by',
            object_mapping: { referent_mappings: [{ relationship: 'operator', expression: 'drill_jobs.operator_id' }, { relationship: 'rig', expression: 'drill_jobs.rig_id' }] },
          },
        ],
      },
    ],
  },
};

const contractRel = (name: string, kind: 'attribute' | 'link', concept: string, sentence: string) =>
  rel({ name, kind, concepts: [concept], multiplicity: 'ManyToOne', verbalizes: [sentence], status: 'none', statusReason: 'no_link_mapping' }, 'SupplierContract');

/** A concept of an ontology that has a semantic model, with nothing mapped (#1256). */
export const contractDetail: ConceptDetail = {
  name: 'SupplierContract',
  type: 'EntityType',
  version: 2,
  origin: 'user',
  reviewStatus: 'reviewed',
  displayName: 'Supplier contract',
  domain: 'Purchasing',
  synonyms: [],
  calculated: false,
  document: { name: 'SupplierContract', type: 'EntityType', description: 'The terms agreed with a supplier.', identify_by: ['contract_number'] },
  attributes: [
    contractRel('contract_number', 'attribute', 'ContractNumber', '{SupplierContract} is identified by {ContractNumber}'),
    contractRel('contract_start_date', 'attribute', 'Date', '{SupplierContract} starts on {Date}'),
    contractRel('contract_end_date', 'attribute', 'Date', '{SupplierContract} ends on {Date}'),
    contractRel('payment_terms_in_days', 'attribute', 'Integer', '{SupplierContract} is paid in {Integer}'),
    contractRel('contract_value', 'attribute', 'Decimal', '{SupplierContract} is worth {Decimal}'),
  ],
  flags: [],
  links: [
    contractRel('signed_with', 'link', 'Supplier', '{SupplierContract} is signed with {Supplier}'),
    contractRel('covers', 'link', 'Product', '{SupplierContract} covers {Product}'),
  ],
  rules: [],
  kindOf: [],
  subtypes: [],
  inherited: [],
  referencedBy: [],
  hasMapping: false,
  updatedAt: '2026-12-01T00:00:00Z',
  status: 'none',
  statusReason: 'no_object_mapping',
  statusReasons: ['no_object_mapping'],
  sources: [],
};

export const contractMapping: ConceptMappingResponse = { concept: 'SupplierContract', version: 2, mapping: null };

/** Value types of the attributes above. */
export const valueTypeDetails: Record<string, Partial<ConceptDetail>> = {
  Uwi: { name: 'Uwi', type: 'ValueType', displayName: 'Unique well identifier', kindOf: ['String'] },
  SpudDate: { name: 'SpudDate', type: 'ValueType', displayName: 'Spud date', kindOf: ['Date'] },
  ContractNumber: { name: 'ContractNumber', type: 'ValueType', displayName: 'Contract number', kindOf: ['String'] },
  WellStatus: { name: 'WellStatus', type: 'ValueType', displayName: null, kindOf: ['String'] },
};

export const weatherDetail: ConceptDetail = {
  name: 'WeatherReading',
  type: 'EntityType',
  version: 1,
  origin: 'seeded',
  reviewStatus: 'draft',
  displayName: 'Weather Reading',
  domain: 'HSE',
  synonyms: ['met reading'],
  calculated: false,
  document: { name: 'WeatherReading', type: 'EntityType', description: LONG_6000, relationships: [{ name: 'wind_speed', roles: [{ concept: 'Decimal' }], verbalizes: ['{WeatherReading} has {Decimal}'] }] },
  attributes: [rel({ name: 'wind_speed', kind: 'attribute', concepts: ['Decimal'], verbalizes: ['{WeatherReading} has {Decimal}'] }, 'WeatherReading')],
  flags: [],
  links: [],
  rules: [],
  kindOf: [],
  subtypes: [],
  inherited: [],
  referencedBy: [],
  hasMapping: false,
  updatedAt: '2026-12-01T00:00:00Z',
  status: 'none',
  statusReason: 'no_object_mapping',
  statusReasons: ['no_object_mapping'],
  sources: [],
};

export const weatherMapping: ConceptMappingResponse = { concept: 'WeatherReading', version: 1, mapping: null };
