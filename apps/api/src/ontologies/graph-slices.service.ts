import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import neo4j, { ManagedTransaction, Record as NeoRecord } from 'neo4j-driver';
import { itemNotFound } from '../access/access-items';
import { PrismaService } from '../prisma/prisma.service';
import { NeoGraphService } from '../neo-graph/neo-graph.service';
import { GraphEdge, GraphNode, toGraphResponseProperties, withoutQueryText } from './neo-ontology.service';

/** Most rows one overview reads; far above the 2,000-table target of epic #690. */
export const GRAPH_OVERVIEW_LIMITS = { datasets: 5000, relationships: 20000, metrics: 5000 } as const;
/** Most rows one dataset detail reads. */
export const GRAPH_DATASET_LIMITS = { fields: 2000, relationships: 500, metrics: 500 } as const;

export interface GraphOverview {
  ontologyId: string;
  /** `sourceKey`: the source of the model the dataset is in (#648); absent when unknown or until a rebuild. */
  datasets: Array<{ name: string; label: string; fieldCount: number; sourceKey?: string }>;
  /** `from` and `to` are indices into `datasets`. */
  relationships: Array<{ name: string; from: number; to: number; /** Only when its datasets are in two sources. */ crossSource?: true }>;
  /** `datasets` are indices into the overview's `datasets`, in model order. */
  metrics: Array<{ name: string; label: string; datasets: number[] }>;
  totals: { datasets: number; fields: number; relationships: number; metrics: number };
  truncated: boolean;
}

export interface GraphTable {
  name: string;
  kind: 'table' | 'query';
  fieldCount: number;
}

export interface GraphDatasetDetail {
  dataset: GraphNode;
  fields: GraphNode[];
  /** RELATES_TO edges in both directions. */
  relationships: GraphEdge[];
  /** The datasets at the other end of `relationships`, without their `yaml`. */
  related: GraphNode[];
  metrics: GraphNode[];
  metricEdges: GraphEdge[];
  truncated: boolean;
}

export interface GraphSearchItem {
  type: 'dataset' | 'field' | 'metric';
  name: string;
  label: string;
  /** The dataset itself, the dataset of a field, or null for a metric. */
  dataset: string | null;
  /** Metrics only: the datasets the metric uses. */
  datasets?: string[];
}

/** Exact match, then prefix, then contains, on the name or the label. */
const searchCypher = (label: 'Dataset' | 'Metric' | 'Field', extra: string) => `
    MATCH (n:${label} {ontologyId: $ontologyId})
    WITH n, toLower(coalesce(n.name, '')) AS name, toLower(coalesce(n.label, '')) AS label
    WHERE name CONTAINS $q OR label CONTAINS $q
    WITH n, CASE WHEN name = $q OR label = $q THEN 0
                 WHEN name STARTS WITH $q OR label STARTS WITH $q THEN 1
                 ELSE 2 END AS rank
    ORDER BY rank, n.name, n.datasetName
    LIMIT $limit
    RETURN n.name AS name, n.label AS label, ${extra}`;

