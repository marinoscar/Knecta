/**
 * What the three warehouse checks of a full examination share (OD.10, #578):
 * the concurrency limit, the time limit, the connection breaker, and how what
 * was not checked is reported. Design record: docs/research/ontology-doctor.md,
 * section 6.3.
 *
 * Read-only: the statements are those of the helpers the checks call, which
 * all pass the read-only validator. A warehouse error is reduced to a class
 * and a code here; its text goes no further.
 */
import { classifyThrownDryRunError, classifyWarehouseError, type WarehouseFailure } from '../../../../connections/drivers/warehouse-error';
import type { DiscoveryService } from '../../../../discovery/discovery.service';
import type { CrossSourceDiscovery } from '../../../../semantic-models/sources/cross-source-relation';
import { CROSS_SOURCE_ENGINE_CONNECTION, CROSS_SOURCE_ENGINE_KEY, CROSS_SOURCE_ENGINE_TYPE } from '../../../../semantic-models/sources/dataset-relation';
import { createConcurrencyLimiter } from '../../../../semantic-models/agent/utils/concurrency';
import { orAborted } from '../../../../semantic-models/catalog/catalog-listing';
import { emptyAffects, type DoctorCheckResult, type DoctorLayer, type DoctorLayerStatus, type DoctorLayerSummary, type RawFinding } from '../../doctor.types';
import { checkResult } from '../check-helpers';

/** Connection failures in a row after which the warehouse is taken to be down. */
export const MAX_CONNECTION_FAILURES = 3;

/** Why elements were left out of the examination. */
export type NotCheckedReason = 'time_limit' | 'over_limit' | 'connection_lost';

/** Elements that were not checked, by reason. One known to fail already is not among them. */
export type NotChecked = Partial<Record<NotCheckedReason, number>>;

/** What a full-tier check returns; `examinationIncomplete` makes findings of `notChecked`. */
export interface FullCheckResult extends DoctorCheckResult {
  notChecked: NotChecked;
}

/** The warehouse calls of the full examination. `DiscoveryService` has them all. */
export type ExaminationClient = Pick<DiscoveryService, 'runRelationshipProof' | 'validateQuery' | 'executeQuery'>;

/** One source of the model, as the checks query it. */
export interface ExaminationWarehouse {
  discovery: ExaminationClient;
  /** Set for a model with several sources. Each has its own connection breaker, and a finding names it. */
  sourceKey?: string;
  connectionId: string;
  databaseName: string;
  /** The connection's `dbType`. */
  databaseType: string;
}

/** Why an element is not tested on one source of the model. `not_needed`: what is stored already decides it. */
export type NoWarehouse = 'cross_source' | 'source_unresolved' | 'not_needed';

/** The source all of these datasets are in. The database is that of the first one, as in a generation run. */
export function warehouseOfDatasets(ctx: Pick<FullCheckContext, 'warehouse' | 'warehouseOf'>, datasets: readonly string[]): ExaminationWarehouse | NoWarehouse {
  if (!ctx.warehouseOf || datasets.length === 0) return ctx.warehouse;
  const found = datasets.map(ctx.warehouseOf);
  const placed = found.filter((w) => w !== null);
  if (new Set(placed.map((w) => w.sourceKey)).size > 1) return 'cross_source';
  return placed.length === found.length ? placed[0] : 'source_unresolved';
}

/**
 * #676: where a statement over datasets whose query reads several sources is
 * tested. No connection: each table of such a query is read on its own, and
 * the statement runs in a DuckDB session. It has a breaker of its own, so a
 * source that is down stops these elements after the same number of failures.
 */
export function engineWarehouse(discovery: ExaminationClient): ExaminationWarehouse {
  return { discovery, sourceKey: CROSS_SOURCE_ENGINE_KEY, connectionId: CROSS_SOURCE_ENGINE_CONNECTION, databaseName: '', databaseType: CROSS_SOURCE_ENGINE_TYPE };
}

export const isEngineWarehouse = (warehouse: Pick<ExaminationWarehouse, 'sourceKey'> | null | undefined): boolean => warehouse?.sourceKey === CROSS_SOURCE_ENGINE_KEY;

