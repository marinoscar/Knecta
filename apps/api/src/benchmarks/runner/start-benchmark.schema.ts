import { z } from 'zod';
import { armAgentModeSchema, armModeSchema, armPhasesSchema, armSemanticsSchema } from '../benchmarks.schemas';

/**
 * Input of `BenchmarksService.start` (BM.9, #246) and of `POST /api/benchmarks`
 * (BM.11). Omitted values take the defaults of the `benchmarks` settings
 * block; the stored `config` is validated again with `benchmarkConfigSchema`.
 */
export const startBenchmarkArmSchema = z.object({
  /** Stable reference; `arm-<n>` when omitted. */
  ref: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9_.-]+$/, 'ref uses letters, digits, ".", "_" and "-"')
    .optional(),
  label: z.string().trim().min(1).max(255),
  /** Exactly one form: `provider` (and `model`), or `modelId` (#1395). */
  provider: z.string().trim().min(1).max(50).optional(),
  model: z.string().trim().min(1).max(100).optional(),
  modelId: z.string().uuid().optional(),
  mode: armModeSchema.default('ontology'),
  /** `gold` (default) or `generated` (BM.19; needs a current generated variant). */
  semantics: armSemanticsSchema.optional(),
  /** `standard` (default) or `deep_research` (DA4.15; ontology arms only). */
  agentMode: armAgentModeSchema.optional(),
  phases: armPhasesSchema.optional(),
}).refine((arm) => (arm.modelId ? !arm.provider && !arm.model : !!arm.provider), {
  message: 'An arm names either modelId, or provider and optionally model',
  path: ['modelId'],
});

export const startBenchmarkSchema = z
  .object({
    name: z.string().trim().min(1).max(255),
    suiteKey: z.string().trim().min(1).max(100),
    /** Questions to run; all of the suite (or of `categories`) when omitted. */
    questionIds: z.array(z.string().min(1).max(100)).min(1).max(5000).optional(),
    categories: z.array(z.string().min(1).max(100)).min(1).max(200).optional(),
    arms: z.array(startBenchmarkArmSchema).min(1).max(20),
    trialsPerQuestion: z.number().int().min(1).max(10).optional(),
    budgetUsd: z.number().min(0).max(100000).optional(),
    trialTimeoutSeconds: z.number().int().min(10).max(3600).optional(),
    /** Seed of the run order; random when omitted. */
    orderSeed: z.number().int().min(0).max(2147483647).optional(),
    baselineId: z.string().uuid().optional(),
    /**
     * BM.21 (#258): give the public pack's per-question hints to every arm
     * (true) or to none (false, the default). 400 when the suite has none.
     */
    hints: z.boolean().optional(),
  })
  .strict();

export type StartBenchmarkInput = z.input<typeof startBenchmarkSchema>;
