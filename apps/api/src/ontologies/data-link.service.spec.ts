import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { hashSemanticModel } from '../semantic-models/utils/semantic-model-hash';
import { buildBusinessProjection } from './business/business-projection-plan';
import { rowToConcept } from './business/business-rows';
import { SliceIndex, buildSummary } from './business/business-slices';
import { conceptDataCounts, deriveStatus } from './business/mapping-status';
import { DataLinkService, graphState } from './data-link.service';

const table = (name: string, source: string, fields = 2, extensions?: Record<string, unknown>) => ({
  name,
  source,
  description: 'never answered',
  fields: Array.from({ length: fields }, (_, i) => ({ name: `f${i}` })),
  ...(extensions && { custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify(extensions) }] }),
});

const document = (datasets: unknown[]) => ({ semantic_model: [{ name: 'm', datasets }] });

const MODEL = document([
  table('suppliers', 'sales.public.suppliers', 3),
  table('invoices', 'finance.public.invoices'),
  { name: 'late', source: 'SELECT 1', fields: [{ name: 'f0' }] },
]);

const SOURCES = [
  { key: 'a', connectionId: 'c1', connectionName: 'Sales', dbType: 'postgresql', databaseName: 'sales' },
  { key: 'b', connectionId: 'c2', connectionName: 'Finance', dbType: 'postgresql', databaseName: 'finance' },
];

const user = (permissions = ['ontologies:read', 'ontologies:write', 'semantic_models:write']) =>
  ({ id: 'u1', email: 'ana@example.com', roles: ['contributor'], permissions, isActive: true }) as RequestUser;

function setup(options: { model?: unknown; hash?: string | null; modelLevel?: string | null; ontologies?: unknown[]; levels?: [string, string][]; concepts?: unknown[] } = {}) {
  const model = options.model === undefined ? MODEL : options.model;
  const prisma = {
    ontology: {
      findUnique: jest.fn().mockResolvedValue({
        sourceModelHash: options.hash === undefined ? hashSemanticModel(model) : options.hash,
        semanticModel: model === null ? null : { id: 'm1', name: 'Procurement', modelVersion: 7, model },
      }),
      findMany: jest.fn().mockResolvedValue(options.ontologies ?? []),
    },
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ model }) },
    ontologyConcept: { findMany: jest.fn().mockResolvedValue(options.concepts ?? []) },
  };
  const level = options.modelLevel === undefined ? 'edit' : options.modelLevel;
  const access = {
    levelOf: jest.fn().mockResolvedValue(level),
    levelsOf: jest.fn().mockImplementation(async (_actor, type: string) => new Map(type === 'semantic_model' ? (level ? [['m1', level]] : []) : (options.levels ?? []))),
  };
  const sources = { sourcesOf: jest.fn().mockResolvedValue(SOURCES) };
  const graph = { datasetTables: jest.fn().mockResolvedValue({ tables: [{ name: 'suppliers', kind: 'table', fieldCount: 3 }], more: false }) };
  const service = new DataLinkService(prisma as never, access as never, sources as never, graph as never);
  return { service, access, sources, graph };
}

describe('DataLinkService.ofOntology', () => {
  it('answers nothing of a model when the ontology has none, and reads no graph', async () => {
    const { service, graph } = setup({ model: null, hash: null });
    await expect(service.ofOntology('o1', user())).resolves.toEqual({ semanticModel: null, graph: 'unknown', sources: [], tables: [], notInGraph: 0, truncated: false });
    expect(graph.datasetTables).not.toHaveBeenCalled();
  });

  it('lists the tables of the stored model with their source, over two connections, and a query', async () => {
    const answer = await setup().service.ofOntology('o1', user());
    expect(answer.semanticModel).toEqual({ id: 'm1', name: 'Procurement', version: 7, canEdit: true });
    expect(answer.graph).toBe('current');
    expect(answer.sources.map((s) => s.connectionName)).toEqual(['Sales', 'Finance']);
    expect(answer.tables).toEqual([
      { name: 'suppliers', kind: 'table', sourceKey: 'a', fieldCount: 3, inGraph: true },
      { name: 'invoices', kind: 'table', sourceKey: 'b', fieldCount: 2, inGraph: false },
      // A query over several sources that states none: not guessed
      { name: 'late', kind: 'query', sourceKey: null, fieldCount: 1, inGraph: false },
    ]);
    expect(answer.notInGraph).toBe(2);
    expect(JSON.stringify(answer)).not.toMatch(/never answered|SELECT/);
  });

  it('tells a model the person may not use as hidden, with the tables of the graph only', async () => {
    const { service, sources } = setup({ modelLevel: null, hash: 'sha256:other' });
    await expect(service.ofOntology('o1', user())).resolves.toEqual({
      semanticModel: { hidden: true },
      graph: 'out_of_date',
      sources: [],
      tables: [{ name: 'suppliers', kind: 'table', sourceKey: null, fieldCount: 3, inGraph: true }],
      notInGraph: 0,
      truncated: false,
    });
    expect(sources.sourcesOf).not.toHaveBeenCalled();
  });

  it.each([
    ['use', ['semantic_models:write']],
    ['owner', []],
  ])('canEdit is false with level %s and permissions %j', async (modelLevel, permissions) => {
    const answer = await setup({ modelLevel }).service.ofOntology('o1', user(permissions));
    expect(answer.semanticModel).toMatchObject({ canEdit: false });
  });

  it('lets the error of the graph through', async () => {
    const { service, graph } = setup();
    graph.datasetTables.mockRejectedValue(new Error('neo4j down'));
    await expect(service.ofOntology('o1', user())).rejects.toThrow('neo4j down');
  });
});

