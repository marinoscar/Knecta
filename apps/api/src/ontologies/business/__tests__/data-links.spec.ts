/** The data links of a file against the semantic model of an ontology, and the facts of an export (OSL.8). */
import { chooseDataLinks, conceptsLosingData, dataLinkReport, judgeMappings, linksLeftOut, workbookModelFacts } from '../data-links';
import { exportAnnotation, mappingExtension, mappingFacts, takeExportFacts, withExportAnnotation } from '../file-facts';
import type { ConceptDocument, ConceptMapping } from '../business.types';

const model = {
  semantic_model: [
    {
      name: 'ventas',
      datasets: [
        { name: 'customers', fields: [{ name: 'id' }, { name: 'name' }] },
        { name: 'stores', fields: [{ name: 'id' }] },
      ],
    },
  ],
};

const concepts: ConceptDocument[] = [
  { name: 'Customer', type: 'EntityType', identify_by: ['code'] } as ConceptDocument,
  { name: 'String', type: 'ValueType' } as ConceptDocument,
];

const mapping = (table: string, key: string, field: string): ConceptMapping =>
  ({
    concept: 'Customer',
    object_mappings: [{ concept: 'Customer', referent_mappings: [{ expression: `${table}.${key}` }] }],
    link_mappings: [{ relationship: 'Customer.full_name', object_mapping: { concept: 'String', expression: `${table}.${field}` } }],
  }) as ConceptMapping;

const judge = (m: ConceptMapping, semanticModel: unknown = model) => judgeMappings({ mappings: [m], semanticModel, concepts });

describe('judgeMappings', () => {
  it('keeps the links the model has', () => {
    const { mappings, links } = judge(mapping('customers', 'id', 'name'));
    expect(links.map((l) => [l.kind, l.reason])).toEqual([['table', null], ['field', null]]);
    expect(mappings).toEqual([mapping('customers', 'id', 'name')]);
  });

  it('leaves out one attribute link and keeps the concept', () => {
    const { mappings, links } = judge(mapping('customers', 'id', 'nickname'));
    expect(links.map((l) => l.reason)).toEqual([null, 'unknown_field']);
    expect(mappings[0]).not.toHaveProperty('link_mappings');
    expect(mappings[0].object_mappings).toBeDefined();
  });

  it.each([
    ['a table the model lacks', mapping('clients', 'id', 'name'), 'unknown_table'],
    ['a key the model lacks', mapping('customers', 'code', 'name'), 'unknown_field'],
  ])('leaves out every link of a concept with %s', (_what, given, reason) => {
    const { mappings, links } = judge(given);
    expect(mappings).toEqual([]);
    expect(links.every((l) => l.reason !== null)).toBe(true);
    expect(links[0].reason).toBe(reason);
  });

  it('leaves out every link without a model', () => {
    const { mappings, links } = judge(mapping('customers', 'id', 'name'), null);
    expect(mappings).toEqual([]);
    expect(links.map((l) => l.reason)).toEqual(['no_model', 'no_model']);
  });

  it('keeps attributes read where an Ossie link mapping finds its own subject, and no others', () => {
    const elsewhere = (attribute: string) =>
      ({
        ...mapping('customers', 'id', 'name'),
        link_mappings: [
          { object_mapping: { concept: 'Customer', expression: 'stores.id' }, children: [{ relationship: 'full_name', object_mapping: { concept: 'String', expression: attribute } }] },
        ],
      }) as ConceptMapping;
    expect(judge(elsewhere('stores.id')).links.map((l) => l.reason)).toEqual([null, null]);
    expect(judge(elsewhere('orders.id')).links.map((l) => l.reason)).toEqual(['several_tables', 'several_tables']);
  });

  it('gives back a mapping that is not shaped like one, for the validator', () => {
    const odd = { concept: 'Customer', object_mappings: 'no' } as unknown as ConceptMapping;
    expect(judge(odd)).toEqual({ mappings: [odd], links: [] });
  });
});

describe('the report and the choice', () => {
  const here = { id: 'm1', name: 'Ventas', version: 3, hidden: false };
  const links = judge(mapping('customers', 'id', 'nickname')).links;

  it.each([
    ['m1', here, 'same'],
    ['m2', here, 'other'],
    [null, here, 'unknown'],
    ['m1', null, 'no_model'],
  ] as const)('tells the state of a file of model %s', (id, to, state) => {
    expect(dataLinkReport({ file: { id, name: null, version: null }, here: to, links }).state).toBe(state);
  });

  it('counts, lists what does not fit, and says nothing of a hidden model', () => {
    const report = dataLinkReport({ file: null, here: { ...here, hidden: true }, links });
    expect(report).toMatchObject({ here: { hidden: true }, concepts: 1, links: 2, fit: 1, notFitting: [{ reason: 'unknown_field' }] });
    expect(JSON.stringify(report)).not.toContain('Ventas');
    expect(linksLeftOut(report, 'use_fitting')).toBe(1);
    expect(linksLeftOut(report, 'leave_out')).toBe(2);
    expect(dataLinkReport({ file: null, here, links: [] }).state).toBe('none_in_file');
  });

  it('leaves the links of another model out unless asked', () => {
    expect(chooseDataLinks(undefined, 'm2', 'm1')).toBe('leave_out');
    expect(chooseDataLinks(undefined, 'm1', 'm1')).toBe('use_fitting');
    expect(chooseDataLinks(undefined, null, 'm1')).toBe('use_fitting');
    expect(chooseDataLinks('use_fitting', 'm2', 'm1')).toBe('use_fitting');
  });

  it('reads the model a workbook names', () => {
    expect(workbookModelFacts({})).toBeNull();
    expect(workbookModelFacts({ semantic_model_id: 'm1', semantic_model_name: 'Ventas', semantic_model_version: 'x' })).toEqual({
      id: 'm1',
      name: 'Ventas',
      version: null,
    });
  });

  it('names the concepts with data that a write removes, following renames', () => {
    const stored = { mappings: [{ concept: 'Customer' }, { concept: 'Store' }] as ConceptMapping[] };
    expect(conceptsLosingData(stored, [{ name: 'Client' } as ConceptDocument], { Customer: 'Client' })).toEqual(['Store']);
  });
});

describe('the facts of an export', () => {
  const facts = exportAnnotation('o1', 4, new Date('2026-12-30T10:00:00.000Z'));

  it('are taken out of an ontology document, leaving the rest', () => {
    const document: { name: string; annotations?: Record<string, unknown> } = { name: 'Ventas', annotations: { 'other:tool': 'kept' } };
    const exported = withExportAnnotation(document, facts);
    expect(takeExportFacts(exported)).toEqual({
      document,
      facts: { ontologyId: 'o1', layerVersion: 4, exportedAt: '2026-12-30T10:00:00.000Z' },
    });
    expect(takeExportFacts(withExportAnnotation<{ name: string; annotations?: Record<string, unknown> }>({ name: 'Ventas' }, facts)).document).toEqual({ name: 'Ventas' });
    expect(takeExportFacts(document)).toEqual({ document, facts: null });
  });

  it('are read from a mapping document, with the model when it names one', () => {
    const mapping = { nonportable_extensions: [mappingExtension(facts, { id: 'm1', name: 'Ventas', version: 2 })] };
    expect(mappingFacts(mapping)).toMatchObject({ export: { ontologyId: 'o1' }, model: { id: 'm1', name: 'Ventas', version: 2 } });
    expect(mappingFacts({ nonportable_extensions: [mappingExtension(facts, null)] }).model).toBeNull();
    expect(mappingFacts({})).toEqual({ export: null, model: null });
  });
});
