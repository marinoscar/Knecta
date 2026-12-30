import { z } from 'zod';
import { GRADING_RULE_NAMES } from './grading/pack-rules';

/**
 * Zod schemas for the JSON columns of the benchmark tables
 * (docs/specs/BENCHMARKS.md section 12). Every stored document carries or is
 * validated against these; a reader treats an unparsable value as missing.
 */

/** Version of the stored `summary` document. Bump on an incompatible change. */
export const BENCHMARK_SUMMARY_FORMAT_VERSION = 1;

export const ARM_MODES = ['ontology', 'schema_only'] as const;
export const armModeSchema = z.enum(ARM_MODES);
export type ArmMode = z.infer<typeof armModeSchema>;

/**
 * The semantics an `ontology` arm answers on (BM.19): `gold` is the suite's
 * installed semantic model and ontology (factory or modified); `generated` is
 * the variant Knecta's semantic-model agent generated for the suite
 * database. Absent means `gold`. A `schema_only` arm has no semantics and must not say `generated`.
 */
export const ARM_SEMANTICS = ['gold', 'generated'] as const;
export const armSemanticsSchema = z.enum(ARM_SEMANTICS);
export type ArmSemantics = z.infer<typeof armSemanticsSchema>;

/**
 * The Data Agent mode an `ontology` arm answers in (DA4.15, #348): `standard`
 * (absent) or `deep_research` (the research graph). A `schema_only` arm has no
 * agent and must not say `deep_research`.
 */
export const ARM_AGENT_MODES = ['standard', 'deep_research'] as const;
export const armAgentModeSchema = z.enum(ARM_AGENT_MODES);
export type ArmAgentMode = z.infer<typeof armAgentModeSchema>;

/** `benchmarks.semantics_state`: the gold state, or `generated` when every ontology arm used the generated variant. */
export const SEMANTICS_STATES = ['factory', 'modified', 'generated'] as const;
export type SemanticsState = (typeof SEMANTICS_STATES)[number];

const phaseOverrideSchema = z.object({
  model: z.string().min(1).max(100).optional(),
  reasoningLevel: z.string().min(1).max(30).optional(),
  temperature: z.number().min(0).max(2).optional(),
});

/** Per-phase model, effort and temperature overrides of one arm. */
export const armPhasesSchema = z
  .object({
    router: phaseOverrideSchema.optional(),
    planner: phaseOverrideSchema.optional(),
    sql: phaseOverrideSchema.optional(),
    repair: phaseOverrideSchema.optional(),
    verifier: phaseOverrideSchema.optional(),
    explainer: phaseOverrideSchema.optional(),
    chart: phaseOverrideSchema.optional(),
  })
  .strict();

export const benchmarkArmSchema = z.object({
  /** Stable reference within the benchmark; used in trial rows and the unique key. */
  ref: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(255),
  /** Of a registered model: the type of its provider, and its exact name there. */
  provider: z.string().trim().min(1).max(50),
  model: z.string().trim().min(1).max(200).optional(),
  /** #1395: the registered model of the arm. It runs on the copy in `settingsSnapshot.models`. */
  modelId: z.string().uuid().optional(),
  /** Its display name when the benchmark started. */
  modelName: z.string().max(100).optional(),
  mode: armModeSchema.default('ontology'),
  semantics: armSemanticsSchema.optional(),
  /** DA4.15: absent means `standard`. */
  agentMode: armAgentModeSchema.optional(),
  phases: armPhasesSchema.optional(),
  /**
   * DRD.2 (#448): the effective per-trial timeout of a `deep_research` arm,
   * recorded at start: `max(trialTimeoutSeconds, research.maxDurationSeconds + 60)`.
   * Absent for a standard or schema-only arm, which uses the config's `trialTimeoutSeconds`.
   */
  trialTimeoutSeconds: z.number().int().min(10).max(3660).optional(),
});
export type BenchmarkArm = z.infer<typeof benchmarkArmSchema>;

/** `benchmarks.config`. */
export const benchmarkConfigSchema = z
  .object({
    questionIds: z.array(z.string().min(1).max(100)).min(1).max(5000),
    categories: z.array(z.string().min(1).max(100)).max(200).optional(),
    arms: z.array(benchmarkArmSchema).min(1).max(20),
    trialsPerQuestion: z.number().int().min(1).max(10),
    budgetUsd: z.number().min(0).max(100000),
    trialTimeoutSeconds: z.number().int().min(10).max(3600),
    orderSeed: z.number().int(),
    /**
     * BM.21 (#258): per-question hints of a public pack, given to every arm
     * (true) or to none (false or absent). Recorded so the scorecard says which.
     */
    hints: z.boolean().optional(),
    /** BM.21: the `rows` check's rule (`grading/pack-rules.ts`); absent is Knecta's own. */
    gradingRule: z.enum(GRADING_RULE_NAMES).optional(),
  })
  .superRefine((cfg, ctx) => {
    const seen = new Set<string>();
    cfg.arms.forEach((arm, i) => {
      if (seen.has(arm.ref)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['arms', i, 'ref'],
          message: `Duplicate arm ref "${arm.ref}"`,
        });
      }
      seen.add(arm.ref);
      if (arm.mode === 'schema_only' && arm.semantics === 'generated') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['arms', i, 'semantics'],
          message: 'A schema_only arm has no semantics: use semantics "gold" (the default)',
        });
      }
      if (arm.mode === 'schema_only' && arm.agentMode === 'deep_research') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['arms', i, 'agentMode'],
          message: 'A schema_only arm has no agent: deep_research needs an ontology arm',
        });
      }
    });
  });
