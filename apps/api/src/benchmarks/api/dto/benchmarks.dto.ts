import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { armAgentModeSchema, armModeSchema, armPhasesSchema, armSemanticsSchema } from '../../benchmarks.schemas';
import { BENCHMARK_SUITE_KEY_PATTERN } from '../../own-ontology/ontology-suite';

/**
 * Inputs of the benchmark routes (BM.11, #248; docs/specs/BENCHMARKS.md §13).
 *
 * The start body is the runner's `startBenchmarkSchema` with the aliases the
 * web sends (`types/benchmarks.ts` `CreateBenchmarkBody`): `suite` for
 * `suiteKey`, an optional arm `label` (default "<provider> · <model>") and an
 * arm `providerId` (an `llm_providers` id) in place of `provider`, or a
 * `modelId` in place of provider and model (label: its display name). The
 * service turns it into the runner's input, which validates it again.
 */
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().min(1).max(max).optional());

export const benchmarkArmBodySchema = z
  .object({
    ref: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_.-]+$/, 'ref uses letters, digits, ".", "_" and "-"')
      .optional(),
    label: optionalText(255),
    /** Provider type or name (`openai`, `anthropic`, ...). */
    provider: optionalText(50),
    /** An `llm_providers` id; resolved to its type when `provider` is absent. */
    providerId: z.string().uuid().optional(),
    model: optionalText(100),
    /**
     * #1395: a registered model (`llm_models` id), on or off, in place of
     * `provider` or `providerId` and `model`. Its provider must be on.
     */
    modelId: z.string().uuid().optional(),
    mode: armModeSchema.default('ontology'),
    phases: armPhasesSchema.optional(),
    /**
     * Semantics of an ontology arm (BM.19): `gold` (the installed model, the
     * default) or `generated` (the suite's generated variant). Not for
     * `schema_only`.
     */
    semantics: armSemanticsSchema.optional(),
    /**
     * Data Agent mode of an ontology arm (DA4.15): `standard` (default) or
     * `deep_research`. Not for `schema_only`.
     */
    agentMode: armAgentModeSchema.optional(),
  })
  .strict()
  .refine((a) => !!a.modelId || !!a.provider || !!a.providerId, { message: 'modelId, or provider or providerId, is required', path: ['provider'] })
  .refine((a) => !a.modelId || (!a.provider && !a.providerId && !a.model), {
    message: 'modelId takes the place of provider, providerId and model: send one form only',
    path: ['modelId'],
  })
  .refine((a) => !(a.mode === 'schema_only' && a.semantics === 'generated'), {
    message: 'a schema_only arm has no semantics, so it cannot use "generated"',
    path: ['semantics'],
  })
  .refine((a) => !(a.mode === 'schema_only' && a.agentMode === 'deep_research'), {
    message: 'a schema_only arm has no agent, so it cannot use "deep_research"',
    path: ['agentMode'],
  });

/** A built-in pack key, or `ontology:<ontologyId>` for an ontology's own verified queries (BM.20). */
const suiteKey = z
  .string()
  .min(1)
  .max(100)
  .regex(BENCHMARK_SUITE_KEY_PATTERN, 'suite is a pack key (lowercase letters, digits, hyphens) or ontology:<ontologyId>');

const benchmarkBodyShape = {
  name: z.string().trim().min(1).max(255),
  /** Suite key (the web's name); `suiteKey` is accepted too. */
  suite: suiteKey.optional(),
  suiteKey: suiteKey.optional(),
  questionIds: z.array(z.string().min(1).max(100)).min(1).max(5000).optional(),
  categories: z.array(z.string().min(1).max(100)).min(1).max(200).optional(),
  arms: z.array(benchmarkArmBodySchema).min(1).max(20),
  trialsPerQuestion: z.number().int().min(1).max(10).optional(),
  budgetUsd: z.number().min(0).max(100000).optional(),
  trialTimeoutSeconds: z.number().int().min(10).max(3600).optional(),
  orderSeed: z.number().int().min(0).max(2147483647).optional(),
  baselineId: z.string().uuid().optional(),
  /**
   * BM.21 (#258): give a public pack's per-question hints to every arm (true)
   * or to none (false, the default). The start refuses it (400) for a suite
   * without hints; the estimate does not change with it.
   */
  hints: z.boolean().optional(),
};

