import { Injectable, Logger } from '@nestjs/common';
import { NeoGraphService } from '../neo-graph/neo-graph.service';
import { NeoVectorService } from '../neo-graph/neo-vector.service';
import { WriteRefusedError } from '../common/utils/write-refused-error';
import { runYielding } from '../common/utils/yield-to-event-loop';
import { embedInBatches } from '../embedding/embed-in-batches';
import { EmbeddingService } from '../embedding/embedding.service';
import type { EmbeddingProvider } from '../embedding/providers/embedding-provider.interface';
import type { SourceRef } from '../semantic-models/sources/dataset-source';
import { batchesOf, deleteInBatches, toCount, writeWith, type BatchHooks } from '../neo-graph/neo-batch.util';
import {
  asStringArray,
  datasetNodeSource,
  datasetNodeYaml,
  graphEmbeddingInput,
  graphPayloadCounts,
  graphRows,
  type GraphCountInput,
  type GraphCounts,
  type DatasetNodeSource,
  type GraphEmbeddingInput,
} from './utils/graph-payload.util';
import { errorClass } from './build/build-error-code';
import { GraphFence } from './build/graph-fence';
import { embeddingOutcome, type EmbeddingOutcome, type EmbeddingProgress } from './build/embedding-outcome';
import { ONTOLOGY_GRAPH_VERSION } from './utils/graph-v2.util';
import {
  datasetEmbeddingText,
  fieldEmbeddingText,
  metricEmbeddingText,
} from './utils/embedding-text.util';

/** Texts per embedding request. */
export const EMBEDDING_BATCH_SIZE = 256;

/** Characters of YAML in one write transaction, about: a wide or well described table weighs more than a row count shows. */
const MAX_BATCH_YAML_CHARS = 2_000_000;

/** The nodes of an ontology that have no vector yet. */
export const NODES_WITHOUT_EMBEDDING = (['Dataset', 'Field', 'Metric'] as const)
  .map(
    (label) =>
      `MATCH (n:${label} {ontologyId: $ontologyId}) WHERE n.embedding IS NULL RETURN '${label}' AS kind, n.datasetName AS datasetName, n.name AS name`,
  )
  .join('\nUNION ALL\n');

/** One node to embed. */
type GraphEmbeddingItem =
  | ({ kind: 'Dataset' } & GraphEmbeddingInput['datasets'][number])
  | ({ kind: 'Field' } & GraphEmbeddingInput['fields'][number])
  | ({ kind: 'Metric' } & GraphEmbeddingInput['metrics'][number]);

/** Field names repeat across datasets; no other label has a dataset. */
const nodeKey = (kind: string, datasetName: unknown, name: unknown) =>
  JSON.stringify([kind, kind === 'Field' ? datasetName : null, name]);
const itemKey = (item: GraphEmbeddingItem) =>
  nodeKey(item.kind, item.kind === 'Field' ? item.datasetName : null, item.name);

export interface EmbedGraphOptions {
  /** Called with the texts stored so far, first with 0. */
  onProgress?: EmbeddingProgress;
  /** Embed only the nodes that have no vector yet (the retry of a failed step). */
  onlyMissing?: boolean;
  /** Awaited before each batch of vectors is stored; what it throws ends the work and is thrown. */
  beforeBatch?: BatchHooks['beforeBatch'];
  inWrite?: BatchHooks['inWrite'];
}