/** What a finding says about where it was tested; nothing with one source, and nothing for DuckDB, which is no source. */
export const testedOn = (warehouse: ExaminationWarehouse | null): { sourceKey?: string } =>
  warehouse?.sourceKey && !isEngineWarehouse(warehouse) ? { sourceKey: warehouse.sourceKey } : {};

/**
 * The discovery service as a statement that runs in DuckDB needs it (#676):
 * the connections of its tables are opened through the watched warehouse, so
 * they stop with the examination and count for the breaker. Null when the
 * examination was given no such service.
 */
export function engineDiscovery(ctx: Pick<FullCheckContext, 'engine'>, watched: WatchedWarehouse): (ExaminationClient & CrossSourceDiscovery) | null {
  const { engine } = ctx;
  if (!engine) return null;
  return {
    ...watched.client,
    openReadOnlySession: (...args) => watched.watch(() => engine.openReadOnlySession(...args)),
    listColumns: (...args) => watched.watch(() => engine.listColumns(...args)),
  };
}

/** The table a reason is about, as evidence: its name and its source (#676). */
export const aboutInput = (
  input: { sourceKey: string; table: string; column?: string } | undefined,
): { tables?: string[]; tableSources?: string[]; sourceKey?: string; columns?: string[] } =>
  input ? { tables: [input.table], tableSources: [input.sourceKey], sourceKey: input.sourceKey, ...(input.column ? { columns: [input.column] } : {}) } : {};

/** What every full-tier check takes beside its own elements. */
export interface FullCheckContext {
  gate: ExaminationGate;
  /** The only source, or the first one. */
  warehouse: ExaminationWarehouse;
  /** Where each dataset is, for a model with several sources (or databases); null when that cannot be told. */
  warehouseOf?: (dataset: string) => ExaminationWarehouse | null;
  /** #676: opens the connections of a query over several sources; absent: such a dataset is not read. */
  engine?: CrossSourceDiscovery;
  /** Called after each element that was looked at. A rejection ends the check with that error. */
  onProgress?: (done: number, total: number) => void | Promise<void>;
}

class ExaminationStopped extends Error {
  constructor(readonly reason: NotCheckedReason) {
    super(`Examination stopped: ${reason}`);
    this.name = 'ExaminationStopped';
  }
}

export interface ExaminationGateOptions {
  /** `ontologyDoctor.full.concurrency`. */
  concurrency: number;
  /** End of the examination, in ms since the epoch. What is not done by then is not checked. */
  deadlineAt: number;
  /** The run's own signal (cancel, shutdown): the check rejects with its reason. */
  signal: AbortSignal;
}

/**
 * One per run, shared by its three checks, so that the limits hold for the run
 * and a warehouse found down by one check is not tried again by the next. With
 * several sources, one that is down stops its own elements only.
 * Call `close` at the end.
 */
export class ExaminationGate {
  readonly limit: ReturnType<typeof createConcurrencyLimiter>;
  private readonly halt = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private readonly onRunEnded = () => this.fail(this.options.signal.reason);
  /** Set when the run itself ends, which counts for more than an earlier limit. */
  private ended: { error: unknown } | null = null;
  private readonly failuresInARow = new Map<string | undefined, number>();
  /** Sources that are down, of a model with several. */
  private readonly lost = new Map<string, AbortController>();

  constructor(private readonly options: ExaminationGateOptions) {
    this.limit = createConcurrencyLimiter(Math.max(1, options.concurrency));
    const left = options.deadlineAt - Date.now();
    const onDeadline = () => this.halt.abort(new ExaminationStopped('time_limit'));
    this.timer = setTimeout(onDeadline, Math.max(0, left));
    this.timer.unref?.();
    if (options.signal.aborted) this.onRunEnded();
    else options.signal.addEventListener('abort', this.onRunEnded, { once: true });
    // A timer of 0 ms would let the first statements start
    if (left <= 0) onDeadline();
  }

  close(): void {
    clearTimeout(this.timer);
    this.options.signal.removeEventListener('abort', this.onRunEnded);
  }

  /** End of the examination, in ms since the epoch: a statement gets no more time than is left until then. */
  get deadlineAt(): number {
    return this.options.deadlineAt;
  }