const suiteGiven = (b: { suite?: string; suiteKey?: string }) =>
  !!(b.suite || b.suiteKey) && !(b.suite && b.suiteKey && b.suite !== b.suiteKey);
const suiteMessage = { message: 'suite (or suiteKey) is required, and the two must agree', path: ['suite'] };

/** `POST /api/benchmarks`. */
export const createBenchmarkBodySchema = z.object(benchmarkBodyShape).strict().refine(suiteGiven, suiteMessage);
export class CreateBenchmarkDto extends createZodDto(createBenchmarkBodySchema) {}
export type CreateBenchmarkBody = z.infer<typeof createBenchmarkBodySchema>;

/** `POST /api/benchmarks/estimate`: the start body; the name is optional (the form may not have one yet). */
export const estimateBenchmarkBodySchema = z
  .object({ ...benchmarkBodyShape, name: z.string().trim().max(255).optional() })
  .strict()
  .refine(suiteGiven, suiteMessage);
export class EstimateBenchmarkDto extends createZodDto(estimateBenchmarkBodySchema) {}
export type EstimateBenchmarkBody = z.infer<typeof estimateBenchmarkBodySchema>;

const page = z.coerce.number().int().min(1).max(100000).default(1);
const pageSize = z.coerce.number().int().min(1).max(100).default(20);

/** `GET /api/benchmarks?page=&pageSize=`. */
export const listBenchmarksQuerySchema = z.object({ page, pageSize });
export class ListBenchmarksQueryDto extends createZodDto(listBenchmarksQuerySchema) {}

export const TRIAL_STATUSES = ['pending', 'running', 'completed', 'skipped'] as const;
export const TRIAL_VERDICTS = ['pass', 'fail', 'error', 'skipped'] as const;

/** `GET /api/benchmarks/:id/trials`: filters and paging. `arm` is an arm ref. */
export const listTrialsQuerySchema = z.object({
  page,
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  status: z.enum(TRIAL_STATUSES).optional(),
  verdict: z.enum(TRIAL_VERDICTS).optional(),
  arm: z.string().trim().min(1).max(100).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  question: z.string().trim().min(1).max(100).optional(),
});
export class ListTrialsQueryDto extends createZodDto(listTrialsQuerySchema) {}
export type ListTrialsQuery = z.infer<typeof listTrialsQuerySchema>;

/** `GET /api/benchmarks/:id/export?format=json|csv`. */
export const exportQuerySchema = z.object({ format: z.enum(['json', 'csv']).default('json') });
export class ExportQueryDto extends createZodDto(exportQuerySchema) {}

/** `DELETE /api/benchmarks/:id?deleteChats=true`. */
export const deleteBenchmarkQuerySchema = z.object({
  deleteChats: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});
export class DeleteBenchmarkQueryDto extends createZodDto(deleteBenchmarkQuerySchema) {}

export const benchmarkIdParamSchema = z.object({ id: z.string().uuid() });
export class BenchmarkIdParamDto extends createZodDto(benchmarkIdParamSchema) {}

export const trialIdParamSchema = z.object({ id: z.string().uuid(), trialId: z.string().uuid() });
export class TrialIdParamDto extends createZodDto(trialIdParamSchema) {}

// ─── Compare with a baseline (BM.12, #249; docs/specs/BENCHMARKS.md §10) ────

/** `GET /api/benchmarks/:id/compare?baseline=`. Omitted: the benchmark's stored baseline. */
export const compareQuerySchema = z.object({ baseline: z.string().uuid().optional() });
export class CompareQueryDto extends createZodDto(compareQuerySchema) {}

/** `PATCH /api/benchmarks/:id`: set (or, with null, clear) the remembered baseline. */
export const updateBenchmarkBodySchema = z.object({ baselineId: z.string().uuid().nullable() }).strict();
export class UpdateBenchmarkDto extends createZodDto(updateBenchmarkBodySchema) {}
export type UpdateBenchmarkBody = z.infer<typeof updateBenchmarkBodySchema>;
