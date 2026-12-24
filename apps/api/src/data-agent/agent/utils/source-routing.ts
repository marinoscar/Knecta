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

/** The question needs datasets of several connections, and their results cannot be joined with certainty (`detail` says why). */
export const SEVERAL_CONNECTIONS = 'several_connections';
/** ... and no relationship is declared between them. */
export const CONNECTIONS_NOT_RELATED = 'connections_not_related';
/** ... and the relationship between them neither passed its check nor was accepted by a person. */
export const CONNECTION_LINK_NOT_CHECKED = 'connection_link_not_checked';
/** It cannot be told which connection holds a dataset, or which one a statement reads. */
export const CONNECTION_UNKNOWN = 'connection_unknown';
/** The metric reads several connections: no statement on one computes it. */
export const CROSS_SOURCE_METRIC_REFUSED = 'cross_source_metric';

/** One of the results to combine was cut at its row limit: the answer would be incomplete. */
export const INPUT_TRUNCATED = 'input_truncated';
/** The results of the connections were read, but no valid statement combined them. */
export const COMBINE_FAILED = 'combine_failed';

/**
 * A query dataset the statement names cannot be read (#674): its stored query
 * no longer passes the read-only rules, it reads several connections, or its
 * engine runs no dataset query. Nothing was sent to a warehouse.
 */
export const DATASET_QUERY_REFUSED = 'dataset_query_refused';

export type SourceRefusalReason =
  | typeof SEVERAL_CONNECTIONS
  | typeof CONNECTIONS_NOT_RELATED
  | typeof CONNECTION_LINK_NOT_CHECKED
  | typeof CONNECTION_UNKNOWN
  | typeof CROSS_SOURCE_METRIC_REFUSED
  | typeof INPUT_TRUNCATED
  | typeof COMBINE_FAILED
  | typeof DATASET_QUERY_REFUSED;

const REASONS: ReadonlySet<string> = new Set([
  SEVERAL_CONNECTIONS,
  CONNECTIONS_NOT_RELATED,
  CONNECTION_LINK_NOT_CHECKED,
  CONNECTION_UNKNOWN,
  CROSS_SOURCE_METRIC_REFUSED,
  INPUT_TRUNCATED,
  COMBINE_FAILED,
  DATASET_QUERY_REFUSED,
]);

export type SourceRefusal = CannotAnswerArtifact & { reason: SourceRefusalReason; detail: string };

export function isSourceRefusal<T extends { reason: string }>(cannotAnswer: T | null | undefined): cannotAnswer is T & { reason: SourceRefusalReason } {
  return cannotAnswer != null && REASONS.has(cannotAnswer.reason);
}

const NOTHING_RUN = 'It was not answered from one connection alone, because that would be incomplete.';
const NOT_SENT = 'The query was not run, because an answer from one connection alone would be incomplete.';
export const refusal = (reason: SourceRefusalReason, text: string, sourceKeys?: string[]): SourceRefusal => ({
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

export type AnswerRoute = { status: 'source'; source: QuerySource } | { status: 'several'; sourceKeys: string[] } | { status: 'refused'; cannotAnswer: SourceRefusal } | { status: 'none' };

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
  return refusal(SEVERAL_CONNECTIONS, `${across}, which one query cannot read together. ${outcome}`, sourceKeys);
}

/** The data is in several connections, and nothing else stands against an answer that joins them. */
export const canBeJoined = (r: Pick<CannotAnswerArtifact, 'reason'>): boolean => r.reason === SEVERAL_CONNECTIONS;

/**
 * The one connection that holds everything the steps need, or the refusal.
 * `several`: the needs span connections, and every step is connected through
 * relationships that may be used; `planAcross` (`combine/split-plan.ts`)
 * splits it. `carried`: datasets of earlier results the answer builds on.
 * `none`: no step reads a dataset.
 */
export function routeSteps(sources: AnswerSources, steps: readonly StepNeed[], carried: readonly string[] = []): AnswerRoute {
  if (steps.every((s) => s.datasets.length === 0)) return { status: 'none' };
  const needed = [...new Set([...steps.flatMap((s) => s.datasets), ...carried])];
  const at = sources.forDatasets(needed);
  if (at.status === 'source') return at;
  if (at.status === 'cross_source') {
    const cannotAnswer = acrossRefusal(sources, steps, at.sourceKeys);
    return canBeJoined(cannotAnswer) ? { status: 'several', sourceKeys: at.sourceKeys } : { status: 'refused', cannotAnswer };
  }
  return {
    status: 'refused',
    cannotAnswer: unknownConnection(at.datasets),
  };
}

/** The results of the connections were read, or could not be read right, and nothing valid joined them. */
export function combineRefusal(sourceKeys: string[], timedOut = false): SourceRefusal {
  if (timedOut) {
    return refusal(
      COMBINE_FAILED,
      `The question needs data of several connections (${sourceKeys.join(', ')}), and joining their results passed the time limit. ` +
        'No answer is given. Asking for fewer figures at once can help.',
      sourceKeys,
    );
  }
  return refusal(
    COMBINE_FAILED,
    `The question needs data of several connections (${sourceKeys.join(', ')}), and no valid statement joined their results on the declared relationships, ` +
      'even after one correction. No answer is given, because a wrong join gives wrong figures. Asking for fewer figures at once can help.',
    sourceKeys,
  );
}

/** A result to combine was cut: the figures would miss rows. */
export function truncatedRefusal(connection: string, datasets: readonly string[], rowCap: number, sourceKeys: string[], suggestResearch: boolean): SourceRefusal {
  return refusal(
    INPUT_TRUNCATED,
    `The question joins data of several connections, and the result read from connection ${connection} (${list(datasets)}) has more than ${rowCap} rows. ` +
      'It was cut there, so the answer would be incomplete and none is given. ' +
      `Ask a narrower question (a shorter period, fewer groups or a filter)${suggestResearch ? ', or ask it in Deep research' : ''}.`,
    sourceKeys,
  );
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
