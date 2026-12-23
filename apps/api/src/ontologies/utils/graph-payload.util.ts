import { BadRequestException } from '@nestjs/common';
import * as yaml from 'js-yaml';
import type { OSISemanticModel } from '../../semantic-models/agent/osi/types';
import { withKnectaInline } from '../../semantic-models/agent/osi/knecta-extensions';
import { sourceColumnsOf } from '../../semantic-models/elements/source-columns';
import {
  ONTOLOGY_GRAPH_VERSION,
  expressionsByDialect,
  extractSynonyms,
  flattenAiContext,
  resolveMetricDatasets,
} from './graph-v2.util';

const YAML_OPTIONS = {
  indent: 2,
  lineWidth: 120,
  noRefs: true,
  sortKeys: false,
  quotingType: '"' as const,
  forceQuotes: false,
};

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export interface GraphDatasetRow {
  name: string;
  label: string;
  source: string;
  description: string;
  yaml: string;
  primaryKey: string[];
  uniqueKeys: string;
  synonyms: string[];
  aiContext: string;
}

export interface GraphFieldRow {
  datasetName: string;
  name: string;
  expression: string;
  label: string;
  description: string;
  yaml: string;
  synonyms: string[];
  isTime: boolean;
  aiContext: string;
}

export interface GraphRelationshipRow {
  name: string;
  fromDataset: string;
  toDataset: string;
  fromColumns: string;
  toColumns: string;
  yaml: string;
  from: string;
  to: string;
  aiContext: string;
}

export interface GraphMetricRow {
  name: string;
  description: string;
  expressions: string;
  synonyms: string[];
  aiContext: string;
  yaml: string;
  datasets: string[];
  unresolved: boolean;
}

/** What `NeoOntologyService.createGraph` writes for one semantic model. */
export interface GraphPayload {
  datasetNodes: GraphDatasetRow[];
  fieldNodes: GraphFieldRow[];
  relationshipEdges: GraphRelationshipRow[];
  metricNodes: GraphMetricRow[];
  /** The one OntologyMeta node. */
  meta: { name: string; description: string; aiContext: string; graphVersion: number };
}

/**
 * The physical graph of a semantic model as plain rows. Pure: the model is not
 * changed. Throws `BadRequestException` for a model without datasets.
 */