describe('graphState', () => {
  it('is told by the hash: unknown without one, current when a change leaves the hash equal', () => {
    expect(graphState(null, MODEL)).toBe('unknown');
    expect(graphState(hashSemanticModel(MODEL), MODEL)).toBe('current');
    const changed = document([table('suppliers', 'sales.public.suppliers', 3)]);
    expect(graphState(hashSemanticModel(MODEL), changed)).toBe('out_of_date');
  });
});

const concept = (name: string, more: Record<string, unknown> = {}, expression?: string) => ({
  id: name,
  name,
  type: 'entity',
  description: 'never answered',
  extends: [],
  identifyBy: [],
  derivedBy: [],
  requires: [],
  iri: null,
  annotations: null,
  relationships: [],
  mapping: expression ? { objectMappings: [{ expression }], linkMappings: [] } : null,
  ...more,
});

const CONCEPTS = [
  concept('Supplier', { annotations: { 'knecta:display_name': 'Vendor' } }, 'suppliers.f0'),
  concept('Contract'),
  concept('Payment', {}, 'gone.f0'),
  concept('Preferred', { derivedBy: ['x'] }),
  concept('Code', { type: 'value' }),
];

describe('DataLinkService.ontologiesOf', () => {
  const ontologies = [
    { id: 'o1', name: 'Purchasing', status: 'ready', sourceModelHash: hashSemanticModel(MODEL), dataAgentEnabled: true },
    { id: 'o2', name: 'Secret', status: 'ready', sourceModelHash: null, dataAgentEnabled: true },
  ];

  it('answers the reachable ontologies, counts the others, and names concepts per table', async () => {
    const answer = await setup({ ontologies, levels: [['o1', 'use']], concepts: CONCEPTS }).service.ontologiesOf('m1', user());
    expect(answer.hidden).toBe(1);
    expect(answer.items).toEqual([
      { id: 'o1', name: 'Purchasing', status: 'ready', graph: 'current', canEdit: false, dataAgentEnabled: true, concepts: { total: 3, withData: 2 } },
    ]);
    expect(answer.tables).toEqual([
      { dataset: 'suppliers', concepts: [{ ontologyId: 'o1', name: 'Supplier', displayName: 'Vendor' }] },
      { dataset: 'invoices', concepts: [] },
      { dataset: 'late', concepts: [] },
    ]);
    expect(JSON.stringify(answer)).not.toMatch(/Secret|never answered/);
  });

  it('names nothing without ontologies:read', async () => {
    const { service, access } = setup({ ontologies, levels: [['o1', 'owner']] });
    await expect(service.ontologiesOf('m1', user([]))).resolves.toEqual({ items: [], hidden: 2, tables: [] });
    expect(access.levelsOf).not.toHaveBeenCalled();
  });
});

describe('conceptDataCounts', () => {
  it('counts what BusinessSummary.status counts, mapped and partly mapped as with data', async () => {
    const documents = CONCEPTS.map((c) => rowToConcept(c as never, []));
    const mappings = CONCEPTS.flatMap((c) => (c.mapping ? [{ concept: c.name, object_mappings: c.mapping.objectMappings, link_mappings: [] }] : []));
    const projection = buildBusinessProjection({ document: { concepts: documents }, mappings: mappings as never, semanticModel: MODEL });
    const index = await SliceIndex.build(
      projection.concepts.map((c) => ({ ...c, displayName: c.displayName ?? null, summary: null, domain: null, synonyms: [], sources: [] })) as never,
      [],
      undefined,
      async () => undefined,
    );
    const { status } = buildSummary(index);
    const types = new Map(documents.map((d) => [d.name, d.type]));
    const counts = conceptDataCounts(documents.map((d) => deriveStatus(d, mappings.find((m) => m.concept === d.name) as never, MODEL, types).status));
    expect(counts).toEqual({ total: status.none + status.partial + status.conflicting + status.mapped, withData: status.partial + status.mapped });
  });
});
