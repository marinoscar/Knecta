import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { buildOsiModel } from '../../benchmarks/packs/knecta-fixture/osi-model';
import {
  composedConcept,
  composeEdit,
  ComposeInvalid,
  composeNew,
  layerContext,
  LayerDraft,
  type ComposeBody,
  type ComposedConcept,
  type Composition,
} from './business-compose';
import { seedBusinessModel } from './business-seed';
import { validateBusinessModel } from './business-validator';
import type { ConceptDocument, ConceptMapping, MappingDocument, OntologyDocument } from './business.types';

interface Layer {
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
}

const read = (path: string) => load(readFileSync(path, 'utf8')) as any;
const FIXTURES = join(__dirname, '../../../test/fixtures/ossie');
const ossie = (name: string): Layer => ({
  ontology: read(join(FIXTURES, `${name}.ontology.yaml`)),
  mappings: (read(join(FIXTURES, `${name}.mapping.yaml`)) as MappingDocument).concept_mappings ?? [],
});
const seeded = (semanticModel: unknown): Layer => {
  const { ontology, mapping } = seedBusinessModel({ ontologyName: 'Ventas', semanticModel, semanticModelName: 'ventas' } as any);
  return { ontology, mappings: mapping.concept_mappings ?? [] };
};
const adventureWorks = () => read(join(__dirname, '../../../../../examples/adventure-works/semantic-model.yaml'));

const conceptOf = (layer: Layer, name: string) => layer.ontology.concepts.find((c) => c.name === name) as ConceptDocument;
const viewOf = (layer: Layer, name: string): ComposedConcept => {
  const concept = conceptOf(layer, name);
  return composedConcept(concept, layerContext(layer.ontology, layer.mappings, concept));
};
/** The body a form sends back for what it was shown. */
const bodyOf = (view: ComposedConcept): ComposeBody => ({
  displayName: view.displayName,
  domain: view.domain,
  description: view.description,
  synonyms: [...view.synonyms],
  attributes: view.attributes.map(({ mapped: _mapped, ...a }) => ({ ...a })),
  relationships: view.relationships.map(({ conceptDisplayName: _name, ...r }) => ({ ...r })),
});
const layerOf = ({ ontology, mappings }: Composition): Layer => ({ ontology, mappings });
const problemsOf = (run: () => unknown): string[][] => {
  try {
    run();
  } catch (error) {
    if (error instanceof ComposeInvalid) return error.problems.map((p) => [p.path, p.code]);
    throw error;
  }
  return [];
};
const errorsOf = ({ ontology, mappings }: Layer) =>
  validateBusinessModel({ ontology, mapping: { version: '0.3.0.dev0', name: 'm', ontology_ref: { name: ontology.name }, semantic_model_ref: { name: 'ventas' }, concept_mappings: mappings } as any } as any).problems.filter((p: any) => p.severity === 'error');
const blank: ComposeBody = { displayName: 'Client', synonyms: [], attributes: [], relationships: [] };
const empty = (): Layer => ({ ontology: { version: '0.3.0.dev0', name: 'Ventas', concepts: [] } as any, mappings: [] });

