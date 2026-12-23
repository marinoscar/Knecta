import { DEFAULT_MAX_DEPTH, type JoinResolution } from '../../../ontologies/join-paths/join-path-resolver';
import type { ContextPackMetric } from '../../../ontologies/grounding/grounding.types';
import type { AnswerSources, QuerySource } from '../../../ontologies/sources/answer-sources';
import { metricUsage } from '../evidence/build-evidence';
import type { CannotAnswerArtifact } from '../types';

/**
 * Which connection of the model a step or a statement runs on (#649), and the
 * refusal when that is not one. Used only when the model has several: with one
 * there is no `AnswerSources` and nothing here is asked. Code decides; a text
 * holds dataset, relationship, metric and source names, never SQL or a value.
 */

/** The question needs datasets of several connections; results of two are not brought together yet. */
export const SEVERAL_CONNECTIONS = 'several_connections';
/** ... and no relationship is declared between them. */
export const CONNECTIONS_NOT_RELATED = 'connections_not_related';
/** ... and the relationship between them neither passed its check nor was accepted by a person. */
export const CONNECTION_LINK_NOT_CHECKED = 'connection_link_not_checked';
/** It cannot be told which connection holds a dataset, or which one a statement reads. */
export const CONNECTION_UNKNOWN = 'connection_unknown';
/** The metric reads several connections: no statement on one computes it. */
export const CROSS_SOURCE_METRIC_REFUSED = 'cross_source_metric';

export type SourceRefusalReason =
  | typeof SEVERAL_CONNECTIONS
  | typeof CONNECTIONS_NOT_RELATED
  | typeof CONNECTION_LINK_NOT_CHECKED
  | typeof CONNECTION_UNKNOWN
  | typeof CROSS_SOURCE_METRIC_REFUSED;

const REASONS: ReadonlySet<string> = new Set([
  SEVERAL_CONNECTIONS,
  CONNECTIONS_NOT_RELATED,
  CONNECTION_LINK_NOT_CHECKED,
  CONNECTION_UNKNOWN,
  CROSS_SOURCE_METRIC_REFUSED,
]);

export type SourceRefusal = CannotAnswerArtifact & { reason: SourceRefusalReason; detail: string };

export function isSourceRefusal<T extends { reason: string }>(cannotAnswer: T | null | undefined): cannotAnswer is T & { reason: SourceRefusalReason } {
  return cannotAnswer != null && REASONS.has(cannotAnswer.reason);
}

const NOTHING_RUN = 'It was not answered from one connection alone, because that would be incomplete.';
const NOT_SENT = 'The query was not run, because an answer from one connection alone would be incomplete.';
const refusal = (reason: SourceRefusalReason, text: string, sourceKeys?: string[]): SourceRefusal => ({
  reason,
  detail: text,
  ...(sourceKeys && sourceKeys.length > 0 ? { sourceKeys } : {}),
});
const list = (names: readonly string[]) => [...new Set(names)].join(', ');

/** What one step needs. `resolution`: how the join path resolver connects its datasets, when it needs several. */
export interface StepNeed {
  datasets: string[];
  resolution?: Pick<JoinResolution, 'status' | 'blocked' | 'disconnected'>;
}

export type AnswerRoute = { status: 'source'; source: QuerySource } | { status: 'refused'; cannotAnswer: SourceRefusal } | { status: 'none' };

export function metricRefusal(names: readonly string[], outcome = NOTHING_RUN): SourceRefusal {
  return refusal(
    CROSS_SOURCE_METRIC_REFUSED,
    `The metric ${list(names)} reads data of several connections, and no single query can compute it. ${outcome}`,
  );
}