export function buildGraphPayload(model: unknown): GraphPayload {
  // Parse and validate the model
  const osiModel = model as OSISemanticModel;
  if (!osiModel.semantic_model || !Array.isArray(osiModel.semantic_model)) {
    throw new BadRequestException('Invalid OSI model structure');
  }

  const definition = osiModel.semantic_model[0];
  if (!definition || !Array.isArray(definition.datasets)) {
    throw new BadRequestException('Semantic model has no datasets');
  }

  // Knecta values sit in the Knecta extension since SMQ.4. The graph stores
  // each element in the pre-SMQ.4 shape (values back in ai_context, dataset
  // label at the top) so every graph reader and prompt sees what it saw
  // before; models stored earlier are already in that shape.
  const datasets = definition.datasets.map((d) => withKnectaInline(d, 'dataset'));
  if (datasets.length === 0) {
    throw new BadRequestException('Semantic model has no datasets');
  }

  // Build arrays for batch Cypher
  const datasetNodes: GraphDatasetRow[] = [];

  const fieldNodes: GraphFieldRow[] = [];

  // Extract datasets and fields
  for (const dataset of datasets) {
    datasetNodes.push({
      name: dataset.name || '',
      label: dataset.label || '',
      source: dataset.source || '',
      description: dataset.description || '',
      yaml: yaml.dump(dataset, YAML_OPTIONS),
      primaryKey: asStringArray(dataset.primary_key),
      uniqueKeys: JSON.stringify(Array.isArray(dataset.unique_keys) ? dataset.unique_keys : []),
      synonyms: extractSynonyms(dataset.ai_context),
      aiContext: flattenAiContext(dataset.ai_context),
    });

    // Extract fields
    if (dataset.fields && Array.isArray(dataset.fields)) {
      for (const field of dataset.fields) {
        fieldNodes.push({
          datasetName: dataset.name,
          name: field.name || '',
          // First dialect expression
          expression: field.expression?.dialects?.[0]?.expression || '',
          label: field.label || '',
          description: field.description || '',
          yaml: yaml.dump(field, YAML_OPTIONS),
          synonyms: extractSynonyms(field.ai_context),
          isTime: field.dimension?.is_time === true,
          aiContext: flattenAiContext(field.ai_context),
        });
      }
    }
  }

  // Extract relationships (from = many side, to = one side)
  const relationships = (definition.relationships || []).map((r) => withKnectaInline(r, 'relationship'));
  const relationshipEdges: GraphRelationshipRow[] = [];

  // Every reader of the edge joins on these names in SQL, so they are source
  // columns; the document names fields, which differ once one is remapped (#584)
  const joinColumns = (dataset: string, columns: unknown) =>
    JSON.stringify(sourceColumnsOf(datasets.find((d) => d.name === dataset), asStringArray(columns)));

  for (const rel of relationships) {
    relationshipEdges.push({
      name: rel.name || '',
      fromDataset: rel.from || '',
      toDataset: rel.to || '',
      fromColumns: joinColumns(rel.from, rel.from_columns),
      toColumns: joinColumns(rel.to, rel.to_columns),
      yaml: yaml.dump(rel, YAML_OPTIONS),
      from: rel.from || '',
      to: rel.to || '',
      aiContext: flattenAiContext(rel.ai_context),
    });
  }

  // Extract metrics and resolve the datasets each one uses
  const metrics = Array.isArray(definition.metrics) ? definition.metrics : [];
  const metricNodes: GraphMetricRow[] = [];

  for (const metric of metrics) {
    if (!metric || !metric.name) continue;
    const expressions = expressionsByDialect(metric.expression);
    const usedDatasets = resolveMetricDatasets(Object.values(expressions), datasets);
    metricNodes.push({
      name: metric.name,
      description: metric.description || '',
      expressions: JSON.stringify(expressions),
      synonyms: extractSynonyms(metric.ai_context),
      aiContext: flattenAiContext(metric.ai_context),
      yaml: yaml.dump(metric, YAML_OPTIONS),
      datasets: usedDatasets,
      unresolved: usedDatasets.length === 0,
    });
  }

  const meta = {
    name: definition.name || '',
    description: definition.description || '',
    aiContext: flattenAiContext(definition.ai_context),
    graphVersion: ONTOLOGY_GRAPH_VERSION,
  };

  return { datasetNodes, fieldNodes, relationshipEdges, metricNodes, meta };
}

/** Number of nodes per label and of relationships per type. */
export type GraphCounts = Record<string, number>;

/**
 * What the statements of `createGraph` leave in Neo4j for a payload. They find
 * the end nodes of a relationship by dataset name, so a name that no dataset
 * has creates nothing (and no Field node either), and a name that two datasets
 * share creates one per dataset.
 */
export function graphPayloadCounts(payload: GraphPayload): GraphCounts {
  const byName = new Map<string, number>();
  for (const d of payload.datasetNodes) byName.set(d.name, (byName.get(d.name) ?? 0) + 1);
  const named = (name: string) => byName.get(name) ?? 0;
  const sum = <T>(rows: readonly T[], count: (row: T) => number) => rows.reduce((total, row) => total + count(row), 0);

  const fields = sum(payload.fieldNodes, (f) => named(f.datasetName));
  return {
    Dataset: payload.datasetNodes.length,
    Field: fields,
    Metric: payload.metricNodes.length,
    OntologyMeta: 1,
    HAS_FIELD: fields,
    RELATES_TO: sum(payload.relationshipEdges, (r) => named(r.fromDataset) * named(r.toDataset)),
    USES: sum(payload.metricNodes, (m) => sum(m.datasets, named)),
  };
}
