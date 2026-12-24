/**
 * The physical ontology graph held in memory, for a local run of an end-to-end
 * spec on a machine without Neo4j (`E2E_MEMORY_GRAPH=1`). CI never sets it: it
 * runs on a real Neo4j.
 *
 * What is real: the graph rows come from `buildGraphPayload`, the builder that
 * writes Neo4j. What is stubbed: every Cypher read and write. Vector search
 * finds nothing (grounding then matches by words), the business projection is
 * not written, and the business catalog is read from PostgreSQL.
 *
 * The graph endpoint answers from the same rows (a null property is absent, as
 * in Neo4j; dataset nodes and the relationships between them only). The counts
 * the Ontology Doctor reads are those of the rows, and its business counts are
 * those of PostgreSQL, so a local run proves nothing about either: both are
 * first proven on Neo4j.
 */
import { NeoGraphService } from '../../src/neo-graph/neo-graph.service';
import { GraphFence } from '../../src/ontologies/build/graph-fence';
import { NeoOntologyService } from '../../src/ontologies/neo-ontology.service';
import { JoinPathResolverService } from '../../src/ontologies/join-paths/join-path-resolver.service';
import { BusinessTermsReader, mappingExpressions, mappingFieldsByDataset } from '../../src/ontologies/grounding/business-terms.reader';
import { GraphCountReader } from '../../src/ontologies/doctor/graph-count-reader.service';
import { buildGraphPayload, graphPayloadCounts, type GraphPayload } from '../../src/ontologies/utils/graph-payload.util';
import type { PrismaService } from '../../src/prisma/prisma.service';