/** Why datasets of several connections cannot be brought together, from the steps that need several. */
function acrossRefusal(sources: AnswerSources, steps: readonly StepNeed[], sourceKeys: string[], outcome = NOTHING_RUN): SourceRefusal {
  const spanning = steps.filter((s) => s.datasets.length > 1 && sources.forDatasets(s.datasets).status === 'cross_source');
  const blocked = spanning.flatMap((s) => s.resolution?.blocked ?? []);
  const unchecked = blocked.filter((e) => e.blockedBy !== 'source_unknown');
  const across = `The question needs data of several connections (${sourceKeys.join(', ')})`;
  if (unchecked.length > 0) {
    const links = list(unchecked.map((e) => `"${e.relationshipName}" (${e.fromDataset} to ${e.toDataset})`));
    return refusal(
      CONNECTION_LINK_NOT_CHECKED,
      `${across}, and the relationship between them is not confirmed: ${links}. Its check did not pass and nobody accepted it. ` +
        `Check or accept it in the semantic model. ${outcome}`,
      sourceKeys,
    );
  }
  const apart = spanning.filter((s) => s.resolution?.status === 'not_connected').flatMap((s) => s.resolution!.disconnected ?? []);
  if (apart.length > 0) {
    const pairs = list(apart.map(([a, b]) => `${a} and ${b}`));
    return refusal(
      CONNECTIONS_NOT_RELATED,
      `${across}, and the ontology declares no relationship path (within ${DEFAULT_MAX_DEPTH} joins) between ${pairs}. ${outcome}`,
      sourceKeys,
    );
  }
  return refusal(SEVERAL_CONNECTIONS, `${across}, and results of several connections cannot be combined in one answer yet. ${outcome}`, sourceKeys);
}

/**
 * The one connection that holds everything the steps need, or the refusal.
 * `carried`: datasets of earlier results the answer builds on. `none`: no
 * step reads a dataset.
 */
export function routeSteps(sources: AnswerSources, steps: readonly StepNeed[], carried: readonly string[] = []): AnswerRoute {
  if (steps.every((s) => s.datasets.length === 0)) return { status: 'none' };
  const needed = [...new Set([...steps.flatMap((s) => s.datasets), ...carried])];
  const at = sources.forDatasets(needed);
  if (at.status === 'source') return at;
  if (at.status === 'cross_source') return { status: 'refused', cannotAnswer: acrossRefusal(sources, steps, at.sourceKeys) };
  return {
    status: 'refused',
    cannotAnswer: unknownConnection(at.datasets),
  };
}

/** No source is guessed for these datasets; none named: it is not known what the data came from. */
export function unknownConnection(datasets: readonly string[] = []): SourceRefusal {
  return refusal(
    CONNECTION_UNKNOWN,
    `The semantic model does not tell which connection holds ${list(datasets) || 'the data this needs'}, so it was not answered.`,
  );
}

export type RoutedStatement = { ok: true; source: QuerySource } | { ok: false; cannotAnswer: SourceRefusal };

/** Where a statement goes, asked before each statement that would be sent to a warehouse. */
export type StatementRoute = (sql: string) => RoutedStatement;

/**
 * The route of the statements of one step. `stepSourceKey`: the source the
 * step was routed to; null when it has none, and the tables then decide.
 */
export function statementRoute(
  sources: AnswerSources,
  stepSourceKey: string | null | undefined,
  packMetrics: readonly ContextPackMetric[] | null | undefined,
): StatementRoute {
  const crossing = (packMetrics ?? []).filter((m) => m.crossSource);
  return (sql) => {
    const metrics = crossing.length > 0 ? metricUsage([sql], crossing) : [];
    if (metrics.length > 0) return { ok: false, cannotAnswer: metricRefusal(metrics.map((m) => m.name), NOT_SENT) };
    const at = sources.forSql(sql, stepSourceKey);
    if (at.status === 'source') return { ok: true, source: at.source };
    if (at.status === 'cross_source') return { ok: false, cannotAnswer: acrossRefusal(sources, [], at.sourceKeys, NOT_SENT) };
    return {
      ok: false,
      cannotAnswer: refusal(
        CONNECTION_UNKNOWN,
        at.status === 'ambiguous'
          ? `It cannot be told which connection the query reads (${at.sourceKeys.join(', ')}), so it was not run.`
          : 'The query reads tables of another connection than the one that holds the data of its step, so it was not run.',
        at.sourceKeys,
      ),
    };
  };
}

/** The connection of the run in the state, once it is decided: what every later phase reads as its dialect. */
export const stateSource = (source: QuerySource) => ({
  connectionId: source.connectionId,
  databaseName: source.databaseName,
  databaseType: source.databaseType,
});