  /** Aborted when the examination has to stop, whatever the reason. */
  get signal(): AbortSignal {
    return this.halt.signal;
  }

  /** Aborted when the elements of this source have to stop. */
  signalOf({ sourceKey }: Pick<ExaminationWarehouse, 'sourceKey'>): AbortSignal {
    return sourceKey === undefined ? this.signal : AbortSignal.any([this.signal, this.laneOf(sourceKey).signal]);
  }

  /** Why the elements of this source are not examined (any more); null while they are. */
  stoppedByAt({ sourceKey }: Pick<ExaminationWarehouse, 'sourceKey'>): NotCheckedReason | null {
    return this.stoppedBy ?? (sourceKey !== undefined && this.laneOf(sourceKey).signal.aborted ? 'connection_lost' : null);
  }

  private laneOf(sourceKey: string): AbortController {
    const lane = this.lost.get(sourceKey) ?? new AbortController();
    this.lost.set(sourceKey, lane);
    return lane;
  }

  /** Why the examination stopped early; null while it goes on, and when the run itself ended. */
  get stoppedBy(): NotCheckedReason | null {
    const reason: unknown = this.halt.signal.aborted && !this.ended ? this.halt.signal.reason : null;
    return reason instanceof ExaminationStopped ? reason.reason : null;
  }

  /** The warehouse (or this source) is known to be down, as when the quick checks could not open it: nothing is tried there. */
  connectionLost(sourceKey?: string): void {
    const stop = sourceKey === undefined ? this.halt : this.laneOf(sourceKey);
    stop.abort(new ExaminationStopped('connection_lost'));
  }

  /** Ends every check of the run with `error`, also after a limit stopped the examination. The first error counts. */
  fail(error: unknown): void {
    this.ended ??= { error };
    this.halt.abort(error);
  }

  /** Throws the error the run ended with. */
  throwIfEnded(): void {
    if (this.ended) throw this.ended.error;
  }

  /** What one statement showed about the connection (of this source). */
  observe(failure: WarehouseFailure | null, sourceKey?: string): void {
    const inARow = failure?.class === 'connection' ? (this.failuresInARow.get(sourceKey) ?? 0) + 1 : 0;
    this.failuresInARow.set(sourceKey, inARow);
    if (inARow >= MAX_CONNECTION_FAILURES) this.connectionLost(sourceKey);
  }
}

/** The warehouse as one element's checks see it: watched for failures, and closed once the examination stops. */
export interface WatchedWarehouse {
  /** Where the element is tested. */
  warehouse: ExaminationWarehouse;
  client: ExaminationClient;
  /** Runs a read of this warehouse that `client` does not have, watched in the same way. */
  watch<T>(statement: () => Promise<T>): Promise<T>;
  /** Failure of the last statement; null when it succeeded, or none was sent. */
  lastFailure(): WarehouseFailure | null;
}

/** What examining one element gave. */
export interface ElementOutcome {
  /** Null: nothing to report. */
  finding: RawFinding | null;
  /** It could not be judged because the connection failed. */
  connectionFailed?: boolean;
}

/** `failedOn`: the source whose connection failed. */
type Examined = (ElementOutcome & { failedOn?: string }) | { notChecked: NotCheckedReason };

/** One warehouse, or the two that a relationship between sources joins. */
type Warehouses = readonly [ExaminationWarehouse, ...ExaminationWarehouse[]];
type WatchedWarehouses = [WatchedWarehouse, ...WatchedWarehouse[]];

function watchWarehouse(gate: ExaminationGate, warehouse: ExaminationWarehouse, signal: AbortSignal, onCutShort: () => void): WatchedWarehouse {
  let failure: WarehouseFailure | null = null;
  const watch = async <T>(
    statement: () => Promise<T>,
    classify: (error: unknown) => WarehouseFailure = classifyWarehouseError,
    failureOf: (value: T) => WarehouseFailure | null = () => null,
  ): Promise<T> => {
    try {
      signal.throwIfAborted();
      const value = await orAborted(statement(), signal);
      failure = failureOf(value);
      gate.observe(failure, warehouse.sourceKey);
      return value;
    } catch (error) {
      // The helpers take any error for an inconclusive statement; this one says the element was not checked
      if (signal.aborted) onCutShort();
      else {
        failure = classify(error);
        gate.observe(failure, warehouse.sourceKey);
      }
      throw error;
    }
  };
  const { discovery } = warehouse;
  const client: ExaminationClient = {
    runRelationshipProof: (...args) => watch(() => discovery.runRelationshipProof(...args)),
    executeQuery: (...args) => watch(() => discovery.executeQuery(...args)),
    validateQuery: (...args) =>
      watch(
        () => discovery.validateQuery(...args),
        classifyThrownDryRunError,
        ({ data }) => (data.ok ? null : classifyWarehouseError({ code: data.code, message: data.error })),
      ),
  };
  return { warehouse, client, watch: (statement) => watch(statement), lastFailure: () => failure };
}

