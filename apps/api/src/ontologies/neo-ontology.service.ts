import { Injectable, Logger } from '@nestjs/common';
import { NeoGraphService } from '../neo-graph/neo-graph.service';
import { NeoVectorService } from '../neo-graph/neo-vector.service';
import { EmbeddingService } from '../embedding/embedding.service';
import type { SourceRef } from '../semantic-models/sources/dataset-source';
import { asStringArray, buildGraphPayload, datasetNodeSource, datasetNodeYaml, type DatasetNodeSource } from './utils/graph-payload.util';
import { ONTOLOGY_GRAPH_VERSION } from './utils/graph-v2.util';
import {
  datasetEmbeddingText,
  fieldEmbeddingText,
  metricEmbeddingText,
} from './utils/embedding-text.util';

/** Texts per embedding request. */
export const EMBEDDING_BATCH_SIZE = 256;

/** What `generateAndStoreEmbeddings` needs from each node. */
interface EmbeddingInput {
  datasets: Array<{ name: string; label: string; description: string; synonyms: string[] }>;
  fields: Array<{
    datasetName: string;
    name: string;
    label: string;
    description: string;
    synonyms: string[];
  }>;
  metrics: Array<{ name: string; description: string; synonyms: string[] }>;
}

/**
 * Neo4j properties that never leave the API in a graph response (BO.2).
 * `embedding` is a 1536-number vector on every Dataset, Field and Metric node:
 * the browser never uses it, it dominates the payload, and nothing outside the
 * API needs it. Cypher that searches by embedding reads it directly and is not
 * affected.
 */
export const GRAPH_RESPONSE_HIDDEN_PROPERTIES: readonly string[] = ['embedding'];

/**
 * Copy a Neo4j property map into a plain object, leaving out
 * `GRAPH_RESPONSE_HIDDEN_PROPERTIES`. The one place the deny-list is applied.
 */
export function toGraphResponseProperties(
  props: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const key in props ?? {}) {
    if (GRAPH_RESPONSE_HIDDEN_PROPERTIES.includes(key)) continue;
    properties[key] = (props as Record<string, unknown>)[key];
  }
  return properties;
}

/**
 * The source columns of a Dataset record. A record of a test double may lack
 * the columns added by #674: a missing one reads as absent.
 */
function nodeSourceOf(record: { get(key: string): unknown; has?: (key: string) => boolean }): { source: unknown; sourceKind: unknown; sourceTables: unknown } {
  const read = (key: string): unknown => {
    try {
      return record.has && !record.has(key) ? undefined : record.get(key);
    } catch {
      return undefined;
    }
  };
  return { source: read('source'), sourceKind: read('sourceKind'), sourceTables: read('sourceTables') };
}

export interface GraphNode {
  id: string;
  label: 'Dataset' | 'Field' | 'Metric';
  name: string;
  properties: Record<string, unknown>;
}

/**
 * A metric loaded from the semantic model (graph version 2).
 */
export interface OntologyMetric {
  name: string;
  description: string;
  /** Expression per OSI dialect, e.g. { ANSI_SQL: 'SUM(public.orders.amount)' } */
  expressions: Record<string, string>;
  synonyms: string[];
  aiContext: string;
  /** Names of the datasets the expression references (USES edges) */
  datasets: string[];
  /** True when no dataset could be resolved from the expression */
  unresolved: boolean;
}

/**
 * Model-level context stored on the ontology's OntologyMeta node.
 */
export interface OntologyModelContext {
  name: string;
  description: string;
  aiContext: string;
  graphVersion: number;
}

