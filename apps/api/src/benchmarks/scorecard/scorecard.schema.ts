/**
 * Zod schema of the benchmark scorecard (docs/specs/BENCHMARKS.md §9).
 *
 * The same object is returned live by `GET /api/benchmarks/:id/scorecard`,
 * cached in `benchmarks.summary` when a benchmark ends, exported, and printed
 * by the CLI. The web keeps a hand-written copy of the inferred type in
 * `apps/web/src/types/benchmark-scorecard.ts` (`BenchmarkScorecard`): change
 * both together and raise `SCORECARD_VERSION`.
 */
import { z } from 'zod';
import { GRADING_RULE_NAMES } from '../grading/pack-rules';

export const SCORECARD_FORMAT = 'benchmark-scorecard' as const;
/** Raise when the shape or a definition changes: cached summaries of another version are recomputed on read. */
export const SCORECARD_VERSION = 2 as const;

export const armModeSchema = z.enum(['ontology', 'schema_only']);
export const trialVerdictSchema = z.enum(['pass', 'fail', 'error', 'skipped']);
export const matrixStateSchema = z.enum(['all', 'mixed', 'none', 'not_judged']);

export const intervalSchema = z.object({
  low: z.number().min(0).max(1),
  high: z.number().min(0).max(1),
});

export const accuracySchema = z.object({
  passes: z.number().int().nonnegative(),
  fails: z.number().int().nonnegative(),
  /** passes + fails. Only these two verdicts are in rate denominators. */
  judged: z.number().int().nonnegative(),
  /** passes / judged; null with no judged trial. */
  rate: z.number().min(0).max(1).nullable(),
  /** Wilson 95% interval; null with no judged trial. */
  interval: intervalSchema.nullable(),
});

export const countedReasonSchema = z.object({
  reason: z.string(),
  count: z.number().int().positive(),
});

export const guardStatsSchema = z.object({
  name: z.string(),
  /** Judged trials that recorded this guard. */
  recorded: z.number().int().nonnegative(),
  fired: z.number().int().nonnegative(),
  /** Fired on a trial that passed. */
  firedAndPassed: z.number().int().nonnegative(),
});

export const costSchema = z.object({
  /** Sum over every trial with a cost (pass, fail, error, skipped); null when trials ran and the cost of none is known (#1395). */
  totalUsd: z.number().nonnegative().nullable(),
  medianPerTrialUsd: z.number().nonnegative().nullable(),
  /** totalUsd / passes; null with no pass, or without a known cost. */
  perCorrectUsd: z.number().nonnegative().nullable(),
  /** A price was unknown (or a trial that ran has no cost): every figure is a lower bound. */
  atLeast: z.boolean(),
});

export const groupMetricsSchema = z.object({
  /** Trial rows in the group, whatever their status. */
  trials: z.number().int().nonnegative(),
  /** Questions with at least one trial row. */
  questions: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  accuracy: accuracySchema,
  allTrialsPass: z.object({
    /** Questions whose k trials were all judged and all passed. */
    questions: z.number().int().nonnegative(),
    of: z.number().int().nonnegative(),
    share: z.number().min(0).max(1).nullable(),
  }),
  /** Mean over judged trials: +1 pass, 0 abstained on an answerable question, -1 otherwise. */
  reliabilityScore: z.number().min(-1).max(1).nullable(),
  cost: costSchema,
  latency: z.object({
    medianMs: z.number().nonnegative().nullable(),
    p90Ms: z.number().nonnegative().nullable(),
    medianTimeToFirstTextMs: z.number().nonnegative().nullable(),
  }),
  medianLlmCalls: z.number().nonnegative().nullable(),
  /** Mean context-pack recall; null when no judged trial recorded one (a schema_only arm). */
  meanRetrievalRecall: z.number().min(0).max(1).nullable(),
  guards: z.array(guardStatsSchema),
  /** Reasons of `fail` verdicts, most frequent first. */
  failureReasons: z.array(countedReasonSchema),
  /** Reasons of `error` verdicts, most frequent first (health, not accuracy). */
  errorReasons: z.array(countedReasonSchema),
  /**
   * DA4.17: Deep research figures of the judged trials that carry a research
   * report; absent when none does (every Standard and schema-only group).
   */
  research: z
    .object({
      trials: z.number().int().nonnegative(),
      medianSubQuestions: z.number().nonnegative().nullable(),
      medianQueries: z.number().nonnegative().nullable(),
      /** Why the runs stopped (`ResearchReport.stoppedBy`), most frequent first. */
      stoppedBy: z.array(countedReasonSchema),
    })
    .optional(),
});

export const rankingSchema = z.object({
  rank: z.number().int().positive(),
  /** The interval overlaps the leader's (the leader is tied when any other arm is). */
  tied: z.boolean(),
  /** Fewer than 30 judged trials. */
  provisional: z.boolean(),
  leader: z.boolean(),
  cheapestPerCorrect: z.boolean(),
});

export const categoryMetricsSchema = groupMetricsSchema.extend({
  category: z.string(),
});

