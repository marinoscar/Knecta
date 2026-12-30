/**
 * BO.13 (#215), #538: grounding always reads the business layer. When it has
 * nothing to add (an ontology with no concepts and no relationships) or cannot
 * be read, the context pack and every prompt built from it carry no business
 * block and are byte-identical to before the business layer existed. Only the
 * failed read is a warning.
 *
 * The snapshots in `__snapshots__/business-terms-absent.spec.ts.snap` were
 * recorded on the code before BO.13 (epic branch at BO.6) and must not change
 * because of the business layer. The planner's rule on acceptance checks was
 * updated in #564.
 */
import * as yaml from 'js-yaml';
import { GroundingService } from '../../../ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../../ontologies/join-paths/join-path-resolver.service';
import { unchangedGraphs } from '../../../ontologies/join-paths/fake-graph-versions.fixture';
import type { OntologyTopology } from '../../../ontologies/join-paths/join-path-resolver';
import type { GroundingCatalogDataset, OntologyMetric } from '../../../ontologies/neo-ontology.service';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { packState } from '../utils/pack-state';
import { buildRouterPrompt } from '../prompts/router.prompt';
import { buildPlannerPrompt } from '../prompts/planner.prompt';
import { buildSqlBuilderPrompt } from '../prompts/sql-builder.prompt';
import { buildInformationPrompt } from '../utils/information';
import type { JoinPlanArtifact, PlanArtifact } from '../types';

const ONTOLOGY = 'onto-off';
const EMPTY_LAYER = { concepts: [], relationships: [] };
const CLIENT_LAYER = {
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
};
const QUESTION = 'What is revenue by region name for clients?';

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

/**
 * Timings vary run to run; everything else must match byte for byte. The
 * diagnostics-only `decisions` (DIAG2.1, #543) are newer than the snapshots
 * and asserted on their own.
 */
function stable(pack: ContextPack): ContextPack {
  const { decisions: _decisions, ...rest } = pack;
  return { ...rest, timings: { embeddingMs: 0, retrievalMs: 0, resolveMs: 0, yamlFetchMs: 0, totalMs: 0 } };
}

describe('business layer absent (BO.13, #538): no business block in the pack or any prompt', () => {
  let service: GroundingService;
  let businessTerms: any;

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
    const resolver = new JoinPathResolverService({} as any, unchangedGraphs);
    jest.spyOn(resolver, 'getTopology').mockResolvedValue(TOPOLOGY);
    const settings: any = { getSettings: jest.fn().mockResolvedValue({}) };
    businessTerms = {
      loadCatalog: jest.fn().mockResolvedValue(EMPTY_LAYER),
      searchVector: jest.fn().mockResolvedValue(EMPTY_LAYER),
      loadRules: jest.fn().mockResolvedValue(new Map()),
    };
    service = new (GroundingService as any)(neoOntology, neoVector, embedding, resolver, settings, undefined, undefined, businessTerms);
  });

  async function buildAll(question: string) {
    const pack = await service.buildContextPack(ONTOLOGY, question, [], [], { databaseType: 'postgresql' });
    const semanticContext = packState(pack).semanticContext;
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

  const PROMPTS = ['router', 'planner', 'sql', 'information'] as const;

  function expectNoBusinessBlock(out: Awaited<ReturnType<typeof buildAll>>) {
    expect(out.pack).not.toHaveProperty('concepts');
    expect(out.pack).not.toHaveProperty('conceptRelationships');
    expect(out.pack.timings).not.toHaveProperty('conceptsMs');
    expect(out.semanticContext).not.toHaveProperty('businessTerms');
    for (const key of PROMPTS) expect(out[key]).not.toContain('Business terms');
  }

  it('an ontology with no concepts gives the same context pack and prompts as before, with no warning', async () => {
    const out = await buildAll(QUESTION);
    expect(stable(out.pack)).toMatchSnapshot('context pack');
    expect(out.semanticContext).toMatchSnapshot('semantic context');
    expect(out.router).toMatchSnapshot('router prompt');
    expect(out.planner).toMatchSnapshot('planner prompt');
    expect(out.sql).toMatchSnapshot('sql builder prompt');
    expect(out.information).toMatchSnapshot('information prompt');

    expectNoBusinessBlock(out);
    expect(out.pack.decisions).toMatchObject({ concepts: [], matchedConceptCount: 0 });
    expect(out.pack.warnings).toEqual([]);
    expect(businessTerms.loadCatalog).toHaveBeenCalledWith(ONTOLOGY);
    expect(businessTerms.searchVector).not.toHaveBeenCalled();
    expect(businessTerms.loadRules).not.toHaveBeenCalled();
  });

  it('a failed business read gives the same pack and prompts, plus only the warning', async () => {
    const empty = await buildAll(QUESTION);
    businessTerms.loadCatalog.mockRejectedValue(new Error('neo4j down'));
    const failed = await buildAll(QUESTION);

    expectNoBusinessBlock(failed);
    expect(empty.pack.warnings).toEqual([]);
    expect(failed.pack.warnings).toEqual(['business_terms_failed']);
    expect(stable({ ...failed.pack, warnings: [] })).toEqual(stable(empty.pack));
    expect(failed.semanticContext).toEqual(empty.semanticContext);
    for (const key of PROMPTS) expect(failed[key]).toBe(empty[key]);
  });

  it('a layer with no match gives empty arrays and the same prompts', async () => {
    const question = 'What is revenue by region name?';
    const empty = await buildAll(question);
    businessTerms.loadCatalog.mockResolvedValue(CLIENT_LAYER);
    const unmatched = await buildAll(question);

    expect(unmatched.pack.concepts).toEqual([]);
    expect(unmatched.pack.conceptRelationships).toEqual([]);
    expect(unmatched.pack.warnings).toEqual([]);
    for (const key of PROMPTS) expect(unmatched[key]).toBe(empty[key]);
  });

  it('with a matching concept, the prompts gain only the Business terms block', async () => {
    const without = await buildAll(QUESTION);
    businessTerms.loadCatalog.mockResolvedValue(CLIENT_LAYER);
    const withTerms = await buildAll(QUESTION);

    const block =
      '## Business terms\n\nThese describe meaning. Use only the datasets, fields and joins listed above to write SQL.\n\n' +
      '- **Client**: Someone who buys from the shop. Data: customers.';
    expect(withTerms.pack.concepts?.map((c) => c.name)).toEqual(['Client']);
    expect(withTerms.pack.datasets.map((d) => d.name)).toEqual(without.pack.datasets.map((d) => d.name));
    for (const key of ['router', 'planner', 'sql'] as const) {
      expect(withTerms[key]).toContain(block);
      expect(withTerms[key].replace(`\n\n${block}`, '')).toBe(without[key]);
    }
    expect(withTerms.information).toContain('Source: business model, concept Client');
  });
});