export function useMemoryGraph(prisma?: () => PrismaService): void {
  if (process.env.CI) throw new Error('E2E_MEMORY_GRAPH is for local runs; CI runs on Neo4j');
  const graphs = new Map<string, GraphPayload>();
  const of = (id: string): GraphPayload =>
    graphs.get(id) ?? { datasetNodes: [], fieldNodes: [], relationshipEdges: [], metricNodes: [], meta: { name: '', description: '', aiContext: '', graphVersion: 2 } };

  const businessCounts = async (ontologyId: string) => {
    if (!prisma) throw new Error('useMemoryGraph needs the application database to count business concepts');
    return {
      Concept: await prisma().ontologyConcept.count({ where: { ontologyId } }),
      ConceptRelationship: await prisma().ontologyConceptRelationship.count({ where: { ontologyId } }),
    };
  };

  const emptyTx = { run: async () => ({ records: [], summary: { counters: { updates: () => ({}) } } }) };
  jest.spyOn(NeoGraphService.prototype, 'onModuleInit').mockResolvedValue(undefined);
  jest.spyOn(NeoGraphService.prototype, 'onModuleDestroy').mockResolvedValue(undefined);
  jest.spyOn(NeoGraphService.prototype, 'readTransaction').mockImplementation(async (work: any) => work(emptyTx));
  jest.spyOn(NeoGraphService.prototype, 'writeTransaction').mockImplementation(async (work: any) => work(emptyTx));

  // Nothing keeps the fence of a build (#772) here: every write is let in
  jest.spyOn(GraphFence.prototype, 'check').mockResolvedValue(undefined);

  const neo = NeoOntologyService.prototype;
  jest.spyOn(neo, 'loadGraph').mockImplementation(async (id, model, options) => {
    const payload = buildGraphPayload(model, options?.sources);
    graphs.set(id, payload);
    return { nodeCount: payload.datasetNodes.length + payload.fieldNodes.length, relationshipCount: payload.relationshipEdges.length };
  });
  jest.spyOn(neo, 'deleteGraph').mockImplementation(async (id) => void graphs.delete(id));
  const properties = (row: object) =>
    Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as Record<string, any>;
  jest.spyOn(neo, 'getGraph').mockImplementation(async (id) => {
    const g = of(id);
    return {
      nodes: g.datasetNodes.map((d) => ({ id: d.name, label: 'Dataset' as const, name: d.name, properties: properties(d) })),
      edges: g.relationshipEdges.map(({ fromDataset, toDataset, ...edge }) => ({
        id: edge.name,
        source: fromDataset,
        target: toDataset,
        type: 'RELATES_TO',
        properties: properties(edge),
      })),
    };
  });
  jest.spyOn(GraphCountReader.prototype, 'read').mockImplementation(async (id: string) => {
    const business = await businessCounts(id);
    return { reachable: true, physical: graphs.has(id) ? graphPayloadCounts(of(id)) : {}, business };
  });
  jest.spyOn(neo, 'getGroundingCatalog').mockImplementation(async (id) => {
    const g = of(id);
    const datasets = g.datasetNodes.map((d) => ({
      name: d.name,
      label: d.label,
      source: d.source,
      description: d.description,
      synonyms: d.synonyms,
      primaryKey: d.primaryKey,
      embedded: true,
      fields: g.fieldNodes.filter((f) => f.datasetName === d.name).map((f) => ({ name: f.name, label: f.label, synonyms: f.synonyms, isTime: f.isTime })),
    }));
    return { datasets, fieldCount: g.fieldNodes.length, embeddedFieldCount: g.fieldNodes.length };
  });
  jest.spyOn(neo, 'getModelContext').mockImplementation(async (id) => of(id).meta);
  jest.spyOn(neo, 'listDatasets').mockImplementation(async (id) => of(id).datasetNodes);
  jest.spyOn(neo, 'getDatasetsByNames').mockImplementation(async (id, names) => of(id).datasetNodes.filter((d) => names.includes(d.name)));
  const metrics = (id: string) =>
    of(id).metricNodes.map((m) => ({ ...m, expressions: JSON.parse(m.expressions) as Record<string, string> }));
  jest.spyOn(neo, 'listMetrics').mockImplementation(async (id) => metrics(id));
  jest.spyOn(neo, 'getMetricsByNames').mockImplementation(async (id, names) => metrics(id).filter((m) => names.includes(m.name)));

  jest.spyOn(JoinPathResolverService.prototype, 'getTopology').mockImplementation(async (id) => {
    const g = of(id);
    const sourceKeys = Object.fromEntries(g.datasetNodes.flatMap((d) => (d.sourceKey ? [[d.name, d.sourceKey]] : [])));
    return {
      datasets: g.datasetNodes.map((d) => d.name).sort(),
      edges: g.relationshipEdges.map((r) => ({
        relationshipName: r.name,
        fromDataset: r.fromDataset,
        toDataset: r.toDataset,
        fromColumns: JSON.parse(r.fromColumns) as string[],
        toColumns: JSON.parse(r.toColumns) as string[],
        ...(r.aiContext ? { aiContext: r.aiContext } : {}),
        // As the real loader: usable only once the run's connections and the review state say so
        ...(r.crossSource ? { crossSource: true, usable: false, blockedBy: 'not_checked' } : {}),
      })),
      ...(Object.keys(sourceKeys).length > 0 ? { sourceKeys } : {}),
    };
  });

  jest.spyOn(BusinessTermsReader.prototype, 'searchVector').mockResolvedValue({ concepts: [], relationships: [] });
  jest.spyOn(BusinessTermsReader.prototype, 'loadCatalog').mockImplementation(async function (this: unknown, ontologyId: string) {
    const { prisma } = this as { prisma: PrismaService };
    const rows = await prisma.ontologyConcept.findMany({ where: { ontologyId }, include: { mapping: true }, orderBy: { name: 'asc' } });
    return {
      concepts: rows.map((c) => {
        const mapsTo = mappingFieldsByDataset(mappingExpressions([c.mapping?.objectMappings, c.mapping?.linkMappings])).map((m) => m.dataset).sort();
        return {
          name: c.name,
          type: c.type === 'value' ? ('value' as const) : ('entity' as const),
          displayName: c.displayName,
          description: c.description,
          synonyms: [],
          status: mapsTo.length > 0 ? ('mapped' as const) : ('none' as const),
          mapsTo,
        };
      }),
      relationships: [],
    };
  });
}