/** An element on two warehouses is examined only while both are reachable. */
async function examineElement(gate: ExaminationGate, warehouses: Warehouses, examine: (...watched: WatchedWarehouses) => Promise<ElementOutcome>): Promise<Examined> {
  const signal = AbortSignal.any(warehouses.map((w) => gate.signalOf(w)));
  const stopped = () => warehouses.map((w) => gate.stoppedByAt(w)).find((reason) => reason !== null) ?? null;
  let cutShort = false;
  const watched = warehouses.map((w) => watchWarehouse(gate, w, signal, () => (cutShort = true))) as WatchedWarehouses;

  gate.throwIfEnded();
  const before = stopped();
  if (before) return { notChecked: before };
  let outcome: ElementOutcome = { finding: null };
  try {
    outcome = await examine(...watched);
  } catch (error) {
    // A check that takes the signal rejects with its reason
    if (!signal.aborted) throw error;
    cutShort = true;
  }
  gate.throwIfEnded();
  const stoppedBy = stopped();
  if (cutShort && stoppedBy) return { notChecked: stoppedBy };
  const failed = watched.find((w) => w.lastFailure()?.class === 'connection') ?? watched[0];
  return { ...outcome, failedOn: failed.warehouse.sourceKey };
}

export interface ExamineElementsInput<T> {
  layer: DoctorLayer;
  /** In the order they are examined. */
  elements: readonly T[];
  /** Most elements examined; the rest is `over_limit`. */
  max: number;
  /** Where an element is tested (in two places: a relationship between sources), or why it cannot be. Absent: on `ctx.warehouse`. */
  place?: (element: T) => ExaminationWarehouse | Warehouses | NoWarehouse;
  /** Takes one watched warehouse for each that `place` gave. */
  examine: (element: T, ...watched: WatchedWarehouses) => Promise<ElementOutcome>;
  /** The outcome of an element that `place` puts on no source. */
  unplaced?: (element: T, why: NoWarehouse) => ElementOutcome;
}

/**
 * Examines the elements within the limits of the run. Rejects only when the run
 * itself ends. `judged` holds the positions of the elements the warehouse gave a
 * result for, and `examined` also those whose test ended inconclusive, which is
 * every one that is not in `notChecked`. Positions, because an element can hold SQL.
 */
