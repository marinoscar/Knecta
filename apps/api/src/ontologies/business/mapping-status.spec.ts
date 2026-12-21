import { deriveStatus, MAPPING_STATUS_LABELS } from './mapping-status';
import { indexSemanticModel } from './business-expressions';
import type { ConceptDocument, ConceptMapping } from './business.types';

const model = {
  semantic_model: [
    {
      datasets: [
        { name: 'well_master', fields: [{ name: 'uwi' }, { name: 'spud_dt' }, { name: 'field_id' }, { name: 'offshore' }] },
        { name: 'well_header', fields: [{ name: 'uwi' }] },
        { name: 'fields', fields: [{ name: 'id' }] },
      ],
    },
  ],
};

const field: ConceptDocument = { name: 'Field', type: 'EntityType' };
const uwi: ConceptDocument = { name: 'Uwi', type: 'ValueType', extends: ['String'] };

function well(extra: Partial<ConceptDocument> = {}): ConceptDocument {
  return {
    name: 'Well',
    type: 'EntityType',
    identify_by: ['uwi'],
    relationships: [
      { name: 'uwi', roles: [{ concept: 'Uwi' }], multiplicity: 'OneToOne', verbalizes: ['{Well} is identified by {Uwi}'] },
      { name: 'spud_date', roles: [{ concept: 'Date' }], verbalizes: ['{Well} was spudded on {Date}'] },
      { name: 'belongs_to', roles: [{ concept: 'Field' }], verbalizes: ['{Well} belongs to {Field}'] },
      { name: 'offshore', verbalizes: ['{Well} is offshore'] },
    ],
    ...extra,
  };
}
const concepts = (w: ConceptDocument) => [w, field, uwi];

const objectMapping = (expr = 'well_master.uwi') => ({ referent_mappings: [{ relationship: 'uwi', expression: expr }] });

function fullMapping(overrides: Partial<ConceptMapping> = {}): ConceptMapping {
  return {
    concept: 'Well',
    object_mappings: [objectMapping()],
    link_mappings: [
      {
        object_mapping: objectMapping(),
        children: [
          { relationship: 'spud_date', object_mapping: { concept: 'Date', expression: 'well_master.spud_dt' } },
          {
            relationship: 'Well.belongs_to',
            object_mapping: { concept: 'Field', referent_mappings: [{ relationship: 'id', expression: 'well_master.field_id' }] },
          },
        ],
      },
    ],
    ...overrides,
  };
}

const rel = (s: ReturnType<typeof deriveStatus>, name: string) => s.relationships.find((r) => r.name === name)!;