/** `ORDER BY` a name keeps the rows stable when a limit cuts them. */
export const GRAPH_SLICE_CYPHER = {
  datasets: `
    MATCH (d:Dataset {ontologyId: $ontologyId})
    RETURN elementId(d) AS id, d.name AS name, d.label AS label, d.sourceKey AS sourceKey,
           COUNT { (d)-[:HAS_FIELD]->() } AS fieldCount
    ORDER BY name, id
    LIMIT $limit`,
  relationships: `
    MATCH (a:Dataset {ontologyId: $ontologyId})-[r:RELATES_TO]->(b:Dataset {ontologyId: $ontologyId})
    RETURN r.name AS name, elementId(a) AS from, elementId(b) AS to, r.crossSource AS crossSource
    ORDER BY name, a.name, b.name
    LIMIT $limit`,
  metrics: `
    MATCH (m:Metric {ontologyId: $ontologyId})
    RETURN m.name AS name, m.label AS label,
           [(m)-[:USES]->(d:Dataset) WHERE d.ontologyId = $ontologyId | elementId(d)] AS datasets
    ORDER BY name
    LIMIT $limit`,
  // Names and kind only, for the data link (OSL.1): never a source or a query
  datasetTables: `
    MATCH (d:Dataset {ontologyId: $ontologyId})
    RETURN d.name AS name, d.sourceKind AS sourceKind, COUNT { (d)-[:HAS_FIELD]->() } AS fieldCount
    ORDER BY name
    LIMIT $limit`,
  totals: `
    CALL { MATCH (d:Dataset {ontologyId: $ontologyId}) RETURN count(d) AS datasets }
    CALL { MATCH (f:Field {ontologyId: $ontologyId}) RETURN count(f) AS fields }
    CALL {
      MATCH (:Dataset {ontologyId: $ontologyId})-[r:RELATES_TO]->(:Dataset {ontologyId: $ontologyId})
      RETURN count(r) AS relationships
    }
    CALL { MATCH (m:Metric {ontologyId: $ontologyId}) RETURN count(m) AS metrics }
    RETURN datasets, fields, relationships, metrics
    LIMIT 1`,

  // `embedding: null` keeps the vectors in the database; the deny-list of
  // GET /graph (toGraphResponseProperties) then removes the key.
  dataset: `
    MATCH (d:Dataset {ontologyId: $ontologyId, name: $name})
    RETURN elementId(d) AS id, d{.*, embedding: null} AS props
    ORDER BY id
    LIMIT 1`,
  datasetFields: `
    MATCH (d:Dataset {ontologyId: $ontologyId, name: $name})-[:HAS_FIELD]->(f:Field {ontologyId: $ontologyId})
    WHERE elementId(d) = $datasetId
    RETURN elementId(f) AS id, f{.*, embedding: null} AS props
    ORDER BY f.name
    LIMIT $limit`,
  datasetRelationships: `
    MATCH (d:Dataset {ontologyId: $ontologyId, name: $name})-[r:RELATES_TO]-(o:Dataset {ontologyId: $ontologyId})
    WHERE elementId(d) = $datasetId
    WITH r, o
    ORDER BY o.name, r.name
    LIMIT $limit
    RETURN elementId(r) AS id, elementId(startNode(r)) AS source, elementId(endNode(r)) AS target,
           properties(r) AS props, elementId(o) AS otherId, o{.*, embedding: null, yaml: null} AS otherProps`,
  datasetMetrics: `
    MATCH (d:Dataset {ontologyId: $ontologyId, name: $name})<-[u:USES]-(m:Metric {ontologyId: $ontologyId})
    WHERE elementId(d) = $datasetId
    WITH u, m
    ORDER BY m.name
    LIMIT $limit
    RETURN elementId(u) AS id, properties(u) AS props, elementId(m) AS metricId,
           m{.*, embedding: null} AS metricProps`,

  searchDatasets: searchCypher('Dataset', 'n.name AS dataset, null AS datasets'),
  searchMetrics: searchCypher(
    'Metric',
    'null AS dataset, [(n)-[:USES]->(d:Dataset) WHERE d.ontologyId = $ontologyId | {id: elementId(d), name: d.name}] AS datasets',
  ),
  searchFields: searchCypher('Field', 'n.datasetName AS dataset, null AS datasets'),
} as const;