/** Range indexes the version 2 graph relies on. Names are stable for IF NOT EXISTS. */
const GRAPH_INDEXES = [
  'CREATE INDEX dataset_ontology_id IF NOT EXISTS FOR (n:Dataset) ON (n.ontologyId)',
  'CREATE INDEX dataset_ontology_id_name IF NOT EXISTS FOR (n:Dataset) ON (n.ontologyId, n.name)',
  'CREATE INDEX field_ontology_id IF NOT EXISTS FOR (n:Field) ON (n.ontologyId)',
  'CREATE INDEX field_ontology_id_name IF NOT EXISTS FOR (n:Field) ON (n.ontologyId, n.name)',
  'CREATE INDEX metric_ontology_id IF NOT EXISTS FOR (n:Metric) ON (n.ontologyId)',
  'CREATE INDEX metric_ontology_id_name IF NOT EXISTS FOR (n:Metric) ON (n.ontologyId, n.name)',
  'CREATE INDEX ontology_meta_ontology_id IF NOT EXISTS FOR (n:OntologyMeta) ON (n.ontologyId)',
];

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** A dataset as the grounding service sees it (no YAML). */
export interface GroundingCatalogDataset {
  name: string;
  label: string;
  source: string;
  description: string;
  synonyms: string[];
  primaryKey: string[];
  /** True when the Dataset node has an embedding. */
  embedded: boolean;
  fields: Array<{ name: string; label: string; synonyms: string[]; isTime: boolean }>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  properties: Record<string, unknown>;
}

@Injectable()
export class NeoOntologyService {
  private readonly logger = new Logger(NeoOntologyService.name);
  private indexesEnsured = false;

  constructor(
    private readonly neoGraphService: NeoGraphService,
    private readonly embeddingService: EmbeddingService,
    private readonly neoVectorService: NeoVectorService,
  ) {}

  /**
   * Create graph representation in Neo4j from semantic model
   */
  async createGraph(
    ontologyId: string,
    model: any,
    sources: readonly SourceRef[] = [],
  ): Promise<{ nodeCount: number; relationshipCount: number }> {
    const { datasetNodes, fieldNodes, relationshipEdges, metricNodes, meta } = buildGraphPayload(model, sources);

    // Indexes are schema operations and run in their own transaction
    await this.ensureIndexes();

    // Execute in a write transaction with batched Cypher
    await this.neoGraphService.writeTransaction(async (tx) => {
      // Step 1: Create Dataset nodes
      if (datasetNodes.length > 0) {
        await tx.run(
          `
          UNWIND $datasets AS d
          CREATE (ds:Dataset {
            ontologyId: $ontologyId,
            name: d.name,
            label: d.label,
            source: d.source,
            sourceKey: d.sourceKey,
            sourceKind: d.sourceKind,
            sourceTables: d.sourceTables,
            sourceKeys: d.sourceKeys,
            description: d.description,
            yaml: d.yaml,
            primaryKey: d.primaryKey,
            uniqueKeys: d.uniqueKeys,
            synonyms: d.synonyms,
            aiContext: d.aiContext
          })
          `,
          { datasets: datasetNodes, ontologyId },
        );
      }

      // Step 2: Create Field nodes + HAS_FIELD relationships
      if (fieldNodes.length > 0) {
        await tx.run(
          `
          UNWIND $fields AS f
          MATCH (ds:Dataset {ontologyId: $ontologyId, name: f.datasetName})
          CREATE (fld:Field {
            ontologyId: $ontologyId,
            datasetName: f.datasetName,
            name: f.name,
            expression: f.expression,
            label: f.label,
            description: f.description,
            yaml: f.yaml,
            synonyms: f.synonyms,
            isTime: f.isTime,
            aiContext: f.aiContext
          })
          CREATE (ds)-[:HAS_FIELD]->(fld)
          `,
          { fields: fieldNodes, ontologyId },
        );
      }

      // Step 3: Create RELATES_TO relationships between datasets
      if (relationshipEdges.length > 0) {
        await tx.run(
          `
          UNWIND $relationships AS r
          MATCH (fromDs:Dataset {ontologyId: $ontologyId, name: r.fromDataset})
          MATCH (toDs:Dataset {ontologyId: $ontologyId, name: r.toDataset})
          CREATE (fromDs)-[:RELATES_TO {
            name: r.name,
            from: r.from,
            to: r.to,
            fromColumns: r.fromColumns,
            toColumns: r.toColumns,
            yaml: r.yaml,
            aiContext: r.aiContext,
            crossSource: r.crossSource
          }]->(toDs)
          `,
          { relationships: relationshipEdges, ontologyId },
        );
      }

      // Step 4: Create Metric nodes + USES edges to the datasets they reference
      if (metricNodes.length > 0) {
        await tx.run(
          `
          UNWIND $metrics AS m
          CREATE (mt:Metric {
            ontologyId: $ontologyId,
            name: m.name,
            description: m.description,
            expressions: m.expressions,
            synonyms: m.synonyms,
            aiContext: m.aiContext,
            yaml: m.yaml,
            unresolved: m.unresolved
          })
          WITH mt, m
          UNWIND m.datasets AS dsName
          MATCH (ds:Dataset {ontologyId: $ontologyId, name: dsName})
          CREATE (mt)-[:USES]->(ds)
          `,
          { metrics: metricNodes, ontologyId },
        );
      }

      // Step 5: Model-level context and graph version
      await tx.run(
        `
        CREATE (:OntologyMeta {
          ontologyId: $ontologyId,
          name: $meta.name,
          description: $meta.description,
          aiContext: $meta.aiContext,
          graphVersion: $meta.graphVersion
        })
        `,
        { meta, ontologyId },
      );
    });

    const usesEdgeCount = metricNodes.reduce((sum, m) => sum + m.datasets.length, 0);
    // Dataset + Field + Metric nodes, plus the one OntologyMeta node
    const nodeCount = datasetNodes.length + fieldNodes.length + metricNodes.length + 1;
    // HAS_FIELD + RELATES_TO + USES edges
    const relationshipCount = fieldNodes.length + relationshipEdges.length + usesEdgeCount;

    this.logger.log(
      `Created graph v${ONTOLOGY_GRAPH_VERSION} for ontology ${ontologyId}: ${nodeCount} nodes, ${relationshipCount} relationships, ${metricNodes.length} metrics`,
    );

    // Step 6: Generate and store embeddings for Dataset, Field and Metric nodes
    await this.generateAndStoreEmbeddings(ontologyId, {
      datasets: datasetNodes,
      fields: fieldNodes,
      metrics: metricNodes,
    });

    return { nodeCount, relationshipCount };
  }

