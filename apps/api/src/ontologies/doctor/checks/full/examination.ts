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

export interface ExaminationWarehouse {
  discovery: ExaminationClient;
  connectionId: string;
  databaseName: string;
  /** The connection's `dbType`. */
  databaseType: string;
}

/** What every full-tier check takes beside its own elements. */
export interface FullCheckContext {
  gate: ExaminationGate;
  warehouse: ExaminationWarehouse;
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
 * and a warehouse found down by one check is not tried again by the next.
 * Call `close` at the end.
 */
export class ExaminationGate {
  readonly limit: ReturnType<typeof createConcurrencyLimiter>;
  private readonly halt = new AbortController();
  private readonly timer: NodeJS.Timeout;
  private readonly onRunEnded = () => this.fail(this.options.signal.reason);
  /** Set when the run itself ends, which counts for more than an earlier limit. */
  private ended: { error: unknown } | null = null;
  private failuresInARow = 0;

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

  /** Aborted when the examination has to stop, whatever the reason. */
  get signal(): AbortSignal {
    return this.halt.signal;
  }

  /** Why the examination stopped early; null while it goes on, and when the run itself ended. */
  get stoppedBy(): NotCheckedReason | null {
    const reason: unknown = this.halt.signal.aborted && !this.ended ? this.halt.signal.reason : null;
    return reason instanceof ExaminationStopped ? reason.reason : null;
  }

  /** The warehouse is known to be down (the quick checks could not open the connection): nothing is tried. */
  connectionLost(): void {
    this.halt.abort(new ExaminationStopped('connection_lost'));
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

  /** What one statement showed about the connection. */
  observe(failure: WarehouseFailure | null): void {
    this.failuresInARow = failure?.class === 'connection' ? this.failuresInARow + 1 : 0;
    if (this.failuresInARow >= MAX_CONNECTION_FAILURES) this.connectionLost();
  }
}

/** The warehouse as one element's checks see it: watched for failures, and closed once the examination stops. */
export interface WatchedWarehouse {
  client: ExaminationClient;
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

type Examined = ElementOutcome | { notChecked: NotCheckedReason };

async function examineElement(ctx: FullCheckContext, examine: (watched: WatchedWarehouse) => Promise<ElementOutcome>): Promise<Examined> {
  const { gate, warehouse } = ctx;
  let failure: WarehouseFailure | null = null;
  let cutShort = false;

  const watch = async <T>(
    statement: () => Promise<T>,
    classify: (error: unknown) => WarehouseFailure = classifyWarehouseError,
    failureOf: (value: T) => WarehouseFailure | null = () => null,
  ): Promise<T> => {
    try {
      gate.signal.throwIfAborted();
      const value = await orAborted(statement(), gate.signal);
      failure = failureOf(value);
      gate.observe(failure);
      return value;
    } catch (error) {
      // The helpers take any error for an inconclusive statement; this one says the element was not checked
      if (gate.signal.aborted) cutShort = true;
      else {
        failure = classify(error);
        gate.observe(failure);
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

  gate.throwIfEnded();
  if (gate.stoppedBy) return { notChecked: gate.stoppedBy };
  const outcome = await examine({ client, lastFailure: () => failure });
  gate.throwIfEnded();
  return cutShort && gate.stoppedBy ? { notChecked: gate.stoppedBy } : outcome;
}

export interface ExamineElementsInput<T> {
  layer: DoctorLayer;
  /** In the order they are examined. */
  elements: readonly T[];
  /** Most elements examined; the rest is `over_limit`. */
  max: number;
  examine: (element: T, watched: WatchedWarehouse) => Promise<ElementOutcome>;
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

  let done = 0;
  const outcomes = await Promise.all(
    selected.map((element) =>
      gate.limit(async () => {
        try {
          const outcome = await examineElement(ctx, (watched) => input.examine(element, watched));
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
  const connectionLost = gate.stoppedBy === 'connection_lost';
  let shown = false;
  const findings: RawFinding[] = [];
  const judged: number[] = [];
  const examined: number[] = [];
  for (const [i, outcome] of outcomes.entries()) {
    if ('notChecked' in outcome) {
      skip(outcome.notChecked);
    } else if (connectionLost && outcome.connectionFailed && shown) {
      skip('connection_lost');
    } else {
      if (outcome.connectionFailed) shown = true;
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
  for (const { severity, layer, affects, subject } of findings) {
    if (severity !== 'breaking') continue;
    if (layer === 'warehouse') {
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
