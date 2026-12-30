/**
 * The connections of the semantic model behind an answer (#649), for a model
 * that has several: which one holds each dataset, where a statement runs, and
 * which relationships cross from one to another. Pure: nothing is read or
 * opened here, and code decides, never a model.
 *
 * What cannot be told is said (`unknown`), never taken for the first source.
 * A run over a model with one source has no `AnswerSources` at all: its
 * connection is known and nothing of an answer changes.
 */
import { connectionOfDataset, promptConnection, type RunSource } from '../../semantic-models/sources/run-sources';
import { definitionOf } from '../../semantic-models/elements/element-document';
import { knectaValue } from '../../semantic-models/agent/osi/knecta-extensions';
import { keyColumnKind } from '../../semantic-models/agent/relationships/cross-source/key-columns';
import type { KeyColumnKind } from '../../discovery/key-read-sql';
import { CROSS_SOURCE_METRIC } from '../../semantic-models/agent/metrics/metric-checks';
import type { OntologyTopology, TopologyEdge, TopologyMarker } from '../join-paths/join-path-resolver';
import { connectionOfDecision, decideQuerySource } from '../verified-queries/verified-query-source';
import { CROSS_SOURCE_ENGINE, isCrossSourceQueryDataset } from '../../semantic-models/sources/dataset-relation';
import { acceptedByPerson } from './held-back-relationships';

/** Where one statement runs. */
export interface QuerySource {
  sourceKey: string;
  connectionId: string;
  /** '' when neither the source nor the datasets name one database. */
  databaseName: string;
  /** Connection type (`DatabaseType`): picks the SQL dialect. */
  databaseType: string;
}

/** Where a set of datasets is. `unknown`: the source of `datasets` cannot be told. */
export type DatasetsSource =
  | { status: 'source'; source: QuerySource }
  | { status: 'cross_source'; sourceKeys: string[]; datasets: string[] }
  | { status: 'unknown'; datasets: string[] };

export type StatementSourceRefusal = 'cross_source' | 'ambiguous' | 'invalid_source';

/** Where a statement runs, or why that is refused. */
export type StatementSource = { status: 'source'; source: QuerySource } | { status: StatementSourceRefusal; sourceKeys: string[] };

/** The review state of a relationship or a metric (`semantic_model_elements`), as far as it decides here. */
export interface SourceElement {
  kind: string;
  key: string;
  reviewStatus: string;
  checkStatus: string;
  reasonCode: string | null;
  inModel: boolean;
  /** Null unless a person decided: a check can accept an element by itself. */
  decidedAt: Date | null;
}

export interface AnswerSourcesInput {
  /** The sources of the model, first source first. */
  sources: readonly RunSource[];
  /** The stored semantic model document. */
  model: unknown;
  elements: readonly SourceElement[];
  /** Source key per dataset as the graph states it; graphs built before #648 state none. */
  graphSourceKeys?: Readonly<Record<string, string>>;
}

/** The connections of the pack's datasets; names and keys only. */
export interface PackConnections {
  connections: Array<{ sourceKey: string; label: string; datasets: string[] }>;
  /** Datasets whose connection cannot be told. */
  unknown: string[];
  /** Relationships between datasets of two connections. */
  relationships: TopologyEdge[];
  /** Metrics that read more than one connection. */
  metrics: string[];
}

const lc = (s: string) => s.trim().toLowerCase();

export class AnswerSources {
  private readonly datasets = new Map<string, unknown>();
  private readonly graphKeys: Map<string, string>;
  /**
   * #676: datasets whose query reads several sources. They are on no
   * connection: a statement over them runs in DuckDB, and for routing they
   * are of the stand-in source `CROSS_SOURCE_ENGINE`.
   */
  private readonly inEngine = new Set<string>();

  constructor(private readonly input: AnswerSourcesInput) {
    const datasets = definitionOf(input.model)?.datasets;
    for (const d of Array.isArray(datasets) ? datasets : []) {
      if (typeof d?.name !== 'string') continue;
      this.datasets.set(lc(d.name), d);
      if (isCrossSourceQueryDataset(d, input.sources)) this.inEngine.add(lc(d.name));
    }
    this.graphKeys = new Map(Object.entries(input.graphSourceKeys ?? {}).map(([name, key]) => [lc(name), key]));
  }

  get keys(): string[] {
    return this.all.map((s) => s.key);
  }

  /** The sources a statement can run on: those of the model, and DuckDB when a dataset reads several of them. */
  private get all(): RunSource[] {
    return this.inEngine.size > 0 ? [...this.input.sources, CROSS_SOURCE_ENGINE] : [...this.input.sources];
  }

  /** The source key of a dataset: as the graph states it, else as the stored model tells it; null when neither does. */
  sourceKeyOf(dataset: string): string | null {
    if (this.inEngine.has(lc(dataset))) return CROSS_SOURCE_ENGINE.key;
    const stated = this.graphKeys.get(lc(dataset));
    if (stated && this.input.sources.some((s) => s.key === stated)) return stated;
    return this.placeOf(dataset)?.sourceKey ?? null;
  }

