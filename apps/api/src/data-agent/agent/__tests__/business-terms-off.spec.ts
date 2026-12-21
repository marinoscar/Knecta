/**
 * BO.13 (#215): with `dataAgent.businessOntology.enabled` off (the default),
 * the context pack and every prompt built from it are byte-identical to
 * before the business layer existed, and no business query runs.
 *
 * The snapshots in `__snapshots__/business-terms-off.spec.ts.snap` were
 * recorded on the code before BO.13 (epic branch at BO.6) and must not change.
 */
import * as yaml from 'js-yaml';
import { GroundingService } from '../../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../../ontologies/join-paths/join-path-resolver.service';
import type { OntologyTopology } from '../../../ontologies/join-paths/join-path-resolver';
import type { GroundingCatalogDataset, OntologyMetric } from '../../../ontologies/neo-ontology.service';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { DataAgentAgentService as AgentService } from '../agent.service';
import { buildRouterPrompt } from '../prompts/router.prompt';
import { buildPlannerPrompt } from '../prompts/planner.prompt';
import { buildSqlBuilderPrompt } from '../prompts/sql-builder.prompt';
import { buildInformationPrompt } from '../utils/information';
import type { JoinPlanArtifact, PlanArtifact } from '../types';

const ONTOLOGY = 'onto-off';

const ds = (name: string, fields: string[], synonyms: string[] = []): GroundingCatalogDataset => ({
  name,
  label: name.replace(/_/g, ' '),
  source: `shop.${name}`,
  description: `${name} table`,
  synonyms,
  primaryKey: [fields[0]],
  embedded: true,
  fields: fields.map((f) => ({ name: f, label: f.replace(/_/g, ' '), synonyms: [], isTime: f.endsWith('_date') })),
});

const CATALOG = [
  ds('orders', ['order_id', 'order_date', 'customer_id', 'amount']),
  ds('customers', ['customer_id', 'customer_name', 'region_id'], ['clients']),
  ds('regions', ['region_id', 'region_name']),
  ds('vendors', ['vendor_id', 'vendor_name']),
];

const TOPOLOGY: OntologyTopology = {
  datasets: CATALOG.map((d) => d.name).sort(),
  edges: [
    { relationshipName: 'order_customer', fromDataset: 'orders', toDataset: 'customers', fromColumns: ['customer_id'], toColumns: ['customer_id'] },
    { relationshipName: 'customer_region', fromDataset: 'customers', toDataset: 'regions', fromColumns: ['region_id'], toColumns: ['region_id'] },
  ],
};

const METRICS: OntologyMetric[] = [
  {
    name: 'revenue',
    description: 'Sum of order amounts',
    expressions: { ANSI_SQL: 'SUM(orders.amount)' },
    synonyms: ['sales'],
    aiContext: '',
    datasets: ['orders'],
    unresolved: false,
  },
];

function datasetYaml(name: string): string {
  const d = CATALOG.find((c) => c.name === name)!;
  return yaml.dump({
    name,
    source: d.source,
    primary_key: d.primaryKey,
    fields: d.fields.map((f) => ({ name: f.name, description: `The ${f.label} column of ${name}` })),
  });
}

/** Timings vary run to run; everything else must match byte for byte. */
function stable(pack: ContextPack): ContextPack {
  return { ...pack, timings: { embeddingMs: 0, retrievalMs: 0, resolveMs: 0, yamlFetchMs: 0, totalMs: 0 } };
}

