/**
 * Where a stored or edited metric runs (#647): on the connection of the
 * datasets its formula uses. A formula over two connections has none, so it
 * reaches no warehouse.
 */
import type { DiscoveryService } from '../../discovery/discovery.service';
import { MetricCheckContext, MetricDryRunner, checkMetricStatic, createEngineMetricDryRunner, createValidatedMetricDryRunner } from '../agent/metrics/metric-checks';
import type { CrossSourceDiscovery } from '../sources/cross-source-relation';
import { CROSS_SOURCE_ENGINE_TYPE, isCrossSourceQueryDataset } from '../sources/dataset-relation';
import type { CrossSourceStatementOptions } from '../sources/dataset-statement-discovery';
import { portableMetricExpression } from '../agent/metrics/portable-expression';
import { RunConnection, RunSource, connectionOfDataset, severalSources, withSourceKeys } from '../sources/run-sources';
import { metricCheckContext, metricProposalFromFragment } from './metric-recheck';
import { documentDatasets } from './relationship-recheck';

export interface MetricSource {
  /** What the checks see: with several sources, every dataset that can be told names its own. */
  context: MetricCheckContext;
  /** The engine whose dialect the formula is in; null when it is not known or there are two. */
  databaseType: string | null;
  dryRun: MetricDryRunner;
  /** #676: for a formula over datasets whose query reads several sources; it runs in DuckDB. */
  dryRunInEngine: MetricDryRunner;
}

interface StoredMetric {
  name: string;
  fragment: Record<string, any>;
  /** The dataset it is declared on. */
  dataset?: string;
}

/** The connection of the datasets; null when they are in two, or one of them does not tell. */
function connectionOf(document: unknown, names: readonly string[], sources: readonly RunSource[]): RunConnection | null {
  const all = documentDatasets(document);
  // With one source a formula without a column runs there too
  const datasets = names.length > 0 || severalSources(sources) ? all.filter((d) => names.includes(d.name)) : all.slice(0, 1);
  const found = datasets.map((d) => connectionOfDataset(d, sources));
  if (!severalSources(sources)) return found[0] ?? { sourceKey: sources[0].key, connectionId: sources[0].connectionId, database: sources[0].databaseName ?? '' };
  const [first] = found;
  const same = (c: RunConnection | null) => c?.sourceKey === first?.sourceKey && c?.database.toLowerCase() === first?.database.toLowerCase();
  return first && found.every(same) ? first : null;
}

export function metricSource(
  discovery: CrossSourceDiscovery & Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>,
  document: unknown,
  metric: StoredMetric,
  sources: readonly RunSource[],
  /** The time limit and the row cap of a formula that runs in DuckDB (#676). */
  engineOptions: CrossSourceStatementOptions = {},
): MetricSource {
  const { context, at, inEngine } = locateMetric(document, metric, sources);
  return {
    context,
    databaseType: inEngine ? CROSS_SOURCE_ENGINE_TYPE : engineAt(at, sources),
    dryRunInEngine: (sql, _datasets, onRow) => createEngineMetricDryRunner(discovery, { semantic_model: [{ name: 'check', datasets: context.datasets }] }, sources, engineOptions, onRow)(sql),
    dryRun: async (sql, datasets, onRow) => {
      const target = datasets.length > 0 ? connectionOf(document, datasets, sources) : at;
      if (!target) throw new Error('The source of the metric is not known');
      return createValidatedMetricDryRunner(discovery, target.connectionId, target.database, onRow)(sql);
    },
  };
}

/** The engine of a metric, for its dialect only; null when it is not known or there are two. */
export function engineOfMetric(document: unknown, metric: StoredMetric, sources: readonly RunSource[]): string | null {
  const { at, inEngine } = locateMetric(document, metric, sources);
  return inEngine ? CROSS_SOURCE_ENGINE_TYPE : engineAt(at, sources);
}

const engineAt = (at: RunConnection | null, sources: readonly RunSource[]) => sources.find((s) => s.key === at?.sourceKey)?.dbType ?? null;

function locateMetric(
  document: unknown,
  metric: StoredMetric,
  sources: readonly RunSource[],
): { context: MetricCheckContext; at: RunConnection | null; /** Every dataset of the formula is a query over several sources (#676). */ inEngine: boolean } {
  // With the sources, the dry run reads a query dataset through its query (#673)
  const context = { ...metricCheckContext(severalSources(sources) ? withSourceKeys(document, sources) : document, metric.dataset), sources };
  // Every dialect of a formula names the same datasets
  const proposal = metricProposalFromFragment(metric.name, metric.fragment, null);
  const used = severalSources(sources)
    ? checkMetricStatic({ ...proposal, expression: portableMetricExpression(proposal.expression) }, context).evidence.datasetsUsed
    : [];
  const names = used.length > 0 || !metric.dataset ? used : [metric.dataset];
  const datasets = documentDatasets(document).filter((d) => names.includes(d.name));
  const inEngine = datasets.length > 0 && datasets.every((d) => isCrossSourceQueryDataset(d, sources));
  return { context, at: connectionOf(document, names, sources), inEngine };
}