  /** Where the datasets of a step are. */
  forDatasets(names: readonly string[]): DatasetsSource {
    const keyed = names.map((name) => ({ name, key: this.sourceKeyOf(name) }));
    const unknown = keyed.filter((d) => d.key === null).map((d) => d.name);
    if (unknown.length > 0 || keyed.length === 0) return { status: 'unknown', datasets: unique(unknown) };
    const sourceKeys = unique(keyed.map((d) => d.key!));
    if (sourceKeys.length > 1) return { status: 'cross_source', sourceKeys, datasets: unique(names) };

    const source = this.all.find((s) => s.key === sourceKeys[0])!;
    const databases = unique(names.map((n) => this.placeOf(n)?.database ?? '').filter(Boolean));
    return {
      status: 'source',
      source: {
        sourceKey: source.key,
        connectionId: source.connectionId,
        databaseName: source.databaseName ?? (databases.length === 1 ? databases[0] : ''),
        databaseType: source.dbType ?? '',
      },
    };
  }

  /**
   * Where a statement runs. `stepSourceKey`: the source of the step it was
   * written for. The tables of the statement decide (`decideQuerySource`);
   * one that reads another source than its step is refused.
   */
  forSql(sql: string, stepSourceKey?: string | null): StatementSource {
    const decision = decideQuerySource(this.input.model, this.input.sources, sql, stepSourceKey);
    if (decision.status !== 'source') return decision;
    const { connectionId, databaseName, dbType } = connectionOfDecision(decision);
    return { status: 'source', source: { sourceKey: decision.source.key, connectionId, databaseName, databaseType: dbType } };
  }

  /**
   * The topology with every relationship between two sources marked, and
   * whether it may join an answer: its check passed, or a person accepted it.
   * An end whose source is not known counts as another source.
   */
  markTopology(topology: OntologyTopology): OntologyTopology {
    return { ...topology, edges: topology.edges.map((e) => this.markEdge(e)) };
  }

  /** Marks the same relationships and allows none of them: what the datasets of one source are joined through. */
  get withinOne(): TopologyMarker {
    return {
      markTopology: (topology) => {
        const marked = this.markTopology(topology);
        return { ...marked, edges: marked.edges.map((e) => (e.crossSource ? { ...e, usable: false } : e)) };
      },
    };
  }

  /** A metric over several sources: no statement on one warehouse computes it. */
  isCrossSourceMetric(name: string, datasets: readonly string[]): boolean {
    const element = this.input.elements.find((e) => e.kind === 'metric' && (e.key === name || e.key.endsWith(`::${name}`)) && e.reasonCode === CROSS_SOURCE_METRIC);
    return element !== undefined || (datasets.length > 1 && this.forDatasets(datasets).status !== 'source');
  }

  /** What prompts are told about the connections of these datasets (`ContextPack.connections`). */
  describe(datasets: readonly string[], relationships: readonly TopologyEdge[], metrics: readonly { name: string; crossSource?: boolean }[]): PackConnections {
    const keyed = datasets.map((name) => ({ name, key: this.sourceKeyOf(name) }));
    return {
      connections: this.all
        .map((s) => ({ sourceKey: s.key, label: this.label(s.key) ?? s.key, datasets: keyed.filter((d) => d.key === s.key).map((d) => d.name) }))
        .filter((c) => c.datasets.length > 0),
      unknown: keyed.filter((d) => d.key === null).map((d) => d.name),
      relationships: relationships.filter((e) => e.crossSource),
      metrics: metrics.filter((m) => m.crossSource).map((m) => m.name),
    };
  }

  /** The SQL engine type that every source has; '' when they differ. */
  get commonDatabaseType(): string {
    const types = unique(this.input.sources.map((s) => s.dbType ?? ''));
    return types.length === 1 ? types[0] : '';
  }

  /** A source as prompts name it: its key and SQL engine. */
  label(sourceKey: string | null | undefined): string | null {
    return promptConnection(sourceKey, this.all) ?? null;
  }

  databaseTypeOf(sourceKey: string | null | undefined): string | null {
    return this.all.find((s) => s.key === sourceKey)?.dbType ?? null;
  }

  /**
   * How a column is compared with the key of another source, from its declared
   * type: `not_a_key` for a type the check of a relationship refuses (a date,
   * a boolean); null when the model declares no type.
   */
  keyKindOf(dataset: string, column: string): KeyColumnKind | 'not_a_key' | null {
    const stored = this.datasets.get(lc(dataset)) as { fields?: unknown } | undefined;
    const field = (Array.isArray(stored?.fields) ? stored.fields : []).find((f) => typeof f?.name === 'string' && lc(f.name) === lc(column));
    const type = field ? knectaValue(field, 'data_type') : null;
    return typeof type === 'string' && type ? (keyColumnKind(type) ?? 'not_a_key') : null;
  }

  private placeOf(dataset: string) {
    const stored = this.datasets.get(lc(dataset));
    return stored === undefined ? null : connectionOfDataset(stored, this.input.sources);
  }

  private markEdge(edge: TopologyEdge): TopologyEdge {
    const [from, to] = [this.sourceKeyOf(edge.fromDataset), this.sourceKeyOf(edge.toDataset)];
    const unknown = from === null || to === null;
    const { crossSource: _crossSource, usable: _usable, blockedBy: _blockedBy, ...own } = edge;
    if (!unknown && from === to) return own;
    if (unknown) return { ...own, crossSource: true, usable: false, blockedBy: 'source_unknown' };
    return this.mayJoin(edge.relationshipName)
      ? { ...own, crossSource: true, usable: true }
      : { ...own, crossSource: true, usable: false, blockedBy: 'not_checked' };
  }

  private mayJoin(relationship: string): boolean {
    const element = this.input.elements.find((e) => e.kind === 'relationship' && e.key === relationship);
    if (!element || !element.inModel || element.reviewStatus === 'rejected') return false;
    return element.checkStatus === 'passed' || acceptedByPerson(element);
  }
}

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];
