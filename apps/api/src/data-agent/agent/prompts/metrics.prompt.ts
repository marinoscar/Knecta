import type { OntologyMetric, OntologyModelContext } from '../../../ontologies/neo-ontology.service';
import type { ValueContext } from './values.prompt';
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

  return parts.length > 0 ? `\n${parts.join('\n\n')}\n` : '';
}
