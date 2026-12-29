/**
 * DA4.10 (#343): the Locate stage of a Deep research run. Code finds the
 * datasets, fields and metrics of each sub-question through the concept
 * mappings and builds its context pack; no chat model is called.
 */
import * as yaml from 'js-yaml';
import { GroundingService } from '../../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../../ontologies/join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../../../ontologies/join-paths/fake-graph-versions.fixture';
import type { OntologyTopology } from '../../../ontologies/join-paths/join-path-resolver';
import type { GroundingCatalogDataset } from '../../../ontologies/neo-ontology.service';
import type { BusinessTermsCatalog } from '../../../ontologies/grounding/business-terms';
import { briefConsumption, locateBrief, locateSubQuestion, type LocateDeps } from './locate';
import type { ResearchBrief, ResearchBriefConcept, ResearchSubQuestion } from './types';

const ONTOLOGY = 'onto-locate';

const ds = (name: string, fields: string[]): GroundingCatalogDataset => ({
  name,
  label: name.replace(/_/g, ' '),
  source: `shop.${name}`,
  description: `${name} table`,
  synonyms: [],
  primaryKey: [fields[0]],
  embedded: true,
  fields: fields.map((f) => ({ name: f, label: f.replace(/_/g, ' '), synonyms: [], isTime: false })),
});

const filler = Array.from({ length: 40 }, (_, i) => `extra_column_${i}`);
const CATALOG = [
  ds('orders', ['order_id', 'customer_id', 'amount', ...filler]),
  ds('invoices', ['invoice_id', 'order_id', 'total', ...filler]),
  ds('customers', ['customer_id', 'customer_name', 'segment', ...filler]),
  ds('vendor_master', ['vendor_id', 'vendor_name', ...filler]),
  ds('shipments', ['shipment_id', 'order_id', 'shipped_at', ...filler]),
];