export interface LoadGraphOptions {
  /** The sources of the model (#648); without them a dataset has the source its document states. */
  sources?: readonly SourceRef[];
  /** Names of the relationships that no answer joins on (#1345, `heldBackRelationships`): their edges are written with that mark. */
  heldBack?: ReadonlySet<string>;
  /** Called after each batch with the nodes written so far and the nodes the whole graph has. */
  onProgress?: (done: number, total: number) => void;
  /** Awaited before each batch. What it throws ends the load and is thrown, and then nothing is deleted either. */
  beforeBatch?: BatchHooks['beforeBatch'];
  /** Awaited first in each write transaction. A `WriteRefusedError` ends the load like `beforeBatch`. */
  inWrite?: BatchHooks['inWrite'];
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
 * Takes the query of a query dataset out of the properties of a Dataset node
 * on their way to a response, in place. A graph built before #674 holds it
 * as `source` and in the YAML: it never leaves the graph, whichever route
 * reads the node. A table dataset is left as it is.
 */
export function withoutQueryText(properties: Record<string, unknown>): Record<string, unknown> {
  const view = datasetNodeSource(properties);
  if (view.sourceKind !== 'query') return properties;
  const yamlText = datasetNodeYaml(properties);
  Object.assign(properties, view);
  if ('yaml' in properties) properties.yaml = yamlText;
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

/** Labels of the physical graph, in the order they are deleted: a dataset goes after the fields that hang from it. */
const PHYSICAL_LABELS = ['Field', 'Metric', 'Dataset', 'OntologyMeta'] as const;

const CREATE_DATASETS = `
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
  })`;

const CREATE_FIELDS = `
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
  CREATE (ds)-[:HAS_FIELD]->(fld)`;

const CREATE_RELATIONSHIPS = `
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
    crossSource: r.crossSource,
    heldBack: r.heldBack
  }]->(toDs)`;

const CREATE_METRICS = `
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
  CREATE (mt)-[:USES]->(ds)`;

/** Model-level context and graph version. */
const CREATE_META = `
  CREATE (:OntologyMeta {
    ontologyId: $ontologyId,
    name: $meta.name,
    description: $meta.description,
    aiContext: $meta.aiContext,
    graphVersion: $meta.graphVersion
  })`;

/** Nodes per label and edges per type that an ontology's physical graph holds. */
export const PHYSICAL_COUNTS = [
  ...['Dataset', 'Field', 'Metric', 'OntologyMeta'].map(
    (label) => `MATCH (n:${label} {ontologyId: $ontologyId}) RETURN '${label}' AS kind, count(n) AS total`,
  ),
  ...[
    ['Dataset', 'HAS_FIELD'],
    ['Dataset', 'RELATES_TO'],
    ['Metric', 'USES'],
  ].map(
    ([label, type]) =>
      `MATCH (:${label} {ontologyId: $ontologyId})-[r:${type}]->() RETURN '${type}' AS kind, count(r) AS total`,
  ),
].join('\nUNION ALL\n');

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

type Mutable<T> = { [K in keyof T]: T[K] extends ReadonlyArray<infer Row> ? Row[] : T[K] };

@Injectable()
export class NeoOntologyService {
  private readonly logger = new Logger(NeoOntologyService.name);
  private indexesEnsured = false;
  /** Which build may write the graph (#772). The methods here do not ask it: a build passes the check as `inWrite`. */
  readonly fence: GraphFence;

  constructor(
    private readonly neoGraphService: NeoGraphService,
    private readonly embeddingService: EmbeddingService,
    private readonly neoVectorService: NeoVectorService,
  ) {
    this.fence = new GraphFence(neoGraphService);
  }

  /**
   * Create graph representation in Neo4j from semantic model, embeddings included
   */
  async createGraph(
    ontologyId: string,
    model: any,
    options: LoadGraphOptions = {},
  ): Promise<{ nodeCount: number; relationshipCount: number }> {
    const counts = await this.loadGraph(ontologyId, model, options);
    await this.embedGraph(ontologyId, model);
    return counts;
  }

  /**
   * Write the nodes and edges of a semantic model to Neo4j, without
   * embeddings. The ontology must have no physical graph yet.
   *
   * Written in batches of at most 1,000 rows, each in its own transaction, so
   * the size of the model does not decide the memory Neo4j needs (epic #690,
   * OB.3). It still ends whole or not at all: when a batch fails, or Neo4j
   * holds other counts than the model gives, what was written is deleted and
   * the original error is thrown. Only `beforeBatch` and `inWrite` can forbid
   * that: they are asked for each batch of the deletion too, because the graph
   * may be another build's by then (#772).
   */
  async loadGraph(
    ontologyId: string,
    model: any,
    options: LoadGraphOptions = {},
  ): Promise<{ nodeCount: number; relationshipCount: number; heldBackCount?: number }> {
    const rows = graphRows(model, options.sources, options.heldBack);

    // Indexes are schema operations and run in their own transaction
    await this.ensureIndexes();

    // The names the rows refer to, which is all their expected counts need
    const written: Mutable<GraphCountInput> = { datasetNodes: [], fieldNodes: [], relationshipEdges: [], metricNodes: [] };
    let done = 0;
    let heldBackCount = 0;
    let refused = false;
    const beforeBatch = async () => {
      try {
        await options.beforeBatch?.();
      } catch (error) {
        refused = true;
        throw error;
      }
    };
    const { inWrite } = options;
    const isRefusal = (error: unknown) => refused || error instanceof WriteRefusedError;
    const writeAll = async <T extends { yaml: string }>(
      cypher: string,
      param: string,
      source: Iterable<T>,
      wrote: (batch: T[]) => void,
      areNodes = true,
    ) => {
      for await (const batch of batchesOf(source, { weigh: (r) => r.yaml.length, maxWeight: MAX_BATCH_YAML_CHARS })) {
        await beforeBatch();
        await writeWith(this.neoGraphService, inWrite, (tx) => tx.run(cypher, { [param]: batch, ontologyId }));
        wrote(batch);
        if (areNodes) done += batch.length;
        options.onProgress?.(done, rows.nodeCount);
      }
    };

    try {
      await writeAll(CREATE_DATASETS, 'datasets', rows.datasets(), (batch) =>
        written.datasetNodes.push(...batch.map(({ name }) => ({ name }))),
      );
      await writeAll(CREATE_FIELDS, 'fields', rows.fields(), (batch) =>
        written.fieldNodes.push(...batch.map(({ datasetName }) => ({ datasetName }))),
      );
      await writeAll(
        CREATE_RELATIONSHIPS,
        'relationships',
        rows.relationships(),
        (batch) => {
          written.relationshipEdges.push(...batch.map(({ fromDataset, toDataset }) => ({ fromDataset, toDataset })));
          heldBackCount += batch.filter((r) => r.heldBack).length;
        },
        false,
      );
      await writeAll(CREATE_METRICS, 'metrics', rows.metrics(), (batch) =>
        written.metricNodes.push(...batch.map(({ datasets }) => ({ datasets }))),
      );
      await beforeBatch();
      await writeWith(this.neoGraphService, inWrite, (tx) => tx.run(CREATE_META, { meta: rows.meta, ontologyId }));
      await this.checkCounts(ontologyId, graphPayloadCounts(written));
      options.onProgress?.(rows.nodeCount, rows.nodeCount);
    } catch (error) {
      if (isRefusal(error)) throw error;
      try {
        await this.deleteGraph(ontologyId, { beforeBatch, inWrite });
      } catch (cleanupError) {
        if (isRefusal(cleanupError)) throw cleanupError;
        this.logger.error(
          `Could not remove the unfinished graph of ontology ${ontologyId}: ${
            cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
          }`,
        );
      }
      throw error;
    }

    // Dataset + Field + Metric nodes, plus the one OntologyMeta node
    const nodeCount = rows.nodeCount;
    // HAS_FIELD + RELATES_TO + USES edges
    const relationshipCount =
      written.fieldNodes.length +
      written.relationshipEdges.length +
      written.metricNodes.reduce((sum, m) => sum + m.datasets.length, 0);

    this.logger.log(
      `Created graph v${ONTOLOGY_GRAPH_VERSION} for ontology ${ontologyId}: ${nodeCount} nodes, ${relationshipCount} relationships, ${written.metricNodes.length} metrics`,
    );

    return { nodeCount, relationshipCount, ...(heldBackCount > 0 ? { heldBackCount } : {}) };
  }

  /**
   * Generate and store the embeddings of a graph `loadGraph` has written. The
   * input is built from the model again, so the rows of the load are not kept.
   * A provider or a write that fails is in the outcome, not thrown; what
   * `beforeBatch` throws, and a write that `inWrite` refuses, is.
   *
   * With `onlyMissing` the outcome counts only the nodes that had no vector
   * (`total` 0 when none is missing); it throws when they cannot be read.
   */
  async embedGraph(ontologyId: string, model: any, options: EmbedGraphOptions = {}): Promise<EmbeddingOutcome> {
    const input = await runYielding(graphEmbeddingInput(model));
    return this.generateAndStoreEmbeddings(ontologyId, input, options);
  }

  /**
   * Compare what Neo4j holds with what the batches should have left. The
   * driver repeats a transaction whose commit it could not confirm, and a
   * batch that was in fact committed is then written twice.
   */
  private async checkCounts(ontologyId: string, expected: GraphCounts): Promise<void> {
    const result = await this.neoGraphService.readTransaction((tx) => tx.run(PHYSICAL_COUNTS, { ontologyId }));
    const actual = new Map(result.records.map((r) => [r.get('kind') as string, toCount(r.get('total'))]));
    const wrong = Object.entries(expected).filter(([kind, total]) => (actual.get(kind) ?? 0) !== total);
    if (wrong.length === 0) return;
    const parts = wrong.map(([kind, total]) => `${kind} ${actual.get(kind) ?? 0} instead of ${total}`);
    throw new Error(`The graph in Neo4j does not match the semantic model: ${parts.join(', ')}`);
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
   * them in Neo4j, with `embedInBatches`: a failed batch costs that batch
   * only, and each batch of vectors is stored in transactions of its own. Each
   * node gets a short text naming it the way a question would (see
   * `utils/embedding-text.util.ts`); datasets no longer embed their full YAML.
   * A failure is logged and returned, and does not fail the graph: retrieval
   * then falls back to lexical matching.
   */
  private async generateAndStoreEmbeddings(
    ontologyId: string,
    input: GraphEmbeddingInput,
    { onProgress, onlyMissing, beforeBatch, inWrite }: EmbedGraphOptions = {},
  ): Promise<EmbeddingOutcome> {
    let items: GraphEmbeddingItem[] = [
      ...input.datasets.map((d) => ({ kind: 'Dataset' as const, ...d })),
      ...input.fields.map((f) => ({ kind: 'Field' as const, ...f })),
      ...input.metrics.map((m) => ({ kind: 'Metric' as const, ...m })),
    ];
    if (onlyMissing) {
      const missing = await this.nodesWithoutEmbedding(ontologyId);
      items = items.filter((item) => missing.has(itemKey(item)));
    }

    let provider: EmbeddingProvider;
    try {
      provider = this.embeddingService.getProvider();
    } catch {
      this.logger.warn(`No embedding provider is configured: ontology ${ontologyId} has no new embeddings`);
      return { total: items.length, stored: 0, failed: 0, noProvider: true, errorCode: null };
    }

    const labels = new Map(input.datasets.map((d) => [d.name, d.label]));
    onProgress?.(0, items.length);
    const result = await embedInBatches({
      provider,
      items,
      textOf: (item) =>
        item.kind === 'Dataset'
          ? datasetEmbeddingText(item)
          : item.kind === 'Field'
            ? fieldEmbeddingText({ ...item, datasetLabel: labels.get(item.datasetName) })
            : metricEmbeddingText(item),
      batchSize: EMBEDDING_BATCH_SIZE,
      storeBatch: (batch, vectors) => this.storeGraphEmbeddings(ontologyId, batch, vectors, inWrite),
      beforeStore: beforeBatch,
      onProgress,
    });

    if (result.stored > 0) {
      try {
        // Kept for the deprecated NeoVectorService.searchSimilar; scoped search needs no index.
        await this.neoVectorService.ensureVectorIndex(
          'dataset_embedding',
          'Dataset',
          'embedding',
          provider.getDimensions(),
          'cosine',
        );
      } catch (error) {
        this.logger.warn(`Could not ensure the dataset vector index (${errorClass(error)})`);
      }
    }
    if (result.failed > 0) {
      // Counts and the kind of error only: a provider may repeat its input in the message.
      this.logger.warn(
        `Embeddings of ontology ${ontologyId} are incomplete: ${result.stored} of ${result.total} stored, ${result.failedBatches} batches failed (${result.errorKind}${result.stopped ? ', stopped early' : ''})`,
      );
    } else {
      this.logger.log(`${result.stored} embeddings stored for ontology ${ontologyId}`);
    }
    return embeddingOutcome(result);
  }

  /** Store the vectors of one batch; `vectors[i]` belongs to `batch[i]`. */
  private async storeGraphEmbeddings(
    ontologyId: string,
    batch: GraphEmbeddingItem[],
    vectors: number[][],
    inWrite: BatchHooks['inWrite'],
  ): Promise<void> {
    const nodes: Record<'Dataset' | 'Metric', Array<{ name: string; embedding: number[] }>> = { Dataset: [], Metric: [] };
    const fields: Array<{ datasetName: string; name: string; embedding: number[] }> = [];
    batch.forEach((item, i) => {
      if (item.kind === 'Field') fields.push({ datasetName: item.datasetName, name: item.name, embedding: vectors[i] });
      else nodes[item.kind].push({ name: item.name, embedding: vectors[i] });
    });
    if (nodes.Dataset.length > 0) await this.neoVectorService.updateNodeEmbeddings(ontologyId, 'Dataset', nodes.Dataset, inWrite);
    if (fields.length > 0) await this.neoVectorService.updateFieldEmbeddings(ontologyId, fields, inWrite);
    if (nodes.Metric.length > 0) await this.neoVectorService.updateNodeEmbeddings(ontologyId, 'Metric', nodes.Metric, inWrite);
  }

  /** The keys (`itemKey`) of the ontology's nodes that have no vector. */
  private async nodesWithoutEmbedding(ontologyId: string): Promise<Set<string>> {
    const result = await this.neoGraphService.readTransaction((tx) => tx.run(NODES_WITHOUT_EMBEDDING, { ontologyId }));
    return new Set(result.records.map((r) => nodeKey(r.get('kind'), r.get('datasetName'), r.get('name'))));
  }

  /**
   * Backfill embeddings for an existing ontology.
   * Reads dataset, field and metric info from Neo4j and generates embeddings.
   */
  async backfillEmbeddings(ontologyId: string): Promise<void> {
    const graph = await this.getGraph(ontologyId);
    const str = (v: unknown) => (typeof v === 'string' ? v : '');

    const input: GraphEmbeddingInput = { datasets: [], fields: [], metrics: [] };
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
        WHERE NOT n:OntologyMeta AND NOT n:Concept AND NOT n:ConceptRelationship AND NOT n:OntologyBuildFence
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
        if (label === 'Dataset') withoutQueryText(properties);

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
   * Deletes label by label, in batches, so the ontologyId indexes are used and
   * no transaction grows with the ontology.
   */
  async deleteGraph(ontologyId: string, hooks?: BatchHooks): Promise<void> {
    for (const label of PHYSICAL_LABELS) {
      await deleteInBatches(
        this.neoGraphService,
        `MATCH (n:${label} {ontologyId: $ontologyId})
         WITH n LIMIT $limit
         DETACH DELETE n
         RETURN count(*) AS deleted`,
        ontologyId,
        hooks,
      );
    }

    this.logger.log(`Deleted graph for ontology ${ontologyId}`);
  }

  /** Nodes of the physical graph, read now: what `deleteGraph` would delete. */
  async countNodes(ontologyId: string): Promise<number> {
    return this.neoGraphService.readTransaction(async (tx) => {
      let nodes = 0;
      for (const label of PHYSICAL_LABELS) {
        const result = await tx.run(`MATCH (n:${label} {ontologyId: $ontologyId}) RETURN count(n) AS nodes`, { ontologyId });
        nodes += toCount(result.records[0]?.get('nodes'));
      }
      return nodes;
    });
  }
}