export async function examineElements<T>(
  ctx: FullCheckContext,
  input: ExamineElementsInput<T>,
): Promise<FullCheckResult & { judged: number[]; examined: number[] }> {
  const { gate } = ctx;
  const selected = input.elements.slice(0, Math.max(0, input.max));
  const notChecked: NotChecked = {};
  const skip = (reason: NotCheckedReason, count = 1) => {
    if (count > 0) notChecked[reason] = (notChecked[reason] ?? 0) + count;
  };
  skip('over_limit', input.elements.length - selected.length);

  const places = selected.map((element) => input.place?.(element) ?? ctx.warehouse);
  const outcomeOf = async (element: T, i: number): Promise<Examined> => {
    const place = places[i];
    if (typeof place !== 'string') return examineElement(gate, 'discovery' in place ? [place] : place, (...watched) => input.examine(element, ...watched));
    gate.throwIfEnded();
    if (gate.stoppedBy) return { notChecked: gate.stoppedBy };
    return input.unplaced!(element, place);
  };

  let done = 0;
  const outcomes = await Promise.all(
    selected.map((element, i) =>
      gate.limit(async () => {
        try {
          const outcome = await outcomeOf(element, i);
          done += 1;
          if (!('notChecked' in outcome)) await ctx.onProgress?.(done, selected.length);
          return outcome;
        } catch (error) {
          // Before this place is free, so that no element still waiting for its turn starts
          gate.fail(error);
          throw error;
        }
      }),
    ),
  );
  gate.throwIfEnded();

  // With the warehouse down one finding shows how it failed; the others would repeat it
  const shown = new Set<string | undefined>();
  const findings: RawFinding[] = [];
  const judged: number[] = [];
  const examined: number[] = [];
  for (const [i, outcome] of outcomes.entries()) {
    if ('notChecked' in outcome) {
      skip(outcome.notChecked);
    } else if (outcome.connectionFailed && shown.has(outcome.failedOn) && gate.stoppedByAt({ sourceKey: outcome.failedOn }) === 'connection_lost') {
      skip('connection_lost');
    } else {
      if (outcome.connectionFailed) shown.add(outcome.failedOn);
      if (outcome.finding) findings.push(outcome.finding);
      examined.push(i);
      if (outcome.finding?.severity !== 'inconclusive') judged.push(i);
    }
  }
  return {
    ...checkResult(input.layer, findings, { checked: judged.length, incomplete: Object.keys(notChecked).length > 0, notes: [] }),
    notChecked,
    judged,
    examined,
  };
}

/**
 * What was not checked in a layer: one finding per reason. The reason is part
 * of the subject, so that each keeps its own identity across check-ups.
 */
export function examinationIncomplete(layer: DoctorLayer, results: readonly NotChecked[]): RawFinding[] {
  const reasons: readonly NotCheckedReason[] = ['time_limit', 'over_limit', 'connection_lost'];
  return reasons.flatMap((reason) => {
    const notChecked = results.reduce((sum, r) => sum + (r[reason] ?? 0), 0);
    if (notChecked === 0) return [];
    return [
      {
        code: 'examination_incomplete' as const,
        severity: 'inconclusive' as const,
        layer,
        subject: { kind: 'ontology' as const, key: `examination:${layer}:${reason}` },
        concepts: [],
        affects: emptyAffects(),
        evidence: { notChecked, reason },
      },
    ];
  });
}

const WORST_FIRST: readonly DoctorLayerStatus[] = ['issues', 'inconclusive', 'ok', 'skipped'];

/**
 * A layer of the quick checks with what the full tier found in it. `checked`
 * stays: the same elements were tested once more, not others.
 */
export function withFullChecks(layer: DoctorLayerSummary, results: readonly Pick<FullCheckResult, 'layer'>[]): DoctorLayerSummary {
  const statuses = [layer.status, ...results.map((r) => r.layer.status)];
  return { ...layer, status: WORST_FIRST.find((s) => statuses.includes(s)) ?? layer.status };
}

/** Element keys whose failure the quick checks explain; testing them on the warehouse would only repeat it. */
export interface KnownFailures {
  relationships: ReadonlySet<string>;
  metrics: ReadonlySet<string>;
  /** Ids. */
  verifiedQueries: ReadonlySet<string>;
}

/** What depends on a breaking warehouse finding, and what a breaking finding is about. */
export function knownFailures(findings: readonly RawFinding[]): KnownFailures {
  const relationships = new Set<string>();
  const metrics = new Set<string>();
  const verifiedQueries = new Set<string>();
  for (const { code, severity, layer, affects, subject } of findings) {
    if (severity !== 'breaking') continue;
    // A stored query the rules refuse, one that fails when rows are read, or one whose result lost a column, is as much a known cause (#675)
    if (layer === 'warehouse' || code === 'query_not_read_only' || code === 'query_dry_run_failed' || code === 'query_column_missing') {
      affects.relationships.forEach((r) => relationships.add(r.key));
      affects.metrics.forEach((r) => metrics.add(r.key));
      affects.verifiedQueries.forEach((r) => verifiedQueries.add(r.key));
    }
    if (subject.kind === 'relationship') relationships.add(subject.key);
    if (subject.kind === 'metric') metrics.add(subject.key);
    if (subject.kind === 'verified_query') verifiedQueries.add(subject.key);
  }
  return { relationships, metrics, verifiedQueries };
}