describe('a concept as a form', () => {
  const layers: Array<[string, () => Layer]> = [
    ['the seeded sample', () => seeded(adventureWorks())],
    ['the seeded benchmark fixture', () => seeded(buildOsiModel())],
    ...['flights', 'people', 'sap_business_partner'].map((n): [string, () => Layer] => [`Ossie ${n}`, () => ossie(n)]),
  ];

  describe.each(layers)('%s', (_name, make) => {
    const entities = make().ontology.concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);

    it('sending back what was shown changes no document', () => {
      expect(entities.length).toBeGreaterThan(0);
      const layer = make();
      for (const name of entities) {
        const out = composeEdit(layer, name, bodyOf(viewOf(layer, name)));
        expect([name, out.changed, out.name, out.createdConcepts]).toEqual([name, false, name, []]);
        expect(layerOf(out)).toEqual(layer);
        expect(out.ontology.concepts.every((c, i) => c === layer.ontology.concepts[i])).toBe(true);
      }
    });

    it('an edit of every text leaves all that is not shown byte for byte, and the layer valid', () => {
      const layer = make();
      const before = errorsOf(layer);
      for (const name of entities) {
        const view = viewOf(layer, name);
        const body = bodyOf(view);
        body.description = 'Changed';
        body.attributes.push({ displayName: 'Added by a test', valueKind: 'date' });
        const out = layerOf(composeEdit(layer, name, body));
        const [was, now] = [conceptOf(layer, name), conceptOf(out, name)];
        const shown = new Set([...view.attributes, ...view.relationships].map((r) => r.name));
        const hidden = (c: ConceptDocument) => JSON.stringify([c.extends, c.requires, c.derived_by, c.identify_by, c.annotations, (c.relationships ?? []).filter((r) => !shown.has(r.name) && r.name !== 'added_by_a_test')]);
        expect(hidden(now)).toBe(hidden(was));
        expect(JSON.stringify(out.mappings)).toBe(JSON.stringify(layer.mappings));
        expect(viewOf(out, name).notShown).toEqual(view.notShown);
        expect(errorsOf(out)).toEqual(before);
      }
    });
  });

  it.each(layers.slice(0, 2))('%s: writing a concept anew from its form gives its documents, but for the synonyms of attributes', (label, make) => {
    const layer = make();
    const entities = layer.ontology.concepts.filter((c) => c.type === 'EntityType');
    // The one thing the seed writes that a form does not show
    expect([...new Set(entities.flatMap((c) => viewOf(layer, c.name).notShown))]).toEqual(['attribute_synonyms']);
    for (const c of layer.ontology.concepts) if (c.type === 'ValueType') delete c.annotations!['knecta:synonyms'];
    const twins: string[] = [];
    for (const stored of entities) {
      const view = viewOf(layer, stored.name);
      // Two stored relationships may read the same; a form refuses a second one like it, so only the edit above covers them
      const sentences = view.relationships.map((r) => `${r.verb} ${r.concept}`);
      if (new Set(sentences).size < sentences.length) {
        twins.push(stored.name);
        continue;
      }
      const types = new Set(view.attributes.map((a) => stored.relationships!.find((r) => r.name === a.name)!.roles![0].concept));
      const others = { ontology: { ...layer.ontology, concepts: layer.ontology.concepts.filter((c) => c !== stored && !types.has(c.name)) }, mappings: [] };
      const body = bodyOf(view);
      const fresh = composeNew(others, { ...body, attributes: body.attributes.map(({ name: _n, ...a }) => a), relationships: body.relationships.map(({ name: _n, ...r }) => (r.concept === stored.name ? { ...r, concept: view.displayName, createIfMissing: true } : r)) });
      /** Without the technical names a person never chose, and with the parts in one order. */
      const shape = (l: Layer, name: string) => {
        const concept = conceptOf(l, name);
        const neutral = (concept.relationships ?? []).map((r) => {
          const type = conceptOf(l, r.roles![0].concept);
          const isAttribute = type.type === 'ValueType';
          const own = isAttribute ? type.name : undefined;
          return JSON.stringify([
            isAttribute ? { ...type, name: '' } : type === concept ? 'itself' : type.name,
            { ...r, name: '', roles: isAttribute ? [] : r.roles!.map(({ name: role }) => !!role) },
            (concept.identify_by ?? []).includes(r.name),
          ]).split(own ?? '\u0000').join('T').split(`{${name}`).join('{C').split(`:${r.name}}`).join(':R}');
        });
        const { relationships: _r, identify_by: _i, name: _n, ...rest } = concept;
        return { ...rest, parts: neutral.sort() };
      };
      expect(shape(fresh, fresh.name)).toEqual(shape(layer, stored.name));
    }
    expect(twins).toEqual(label === 'the seeded sample' ? [] : ['Order']);
  });

  it('writes a new concept in the shape of the seed', () => {
    const { ontology, name, createdConcepts, mappings } = composeNew(empty(), {
      displayName: ' Service  contract ',
      domain: 'Sales',
      description: 'An agreement.',
      synonyms: ['Agreement', 'Agreement', ' '],
      attributes: [
        { displayName: 'Contract number', valueKind: 'text', identifier: true, description: 'Printed on it.' },
        { displayName: 'Año fiscal', valueKind: 'integer' },
      ],
      relationships: [
        { verb: 'is signed by', concept: 'Client', createIfMissing: true },
        { verb: 'is paid by', concept: 'client', createIfMissing: true, description: 'Who pays.' },
        { verb: 'replaces', concept: 'Service contract', createIfMissing: true },
      ],
    });
    expect([name, createdConcepts, mappings]).toEqual(['ServiceContract', ['Client'], []]);
    expect(ontology.concepts).toEqual([
      {
        name: 'ServiceContract',
        type: 'EntityType',
        description: 'An agreement.',
        identify_by: ['contract_number'],
        annotations: { 'knecta:display_name': 'Service contract', 'knecta:synonyms': ['Agreement'], 'knecta:domain': 'Sales' },
        relationships: [
          { name: 'contract_number', roles: [{ concept: 'ServiceContractContractNumber' }], multiplicity: 'OneToOne', verbalizes: ['{ServiceContract} has {ServiceContractContractNumber}'] },
          { name: 'ano_fiscal', roles: [{ concept: 'ServiceContractAnoFiscal' }], multiplicity: 'ManyToOne', verbalizes: ['{ServiceContract} has {ServiceContractAnoFiscal}'] },
          { name: 'is_signed_by_client', roles: [{ concept: 'Client' }], multiplicity: 'ManyToOne', verbalizes: ['{ServiceContract} is signed by {Client}'] },
          { name: 'is_paid_by_client', description: 'Who pays.', roles: [{ concept: 'Client' }], multiplicity: 'ManyToOne', verbalizes: ['{ServiceContract} is paid by {Client}'] },
          { name: 'replaces_service_contract', roles: [{ concept: 'ServiceContract', name: 'replaces_service_contract' }], multiplicity: 'ManyToOne', verbalizes: ['{ServiceContract} replaces {ServiceContract:replaces_service_contract}'] },
        ],
      },
      { name: 'ServiceContractContractNumber', type: 'ValueType', description: 'Printed on it.', extends: ['String'], annotations: { 'knecta:display_name': 'Contract number' } },
      { name: 'ServiceContractAnoFiscal', type: 'ValueType', extends: ['Integer'], annotations: { 'knecta:display_name': 'Año fiscal' } },
      { name: 'Client', type: 'EntityType', annotations: { 'knecta:display_name': 'Client' } },
    ]);
    expect(errorsOf({ ontology, mappings })).toEqual([]);
  });

  it('names a concept in any script and never over a stored or built-in name', () => {
    const taken = composeNew(empty(), { ...blank, displayName: 'Order', attributes: [{ displayName: 'Date', valueKind: 'date' }] });
    const layer = layerOf(taken);
    expect(composeNew(layer, { ...blank, displayName: 'Order date' }).name).toBe('OrderDateConcept');
    expect(composeNew(layer, { ...blank, displayName: 'Date' }).name).toBe('DateConcept');
    expect(composeNew(layer, { ...blank, displayName: '客户' }).name).toBe('客户');
    expect(errorsOf(layerOf(composeNew(layer, { ...blank, displayName: '3PL partner' })))).toEqual([]);
  });

  it('composes many edits on a draft as one at a time on the documents, a refused one claiming no name', () => {
    const start = layerOf(composeNew(empty(), { ...blank, domain: 'Sales', attributes: [{ displayName: 'Code', valueKind: 'text' }] }));
    const given = structuredClone(start);
    const bodies: ComposeBody[] = [
      { ...blank, displayName: 'Order', domain: 'sales', relationships: [{ verb: 'is for', concept: 'client', createIfMissing: true }] },
      { ...blank, displayName: 'Order date', attributes: [{ displayName: 'Total', valueKind: 'decimal' }] },
      { ...blank, displayName: 'Invoice', attributes: [{ displayName: 'Date', valueKind: 'date' }] },
    ];
    const refused: ComposeBody = { ...blank, displayName: 'Delivery', attributes: [{ displayName: 'Day', valueKind: 'date' }, { displayName: '?', valueKind: 'text' }] };

    const draft = new LayerDraft(start);
    let layer: Layer = start;
    for (const b of bodies) {
      expect(() => composeNew(draft, refused)).toThrow(ComposeInvalid);
      const together = composeNew(draft, b);
      layer = layerOf(composeNew(layer, b));
      expect(together.ontology).toEqual(layer.ontology);
      expect(together.mappings).toEqual(layer.mappings);
    }
    const day = composeNew(draft, { ...blank, displayName: 'Delivery', attributes: [{ displayName: 'Day', valueKind: 'date' }] });
    expect(day.ontology.concepts.map((c) => c.name)).toContain('DeliveryDay');
    expect(conceptOf(layer, 'Order').annotations).toMatchObject({ 'knecta:domain': 'Sales' });
    expect(start).toEqual(given);
  });

  describe('problems point into the body', () => {
    const layer = () => layerOf(composeNew(empty(), { ...blank, attributes: [{ displayName: 'Tax id', valueKind: 'text' }] }));
    const add = (body: Partial<ComposeBody>) => problemsOf(() => composeNew(layer(), { ...blank, displayName: 'Order', ...body }));

    it('names', () => {
      expect(add({ displayName: 'Client' })).toEqual([['displayName', 'duplicate_name']]);
      expect(add({ displayName: 'client' })).toEqual([['displayName', 'duplicate_name']]);
      expect(add({ displayName: ' -- ' })).toEqual([['displayName', 'shape']]);
      expect(add({ domain: 'Unassigned' })).toEqual([['domain', 'shape']]);
    });

    it('attributes and relationships, all at once', () => {
      expect(
        add({
          attributes: [
            { displayName: 'Total', valueKind: 'decimal' },
            { displayName: '?', valueKind: 'text' },
            { displayName: 'total', valueKind: 'text' },
            { name: 'gone', displayName: 'Gone', valueKind: 'text' },
          ],
          relationships: [
            { verb: '', concept: 'Client' },
            { verb: 'has {x}', concept: 'Client' },
            { verb: 'is for', concept: 'Clint' },
            { verb: 'has', concept: 'ClientTaxId' },
            { name: 'gone', verb: 'is for', concept: 'Client' },
            { verb: 'is for', concept: '?', createIfMissing: true },
          ],
        }).sort(),
      ).toEqual([
        ['attributes[1].displayName', 'shape'],
        ['attributes[2].displayName', 'duplicate_name'],
        ['attributes[3].name', 'unknown_reference'],
        ['relationships[0].verb', 'shape'],
        ['relationships[1].verb', 'bad_verbalization'],
        ['relationships[2].concept', 'unknown_reference'],
        ['relationships[3].concept', 'unknown_reference'],
        ['relationships[4].name', 'unknown_reference'],
        ['relationships[5].concept', 'shape'],
      ]);
    });

    it('the same technical name twice, and a value type as the concept', () => {
      const twice = { name: 'tax_id', displayName: 'Tax id', valueKind: 'text' as const };
      expect(problemsOf(() => composeEdit(layer(), 'Client', { ...blank, attributes: [twice, { ...twice, displayName: 'Other' }] }))).toEqual([['attributes[1].name', 'duplicate_name']]);
      expect(problemsOf(() => composeEdit(layer(), 'ClientTaxId', blank))).toEqual([['', 'shape']]);
      expect(problemsOf(() => viewOf(layer(), 'ClientTaxId'))).toEqual([['', 'shape']]);
    });

    it('a problem the validator finds in the documents', () => {
      const out = composeNew(empty(), { ...blank, attributes: [{ displayName: 'Tax id', valueKind: 'text' }], relationships: [{ verb: 'knows', concept: 'Store', createIfMissing: true }] });
      const at = (concept: string | undefined, conceptPath: string) => out.bodyPathOf({ severity: 'error', code: 'shape', message: '', path: '', document: 'ontology', concept, conceptPath });
      expect([at('Client', '/name'), at('Client', '/relationships/0/roles/0'), at('Client', '/relationships/1/verbalizes/0'), at('Client', '/relationships/1/roles/0/concept'), at('Client', '/identify_by/0')]).toEqual(['displayName', 'attributes[0]', 'relationships[0].verb', 'relationships[0].concept', 'attributes']);
      expect([at('ClientTaxId', '/extends/0'), at('Store', '/name'), at('Other', '/name'), at('Client', '/extends/0'), at(undefined, '')]).toEqual(['attributes[0]', 'relationships[0].concept', '', '', '']);
    });
  });

  describe('edit', () => {
    /** A mapped concept with all a form does not show. */
    const rich = (): Layer => ({
      ontology: {
        version: '0.3.0.dev0',
        name: 'Ventas',
        concepts: [
          {
            name: 'Order',
            type: 'EntityType',
            extends: ['Document'],
            identify_by: ['number'],
            requires: ['Order.total > 0'],
            annotations: { 'knecta:display_name': 'Order', 'vendor:x': { keep: [1] } },
            relationships: [
              { name: 'number', roles: [{ concept: 'OrderNumber' }], multiplicity: 'OneToOne', verbalizes: ['{Order} has {OrderNumber}'] },
              { name: 'total', roles: [{ concept: 'OrderTotal' }], multiplicity: 'ManyToOne', verbalizes: ['{Order} has {OrderTotal}'] },
              { name: 'net', roles: [{ concept: 'OrderNet' }], derived_by: ['Order.total * 0.87'], verbalizes: ['{Order} has {OrderNet}'] },
              { name: 'rush', verbalizes: ['{Order} is urgent'] },
              { name: 'placed_by', roles: [{ concept: 'Client' }], multiplicity: 'ManyToOne', verbalizes: ['{Order} is placed by {Client}', '{Client} places {Order}'] },
              { name: 'sold', roles: [{ concept: 'Client' }, { concept: 'Store' }], verbalizes: ['{Order} sold {Client} at {Store}'] },
              { name: 'currency', roles: [{ concept: 'String' }], verbalizes: ['{Order} is in {String}'] },
            ],
          },
          { name: 'OrderNumber', type: 'ValueType', extends: ['String'], annotations: { 'knecta:display_name': 'Number' } },
          { name: 'OrderTotal', type: 'ValueType', extends: ['Decimal'], annotations: { 'knecta:display_name': 'Total' } },
          { name: 'OrderNet', type: 'ValueType', extends: ['Decimal'] },
          { name: 'Document', type: 'EntityType' },
          { name: 'Client', type: 'EntityType', annotations: { 'knecta:display_name': 'Client' } },
          { name: 'Store', type: 'EntityType' },
        ],
      } as any,
      mappings: [
        {
          concept: 'Order',
          object_mappings: [{ referent_mappings: [{ relationship: 'number', expression: 'orders.no' }] }],
          link_mappings: [
            {
              object_mapping: { referent_mappings: [{ relationship: 'number', expression: 'orders.no' }] },
              children: [
                { relationship: 'total', object_mapping: { concept: 'OrderTotal', expression: 'orders.total' } },
                { relationship: 'Order.placed_by', object_mapping: { concept: 'Client', expression: 'orders.client_id' } },
              ],
            },
          ],
        },
      ],
    });
    const edit = (change: (body: ComposeBody) => void, layer = rich()) => {
      const body = bodyOf(viewOf(layer, 'Order'));
      change(body);
      const out = composeEdit(layer, 'Order', body);
      expect(errorsOf(layerOf(out))).toEqual([]);
      return out;
    };

    it('shows what a form can hold and names the rest', () => {
      const view = viewOf(rich(), 'Order');
      expect(view.attributes.map((a) => [a.name, a.displayName, a.valueKind, a.identifier, a.mapped])).toEqual([
        ['number', 'Number', 'text', true, true],
        ['total', 'Total', 'decimal', false, true],
      ]);
      expect(view.relationships).toEqual([{ name: 'placed_by', verb: 'is placed by', concept: 'Client', conceptDisplayName: 'Client', description: null }]);
      expect(view.notShown).toEqual(['rules', 'hierarchy', 'derived_attributes', 'multi_role_relationships', 'flags', 'custom_value_types', 'wording', 'annotations']);
    });

    it('a rename keeps attributes, rules, mappings and references', () => {
      const out = edit((b) => (b.displayName = 'Purchase order'));
      expect([out.name, out.renames]).toEqual(['PurchaseOrder', { Order: 'PurchaseOrder' }]);
      const concept = conceptOf(out, 'PurchaseOrder');
      expect(concept).toMatchObject({ extends: ['Document'], requires: ['PurchaseOrder.total > 0'], identify_by: ['number'], annotations: { 'vendor:x': { keep: [1] }, 'knecta:display_name': 'Purchase order' } });
      expect(concept.relationships!.map((r) => r.name)).toEqual(conceptOf(rich(), 'Order').relationships!.map((r) => r.name));
      expect(concept.relationships![0].roles).toEqual([{ concept: 'OrderNumber' }]);
      expect(out.mappings[0].concept).toBe('PurchaseOrder');
      expect(viewOf(out, 'PurchaseOrder').attributes.map((a) => a.mapped)).toEqual([true, true]);
    });

    it('a new display name with the same technical name renames nothing', () => {
      const out = edit((b) => (b.displayName = 'ORDER'));
      expect([out.name, out.renames, out.changed]).toEqual(['Order', undefined, true]);
      expect(viewOf(out, 'Order').displayName).toBe('ORDER');
    });

    it('changes an attribute in its value type and a relationship in its first sentence', () => {
      const out = edit((b) => {
        Object.assign(b.attributes[1], { displayName: 'Amount', valueKind: 'integer', description: 'With tax.' });
        Object.assign(b.relationships[0], { verb: 'was placed by' });
      });
      expect(conceptOf(out, 'OrderTotal')).toEqual({ name: 'OrderTotal', type: 'ValueType', description: 'With tax.', extends: ['Integer'], annotations: { 'knecta:display_name': 'Amount' } });
      expect(conceptOf(out, 'Order').relationships![4].verbalizes).toEqual(['{Order} was placed by {Client}', '{Client} places {Order}']);
      expect(out.mappings).toEqual(rich().mappings);
    });

    it('removes an attribute and a relationship with their links to data, and the value type nobody uses', () => {
      const layer = rich();
      conceptOf(layer, 'Order').requires = undefined;
      conceptOf(layer, 'Order').relationships!.splice(2, 1);
      const out = edit((b) => {
        b.attributes.pop();
        b.relationships = [];
      }, layer);
      expect(conceptOf(out, 'Order').relationships!.map((r) => r.name)).toEqual(['number', 'rush', 'sold', 'currency']);
      expect(conceptOf(out, 'OrderTotal')).toBeUndefined();
      expect(out.mappings).toEqual([{ concept: 'Order', object_mappings: rich().mappings[0].object_mappings }]);
    });

    it('refuses to remove what finds the objects in the data', () => {
      expect(problemsOf(() => edit((b) => b.attributes.shift()))).toEqual([['attributes', 'unknown_mapping_target']]);
      const layer = rich();
      layer.mappings.push({ concept: 'Store', link_mappings: [{ relationship: undefined, object_mapping: { concept: 'Order', referent_mappings: [{ relationship: 'total', expression: 'x.t' }] } }] } as any);
      expect(problemsOf(() => edit((b) => b.attributes.pop(), layer))).toEqual([['attributes', 'unknown_mapping_target']]);
    });

    it('another concept keeps the name of a relationship and takes its link to data away', () => {
      const out = edit((b) => (b.relationships[0].concept = 'Store'));
      expect(conceptOf(out, 'Order').relationships![4]).toEqual({ name: 'placed_by', roles: [{ concept: 'Store' }], multiplicity: 'ManyToOne', verbalizes: ['{Order} is placed by {Store}'] });
      expect(out.mappings[0].link_mappings![0].children).toHaveLength(1);
    });

    it('identifiers follow the form, and only a sole one is one to one', () => {
      const out = edit((b) => (b.attributes[1].identifier = true));
      expect(conceptOf(out, 'Order').identify_by).toEqual(['number', 'total']);
      expect(conceptOf(out, 'Order').relationships!.slice(0, 2).map((r) => r.multiplicity)).toEqual(['ManyToOne', 'ManyToOne']);
      const other = edit((b) => b.attributes.forEach((a) => (a.identifier = !a.identifier)));
      expect(conceptOf(other, 'Order').relationships!.slice(0, 2).map((r) => r.multiplicity)).toEqual(['ManyToOne', 'OneToOne']);
      const none = edit((b) => b.attributes.forEach((a) => (a.identifier = false)));
      expect(conceptOf(none, 'Order')).not.toHaveProperty('identify_by');
    });

    it('a value type others use is not shown and stays', () => {
      const layer = rich();
      layer.ontology.concepts.push({ name: 'Bill', type: 'EntityType', relationships: [{ name: 'total', roles: [{ concept: 'OrderTotal' }], verbalizes: ['{Bill} has {OrderTotal}'] }] } as any);
      expect(viewOf(layer, 'Order').attributes.map((a) => a.name)).toEqual(['number']);
      edit((b) => (b.description = 'x'), layer);
    });

    it('new attributes come after the shown ones, new relationships and concepts at the end', () => {
      const out = edit((b) => {
        b.attributes.push({ displayName: 'Due date', valueKind: 'date' });
        b.relationships.push({ verb: 'ships to', concept: 'Port', createIfMissing: true });
      });
      expect(conceptOf(out, 'Order').relationships!.map((r) => r.name)).toEqual(['number', 'total', 'due_date', 'net', 'rush', 'placed_by', 'sold', 'currency', 'ships_to_port']);
      expect(out.ontology.concepts.slice(-2).map((c) => c.name)).toEqual(['OrderDueDate', 'Port']);
      expect(out.createdConcepts).toEqual(['Port']);
    });
  });
});