describe('business layer switched off (BO.13): no change to the pack or any prompt', () => {
  let service: GroundingService;
  let businessTerms: any;
  let settings: any;

  beforeEach(() => {
    const neoOntology: any = {
      getGroundingCatalog: jest.fn().mockResolvedValue({ datasets: CATALOG, fieldCount: 11, embeddedFieldCount: 11 }),
      getModelContext: jest.fn().mockResolvedValue({ name: 'Shop', description: 'A shop.', aiContext: 'USD.', graphVersion: 2 }),
      listMetrics: jest.fn().mockResolvedValue(METRICS),
      getDatasetsByNames: jest.fn().mockImplementation(async (_id: string, names: string[]) =>
        names.map((n) => ({ name: n, description: `${n} table`, source: `shop.${n}`, yaml: datasetYaml(n) })),
      ),
    };
    const neoVector: any = {
      searchScoped: jest.fn().mockImplementation(async (_id: string, label: string) =>
        label === 'Field' ? [{ name: 'region_name', datasetName: 'regions', score: 0.8 }] : [],
      ),
    };
    const embedding: any = { getProvider: () => ({ generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]) }) };
    const resolver = new JoinPathResolverService({} as any);
    jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
    settings = { getSettings: jest.fn().mockResolvedValue({ dataAgent: {} }) };
    businessTerms = {
      loadCatalog: jest.fn(),
      searchVector: jest.fn(),
      loadRules: jest.fn(),
    };
    service = new (GroundingService as any)(neoOntology, neoVector, embedding, resolver, settings, undefined, undefined, businessTerms);
  });

  async function buildAll(question: string) {
    const pack = await service.buildContextPack(ONTOLOGY, question, [], [], { databaseType: 'postgresql' });
    const semanticContext = (AgentService.prototype as any).semanticContextFromPack.call({}, pack);
    const details = pack.datasets.map((d) => ({ name: d.name, description: d.description, source: d.source, yaml: d.yaml }));
    const router = buildRouterPrompt({
      databaseType: 'postgresql',
      clarificationRound: 0,
      datasets: details,
      otherDatasetNames: ['vendors'],
      relationships: pack.relationships,
      semanticContext,
      verifiedExamples: pack.verifiedExamples,
      userPreferences: [],
      previousTurn: null,
      conversationContext: '',
    });
    const planner = buildPlannerPrompt('', details.map((d) => d.name), details, [], 0, false, semanticContext, 'postgresql', pack.relationships, ['vendors']);
    const plan = {
      complexity: 'simple',
      intent: 'revenue by region',
      metrics: ['revenue'],
      dimensions: ['region'],
      timeWindow: null,
      filters: [],
      grain: 'region',
      ambiguities: [],
      acceptanceChecks: [],
      shouldClarify: false,
      clarificationQuestions: [],
      confidenceLevel: 'high',
      steps: [{ id: 1, description: 'Revenue by region', strategy: 'sql', dependsOn: [], datasets: ['orders', 'regions'], expectedOutput: 'rows' }],
    } as unknown as PlanArtifact;
    const joinPlan: JoinPlanArtifact = { relevantDatasets: details, joinPaths: [], notes: '' };
    const sql = buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null, false, semanticContext);
    const information = buildInformationPrompt({ userQuestion: question, pack });
    return { pack, semanticContext, router, planner, sql, information };
  }

  it('builds the same context pack and prompts as before, without any business query', async () => {
    const out = await buildAll('What is revenue by region name for clients?');
    expect(stable(out.pack)).toMatchSnapshot('context pack');
    expect(out.semanticContext).toMatchSnapshot('semantic context');
    expect(out.router).toMatchSnapshot('router prompt');
    expect(out.planner).toMatchSnapshot('planner prompt');
    expect(out.sql).toMatchSnapshot('sql builder prompt');
    expect(out.information).toMatchSnapshot('information prompt');

    expect(out.pack).not.toHaveProperty('concepts');
    expect(out.pack).not.toHaveProperty('conceptRelationships');
    expect(businessTerms.loadCatalog).not.toHaveBeenCalled();
    expect(businessTerms.searchVector).not.toHaveBeenCalled();
    expect(businessTerms.loadRules).not.toHaveBeenCalled();
  });

  it('switched on, the prompts gain only the Business terms block (the diff of the snapshots)', async () => {
    const off = await buildAll('What is revenue by region name for clients?');
    settings.getSettings.mockResolvedValue({ dataAgent: { businessOntology: { enabled: true } } });
    businessTerms.loadCatalog.mockResolvedValue({
      concepts: [
        {
          name: 'Client',
          type: 'entity',
          displayName: 'Client',
          description: 'Someone who buys from the shop.',
          synonyms: [],
          status: 'mapped',
          mapsTo: ['customers'],
        },
      ],
      relationships: [],
    });
    businessTerms.searchVector.mockResolvedValue({ concepts: [], relationships: [] });
    businessTerms.loadRules.mockResolvedValue(new Map());
    const on = await buildAll('What is revenue by region name for clients?');

    const block =
      '## Business terms\n\nThese describe meaning. Use only the datasets, fields and joins listed above to write SQL.\n\n' +
      '- **Client**: Someone who buys from the shop. Data: customers.';
    expect(on.pack.concepts?.map((c) => c.name)).toEqual(['Client']);
    expect(on.pack.datasets.map((d) => d.name)).toEqual(off.pack.datasets.map((d) => d.name));
    for (const key of ['router', 'planner', 'sql'] as const) {
      expect(on[key]).toContain(block);
      expect(on[key].replace(`\n\n${block}`, '')).toBe(off[key]);
    }
    expect(on.information).toContain('Source: business model, concept Client');
  });
});