/** orders → customers, invoices → orders, shipments → orders; vendor_master is joined to nothing. */
const TOPOLOGY: OntologyTopology = {
  datasets: CATALOG.map((d) => d.name).sort(),
  edges: [
    { relationshipName: 'order_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
    { relationshipName: 'invoice_order', fromDataset: 'invoices', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'] },
    { relationshipName: 'shipment_order', fromDataset: 'shipments', toDataset: 'orders', fromColumns: ['order_id'], toColumns: ['order_id'] },
  ],
};

const concept = (name: string, status: any, mapsTo: string[], type: 'entity' | 'value' = 'entity') => ({
  name,
  type,
  displayName: name,
  description: `${name} definition.`,
  synonyms: [],
  status,
  mapsTo,
});

const BUSINESS: BusinessTermsCatalog = {
  concepts: [
    concept('Revenue', 'conflicting', ['invoices', 'orders']),
    concept('Customer', 'mapped', ['customers']),
    concept('Supplier', 'mapped', ['vendor_master']),
    concept('Carrier', 'none', []),
    concept('Currency', null, [], 'value'),
    concept('ActiveCustomer', 'mapped', ['customers']),
  ],
  relationships: [],
};

const MAPPING_FIELDS = new Map([
  ['Revenue', [{ dataset: 'orders', fields: ['amount'] }, { dataset: 'invoices', fields: ['total'] }]],
  ['Customer', [{ dataset: 'customers', fields: ['customer_id', 'customer_name'] }]],
  ['Supplier', [{ dataset: 'vendor_master', fields: ['vendor_id'] }]],
  ['ActiveCustomer', [{ dataset: 'customers', fields: ['segment'] }]],
]);

function datasetYaml(name: string): string {
  const d = CATALOG.find((c) => c.name === name)!;
  return yaml.dump({
    name,
    source: d.source,
    primary_key: d.primaryKey,
    fields: d.fields.map((f) => ({ name: f.name, description: `The ${f.name} column of ${name}.` })),
  });
}

const briefConcept = (name: string, role: ResearchBriefConcept['role'], status: ResearchBriefConcept['status'] = 'full'): ResearchBriefConcept => ({
  name,
  displayName: name,
  role,
  status,
  definition: `${name} definition.`,
  source: 'business_model',
});

const sq = (id: string, concepts: string[], dependsOn: string[] = []): ResearchSubQuestion => ({
  id,
  text: `sub-question ${id}`,
  purpose: 'test',
  dependsOn,
  concepts,
});

function brief(subQuestions: ResearchSubQuestion[], extra: Partial<ResearchBrief> = {}): ResearchBrief {
  return {
    interpretation: 'test',
    concepts: [briefConcept('Revenue', 'measure', 'partial'), briefConcept('Customer', 'entity')],
    population: null,
    timeScope: null,
    subQuestions,
    noData: [],
    assumptions: [],
    dropped: { concepts: 0, subQuestions: 0 },
    toolCalls: 0,
    ...extra,
  };
}

describe('research Locate (DA4.10)', () => {
  let grounding: GroundingService;
  let generateEmbedding: jest.Mock;
  let reader: any;
  let deps: LocateDeps;
  /** A chat model that fails the test if Locate ever calls it. */
  const throwingModel = {
    invoke: jest.fn(() => {
      throw new Error('Locate must not call a model');
    }),
    withStructuredOutput: jest.fn(() => {
      throw new Error('Locate must not call a model');
    }),
    bindTools: jest.fn(() => {
      throw new Error('Locate must not call a model');
    }),
  };

  beforeEach(() => {
    const neoOntology: any = {
      getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: CATALOG, fieldCount: 200, embeddedFieldCount: 200 }),
      getModelContext: jest.fn().mockResolvedValue({ name: 'Shop', description: '', aiContext: '', graphVersion: 2 }),
      listMetrics: jest.fn().mockResolvedValue([
        { name: 'total_revenue', description: '', datasets: ['orders'], expressions: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.amount)' }], synonyms: [] },
      ]),
      getDatasetsByNames: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
        names.map((n) => ({ name: n, description: `${n} table`, source: `shop.${n}`, yaml: datasetYaml(n) })),
      ),
    };
    const neoVector: any = { searchScoped: jest.fn().mockResolvedValue([]) };
    generateEmbedding = jest.fn().mockResolvedValue([0.1, 0.2]);
    const embedding: any = { getProvider: () => ({ generateEmbedding }) };
    const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
    jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
    const settings: any = { getSettings: jest.fn().mockResolvedValue({ dataAgent: {} }) };
    reader = {
      loadCatalog: jest.fn().mockResolvedValue(BUSINESS),
      searchVector: jest.fn().mockResolvedValue({ concepts: [], relationships: [] }),
      loadRules: jest.fn().mockResolvedValue(new Map()),
      loadMappingFields: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
        new Map([...MAPPING_FIELDS].filter(([k]) => names.includes(k))),
      ),
    };
    grounding = new GroundingService(neoOntology, neoVector, embedding, resolver, settings, undefined, undefined, reader);
    deps = { grounding, ontologyId: ONTOLOGY, llm: throwingModel } as LocateDeps;
    jest.clearAllMocks();
  });

  it('a concept mapped to two datasets brings both in, with the reason and the mapped fields', async () => {
    const b = brief([sq('sq1', ['Revenue'])]);
    const { located, pack } = await locateSubQuestion(deps, { brief: b, subQuestion: b.subQuestions[0] });

    expect(located.notAnswerable).toBeUndefined();
    expect(located.datasets).toEqual(expect.arrayContaining(['orders', 'invoices']));
    for (const name of ['orders', 'invoices']) {
      expect(pack!.datasets.find((d) => d.name === name)!.reasons).toContain('concept:Revenue');
    }
    expect(located.mappings).toEqual(
      expect.arrayContaining([
        { concept: 'Revenue', dataset: 'orders', fields: ['amount'] },
        { concept: 'Revenue', dataset: 'invoices', fields: ['total'] },
      ]),
    );
    expect(located.joinStatus).toBe('resolved');
    expect(located.metrics).toContain('total_revenue');
    // The Business terms block holds the sub-question's concepts although the switch is off
    expect(pack!.concepts?.[0]).toMatchObject({ name: 'Revenue', mapsTo: ['invoices', 'orders'] });
    // Customer is in the brief but named by no sub-question: it is context for this pack
    expect(located.contextConcepts).toEqual(['Customer']);
  });

  it('records the grounding decisions of the pack; a concept only the brief named says so (DIAG2.1, #543)', async () => {
    const b = brief([sq('sq1', ['Revenue'])]);
    const { located, pack } = await locateSubQuestion(deps, { brief: b, subQuestion: b.subQuestions[0] });
    expect(located.decisions).toEqual(pack!.decisions);
    expect(located.decisions!.datasets.find((d) => d.name === 'orders')!.reasons).toContain('concept:Revenue');
    expect(located.decisions!.concepts[0]).toMatchObject({ name: 'Revenue', source: 'brief', status: 'conflicting', inPack: true });
    // What the pack itself says is unchanged
    expect(pack!.concepts![0].matchedBy).toBe('lexical');
    expect(JSON.stringify(located.decisions)).not.toContain('definition');
  });

  it('an unmapped concept gives no_data_yet and the sub-question is not grounded', async () => {
    const b = brief([sq('sq1', ['Revenue', 'Carrier'])]);
    const { located, pack } = await locateSubQuestion(deps, { brief: b, subQuestion: b.subQuestions[0] });
    expect(located).not.toHaveProperty('decisions');

    expect(pack).toBeNull();
    expect(located.notAnswerable).toEqual({ reason: 'no_data_yet', detail: 'No data is mapped yet to: Carrier' });
    expect(located.joinStatus).toBe('not_checked');
    expect(located.datasets).toEqual([]);
    expect(generateEmbedding).not.toHaveBeenCalled();
  });

  it('a concept unknown to the projection is no_data_yet too; a value type with no own mapping is only a warning', async () => {
    const b = brief([sq('sq1', ['Ghost'])]);
    const r1 = await locateSubQuestion(deps, { brief: b, subQuestion: b.subQuestions[0] });
    expect(r1.located.notAnswerable?.reason).toBe('no_data_yet');

    const b2 = brief([sq('sq1', ['Revenue', 'Currency'])]);
    const r2 = await locateSubQuestion(deps, { brief: b2, subQuestion: b2.subQuestions[0] });
    expect(r2.located.notAnswerable).toBeUndefined();
    expect(r2.located.warnings).toContain('concept_without_own_mapping:Currency');
  });

  it('datasets with no declared join path give no_join_path, naming the datasets', async () => {
    const b = brief([sq('sq1', ['Customer', 'Supplier'])]);
    const { located, pack } = await locateSubQuestion(deps, { brief: b, subQuestion: b.subQuestions[0] });

    expect(pack!.joins.status).toBe('not_connected');
    expect(located.joinStatus).toBe('no_path');
    expect(located.notAnswerable?.reason).toBe('no_join_path');
    expect(located.notAnswerable?.detail).toContain('customers');
    expect(located.notAnswerable?.detail).toContain('vendor_master');
  });

  it('carryDatasets stay in the pack after the schemas are trimmed', async () => {
    const b = brief([sq('sq2', ['Customer'], ['sq1'])]);
    const { located, pack } = await locateSubQuestion(
      { ...deps, settings: { schemaTokenBudget: 400, maxDatasets: 1 } },
      { brief: b, subQuestion: b.subQuestions[0], carryDatasets: ['shipments'] },
    );

    expect(pack!.trimming.applied).toBe(true);
    const shipments = pack!.datasets.find((d) => d.name === 'shipments');
    expect(shipments).toBeDefined();
    expect(shipments!.reasons).toContain('dependency');
    expect(located.datasets).toContain('shipments');
    // The trimmed customers YAML keeps the fields the concept's mapping reads
    const customers = pack!.datasets.find((d) => d.name === 'customers')!;
    expect(customers.trimmed).toBe(true);
    expect(customers.yaml).toContain('customer_name');
    expect(customers.yaml).not.toContain('extra_column_7');
  });

  it('makes no model call: one embedding call per grounded sub-question, none for a refused one', async () => {
    const b = brief(
      [sq('sq1', ['Revenue']), sq('sq2', ['Customer'], ['sq1']), sq('sq3', ['Carrier'])],
      { concepts: [briefConcept('Revenue', 'measure', 'partial'), briefConcept('Customer', 'entity'), briefConcept('Carrier', 'entity', 'none')] },
    );
    const { located } = await locateBrief(deps, b);

    expect(throwingModel.invoke).not.toHaveBeenCalled();
    expect(throwingModel.withStructuredOutput).not.toHaveBeenCalled();
    expect(throwingModel.bindTools).not.toHaveBeenCalled();
    expect(generateEmbedding).toHaveBeenCalledTimes(2);
    expect(reader.loadCatalog).toHaveBeenCalledTimes(1);
    expect(reader.loadMappingFields).toHaveBeenCalledTimes(1);
    // sq2 carries the datasets sq1's concepts read
    expect(located[1].datasets).toEqual(expect.arrayContaining(['orders', 'invoices', 'customers']));
    expect(located[2].notAnswerable?.reason).toBe('no_data_yet');
  });

  it('reads every concept and sub-question of the brief (a brief-level concept becomes context for every pack)', async () => {
    const b = brief([sq('sq1', ['Revenue']), sq('sq2', ['Customer'])], {
      concepts: [
        briefConcept('Revenue', 'measure', 'partial'),
        briefConcept('Customer', 'entity'),
        briefConcept('ActiveCustomer', 'filter'),
        briefConcept('Carrier', 'entity', 'none'),
      ],
      noData: ['Carrier'],
    });
    const { results, located } = await locateBrief(deps, b);

    expect(briefConsumption(b, located)).toEqual({ unreadConcepts: [], unlocatedSubQuestions: [] });
    expect(located.map((l) => l.subQuestionId)).toEqual(['sq1', 'sq2']);
    for (const r of results) {
      expect(r.located.contextConcepts).toEqual(['ActiveCustomer']);
      expect(r.pack!.concepts?.map((c) => c.name)).toContain('ActiveCustomer');
      expect(r.located.mappings).toContainEqual({ concept: 'ActiveCustomer', dataset: 'customers', fields: ['segment'] });
    }
  });

  it('the consumption check fails when Locate leaves a concept unread or a sub-question unlocated', async () => {
    const b = brief([sq('sq1', ['Revenue']), sq('sq2', ['Customer'])], {
      concepts: [briefConcept('Revenue', 'measure', 'partial'), briefConcept('Customer', 'entity'), briefConcept('ActiveCustomer', 'filter')],
    });
    const { located } = await locateBrief(deps, b);

    // A located record is missing
    expect(briefConsumption(b, located.slice(0, 1))).toEqual({ unreadConcepts: ['Customer'], unlocatedSubQuestions: ['sq2'] });
    // A context concept was not carried
    const noContext = located.map(({ contextConcepts: _c, ...rest }) => rest);
    expect(briefConsumption(b, noContext).unreadConcepts).toEqual(['ActiveCustomer']);
    // A record with neither a pack nor a recorded reason
    const empty = located.map((l) => (l.subQuestionId === 'sq2' ? { ...l, datasets: [] } : l));
    expect(briefConsumption(b, empty).unlocatedSubQuestions).toEqual(['sq2']);
  });

  it('a failed business read stops Locate with an error, never a guessed dataset', async () => {
    reader.loadCatalog.mockRejectedValue(new Error('neo4j down'));
    const b = brief([sq('sq1', ['Revenue'])]);
    await expect(locateBrief(deps, b)).rejects.toThrow('neo4j down');
    expect(generateEmbedding).not.toHaveBeenCalled();
  });
});