function num(v: unknown): number {
  if (neo4j.isInt(v)) return (v as { toNumber(): number }).toNumber();
  return typeof v === 'number' ? v : 0;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/**
 * Compares element ids by their number, which follows creation: the order of
 * the semantic model, and the order GET /graph returns nodes in.
 */
function byCreation(a: string, b: string): number {
  const ordinal = (id: string) => Number(id.slice(id.lastIndexOf(':') + 1)) || 0;
  return ordinal(a) - ordinal(b);
}

/** A neighbour is drawn, not inspected: its YAML would dominate the answer. */
function withoutYaml(props: Record<string, unknown>): Record<string, unknown> {
  const { yaml: _yaml, ...rest } = props;
  return rest;
}

function toNode(label: GraphNode['label'], id: string, props: Record<string, unknown>): GraphNode {
  const properties = toGraphResponseProperties(props);
  // A graph built before #674 holds the query of a query dataset: it never leaves the graph
  if (label === 'Dataset') withoutQueryText(properties);
  return { id, label, name: properties.name as string, properties };
}

/** Reads up to `limit` rows, and whether there are more. */
async function readRows(
  tx: ManagedTransaction,
  cypher: string,
  params: Record<string, unknown>,
  limit: number,
): Promise<{ rows: NeoRecord[]; more: boolean }> {
  const { records } = await tx.run(cypher, { ...params, limit: neo4j.int(limit + 1) });
  return { rows: records.slice(0, limit), more: records.length > limit };
}

/**
 * Small reads of the physical graph (OB.8, #698): the overview without fields
 * and YAML, one dataset with its neighbours, and a search. Read-only: every
 * statement filters by `ontologyId` and has an explicit LIMIT. `GET /graph`
 * (`NeoOntologyService.getGraph`) still returns everything.
 */
@Injectable()
export class GraphSlicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly neoGraph: NeoGraphService,
  ) {}

  async overview(ontologyId: string): Promise<GraphOverview> {
    await this.assertReady(ontologyId);
    return this.neoGraph.readTransaction(async (tx) => {
      const limits = GRAPH_OVERVIEW_LIMITS;
      const datasetRows = await readRows(tx, GRAPH_SLICE_CYPHER.datasets, { ontologyId }, limits.datasets);
      const relationshipRows = await readRows(tx, GRAPH_SLICE_CYPHER.relationships, { ontologyId }, limits.relationships);
      const metricRows = await readRows(tx, GRAPH_SLICE_CYPHER.metrics, { ontologyId }, limits.metrics);

      const indexOf = new Map<string, number>();
      const datasets = datasetRows.rows.map((r, i) => {
        indexOf.set(r.get('id'), i);
        const sourceKey = text(r.get('sourceKey'));
        return {
          name: text(r.get('name')),
          label: text(r.get('label')),
          fieldCount: num(r.get('fieldCount')),
          ...(sourceKey ? { sourceKey } : {}),
        };
      });

      // An end that a limit left out has no index: its edge is left out too.
      const relationships: GraphOverview['relationships'] = [];
      for (const r of relationshipRows.rows) {
        const from = indexOf.get(r.get('from'));
        const to = indexOf.get(r.get('to'));
        if (from === undefined || to === undefined) continue;
        const crossSource = r.get('crossSource') === true ? { crossSource: true as const } : {};
        relationships.push({ name: text(r.get('name')), from, to, ...crossSource });
      }

      // Model order: a KPI goes to the concept of its first dataset, as with GET /graph.
      const metrics = metricRows.rows.map((r) => ({
        name: text(r.get('name')),
        label: text(r.get('label')),
        datasets: [...(r.get('datasets') as string[])]
          .sort(byCreation)
          .map((id) => indexOf.get(id))
          .filter((i): i is number => i !== undefined),
      }));

      const truncated = datasetRows.more || relationshipRows.more || metricRows.more;
      const totals = truncated
        ? await this.totals(tx, ontologyId)
        : {
            datasets: datasets.length,
            fields: datasets.reduce((sum, d) => sum + d.fieldCount, 0),
            relationships: relationships.length,
            metrics: metrics.length,
          };
      return { ontologyId, datasets, relationships, metrics, totals, truncated };
    });
  }

  /**
   * The datasets of the graph by name, whatever the status of the ontology:
   * what is in the graph now. `limit` rows at most, and whether there are more.
   */
  async datasetTables(ontologyId: string, limit: number): Promise<{ tables: GraphTable[]; more: boolean }> {
    return this.neoGraph.readTransaction(async (tx) => {
      const { rows, more } = await readRows(tx, GRAPH_SLICE_CYPHER.datasetTables, { ontologyId }, limit);
      const tables = rows.map((r): GraphTable => ({
        name: text(r.get('name')),
        kind: r.get('sourceKind') === 'query' ? 'query' : 'table',
        fieldCount: num(r.get('fieldCount')),
      }));
      return { tables, more };
    });
  }

  async dataset(ontologyId: string, name: string): Promise<GraphDatasetDetail> {
    await this.assertReady(ontologyId);
    return this.neoGraph.readTransaction(async (tx) => {
      const found = (await tx.run(GRAPH_SLICE_CYPHER.dataset, { ontologyId, name })).records[0];
      if (!found) {
        throw new NotFoundException({ code: 'DATASET_NOT_FOUND', message: `Dataset "${name}" not found in this ontology` });
      }
      const dataset = toNode('Dataset', found.get('id'), found.get('props'));
      const params = { ontologyId, name, datasetId: dataset.id };
      const limits = GRAPH_DATASET_LIMITS;
      const fieldRows = await readRows(tx, GRAPH_SLICE_CYPHER.datasetFields, params, limits.fields);
      const relationshipRows = await readRows(tx, GRAPH_SLICE_CYPHER.datasetRelationships, params, limits.relationships);
      const metricRows = await readRows(tx, GRAPH_SLICE_CYPHER.datasetMetrics, params, limits.metrics);

      const related = new Map<string, GraphNode>();
      const relationships = relationshipRows.rows.map((r): GraphEdge => {
        const otherId = r.get('otherId') as string;
        // A dataset related to itself is `dataset`, not a neighbour.
        if (otherId !== dataset.id && !related.has(otherId)) {
          related.set(otherId, toNode('Dataset', otherId, withoutYaml(r.get('otherProps'))));
        }
        return {
          id: r.get('id'),
          source: r.get('source'),
          target: r.get('target'),
          type: 'RELATES_TO',
          properties: toGraphResponseProperties(r.get('props')),
        };
      });

      const metrics = new Map<string, GraphNode>();
      const metricEdges = metricRows.rows.map((r): GraphEdge => {
        const metricId = r.get('metricId') as string;
        if (!metrics.has(metricId)) metrics.set(metricId, toNode('Metric', metricId, r.get('metricProps')));
        return {
          id: r.get('id'),
          source: metricId,
          target: dataset.id,
          type: 'USES',
          properties: toGraphResponseProperties(r.get('props')),
        };
      });

      return {
        dataset,
        fields: fieldRows.rows
          .map((r) => toNode('Field', r.get('id'), r.get('props')))
          .sort((a, b) => byCreation(a.id, b.id)),
        relationships,
        related: [...related.values()],
        metrics: [...metrics.values()],
        metricEdges,
        truncated: fieldRows.more || relationshipRows.more || metricRows.more,
      };
    });
  }

  /**
   * Datasets, then metrics, then fields whose name or label contains `q`;
   * within a type, exact matches, then prefixes. `q` is never logged.
   */
  async search(ontologyId: string, q: string, limit: number): Promise<{ items: GraphSearchItem[]; truncated: boolean }> {
    await this.assertReady(ontologyId);
    return this.neoGraph.readTransaction(async (tx) => {
      const items: GraphSearchItem[] = [];
      const steps = [
        ['dataset', GRAPH_SLICE_CYPHER.searchDatasets],
        ['metric', GRAPH_SLICE_CYPHER.searchMetrics],
        ['field', GRAPH_SLICE_CYPHER.searchFields],
      ] as const;
      for (const [type, cypher] of steps) {
        // One row over the limit says whether something is left out.
        const wanted = limit - items.length;
        const { rows, more } = await readRows(tx, cypher, { ontologyId, q: q.toLowerCase() }, wanted);
        for (const r of rows) {
          const dataset = r.get('dataset');
          const item: GraphSearchItem = {
            type,
            name: text(r.get('name')),
            label: text(r.get('label')),
            dataset: typeof dataset === 'string' ? dataset : null,
          };
          if (type === 'metric') {
            item.datasets = [...(r.get('datasets') as Array<{ id: string; name: string }>)]
              .sort((a, b) => byCreation(a.id, b.id))
              .map((d) => d.name);
          }
          items.push(item);
        }
        if (more) return { items, truncated: true };
      }
      return { items, truncated: false };
    });
  }

  // -------------------------------------------------------------------------

  private async totals(tx: ManagedTransaction, ontologyId: string): Promise<GraphOverview['totals']> {
    const row = (await tx.run(GRAPH_SLICE_CYPHER.totals, { ontologyId })).records[0];
    return {
      datasets: num(row.get('datasets')),
      fields: num(row.get('fields')),
      relationships: num(row.get('relationships')),
      metrics: num(row.get('metrics')),
    };
  }

  /** The same answers as GET /graph for an unknown or unfinished ontology. */
  private async assertReady(ontologyId: string): Promise<void> {
    const ontology = await this.prisma.ontology.findUnique({ where: { id: ontologyId }, select: { status: true } });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    if (ontology.status !== 'ready') throw new BadRequestException('Ontology graph is not ready');
  }
}