export const armScorecardSchema = groupMetricsSchema.extend({
  ref: z.string(),
  label: z.string(),
  mode: armModeSchema,
  /** A schema_only arm, labelled "Control". */
  control: z.boolean(),
  ranking: rankingSchema,
  categories: z.array(categoryMetricsSchema),
});

export const healthSchema = z.object({
  /** pass + fail + error: trials that ran. */
  executedTrials: z.number().int().nonnegative(),
  errorTrials: z.number().int().nonnegative(),
  errorRate: z.number().min(0).max(1).nullable(),
  maxErrorRate: z.number().min(0).max(1),
  headlineWithheld: z.boolean(),
  reason: z.string().nullable(),
});

export const progressSchema = z.object({
  total: z.number().int().nonnegative(),
  byStatus: z.record(z.string(), z.number().int().nonnegative()),
  byVerdict: z.object({
    pass: z.number().int().nonnegative(),
    fail: z.number().int().nonnegative(),
    error: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    /** No verdict yet. */
    none: z.number().int().nonnegative(),
  }),
  judged: z.number().int().nonnegative(),
});

export const matrixCellSchema = z.object({
  armRef: z.string(),
  state: matrixStateSchema,
  passes: z.number().int().nonnegative(),
  judged: z.number().int().nonnegative(),
  /** k: trials per question for this arm. */
  trials: z.number().int().nonnegative(),
});

export const matrixRowSchema = z.object({
  questionId: z.string(),
  category: z.string(),
  cells: z.array(matrixCellSchema),
});

export const notAlwaysPassedSchema = z.object({
  questionId: z.string(),
  category: z.string(),
  cells: z.array(matrixCellSchema),
  /** Most frequent `fail` reason (else `error` reason) across arms; ties broken alphabetically. */
  mostCommonReason: z.string().nullable(),
  /** A trial with that reason, for the "Open trial" link; null when trial ids were not given. */
  sampleTrialId: z.string().nullable(),
});

/**
 * Ontology lift of one pair (BM.18, §9 and §14): a schema_only arm and an
 * ontology arm with the same provider and model. `accuracyDeltaPoints` is the
 * ontology arm's accuracy minus the control's, in percentage points (null when
 * either has no judged trial). A question is fixed when the control fails it
 * and the ontology arm passes it (by majority of judged trials), broken for
 * the reverse.
 */
export const ontologyLiftSchema = z.object({
  controlArmRef: z.string(),
  ontologyArmRef: z.string(),
  accuracyDeltaPoints: z.number().nullable(),
  fixedQuestionIds: z.array(z.string()),
  brokenQuestionIds: z.array(z.string()),
});

export const scorecardSchema = z.object({
  format: z.literal(SCORECARD_FORMAT),
  version: z.literal(SCORECARD_VERSION),
  computedAt: z.string(),
  trialsPerQuestion: z.number().int().nonnegative().nullable(),
  progress: progressSchema,
  health: healthSchema,
  /** Arms in ranking order. */
  arms: z.array(armScorecardSchema),
  categories: z.array(z.string()),
  matrix: z.array(matrixRowSchema),
  notAlwaysPassed: z.array(notAlwaysPassedSchema),
  /** One entry per pair; null ("Not measured") when the benchmark has no pair. */
  ontologyLift: z.array(ontologyLiftSchema).nullable(),
  /**
   * BM.21 (#258): the rule of the `rows` check, named so a public pack's
   * figure is read against its publisher's rule. Optional: summaries cached
   * before it parse unchanged (Knecta's rule).
   */
  gradingRule: z
    .object({ name: z.enum(GRADING_RULE_NAMES), title: z.string(), description: z.string() })
    .optional(),
  /** BM.21: per-question hints given to every arm (true), to none (false); null when the suite has none. */
  hints: z.boolean().nullable().optional(),
});

export type ArmMode = z.infer<typeof armModeSchema>;
export type TrialVerdict = z.infer<typeof trialVerdictSchema>;
export type MatrixState = z.infer<typeof matrixStateSchema>;
export type ScorecardInterval = z.infer<typeof intervalSchema>;
export type ScorecardGroupMetrics = z.infer<typeof groupMetricsSchema>;
export type ScorecardArm = z.infer<typeof armScorecardSchema>;
export type ScorecardMatrixCell = z.infer<typeof matrixCellSchema>;
export type ScorecardOntologyLift = z.infer<typeof ontologyLiftSchema>;
export type Scorecard = z.infer<typeof scorecardSchema>;

/**
 * True when a cached summary (`benchmarks.summary`) was written by this
 * scorecard format and version and still parses. False means: recompute
 * from the trial rows.
 */
export function isScorecardCurrent(summary: unknown): summary is Scorecard {
  if (!summary || typeof summary !== 'object') return false;
  const s = summary as { format?: unknown; version?: unknown };
  if (s.format !== SCORECARD_FORMAT || s.version !== SCORECARD_VERSION) return false;
  return scorecardSchema.safeParse(summary).success;
}