describe('deriveStatus (epic 4.5)', () => {
  it('has a label for every status', () => {
    expect(MAPPING_STATUS_LABELS).toEqual({ none: 'No data yet', partial: 'Partly mapped', conflicting: 'Sources disagree', mapped: 'Mapped' });
  });

  it('mapped: every attribute and link is mapped and every reference exists (qualified names count)', () => {
    const s = deriveStatus(well(), fullMapping(), model, concepts(well()));
    expect(s).toMatchObject({ status: 'mapped', reason: null, reasons: [] });
    expect(rel(s, 'uwi')).toMatchObject({ status: 'mapped', kind: 'attribute' });
    expect(rel(s, 'belongs_to')).toMatchObject({ status: 'mapped', kind: 'link' });
    // An unmapped flag has no data but does not make the concept partial.
    expect(rel(s, 'offshore')).toMatchObject({ status: 'none', reason: 'no_link_mapping', kind: 'flag' });
    expect(s.sources).toEqual([{ dataset: 'well_master', via: ['uwi', 'spud_date', 'belongs_to'], known: true }]);
  });

  it('none / no_object_mapping: no concept mapping at all', () => {
    const s = deriveStatus(well(), null, model, concepts(well()));
    expect(s).toMatchObject({ status: 'none', reason: 'no_object_mapping' });
    expect(rel(s, 'belongs_to')).toMatchObject({ status: 'none', reason: 'no_link_mapping' });
    expect(s.sources).toEqual([]);
  });

  it('none / no_object_mapping: link mappings only', () => {
    const m = fullMapping();
    delete m.object_mappings;
    const s = deriveStatus(well(), m, model, concepts(well()));
    expect(s).toMatchObject({ status: 'none', reason: 'no_object_mapping' });
    expect(rel(s, 'spud_date').status).toBe('mapped');
  });

  it('partial / unmapped_members: a link without a link mapping', () => {
    const m = fullMapping();
    m.link_mappings![0].children = m.link_mappings![0].children!.slice(0, 1);
    const s = deriveStatus(well(), m, model, concepts(well()));
    expect(s).toMatchObject({ status: 'partial', reason: 'unmapped_members', reasons: ['unmapped_members'] });
    expect(rel(s, 'belongs_to')).toMatchObject({ status: 'none', reason: 'no_link_mapping' });
  });

  it('partial / unknown_dataset: an expression names a dataset the model lacks', () => {
    const m = fullMapping();
    m.link_mappings![0].children![0].object_mapping.expression = 'well_mastr.spud_dt';
    const s = deriveStatus(well(), m, model, concepts(well()));
    expect(s).toMatchObject({ status: 'partial', reason: 'unknown_dataset' });
    expect(rel(s, 'spud_date')).toMatchObject({ status: 'partial', reason: 'unknown_dataset' });
    expect(rel(s, 'uwi').status).toBe('mapped');
    expect(s.sources.find((x) => x.dataset === 'well_mastr')).toMatchObject({ known: false });
  });

  it('partial / unknown_field: an expression names a field the dataset lacks', () => {
    const m = fullMapping({ object_mappings: [objectMapping('well_master.uwi_code')] });
    const s = deriveStatus(well(), m, model, concepts(well()));
    expect(s).toMatchObject({ status: 'partial', reason: 'unknown_field', reasons: ['unknown_field'] });
    expect(rel(s, 'uwi')).toMatchObject({ status: 'partial', reason: 'unknown_field' });
  });

  it('lists every reason, most important first', () => {
    const m = fullMapping({ object_mappings: [objectMapping('nowhere.uwi')] });
    m.link_mappings![0].children = [{ relationship: 'spud_date', object_mapping: { expression: 'well_master.spud' } }];
    const s = deriveStatus(well(), m, model, concepts(well()));
    expect(s.reasons).toEqual(['unknown_dataset', 'unknown_field', 'unmapped_members']);
    expect(s.reason).toBe('unknown_dataset');
  });

  it('conflicting / several_sources: object mappings on different datasets', () => {
    const m = fullMapping({ object_mappings: [objectMapping('well_master.uwi'), objectMapping('well_header.uwi')] });
    const s = deriveStatus(well(), m, model, concepts(well()));
    expect(s).toMatchObject({ status: 'conflicting', reason: 'several_sources' });
  });

  it('knecta:preferred_source naming one of the datasets resolves the conflict', () => {
    const w = well({ annotations: { 'knecta:preferred_source': 'WELL_HEADER' } });
    const m = fullMapping({ object_mappings: [objectMapping('well_master.uwi'), objectMapping('well_header.uwi')] });
    expect(deriveStatus(w, m, model, concepts(w)).status).toBe('mapped');
    const other = well({ annotations: { 'knecta:preferred_source': 'fields' } });
    expect(deriveStatus(other, m, model, concepts(other)).status).toBe('conflicting');
  });

  it('two object mappings on the same dataset do not conflict', () => {
    const m = fullMapping({ object_mappings: [objectMapping('well_master.uwi'), objectMapping("well_master.uwi WHERE well_master.offshore = 'Y'")] });
    expect(deriveStatus(well(), m, model, concepts(well())).status).toBe('mapped');
  });

  it('value types and calculated concepts take no status', () => {
    expect(deriveStatus(uwi, null, model)).toMatchObject({ status: null, reason: null, reasons: [] });
    const calc = well({ derived_by: ['EXISTS ( Well.uwi )'] });
    const s = deriveStatus(calc, null, model, concepts(calc));
    expect(s.status).toBeNull();
    expect(s.relationships.every((r) => r.status === null)).toBe(true);
  });

  it('a calculated relationship takes no status and is not an unmapped member', () => {
    const w = well();
    w.relationships![2] = { ...w.relationships![2], derived_by: ['Well.uwi.field'] };
    const m = fullMapping();
    m.link_mappings![0].children = m.link_mappings![0].children!.slice(0, 1);
    const s = deriveStatus(w, m, model, concepts(w));
    expect(rel(s, 'belongs_to')).toMatchObject({ status: null, reason: null });
    expect(s.status).toBe('mapped');
  });

  it('without a semantic model the dataset and field checks do not run', () => {
    const m = fullMapping({ object_mappings: [objectMapping('nowhere.uwi')] });
    expect(deriveStatus(well(), m, null, concepts(well())).status).toBe('mapped');
  });

  it('accepts a prebuilt semantic model index', () => {
    const m = fullMapping({ object_mappings: [objectMapping('well_master.nope')] });
    expect(deriveStatus(well(), m, indexSemanticModel(model), concepts(well())).reason).toBe('unknown_field');
  });
});

describe('describeConcept returns the derived status (GET /concepts/:name)', () => {
  // Imported here to keep the pure tests above free of Nest.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { describeConcept } = require('./business-ontology-read.service');

  it('adds status, reasons, sources and per-relationship status', () => {
    const m = fullMapping();
    m.link_mappings![0].children = m.link_mappings![0].children!.slice(0, 1);
    const w = well();
    const layer = {
      ontology: { id: 'o', name: 'o', description: null, semanticModelName: 'm', semanticModel: model },
      model: null,
      document: { name: 'o', concepts: concepts(w) },
      concepts: [],
      mappings: [m],
    };
    const stored = { id: 'c', name: 'Well', version: 1, origin: 'user', reviewStatus: 'draft', position: 0, updatedAt: new Date(0), document: w, mapping: m };
    const detail = describeConcept(layer, stored);
    expect(detail).toMatchObject({ status: 'partial', statusReason: 'unmapped_members', statusReasons: ['unmapped_members'] });
    expect(detail.sources).toEqual([{ dataset: 'well_master', via: ['uwi', 'spud_date'], known: true }]);
    expect(detail.links[0]).toMatchObject({ name: 'belongs_to', status: 'none', statusReason: 'no_link_mapping' });
    expect(detail.attributes.map((a: { status: string }) => a.status)).toEqual(['mapped', 'mapped']);
    expect(detail.flags[0]).toMatchObject({ status: 'none' });
  });
});
