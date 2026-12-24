import type { OntologyMetric, OntologyModelContext } from '../../../ontologies/neo-ontology.service';
import type { PackConnections } from '../../../ontologies/sources/answer-sources';
import { buildConnectionsSection } from './connections.prompt';
import type { ValueContext } from './values.prompt';
import type {
  ContextPackConcept,
  ContextPackConceptRelationship,
} from '../../../ontologies/grounding/grounding.types';
import { osiDialectForDatabaseType, pickExpression } from '../../../ontologies/utils/graph-v2.util';

/**
 * Metrics and model context from the ontology (graph version 2), as given to
 * the Planner and SQL Builder prompts. Absent (empty / null) for version 1
 * graphs: the prompts are then unchanged.
 */
export interface SemanticContext {
  metrics: OntologyMetric[];
  modelContext: OntologyModelContext | null;
  /** Stored column values from the value index (DA2.14); see `values.prompt.ts`. */
  values?: ValueContext;
  /**
   * Business concepts and relationships that matched the question (BO.13);
   * absent when the pack carries none (the ontology has no business layer, or
   * nothing matched), so those prompts have no "Business terms" block.
   */
  businessTerms?: BusinessTermsContext;
  /** Which connection holds what (#649); absent while the model has one connection. */
  connections?: PackConnections;
}

export interface BusinessTermsContext {
  concepts: ContextPackConcept[];
  relationships: ContextPackConceptRelationship[];
}

/** The one rule of the Business terms block: meaning only, never SQL structure. */
export const BUSINESS_TERMS_RULE =
  'These describe meaning. Use only the datasets, fields and joins listed above to write SQL.';

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * The "Business terms" prompt block (BO.13): matched business concepts with
 * their definitions, synonyms and data status, and matched relationships as
 * sentences. Empty when there are none. It describes meaning only; a business
 * relationship is never a join.
 */
export function buildBusinessTermsSection(terms: BusinessTermsContext | null | undefined): string {
  if (!terms || (terms.concepts.length === 0 && terms.relationships.length === 0)) return '';
  const lines: string[] = [];
  for (const c of terms.concepts) {
    const title = c.displayName && c.displayName !== c.name ? `**${c.displayName}** (\`${c.name}\`)` : `**${c.name}**`;
    let line = `- ${title}`;
    if (c.description) line += `: ${flat(c.description)}`;
    if (c.synonyms.length > 0) line += ` Also called: ${c.synonyms.join(', ')}.`;
    line +=
      c.status === 'none' || c.mapsTo.length === 0
        ? ' Data: none mapped yet.'
        : ` Data: ${c.mapsTo.join(', ')}${c.status && c.status !== 'mapped' ? ` (mapping ${c.status})` : ''}.`;
    lines.push(line);
  }
  if (terms.relationships.length > 0) {
    if (terms.concepts.length > 0) lines.push('');
    lines.push('Business relationships:');
    for (const r of terms.relationships) lines.push(...r.sentences.map((s) => `- ${flat(s)}`));
  }
  return `## Business terms\n\n${BUSINESS_TERMS_RULE}\n\n${lines.join('\n')}`;
}

/**
 * How a metric's datasets must relate to the datasets in scope:
 * - `any`: at least one of its datasets is in scope (Planner: it may still add datasets)
 * - `all`: every dataset it uses is in scope (SQL Builder: it can only use what it has)
 * Unresolved metrics (no known datasets) are always included and flagged.
 * With no datasets in scope at all, every metric is included.
 */
export type MetricScopeMode = 'any' | 'all';

export function selectMetricsInScope(
  metrics: OntologyMetric[],
  scopeDatasets: string[],
  mode: MetricScopeMode,
): OntologyMetric[] {
  if (scopeDatasets.length === 0) return metrics;
  const scope = new Set(scopeDatasets.map((d) => d.toLowerCase()));
  return metrics.filter((m) => {
    if (m.unresolved || m.datasets.length === 0) return true;
    const inScope = m.datasets.map((d) => scope.has(d.toLowerCase()));
    return mode === 'all' ? inScope.every(Boolean) : inScope.some(Boolean);
  });
}

/**
 * Build the "Model Context" and "Metrics" prompt sections. Returns an empty
 * string when there is nothing to add, so a version 1 ontology yields the
 * same prompt as before.
 */
export function buildSemanticContextSection(
  context: SemanticContext | null | undefined,
  scopeDatasets: string[],
  databaseType: string,
  mode: MetricScopeMode,
): string {
  if (!context) return '';
  const parts: string[] = [];

  const connections = buildConnectionsSection(context.connections);
  if (connections) parts.push(connections);

  const model = context.modelContext;
  if (model && (model.aiContext || model.description)) {
    const lines = [model.description, model.aiContext].filter(Boolean).join('\n\n');
    parts.push(`## Model Context\n\nGuidance for the semantic model${model.name ? ` "${model.name}"` : ''}:\n\n${lines}`);
  }

  const dialect = osiDialectForDatabaseType(databaseType);
  const metrics = selectMetricsInScope(context.metrics ?? [], scopeDatasets, mode)
    .map((m) => ({ metric: m, expression: pickExpression(m.expressions, dialect) }))
    .filter((m) => m.expression);

  if (metrics.length > 0) {
    const entries = metrics.map(({ metric, expression }) => {
      const lines = [`### ${metric.name}`];
      if (metric.description) lines.push(metric.description);
      lines.push(`Expression: \`${expression}\``);
      if (metric.synonyms.length > 0) lines.push(`Also called: ${metric.synonyms.join(', ')}`);
      if (metric.unresolved || metric.datasets.length === 0) {
        lines.push('Datasets: not resolved from the expression; check each column against the schemas.');
      } else {
        lines.push(`Datasets: ${metric.datasets.join(', ')}`);
      }
      if (metric.aiContext) lines.push(`Notes: ${metric.aiContext}`);
      return lines.join('\n');
    });
    parts.push(
      `## Metrics (defined in the semantic model)\n\n` +
        `These metrics are defined by the semantic model. When the question asks for one of them (by name or synonym), ` +
        `you MUST use its expression exactly as defined; do not write your own formula for it.\n\n` +
        entries.join('\n\n'),
    );
  }

  // Business terms (BO.13): last, after the schemas, joins, model context and metrics
  const businessTerms = buildBusinessTermsSection(context.businessTerms);
  if (businessTerms) parts.push(businessTerms);

  return parts.length > 0 ? `\n${parts.join('\n\n')}\n` : '';
}