  /**
   * Create the range indexes the graph queries rely on, once per process.
   * A failure is logged and does not stop graph creation.
   */
  private async ensureIndexes(): Promise<void> {
    if (this.indexesEnsured) return;
    try {
      await this.neoGraphService.writeTransaction(async (tx) => {
        for (const statement of GRAPH_INDEXES) {
          await tx.run(statement);
        }
      });
      this.indexesEnsured = true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Failed to ensure ontology graph indexes: ${errorMessage}`);
    }
  }

  /**
   * Generate embeddings for Dataset, Field and Metric nodes (DA2.6) and store
   * them in Neo4j, in batches. Each node gets a short text naming it the way
   * a question would (see `utils/embedding-text.util.ts`); datasets no longer
   * embed their full YAML. A failure is logged and does not fail the graph:
   * retrieval then falls back to lexical matching.
   */
  private async generateAndStoreEmbeddings(
    ontologyId: string,
    input: EmbeddingInput,
  ): Promise<void> {
    try {
      const provider = this.embeddingService.getProvider();
      const labels = new Map(input.datasets.map((d) => [d.name, d.label]));

      const embedAll = async (texts: string[]): Promise<number[][]> => {
        const out: number[][] = [];
        for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
          out.push(...(await provider.generateEmbeddings(texts.slice(i, i + EMBEDDING_BATCH_SIZE))));
        }
        return out;
      };

      this.logger.log(
        `Generating embeddings for ${input.datasets.length} datasets, ${input.fields.length} fields and ${input.metrics.length} metrics`,
      );

      if (input.datasets.length > 0) {
        const vectors = await embedAll(input.datasets.map((d) => datasetEmbeddingText(d)));
        await this.neoVectorService.updateNodeEmbeddings(
          ontologyId,
          'Dataset',
          input.datasets.map((d, i) => ({ name: d.name, embedding: vectors[i] })),
        );
      }

      for (let i = 0; i < input.fields.length; i += EMBEDDING_BATCH_SIZE) {
        const chunk = input.fields.slice(i, i + EMBEDDING_BATCH_SIZE);
        const vectors = await provider.generateEmbeddings(
          chunk.map((f) => fieldEmbeddingText({ ...f, datasetLabel: labels.get(f.datasetName) })),
        );
        await this.neoVectorService.updateFieldEmbeddings(
          ontologyId,
          chunk.map((f, j) => ({ datasetName: f.datasetName, name: f.name, embedding: vectors[j] })),
        );
      }

      if (input.metrics.length > 0) {
        const vectors = await embedAll(input.metrics.map((m) => metricEmbeddingText(m)));
        await this.neoVectorService.updateNodeEmbeddings(
          ontologyId,
          'Metric',
          input.metrics.map((m, i) => ({ name: m.name, embedding: vectors[i] })),
        );
      }

      // Kept for the deprecated NeoVectorService.searchSimilar; scoped search needs no index.
      await this.neoVectorService.ensureVectorIndex(
        'dataset_embedding',
        'Dataset',
        'embedding',
        provider.getDimensions(),
        'cosine',
      );

      this.logger.log(`Embeddings stored for ontology ${ontologyId}`);
    } catch (error) {
      // Log but don't fail graph creation if embedding generation fails
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Failed to generate embeddings for ontology ${ontologyId}: ${errorMessage}`,
      );
    }
  }

  /**
   * Backfill embeddings for an existing ontology.
   * Reads dataset, field and metric info from Neo4j and generates embeddings.
   */
  async backfillEmbeddings(ontologyId: string): Promise<void> {
    const graph = await this.getGraph(ontologyId);
    const str = (v: unknown) => (typeof v === 'string' ? v : '');

    const input: EmbeddingInput = { datasets: [], fields: [], metrics: [] };
    for (const n of graph.nodes) {
      const p = n.properties;
      if (n.label === 'Dataset') {
        input.datasets.push({
          name: str(p.name),
          label: str(p.label),
          description: str(p.description),
          synonyms: asStringArray(p.synonyms),
        });
      } else if (n.label === 'Field') {
        input.fields.push({
          datasetName: str(p.datasetName),
          name: str(p.name),
          label: str(p.label),
          description: str(p.description),
          synonyms: asStringArray(p.synonyms),
        });
      } else if (n.label === 'Metric') {
        input.metrics.push({
          name: str(p.name),
          description: str(p.description),
          synonyms: asStringArray(p.synonyms),
        });
      }
    }

    await this.generateAndStoreEmbeddings(ontologyId, input);
  }

  /**
   * Retrieve graph data for visualization. Node and edge `properties` never
   * include `GRAPH_RESPONSE_HIDDEN_PROPERTIES` (the embedding vectors).
   */
  async getGraph(
    ontologyId: string,
  ): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
    return this.neoGraphService.readTransaction(async (tx) => {
      // Fetch nodes
      const nodesResult = await tx.run(
        `
        MATCH (n {ontologyId: $ontologyId})
        WHERE NOT n:OntologyMeta AND NOT n:Concept AND NOT n:ConceptRelationship
        RETURN elementId(n) AS id, labels(n) AS labels, properties(n) AS props
        `,
        { ontologyId },
      );

      const nodes: GraphNode[] = nodesResult.records.map((record) => {
        const id = record.get('id');
        const labels = record.get('labels') as string[];
        const props = record.get('props');

        // Determine label (Dataset, Metric or Field)
        const label: GraphNode['label'] = labels.includes('Dataset')
          ? 'Dataset'
          : labels.includes('Metric')
            ? 'Metric'
            : 'Field';

        // Plain object without hidden properties (no embedding vectors)
        const properties = toGraphResponseProperties(props);
        // A graph built before #674 holds the query of a query dataset: it never leaves the graph
        if (label === 'Dataset') {
          const view = datasetNodeSource(properties);
          if (view.sourceKind === 'query') {
            const yamlText = datasetNodeYaml(properties);
            Object.assign(properties, view);
            if ('yaml' in properties) properties.yaml = yamlText;
          }
        }

        return {
          id,
          label,
          name: properties.name as string,
          properties,
        };
      });

      // Fetch relationships
      const edgesResult = await tx.run(
        `
        MATCH (a {ontologyId: $ontologyId})-[r]->(b {ontologyId: $ontologyId})
        WHERE NOT a:Concept AND NOT a:ConceptRelationship
        RETURN elementId(a) AS sourceId, elementId(b) AS targetId, type(r) AS type, properties(r) AS props, elementId(r) AS id
        `,
        { ontologyId },
      );

      const edges: GraphEdge[] = edgesResult.records.map((record) => {
        const sourceId = record.get('sourceId');
        const targetId = record.get('targetId');
        const type = record.get('type');
        const props = record.get('props');
        const id = record.get('id');

        // Plain object without hidden properties
        const properties = toGraphResponseProperties(props);

        return {
          id,
          source: sourceId,
          target: targetId,
          type,
          properties,
        };
      });

      return { nodes, edges };
    });
  }

  /**
   * List all datasets in the ontology (lightweight, no fields or relationships)
   */
  async listDatasets(
    ontologyId: string,
  ): Promise<Array<{ name: string; label: string; description: string } & DatasetNodeSource>> {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (d:Dataset {ontologyId: $ontologyId})
        RETURN d.name AS name, d.label AS label, d.description AS description, d.source AS source,
               d.sourceKind AS sourceKind, d.sourceTables AS sourceTables
        ORDER BY d.name
        `,
        { ontologyId },
      );

      return result.records.map((record) => ({
        name: record.get('name') as string,
        label: (record.get('label') as string) || '',
        description: (record.get('description') as string) || '',
        ...datasetNodeSource(nodeSourceOf(record)),
      }));
    });
  }

  /**
   * Get specific datasets by name with YAML (for schema inspection)
   */
  async getDatasetsByNames(
    ontologyId: string,
    names: string[],
  ): Promise<Array<{ name: string; description: string; yaml: string } & DatasetNodeSource>> {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (d:Dataset {ontologyId: $ontologyId})
        WHERE d.name IN $names
        RETURN d.name AS name, d.description AS description, d.source AS source, d.yaml AS yaml,
               d.sourceKind AS sourceKind, d.sourceTables AS sourceTables
        `,
        { ontologyId, names },
      );

      return result.records.map((record) => ({
        name: record.get('name') as string,
        description: (record.get('description') as string) || '',
        ...datasetNodeSource(nodeSourceOf(record)),
        yaml: datasetNodeYaml({ ...nodeSourceOf(record), yaml: record.get('yaml') }),
      }));
    });
  }

  /**
   * Get relationships involving specific datasets (for join hints)
   */
  async getDatasetRelationships(
    ontologyId: string,
    datasetNames: string[],
  ): Promise<Array<{ fromDataset: string; toDataset: string; name: string; fromColumns: string; toColumns: string }>> {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (from:Dataset {ontologyId: $ontologyId})-[r:RELATES_TO]->(to:Dataset {ontologyId: $ontologyId})
        WHERE from.name IN $datasetNames OR to.name IN $datasetNames
        RETURN from.name AS fromDataset, to.name AS toDataset,
               r.name AS name, r.fromColumns AS fromColumns, r.toColumns AS toColumns
        `,
        { ontologyId, datasetNames },
      );

      return result.records.map((record) => ({
        fromDataset: record.get('fromDataset') as string,
        toDataset: record.get('toDataset') as string,
        name: (record.get('name') as string) || '',
        fromColumns: (record.get('fromColumns') as string) || '[]',
        toColumns: (record.get('toColumns') as string) || '[]',
      }));
    });
  }

  /**
   * Get all RELATES_TO edges for an ontology (not filtered by dataset names)
   */
  async getAllRelationships(
    ontologyId: string,
  ): Promise<
    Array<{
      fromDataset: string;
      toDataset: string;
      name: string;
      fromColumns: string[];
      toColumns: string[];
      /** Relationship ai_context (empty for version 1 graphs) */
      aiContext: string;
    }>
  > {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (from:Dataset {ontologyId: $ontologyId})-[r:RELATES_TO]->(to:Dataset {ontologyId: $ontologyId})
        RETURN from.name AS fromDataset, to.name AS toDataset,
               r.name AS name, r.fromColumns AS fromColumns, r.toColumns AS toColumns,
               r.aiContext AS aiContext
        `,
        { ontologyId },
      );

      return result.records.map((record) => ({
        fromDataset: record.get('fromDataset') as string,
        toDataset: record.get('toDataset') as string,
        name: (record.get('name') as string) || '',
        fromColumns: JSON.parse((record.get('fromColumns') as string) || '[]'),
        toColumns: JSON.parse((record.get('toColumns') as string) || '[]'),
        aiContext: (record.get('aiContext') as string) || '',
      }));
    });
  }

  /**
   * List all metrics of the ontology with the datasets they use.
   * Empty for version 1 graphs (no Metric nodes).
   */
  async listMetrics(ontologyId: string): Promise<OntologyMetric[]> {
    return this.readMetrics(ontologyId, null);
  }

  /**
   * Get specific metrics by name.
   */
  async getMetricsByNames(ontologyId: string, names: string[]): Promise<OntologyMetric[]> {
    if (names.length === 0) return [];
    return this.readMetrics(ontologyId, names);
  }

  private async readMetrics(ontologyId: string, names: string[] | null): Promise<OntologyMetric[]> {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (m:Metric {ontologyId: $ontologyId})
        ${names ? 'WHERE m.name IN $names' : ''}
        OPTIONAL MATCH (m)-[:USES]->(d:Dataset {ontologyId: $ontologyId})
        WITH m, collect(d.name) AS datasets
        RETURN m.name AS name, m.description AS description, m.expressions AS expressions,
               m.synonyms AS synonyms, m.aiContext AS aiContext, m.unresolved AS unresolved,
               datasets
        ORDER BY m.name
        `,
        names ? { ontologyId, names } : { ontologyId },
      );

      return result.records.map((record) => {
        const datasets = asStringArray(record.get('datasets')).sort();
        return {
          name: record.get('name') as string,
          description: (record.get('description') as string) || '',
          expressions: parseJson<Record<string, string>>(record.get('expressions'), {}),
          synonyms: asStringArray(record.get('synonyms')),
          aiContext: (record.get('aiContext') as string) || '',
          datasets,
          unresolved: record.get('unresolved') === true || datasets.length === 0,
        };
      });
    });
  }

  /**
   * Get the model-level context of the ontology, or null for a version 1
   * graph (no OntologyMeta node).
   */
  async getModelContext(ontologyId: string): Promise<OntologyModelContext | null> {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (o:OntologyMeta {ontologyId: $ontologyId})
        RETURN o.name AS name, o.description AS description, o.aiContext AS aiContext,
               o.graphVersion AS graphVersion
        LIMIT 1
        `,
        { ontologyId },
      );

      const record = result.records[0];
      if (!record) return null;
      const version = record.get('graphVersion') as unknown;
      return {
        name: (record.get('name') as string) || '',
        description: (record.get('description') as string) || '',
        aiContext: (record.get('aiContext') as string) || '',
        // Neo4j integers may come back as { low, high } objects
        graphVersion:
          typeof version === 'number'
            ? version
            : Number((version as { toNumber?: () => number })?.toNumber?.() ?? version ?? 0),
      };
    });
  }

  /**
   * Names, labels, synonyms and embedding presence of every dataset and field
   * of an ontology, without YAML (DA2.6). Used by the grounding service for
   * lexical matching and roll-up; small enough to cache per ontology.
   */
  async getGroundingCatalog(ontologyId: string): Promise<{
    datasets: GroundingCatalogDataset[];
    fieldCount: number;
    embeddedFieldCount: number;
  }> {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (d:Dataset {ontologyId: $ontologyId})
        OPTIONAL MATCH (d)-[:HAS_FIELD]->(f:Field {ontologyId: $ontologyId})
        WITH d, collect(CASE WHEN f IS NULL THEN null ELSE {
          name: f.name,
          label: f.label,
          synonyms: f.synonyms,
          isTime: f.isTime,
          embedded: f.embedding IS NOT NULL
        } END) AS fields
        RETURN d.name AS name, d.label AS label, d.source AS source,
               d.sourceKind AS sourceKind, d.sourceTables AS sourceTables,
               d.description AS description, d.synonyms AS synonyms,
               d.primaryKey AS primaryKey, d.embedding IS NOT NULL AS embedded,
               fields
        ORDER BY d.name
        `,
        { ontologyId },
      );

      let fieldCount = 0;
      let embeddedFieldCount = 0;
      const datasets = result.records.map((record) => {
        const fields = ((record.get('fields') as Array<Record<string, unknown>>) || [])
          .filter(Boolean)
          .map((f) => {
            fieldCount += 1;
            if (f.embedded === true) embeddedFieldCount += 1;
            return {
              name: (f.name as string) || '',
              label: (f.label as string) || '',
              synonyms: asStringArray(f.synonyms),
              isTime: f.isTime === true,
            };
          });
        return {
          name: record.get('name') as string,
          label: (record.get('label') as string) || '',
          ...datasetNodeSource(nodeSourceOf(record)),
          description: (record.get('description') as string) || '',
          synonyms: asStringArray(record.get('synonyms')),
          primaryKey: asStringArray(record.get('primaryKey')),
          embedded: record.get('embedded') === true,
          fields,
        };
      });
      return { datasets, fieldCount, embeddedFieldCount };
    });
  }

  /**
   * Find join paths between two datasets using Neo4j's shortestPath
   */
  async findJoinPaths(
    ontologyId: string,
    fromDataset: string,
    toDataset: string,
  ): Promise<
    Array<{
      datasets: string[];
      edges: Array<{
        fromDataset: string;
        toDataset: string;
        name: string;
        fromColumns: string[];
        toColumns: string[];
      }>;
    }>
  > {
    return this.neoGraphService.readTransaction(async (tx) => {
      const result = await tx.run(
        `
        MATCH (start:Dataset {ontologyId: $ontologyId, name: $fromDataset}),
              (end:Dataset {ontologyId: $ontologyId, name: $toDataset}),
              path = shortestPath((start)-[:RELATES_TO*..5]-(end))
        RETURN [n IN nodes(path) | n.name] AS pathNames,
               [r IN relationships(path) | {
                 from: startNode(r).name,
                 to: endNode(r).name,
                 name: r.name,
                 fromColumns: r.fromColumns,
                 toColumns: r.toColumns
               }] AS rels
        LIMIT 3
        `,
        { ontologyId, fromDataset, toDataset },
      );

      return result.records.map((record) => {
        const datasets = record.get('pathNames') as string[];
        const rels = record.get('rels') as Array<{
          from: string;
          to: string;
          name: string;
          fromColumns: string;
          toColumns: string;
        }>;

        return {
          datasets,
          edges: rels.map((r) => ({
            fromDataset: r.from,
            toDataset: r.to,
            name: r.name || '',
            fromColumns: JSON.parse(r.fromColumns || '[]'),
            toColumns: JSON.parse(r.toColumns || '[]'),
          })),
        };
      });
    });
  }

  /**
   * Delete the physical graph from Neo4j. The business projection (Concept,
   * ConceptRelationship) is kept: a rebuild never deletes a concept (epic
   * #202, 4.1); its MAPS_TO edges go with the old Dataset nodes until the
   * next projection refresh. BusinessProjectionService.removeAll drops it.
   */
  async deleteGraph(ontologyId: string): Promise<void> {
    await this.neoGraphService.writeTransaction(async (tx) => {
      await tx.run(
        `
        MATCH (n {ontologyId: $ontologyId})
        WHERE NOT n:Concept AND NOT n:ConceptRelationship
        DETACH DELETE n
        `,
        { ontologyId },
      );
    });

    this.logger.log(`Deleted graph for ontology ${ontologyId}`);
  }
}