export type BenchmarkConfig = z.infer<typeof benchmarkConfigSchema>;

/** Outcome of one component check (§7): passed, failed, or could not run (never a silent pass). */
export const checkOutcomeSchema = z.enum(['passed', 'failed', 'inconclusive', 'skipped']);

/**
 * One named check of a trial (§8.2): `outcome`, `rows`, `no_sql`,
 * `declared_joins`. A check that could not run makes the trial an `error`
 * verdict (`grader_error`); it is never stored as passed.
 */
export const benchmarkCheckSchema = z.object({
  name: z.string().min(1).max(100),
  pass: z.boolean(),
  detail: z.string().max(2000).nullable().optional(),
});

/** `benchmark_trials.checks`. */
export const benchmarkChecksSchema = z.array(benchmarkCheckSchema).max(100);
export type BenchmarkChecks = z.infer<typeof benchmarkChecksSchema>;

/** `benchmark_trials.result_summary`: counts and mismatch kind, never row values. */
export const benchmarkResultSummarySchema = z.object({
  expectedRowCount: z.number().int().min(0).nullable().optional(),
  actualRowCount: z.number().int().min(0).nullable().optional(),
  mismatchKind: z.string().max(100).nullable().optional(),
  /** DA4.17: figures of a Deep research answer (absent for a Standard answer). */
  research: z
    .object({
      subQuestions: z.number().int().min(0).nullable(),
      queries: z.number().int().min(0).nullable(),
      stoppedBy: z.string().max(100).nullable(),
      findings: z.number().int().min(0),
      answeredFindings: z.number().int().min(0),
      unanswered: z.number().int().min(0),
    })
    .optional(),
});
export type BenchmarkResultSummary = z.infer<typeof benchmarkResultSummarySchema>;

const armCategoryStatSchema = z.object({
  trials: z.number().int().min(0),
  passed: z.number().int().min(0),
  accuracy: z.number().min(0).max(1).nullable(),
});

const armSummarySchema = z.object({
  armRef: z.string(),
  label: z.string(),
  trials: z.number().int().min(0),
  passed: z.number().int().min(0),
  accuracy: z.number().min(0).max(1).nullable(),
  llmCalls: z.number().int().min(0),
  promptTokens: z.number().int().min(0),
  completionTokens: z.number().int().min(0),
  costUsd: z.number().min(0),
  /** False when any call had no price: the cost is "at least". */
  costKnown: z.boolean(),
  durationMsP50: z.number().min(0).nullable(),
  durationMsP95: z.number().min(0).nullable(),
  byCategory: z.record(z.string(), armCategoryStatSchema).default({}),
});

/** `benchmarks.summary`: the cached scorecard (versioned). */
export const benchmarkSummarySchema = z.object({
  formatVersion: z.literal(BENCHMARK_SUMMARY_FORMAT_VERSION),
  generatedAt: z.string(),
  totalTrials: z.number().int().min(0),
  completedTrials: z.number().int().min(0),
  erroredTrials: z.number().int().min(0),
  healthy: z.boolean(),
  spentUsd: z.number().min(0),
  costKnown: z.boolean(),
  arms: z.array(armSummarySchema),
});
export type BenchmarkSummary = z.infer<typeof benchmarkSummarySchema>;

/**
 * `benchmark_check_runs.results`: per check and per question (BM.7, §7).
 * Holds ids, table, dataset and field names, counts and timings: never a
 * warehouse value. `reason` says why a check is `inconclusive` or `skipped`.
 */
const checkMetricValueSchema = z.number().nullable();
export const benchmarkCheckRunResultsSchema = z.object({
  /** Ontology the checks ran on (null when the suite is not installed). */
  ontologyId: z.string().nullable().optional(),
  /** Why the whole run failed (an unexpected error or an API restart). */
  error: z.string().max(2000).optional(),
  durationMs: z.number().min(0).optional(),
  checks: z.array(
    z.object({
      name: z.string().min(1).max(100),
      outcome: checkOutcomeSchema,
      total: z.number().int().min(0),
      passed: z.number().int().min(0),
      reason: z.string().max(500).optional(),
      /** Check-level figures, e.g. `meanRecall`, `strictRecall`, `precision`. */
      metrics: z.record(z.string(), checkMetricValueSchema).optional(),
      durationMs: z.number().min(0).optional(),
      perQuestion: z
        .array(
          z.object({
            questionId: z.string().min(1).max(100),
            outcome: checkOutcomeSchema,
            detail: z.string().max(2000).optional(),
            /** Structured detail: table names, edge keys, counts, timings. */
            data: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .default([]),
    }),
  ),
});
export type BenchmarkCheckRunResults = z.infer<typeof benchmarkCheckRunResultsSchema>;
