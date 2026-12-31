import { z } from 'zod';
import { type ClockSchedule } from '../time/schedule-slot';
import { priceOverrideSchema } from '../../llm/pricing';
import {
  DATA_AGENT_PHASES,
  DataAgentModelPhase,
  SEMANTIC_MODEL_PHASES,
  SemanticModelPhase,
} from '../types/agent-phases';
import { timeZoneSchema } from '../time/time-zone';

// =============================================================================
// User Settings Schema
// =============================================================================

export const userSettingsSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
  profile: z.object({
    displayName: z.string().max(100).optional(),
    useProviderImage: z.boolean(),
    customImageUrl: z.string().url().nullable().optional(),
  }),
  /** Read only: from before #1393, or written by a server of that version. `user_settings.default_model_id` replaces it. */
  defaultProvider: z.string().max(50).optional(),
  notifications: z
    .object({
      browser: z.boolean().optional(),
      email: z.boolean().optional(),
      sms: z.boolean().optional(),
    })
    .optional(),
  /** Data Agent display choices (DA5.2, #472). */
  dataAgent: z
    .object({
      /** The activity log under the Data Agent's activity line is open (default closed). */
      activityLogOpen: z.boolean().optional(),
    })
    .optional(),
  /** IANA zone id or `UTC`; absent: not chosen (TZ.1). Personal data. */
  timeZone: timeZoneSchema.optional(),
});

export type UserSettingsDto = z.infer<typeof userSettingsSchema>;

// Partial schema for PATCH operations
export const userSettingsPatchSchema = userSettingsSchema.deepPartial();

// =============================================================================
// System Settings Schema
// =============================================================================

const notificationChannelConfigSchema = z.object({
  enabled: z.boolean(),
});

/** Per-phase model and effort override (Data Agent, DA2.9). */
export const agentPhaseConfigSchema = z.object({
  model: z.string().max(100).optional(),
  reasoningLevel: z.string().max(50).optional(),
  temperature: z.number().min(0).max(2).optional(),
});

/** One optional entry per phase; a phase without an entry uses the provider-level values. */
export const agentPhasesSchema = z.object(
  Object.fromEntries(
    DATA_AGENT_PHASES.map((phase) => [phase, agentPhaseConfigSchema.optional()]),
  ) as Record<DataAgentModelPhase, z.ZodOptional<typeof agentPhaseConfigSchema>>,
);

/**
 * Semantic model generation phases (SMQ.3, #311). Strict: a phase name of
 * another agent (for example the Data Agent's `router`) is refused, not dropped.
 */
export const semanticModelPhasesSchema = z
  .object(
    Object.fromEntries(
      SEMANTIC_MODEL_PHASES.map((phase) => [phase, agentPhaseConfigSchema.optional()]),
    ) as Record<SemanticModelPhase, z.ZodOptional<typeof agentPhaseConfigSchema>>,
  )
  .strict();

export const agentProviderConfigSchema = z.object({
  temperature: z.number().min(0).max(2).optional(),
  model: z.string().max(100).optional(),
  reasoningLevel: z.string().max(50).optional(),
  phases: agentPhasesSchema.optional(),
});

/** Provider-level values plus the semantic model phases (SMQ.3). */
export const semanticModelProviderConfigSchema = agentProviderConfigSchema.extend({
  phases: semanticModelPhasesSchema.optional(),
});

const agentConfigSchema = z.record(z.string(), agentProviderConfigSchema.optional());

/** `agentConfigs.semanticModel`: provider type → config with semantic model phases. */
export const semanticModelAgentConfigSchema = z.record(
  z.string(),
  semanticModelProviderConfigSchema.optional(),
);

/**
 * MCP hosted-clients settings (epic #92). Optional block with defaults so that
 * settings rows written before it existed still parse.
 */
const HOSTNAME_RE =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export const mcpSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  allowDynamicRegistration: z.boolean().default(true),
  acceptClientMetadataDocuments: z.boolean().default(true),
  /** Empty = any https host. */
  redirectHostAllowlist: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(HOSTNAME_RE, 'Must be a hostname such as claude.ai'),
    )
    .max(200)
    .default([]),
  sessionIdleMinutes: z.number().int().min(5).max(1440).default(30),
  /** Stays below Claude's 240 s tool limit. */
  askQuestionTimeoutSeconds: z.number().int().min(10).max(220).default(120),
});

export type McpSettings = z.infer<typeof mcpSettingsSchema>;

/** Partial form used by PATCH /api/system-settings. */
export const mcpSettingsPatchSchema = mcpSettingsSchema.partial();

/**
 * Resolve a stored (possibly missing or partial) `mcp` block to full settings.
 * An invalid stored block falls back to the defaults instead of throwing.
 */
export function resolveMcpSettings(raw: unknown): McpSettings {
  const parsed = mcpSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : mcpSettingsSchema.parse({});
}

/**
 * Benchmark settings (epic #237, docs/specs/BENCHMARKS.md section 13). Optional
 * block with defaults so settings rows written before it existed still parse.
 */
/** One price override; same shape as the price table entries (apps/api/src/llm/pricing.ts). */
export const benchmarkPriceSchema = priceOverrideSchema;

export type BenchmarkPrice = z.infer<typeof benchmarkPriceSchema>;

export const benchmarksSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  defaultTrials: z.number().int().min(1).max(10).default(3),
  defaultBudgetUsd: z.number().min(0).max(100000).default(20),
  trialTimeoutSeconds: z.number().int().min(10).max(3600).default(180),
  /** Share of errored trials above which a run is reported unhealthy (0 to 1). */
  healthMaxErrorRate: z.number().min(0).max(1).default(0.05),
  maxArms: z.number().int().min(1).max(20).default(6),
  /** Price overrides; the built-in price table covers the rest. */
  prices: z.array(benchmarkPriceSchema).max(200).optional(),
});

export type BenchmarksSettings = z.infer<typeof benchmarksSettingsSchema>;

/** Partial form used by PATCH /api/system-settings. */
export const benchmarksSettingsPatchSchema = benchmarksSettingsSchema.partial();

/** Resolve a stored (possibly missing or partial) `benchmarks` block to full settings. */
export function resolveBenchmarksSettings(raw: unknown): BenchmarksSettings {
  const parsed = benchmarksSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : benchmarksSettingsSchema.parse({});
}

/**
 * Password sign-in settings (epic #381 section 3.5, AUTH.8). Optional block
 * with defaults so settings rows written before it existed still parse.
 * `enabled` switches email and password sign-in (#477); only the first
 * administrator changes it, through `PUT /api/admin/auth/password-sign-in`.
 * The generic settings routes refuse to change it (USE_SIGN_IN_METHOD_ROUTE).
 */
export const passwordSettingsSchema = z.object({
  /**
   * Email and password sign-in switch (#477). Effective state is this OR no
   * single sign-on provider configured (PasswordSignInService).
   */
  enabled: z.boolean().default(false),
  /** Shortest password accepted (the hard maximum is 128). */
  minLength: z.number().int().min(8).max(128).default(12),
  /** Refuse passwords on the bundled common-password list. */
  blockCommon: z.boolean().default(true),
  /** Failed sign-ins in a row that lock the account. */
  lockoutThreshold: z.number().int().min(3).max(20).default(5),
  /** How long a locked account stays locked. */
  lockoutMinutes: z.number().int().min(1).max(1440).default(15),
});

export type PasswordSettings = z.infer<typeof passwordSettingsSchema>;

export const authSettingsSchema = z.object({
  password: passwordSettingsSchema.default({}),
});

export type AuthSettings = z.infer<typeof authSettingsSchema>;

/**
 * Input form used by PUT /api/system-settings: `password.enabled` has no
 * default so an absent value keeps the stored one (#477).
 */
export const authSettingsInputSchema = z.object({
  password: passwordSettingsSchema
    .extend({ enabled: z.boolean().optional() })
    .default({}),
});

/** Partial form used by PATCH /api/system-settings. */
export const authSettingsPatchSchema = z.object({
  password: passwordSettingsSchema.partial().optional(),
});

export type AuthSettingsPatch = z.infer<typeof authSettingsPatchSchema>;

/**
 * Resolve a stored (possibly missing or partial) `auth` block to full
 * settings. An invalid stored `password` block falls back to the defaults.
 */
export function resolveAuthSettings(raw: unknown): AuthSettings {
  const block = raw && typeof raw === 'object' ? (raw as { password?: unknown }) : {};
  const parsed = passwordSettingsSchema.safeParse(block.password ?? {});
  return { password: parsed.success ? parsed.data : passwordSettingsSchema.parse({}) };
}

/**
 * Password settings from a whole stored system settings value (or `undefined`
 * when no row exists yet), fully defaulted.
 */
export function resolvePasswordSettings(systemSettings: unknown): PasswordSettings {
  const auth =
    systemSettings && typeof systemSettings === 'object'
      ? (systemSettings as { auth?: unknown }).auth
      : undefined;
  return resolveAuthSettings(auth).password;
}

/**
 * Days LLM traces are kept: 0 keeps everything, otherwise 7-3650. Used by
 * `semanticModel.traces` (#741) and `dataAgent.diagnostics` (DIAG.5, #519),
 * and for usage rows by `aiUsage` (#991).
 */
export const TRACE_RETENTION_DAYS_MIN = 7;
export const TRACE_RETENTION_DAYS_MAX = 3650;

export const traceRetentionDaysSchema = z
  .number()
  .int()
  .min(0)
  .max(TRACE_RETENTION_DAYS_MAX)
  .refine((v) => v === 0 || v >= TRACE_RETENTION_DAYS_MIN, {
    message: `retentionDays is 0 (keep everything) or ${TRACE_RETENTION_DAYS_MIN}-${TRACE_RETENTION_DAYS_MAX}`,
  });

/** `aiUsage.retentionDays` (#994): how long AI usage rows are kept. */
export const AI_USAGE_RETENTION_DAYS_DEFAULT = 365;

/**
 * Most output tokens of one model call (DA6.1, #845): 0 = no limit, else
 * 1,000-128,000. Reasoning tokens count as output tokens, so it is not small.
 */
export const maxOutputTokensSchema = z
  .number()
  .int()
  .min(0)
  .max(128000)
  .refine((v) => v === 0 || v >= 1000, { message: 'maxOutputTokens is 0 (no limit) or 1000-128000' });

export const MAX_OUTPUT_TOKENS_DEFAULT = 16000;

/**
 * Semantic model generation (epic #308, docs/research/semantic-model-quality.md
 * section 5.4). Optional block with defaults so settings rows written before
 * it existed still parse. Later SMQ issues add their own sub-blocks.
 * - `profiling` (SMQ.6, #314): rows read per table by `profile_tables`, and
 *   the most sample values a low-cardinality text column passes to the model.
 *   `randomSample` (#1345): random rows instead of the first ones.
 * - `describe` (SMQ.6): columns per `describe_datasets` call for wide tables.
 * - `proveRelationships` (SMQ.7, #315): prove each relationship in SQL before
 *   it enters the model; off, every relationship is kept `not_checked`.
 * - `metrics` (SMQ.8, #316): the most metrics `propose_metrics` may propose
 *   per model, and whether `check_metrics` dry-runs each metric on the
 *   warehouse (off: every kept metric is `inconclusive`).
 * - `verifier` (SMQ.9, #317): `verify_model` runs deterministic consistency
 *   checks and one reviewer call, and may trigger one repair pass. Off, only
 *   the structural and Ossie schema checks run (the review is recorded as
 *   skipped). `tokenBudget`: the estimated prompt size above which the
 *   reviewer sees one connected group of datasets per call.
 * - `domains` (SMQ.19, #482): `suggest_domains` suggests a business domain
 *   per dataset (schemas first, then one model call). Off, a run suggests
 *   none. `max`: the most domains a suggestion may hold.
 * - `queryDatasets` (QDS.2, #668; docs/research/datasets-from-a-query.md
 *   section 7): datasets whose `source` is a query. `enabled` off: no route
 *   creates, changes, tests or drafts one (stored ones keep working).
 *   `maxQueryLength`: the most characters of a query. `testRowLimit`: rows a
 *   test returns. `testTimeoutSeconds`: time limit of each statement of a
 *   test or check. `ai.enabled` off: no AI draft of a query.
 * - `crossSource` (SMC.10, #645): relationships between tables of different
 *   connections, for a model with several. Off, a run looks for none; a
 *   recheck of an existing one still proves it. `sampleKeys`: the most
 *   distinct key values read per proof. `maxCandidates`: the most pairs
 *   proven per run (0: none is looked for).
 * - `traces` (#741): `retentionDays`, after which the LLM traces of AI
 *   suggestions and drafts on a semantic model (`llm_traces` rows with a
 *   `semantic_model_id`) are deleted. 0 keeps everything; otherwise 7-3650,
 *   as `dataAgent.diagnostics.retentionDays`. Traces of generation runs are
 *   kept with their run.
 * - `llm`: `callTimeoutSeconds` (#828), the time limit of one model request of
 *   a suggestion or a draft (0 = no limit, else 10-1800), as
 *   `dataAgent.llm.callTimeoutSeconds`; the budget of the request (50 s,
 *   common/request-budget.ts) ends the call sooner when it is longer.
 *   `maxOutputTokens` (DA6.1, #845), the most output tokens of one model call,
 *   reasoning included. 0 = no limit; otherwise 1,000-128,000.
 * - `evidence` (SCE.13, #1347): a run also learns from SQL people wrote: view
 *   definitions and the SQL files of its context. `enabled` off: nothing is
 *   read. `views.enabled` off: no view definition is read. `minFingerprints`
 *   (SCE.14, #1348): distinct statements of a query history from which a join
 *   is tried as a relationship; one in a view or a file is enough.
 *   `queryHistory` (SCE.15, #1349): what people queried, from the data source's
 *   own history. `enabled` is off by default: no history is read and none can
 *   be switched on for a connection. `defaultDays`: the window a connection
 *   starts with. `maxStatements`: the most statements a run reads of one
 *   connection.
 */
export const semanticModelProfilingSettingsSchema = z.object({
  sampleRows: z.number().int().min(10).max(100000).default(1000),
  maxSampleValues: z.number().int().min(0).max(20).default(5),
  /** #1345: profile random rows of a table where the engine can take them; off reads its first rows. */
  randomSample: z.boolean().default(true),
});

export const semanticModelDescribeSettingsSchema = z.object({
  columnsPerCall: z.number().int().min(5).max(200).default(40),
});

/** SMQ.7 (#315): prove every relationship against the data before it enters the model. */
export const semanticModelProveRelationshipsSettingsSchema = z.object({
  enabled: z.boolean().default(true),
});

export const semanticModelMetricsSettingsSchema = z.object({
  maxPerModel: z.number().int().min(0).max(50).default(15),
  dryRun: z.object({ enabled: z.boolean().default(true) }).default({}),
});

/** SMQ.9 (#317): verifier with one repair pass. */
export const semanticModelVerifierSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  tokenBudget: z.number().int().min(1000).max(500000).default(30000),
});

/** SMQ.19 (#482): suggested business domains. */
export const semanticModelDomainsSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  max: z.number().int().min(2).max(30).default(12),
});

/** QDS.2 (#668): datasets from a query. */
export const semanticModelQueryDatasetsSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  maxQueryLength: z.number().int().min(1000).max(100000).default(20000),
  testRowLimit: z.number().int().min(1).max(200).default(50),
  testTimeoutSeconds: z.number().int().min(5).max(300).default(30),
  ai: z.object({ enabled: z.boolean().default(true) }).default({}),
});

/** SMC.10 (#645): relationships between tables of different connections. */
export const semanticModelCrossSourceSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  sampleKeys: z.number().int().min(100).max(100000).default(5000),
  maxCandidates: z.number().int().min(0).max(200).default(40),
});

export const SEMANTIC_MODEL_TRACE_RETENTION_DAYS_DEFAULT = 90;

/** #741: how long the LLM traces of AI suggestions and drafts are kept. */
export const semanticModelTracesSettingsSchema = z.object({
  retentionDays: traceRetentionDaysSchema.default(SEMANTIC_MODEL_TRACE_RETENTION_DAYS_DEFAULT),
});

/** #828: 0 (no limit) or 10-1800 seconds, for one model request. */
const llmCallTimeoutSecondsSchema = z
  .number()
  .int()
  .min(0)
  .max(1800)
  .refine((v) => v === 0 || v >= 10, { message: 'callTimeoutSeconds is 0 (no limit) or 10-1800' });

/**
 * Model calls of a semantic model: the time limit of one request of a
 * suggestion or a draft (#828), and the output-token limit of every call,
 * generation included (DA6.1, #845).
 */
export const semanticModelLlmSettingsSchema = z.object({
  callTimeoutSeconds: llmCallTimeoutSecondsSchema.default(120),
  maxOutputTokens: maxOutputTokensSchema.default(MAX_OUTPUT_TOKENS_DEFAULT),
});

/** SCE.3 (#1337): the files a person adds as context of a semantic model. A PDF can never be over 50 MB: the transport takes no more. */
export const semanticModelContextFilesSettingsSchema = z.object({
  maxPdfMb: z.number().int().min(1).max(50).default(50),
  maxPages: z.number().int().min(10).max(5000).default(1000),
});

/**
 * SCE.5 (#1339): how much of the window of a model the context may take. Up to
 * `wholeShare` it goes whole into every call; above, each call gets the notes,
 * the general sections and those of its tables, up to `callShare`.
 */
const contextWholeShareSchema = z.number().min(0.05).max(0.9);
const contextCallShareSchema = z.number().min(0.1).max(0.9);

/** A context that may go whole must be within what a call may take. */
export const contextSharesInOrder = (context: { wholeShare: number; callShare: number }) => context.callShare >= context.wholeShare;
export const CONTEXT_SHARES_MESSAGE = 'semanticModel.context.callShare must not be smaller than semanticModel.context.wholeShare';

export const semanticModelContextSettingsSchema = z
  .object({
    files: semanticModelContextFilesSettingsSchema.default({}),
    wholeShare: contextWholeShareSchema.default(0.25),
    callShare: contextCallShareSchema.default(0.4),
  })
  .refine(contextSharesInOrder, { message: CONTEXT_SHARES_MESSAGE, path: ['callShare'] });

/** Distinct statements that must join two columns before a query history proposes the join. */
export const DEFAULT_MIN_FINGERPRINTS = 3;

/** SCE.15 (#1349): the query history of a connection. Off until it was seen to work on a real account. */
export const semanticModelQueryHistorySettingsSchema = z.object({
  enabled: z.boolean().default(false),
  defaultDays: z.number().int().min(7).max(365).default(90),
  maxStatements: z.number().int().min(1000).max(500000).default(50000),
});

/**
 * SCE.13 (#1347): what a run learns from the SQL people wrote. SCE.14 (#1348):
 * a join of a view or a SQL file is always tried as a relationship; one that
 * only other queries show, from `minFingerprints` distinct statements on.
 */
export const semanticModelEvidenceSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  views: z.object({ enabled: z.boolean().default(true) }).default({}),
  minFingerprints: z.number().int().min(1).max(100).default(DEFAULT_MIN_FINGERPRINTS),
  queryHistory: semanticModelQueryHistorySettingsSchema.default({}),
});

export const semanticModelSettingsSchema = z.object({
  profiling: semanticModelProfilingSettingsSchema.default({}),
  describe: semanticModelDescribeSettingsSchema.default({}),
  proveRelationships: semanticModelProveRelationshipsSettingsSchema.default({}),
  metrics: semanticModelMetricsSettingsSchema.default({}),
  verifier: semanticModelVerifierSettingsSchema.default({}),
  domains: semanticModelDomainsSettingsSchema.default({}),
  queryDatasets: semanticModelQueryDatasetsSettingsSchema.default({}),
  crossSource: semanticModelCrossSourceSettingsSchema.default({}),
  traces: semanticModelTracesSettingsSchema.default({}),
  llm: semanticModelLlmSettingsSchema.default({}),
  context: semanticModelContextSettingsSchema.default({}),
  evidence: semanticModelEvidenceSettingsSchema.default({}),
});

export type SemanticModelSettings = z.infer<typeof semanticModelSettingsSchema>;

/** Partial form used by PATCH /api/system-settings (merged per sub-block). */
export const semanticModelSettingsPatchSchema = z.object({
  profiling: semanticModelProfilingSettingsSchema.partial().optional(),
  describe: semanticModelDescribeSettingsSchema.partial().optional(),
  proveRelationships: semanticModelProveRelationshipsSettingsSchema.partial().optional(),
  metrics: z
    .object({
      maxPerModel: semanticModelMetricsSettingsSchema.shape.maxPerModel.removeDefault().optional(),
      dryRun: z.object({ enabled: z.boolean() }).optional(),
    })
    .optional(),
  verifier: z
    .object({
      enabled: z.boolean().optional(),
      tokenBudget: semanticModelVerifierSettingsSchema.shape.tokenBudget.removeDefault().optional(),
    })
    .optional(),
  domains: z
    .object({
      enabled: z.boolean().optional(),
      max: semanticModelDomainsSettingsSchema.shape.max.removeDefault().optional(),
    })
    .optional(),
  queryDatasets: z
    .object({
      enabled: z.boolean().optional(),
      maxQueryLength: semanticModelQueryDatasetsSettingsSchema.shape.maxQueryLength.removeDefault().optional(),
      testRowLimit: semanticModelQueryDatasetsSettingsSchema.shape.testRowLimit.removeDefault().optional(),
      testTimeoutSeconds: semanticModelQueryDatasetsSettingsSchema.shape.testTimeoutSeconds.removeDefault().optional(),
      ai: z.object({ enabled: z.boolean() }).optional(),
    })
    .optional(),
  crossSource: z
    .object({
      enabled: z.boolean().optional(),
      sampleKeys: semanticModelCrossSourceSettingsSchema.shape.sampleKeys.removeDefault().optional(),
      maxCandidates: semanticModelCrossSourceSettingsSchema.shape.maxCandidates.removeDefault().optional(),
    })
    .optional(),
  traces: z.object({ retentionDays: traceRetentionDaysSchema.optional() }).optional(),
  llm: z
    .object({ callTimeoutSeconds: llmCallTimeoutSecondsSchema.optional(), maxOutputTokens: maxOutputTokensSchema.optional() })
    .optional(),
  context: z
    .object({
      files: z
        .object({
          maxPdfMb: semanticModelContextFilesSettingsSchema.shape.maxPdfMb.removeDefault().optional(),
          maxPages: semanticModelContextFilesSettingsSchema.shape.maxPages.removeDefault().optional(),
        })
        .optional(),
      wholeShare: contextWholeShareSchema.optional(),
      callShare: contextCallShareSchema.optional(),
    })
    .optional(),
  evidence: z
    .object({
      enabled: z.boolean().optional(),
      views: z.object({ enabled: z.boolean() }).optional(),
      minFingerprints: z.number().int().min(1).max(100).optional(),
      queryHistory: z
        .object({
          enabled: z.boolean().optional(),
          defaultDays: semanticModelQueryHistorySettingsSchema.shape.defaultDays.removeDefault().optional(),
          maxStatements: semanticModelQueryHistorySettingsSchema.shape.maxStatements.removeDefault().optional(),
        })
        .optional(),
    })
    .optional(),
});

export type SemanticModelSettingsPatch = z.infer<typeof semanticModelSettingsPatchSchema>;

/** Resolve a stored (possibly missing or partial) `semanticModel` block to full settings. */
export function resolveSemanticModelSettings(raw: unknown): SemanticModelSettings {
  const parsed = semanticModelSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : semanticModelSettingsSchema.parse({});
}

/** Merge a `semanticModel` patch over the current block, one sub-block at a time. */
export function mergeSemanticModelSettings(
  current: SemanticModelSettings,
  patch?: SemanticModelSettingsPatch | null,
): SemanticModelSettings {
  const merged = { ...current } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) continue;
    merged[key] = { ...(current as Record<string, object>)[key], ...value };
  }
  // The blocks with several keys below a key: a patch of one keeps the others
  if (patch?.context?.files) merged.context = { ...(merged.context as object), files: { ...current.context?.files, ...patch.context.files } };
  if (patch?.evidence?.queryHistory) {
    merged.evidence = { ...(merged.evidence as object), queryHistory: { ...current.evidence?.queryHistory, ...patch.evidence.queryHistory } };
  }
  return merged as SemanticModelSettings;
}

/**
 * Data Agent settings (epic #108). `grounding` tunes how the context pack is
 * built (DA2.6): how many retrieved datasets become candidates and the token
 * budget for their schemas before they are trimmed.
 */
export const groundingSettingsSchema = z.object({
  maxDatasets: z.number().int().min(1).max(50).default(12),
  schemaTokenBudget: z.number().int().min(1000).max(200000).default(30000),
});

/**
 * Field-name patterns never indexed by the value index (DA2.14): contact
 * details, credentials, addresses and names of people. Case-insensitive
 * regular expressions matched against the field name.
 */
export const DEFAULT_VALUE_INDEX_DENY_PATTERNS = [
  'e_?mail',
  'phone|mobile|fax',
  'ssn|social_?security|national_?id|passport|tax_?id',
  'password|passwd|pwd',
  'token|secret|api_?key|credential',
  'address|street',
  '(first|last|middle|full|given|family|sur|maiden|contact|person|customer|employee|patient|user)_?name',
  'birth|dob',
  'credit_?card|card_?number|iban|account_?number',
  'ip_?addr',
];

function isValidRegex(source: string): boolean {
  try {
    new RegExp(source, 'i');
    return true;
  } catch {
    return false;
  }
}

/**
 * The value index (DA2.14): distinct values of low-cardinality text columns,
 * used to map filter terms to stored literals. Turning `enabled` off deletes
 * every stored value.
 */
export const valueIndexSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  maxValuesPerField: z.number().int().min(1).max(10000).default(1000),
  maxFieldsPerOntology: z.number().int().min(1).max(2000).default(200),
  denyPatterns: z
    .array(z.string().min(1).max(200).refine(isValidRegex, 'Must be a valid regular expression'))
    .max(100)
    .default(DEFAULT_VALUE_INDEX_DENY_PATTERNS),
});

export type ValueIndexSettings = z.infer<typeof valueIndexSettingsSchema>;

/**
 * Conversation context (DA2.16): total budget, in estimated tokens, of the
 * previous turns and messages passed to the agent with a new question, and
 * how many of the chat's last messages are read as history (#1107).
 */
export const conversationSettingsSchema = z.object({
  contextBudgetTokens: z.number().int().min(1000).max(50000).default(6000),
  historyMessages: z.number().int().min(10).max(50).default(10),
});

/**
 * Verified queries (DA2.15): how many similar verified question and SQL pairs
 * the context pack carries, and the cosine similarity a pair needs.
 */
export const verifiedQuerySettingsSchema = z.object({
  threshold: z.number().min(0).max(1).default(0.75),
  maxExamples: z.number().int().min(0).max(10).default(3),
});

/**
 * Evidence receipt (DA4.4, #337): `inPrompt` adds the "Definitions used"
 * block to the Explainer's data-answer prompt. Off keeps the prompt
 * byte-identical.
 */
export const evidenceSettingsSchema = z.object({
  inPrompt: z.boolean().default(false),
});

/**
 * Suggested questions (DA4.22, #356): starter questions of an ontology and
 * follow-up questions under a data answer, both built in code (no model
 * call, no prompt change). Off: the endpoint returns an empty list and no
 * `followUps` is stored.
 */
export const suggestionsSettingsSchema = z.object({
  enabled: z.boolean().default(true),
});

/**
 * Fast path (DA2.13): a router call answers a question that one SQL statement
 * can answer with two LLM calls. Turning it off makes the Planner the entry
 * point again (rollback).
 */
export const fastPathSettingsSchema = z.object({
  enabled: z.boolean().default(true),
});

/**
 * Answer-time guards (epic #166). Each guard has its own switch so the child
 * issues can each read theirs without editing the schema again:
 * - `conceptCoverage` (DA3.1, #168): every concept the question names is covered.
 *   `lookAgain` (#852): grounding runs once more on the missing phrases alone
 *   before a refusal; it can only remove a refusal.
 * - `ambiguousDate` (#147): ask which date field to use when several fit.
 * - `competingMeasures` (#853): ask which dataset to use when several hold the
 *   measure of the question. Off until a benchmark has measured its false alarms.
 * - `emptyResultProbe` (DA3.2, #169): probe up to `maxFilters` filters of an
 *   empty result to say which one removed every row.
 * - `requirementsCheck` (DA3.3, #170): check the answer meets the question's requirements.
 * - `answerNumbers` (DA3.4, #171): numbers in the answer come from the result rows.
 * - `information` (DA3.6, #173): metadata questions answered from the context pack.
 * - `metricConformance` (DA4.4, #337): a pack metric the query uses is applied
 *   as defined (detection only); `repair` sends the query back once.
 * - `sourceChanges` (OD.17, #585): refuse, with the reason, a question that
 *   needs an element an open breaking finding of the Ontology Doctor names. A
 *   diagnosis older than `maxAgeHours` is not used.
 * - `datasetsOnly` (#736): a statement that reads anything but the datasets of
 *   the model is not sent. On by default: a safety rule in code, with no model
 *   call. A model with a query dataset, and the SQL a person saves, are checked
 *   whatever this says.
 * - `periodCoverage` (#855): say when the data has nothing for the period a
 *   query asks for, or a part of it. On by default: it adds a statement to
 *   the answer and never changes SQL or a result.
 * - `partialAnswer` (BF.6, #1233): what happens when an attribute a question
 *   needs is in the business model and has no data. `off`: nothing. `observe`:
 *   the answer is the same and `metadata.dataGaps` names the attribute. `on`:
 *   the rest is answered when code decides that the attribute is only an
 *   extra; not measured, so never a default.
 */
export const guardsSettingsSchema = z.object({
  conceptCoverage: z
    .object({
      enabled: z.boolean().default(true),
      lookAgain: z.object({ enabled: z.boolean().default(true) }).default({}),
    })
    .default({}),
  ambiguousDate: z.object({ enabled: z.boolean().default(true) }).default({}),
  competingMeasures: z.object({ enabled: z.boolean().default(false) }).default({}),
  emptyResultProbe: z
    .object({
      enabled: z.boolean().default(true),
      maxFilters: z.number().int().min(1).max(10).default(4),
    })
    .default({}),
  requirementsCheck: z.object({ enabled: z.boolean().default(false) }).default({}),
  answerNumbers: z.object({ enabled: z.boolean().default(false) }).default({}),
  information: z.object({ enabled: z.boolean().default(true) }).default({}),
  metricConformance: z
    .object({
      enabled: z.boolean().default(true),
      repair: z.boolean().default(false),
    })
    .default({}),
  sourceChanges: z
    .object({
      enabled: z.boolean().default(false),
      maxAgeHours: z.number().int().min(1).max(720).default(48),
    })
    .default({}),
  datasetsOnly: z.object({ enabled: z.boolean().default(true) }).default({}),
  periodCoverage: z.object({ enabled: z.boolean().default(true) }).default({}),
  partialAnswer: z.object({ mode: z.enum(['off', 'observe', 'on']).default('observe') }).default({}),
});

export type GuardSettings = z.infer<typeof guardsSettingsSchema>;
export type PartialAnswerMode = GuardSettings['partialAnswer']['mode'];

/** Every guard at its default. */
export const DEFAULT_GUARD_SETTINGS: GuardSettings = guardsSettingsSchema.parse({});

/** Partial form of the guards block: each guard and each of its keys optional. */
export const guardsSettingsPatchSchema = z.object({
  conceptCoverage: guardsSettingsSchema.shape.conceptCoverage.removeDefault().partial().optional(),
  ambiguousDate: guardsSettingsSchema.shape.ambiguousDate.removeDefault().partial().optional(),
  competingMeasures: guardsSettingsSchema.shape.competingMeasures.removeDefault().partial().optional(),
  emptyResultProbe: guardsSettingsSchema.shape.emptyResultProbe.removeDefault().partial().optional(),
  requirementsCheck: guardsSettingsSchema.shape.requirementsCheck.removeDefault().partial().optional(),
  answerNumbers: guardsSettingsSchema.shape.answerNumbers.removeDefault().partial().optional(),
  information: guardsSettingsSchema.shape.information.removeDefault().partial().optional(),
  metricConformance: guardsSettingsSchema.shape.metricConformance.removeDefault().partial().optional(),
  sourceChanges: guardsSettingsSchema.shape.sourceChanges.removeDefault().partial().optional(),
  datasetsOnly: guardsSettingsSchema.shape.datasetsOnly.removeDefault().partial().optional(),
  periodCoverage: guardsSettingsSchema.shape.periodCoverage.removeDefault().partial().optional(),
  partialAnswer: guardsSettingsSchema.shape.partialAnswer.removeDefault().partial().optional(),
});

export type GuardSettingsPatch = z.infer<typeof guardsSettingsPatchSchema>;

/** Merge a guards patch over the current guards, one guard at a time. */
export function mergeGuardSettings(current: GuardSettings, patch?: GuardSettingsPatch | null): GuardSettings {
  const merged = { ...current } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) continue;
    merged[key] = { ...(current as Record<string, object>)[key], ...value };
  }
  return merged as GuardSettings;
}

/**
 * The investigation of a sub-question (epic #844, #858;
 * docs/specs/DATA_AGENT_RESEARCH.md section 11). `mode`: `pipeline` answers it
 * in one pass, `tools` lets the agent search again and probe. `tools` is the
 * default since #970; `pipeline` remains selectable and is the fallback (no
 * tool-calling model, or a sub-question over several connections). The limits
 * are per sub-question: tool calls together, `probe_sql` calls, rows of one
 * probe.
 */
export const investigationSettingsSchema = z.object({
  mode: z.enum(['pipeline', 'tools']).default('tools'),
  maxToolCallsPerSubQuestion: z.number().int().min(4).max(60).default(24),
  maxProbesPerSubQuestion: z.number().int().min(0).max(30).default(10),
  probeRowCap: z.number().int().min(10).max(500).default(100),
});

export type InvestigationSettings = z.infer<typeof investigationSettingsSchema>;

/**
 * Deep research mode (epic #333; docs/specs/DATA_AGENT_RESEARCH.md section 6).
 * Always available, not a setting (#540): a leftover `enabled` key in stored
 * settings or a request is ignored and dropped on the next write. The caps are
 * read once at the start of a run and bound it:
 * sub-questions, warehouse and DuckDB statements, model calls, concept tool
 * calls of the scope stage (DA4.8, #341), wall time, parallel sub-runs, spend
 * and the rows of an intermediate result. `investigation`: how a sub-question
 * is investigated.
 */
export const researchSettingsSchema = z.object({
  maxSubQuestions: z.number().int().min(1).max(20).default(8),
  maxQueries: z.number().int().min(1).max(100).default(20),
  maxLlmCalls: z.number().int().min(5).max(200).default(40),
  maxConceptToolCalls: z.number().int().min(0).max(50).default(15),
  maxDurationSeconds: z.number().int().min(30).max(1800).default(300),
  maxParallel: z.number().int().min(1).max(8).default(3),
  budgetUsd: z.number().min(0.05).max(100).default(2),
  intermediateRowCap: z.number().int().min(100).max(50000).default(10000),
  investigation: investigationSettingsSchema.default({}),
});

export type ResearchSettings = z.infer<typeof researchSettingsSchema>;

/** Every research setting at its default. */
export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = researchSettingsSchema.parse({});

/**
 * Partial form of the research block: each key optional, ranges still enforced.
 * `investigation` too, so a patch of one of its keys keeps the others.
 */
export const researchSettingsPatchSchema = researchSettingsSchema.partial().extend({
  investigation: investigationSettingsSchema.partial().optional(),
});

/**
 * Live activity (DA5.1, #471; docs/specs/DATA_AGENT.md "Activity"): `activity`
 * stream events say what the agent is doing, structured model calls are
 * streamed so their progress can be reported, and a watchdog reports a call
 * that sends nothing for `slowCallSeconds`. Off: no `activity` event is sent
 * and no call is streamed (the behaviour before DA5.1). `reasoningSummary`
 * asks providers that offer one for a reasoning summary (default off: its
 * cost and latency are not measured).
 */
export const activitySettingsSchema = z.object({
  enabled: z.boolean().default(true),
  slowCallSeconds: z.number().int().min(5).max(600).default(30),
  reasoningSummary: z.object({ enabled: z.boolean().default(false) }).default({}),
});

export type ActivitySettings = z.infer<typeof activitySettingsSchema>;

/** Partial form of the activity block. */
export const activitySettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  slowCallSeconds: activitySettingsSchema.shape.slowCallSeconds.optional(),
  reasoningSummary: z.object({ enabled: z.boolean().optional() }).optional(),
});

/**
 * Model calls of the Data Agent (DA5.1, #471): `callTimeoutSeconds` is the
 * time limit of one model request (0 = no limit, else 10-1800). A request
 * that times out is retried up to `llm.maxRetries` times, each retry visible
 * as an `llm_retry` activity event; the last one fails the answer with a
 * message naming the step and the limit. For a streamed call it is the time
 * without a new fragment. `callMaxSeconds` (DA6.2, #846) is the total time of
 * one request, streamed or not (0 = no limit, else 30-3600), and
 * `degenerateOutputChars` the run of blank characters in a streamed reply after
 * which the request is stopped (0 = off, else 500-100000). `maxOutputTokens`
 * (DA6.1, #845) is the most output tokens of one call, reasoning included.
 */
export const dataAgentLlmSettingsSchema = z.object({
  callTimeoutSeconds: llmCallTimeoutSecondsSchema.default(120),
  callMaxSeconds: z
    .number()
    .int()
    .min(0)
    .max(3600)
    .refine((v) => v === 0 || v >= 30, { message: 'callMaxSeconds is 0 (no limit) or 30-3600' })
    .default(300),
  degenerateOutputChars: z
    .number()
    .int()
    .min(0)
    .max(100_000)
    .refine((v) => v === 0 || v >= 500, { message: 'degenerateOutputChars is 0 (off) or 500-100000' })
    .default(4000),
  maxOutputTokens: maxOutputTokensSchema.default(MAX_OUTPUT_TOKENS_DEFAULT),
});

export type DataAgentLlmSettings = z.infer<typeof dataAgentLlmSettingsSchema>;

/**
 * Diagnostics (epic #514, DIAG.3 #517): the owner of a chat can download the
 * diagnostics of an answer or of the whole chat, and an administrator can read
 * the answers of every user (Answers, epic #971). Off: the download routes and
 * the administrator's Answers routes answer 404 and
 * `GET /api/data-agent/features` reports `diagnostics: { enabled: false }`.
 * Recording `metadata.diagnostics` does not depend on this switch.
 *
 * `retentionDays` (DIAG.5, #519): the LLM traces of Data Agent answers
 * (`llm_traces` rows with a `message_id`) are deleted once older than this
 * many days, with `metadata.activity` of the same messages. 0 keeps
 * everything; otherwise 7-3650. Retention does not depend on `enabled`:
 * it is about storage, not about the downloads. It is also the history window
 * of the Answers routes (ANS.4, #975): they leave out older answers, except
 * those a review keeps. No chat, message, rating or review is deleted by age.
 */
export const DIAGNOSTICS_RETENTION_DAYS_DEFAULT = 90;

export const diagnosticsSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  retentionDays: traceRetentionDaysSchema.default(DIAGNOSTICS_RETENTION_DAYS_DEFAULT),
});

export type DiagnosticsSettings = z.infer<typeof diagnosticsSettingsSchema>;

/**
 * Rating an answer in a chat (ANS.4, #975). Off: saving a rating answers 403
 * `FEEDBACK_DISABLED` and `GET /api/data-agent/features` reports
 * `feedback: { enabled: false }`. Stored ratings are kept and shown, and their
 * owner can still remove them.
 */
export const feedbackSettingsSchema = z.object({
  enabled: z.boolean().default(true),
});

/**
 * Question usage (epic #1051, QU.3 #1054). `enabled`: store which metrics,
 * fields, datasets, concepts and joins each finished answer used, and show it.
 * Off, nothing is recorded, stored records are kept and answers are the same.
 * `retentionDays`: days records are kept; 0 keeps everything, otherwise 30-3650.
 * Spec: docs/specs/QUESTION-USAGE.md.
 */
export const USAGE_RETENTION_DAYS_MIN = 30;
export const USAGE_RETENTION_DAYS_MAX = 3650;

export const usageRetentionDaysSchema = z
  .number()
  .int()
  .min(0)
  .max(USAGE_RETENTION_DAYS_MAX)
  .refine((v) => v === 0 || v >= USAGE_RETENTION_DAYS_MIN, {
    message: `retentionDays is 0 (keep everything) or ${USAGE_RETENTION_DAYS_MIN}-${USAGE_RETENTION_DAYS_MAX}`,
  });

export const usageSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  retentionDays: usageRetentionDaysSchema.default(0),
});

export const dataAgentSettingsSchema = z.object({
  grounding: groundingSettingsSchema.default({}),
  conversation: conversationSettingsSchema.default({}),
  valueIndex: valueIndexSettingsSchema.default({}),
  verifiedQueries: verifiedQuerySettingsSchema.default({}),
  evidence: evidenceSettingsSchema.default({}),
  suggestions: suggestionsSettingsSchema.default({}),
  fastPath: fastPathSettingsSchema.default({}),
  guards: guardsSettingsSchema.default({}),
  research: researchSettingsSchema.default({}),
  activity: activitySettingsSchema.default({}),
  llm: dataAgentLlmSettingsSchema.default({}),
  diagnostics: diagnosticsSettingsSchema.default({}),
  feedback: feedbackSettingsSchema.default({}),
  usage: usageSettingsSchema.default({}),
});

export type DataAgentSettings = z.infer<typeof dataAgentSettingsSchema>;

/** Partial form used by PATCH /api/system-settings. */
export const dataAgentSettingsPatchSchema = z.object({
  grounding: groundingSettingsSchema.partial().optional(),
  conversation: conversationSettingsSchema.partial().optional(),
  valueIndex: valueIndexSettingsSchema.partial().optional(),
  verifiedQueries: verifiedQuerySettingsSchema.partial().optional(),
  evidence: evidenceSettingsSchema.partial().optional(),
  suggestions: suggestionsSettingsSchema.partial().optional(),
  fastPath: fastPathSettingsSchema.partial().optional(),
  guards: guardsSettingsPatchSchema.optional(),
  research: researchSettingsPatchSchema.optional(),
  activity: activitySettingsPatchSchema.optional(),
  llm: z
    .object({
      callTimeoutSeconds: dataAgentLlmSettingsSchema.shape.callTimeoutSeconds.optional(),
      callMaxSeconds: dataAgentLlmSettingsSchema.shape.callMaxSeconds.optional(),
      degenerateOutputChars: dataAgentLlmSettingsSchema.shape.degenerateOutputChars.optional(),
      maxOutputTokens: maxOutputTokensSchema.optional(),
    })
    .optional(),
  diagnostics: z
    .object({
      enabled: z.boolean().optional(),
      retentionDays: traceRetentionDaysSchema.optional(),
    })
    .optional(),
  feedback: feedbackSettingsSchema.partial().optional(),
  usage: usageSettingsSchema.partial().optional(),
});

/**
 * Resolve a stored (possibly missing or partial) `dataAgent` block to full
 * settings. An invalid stored block falls back to the defaults.
 */
export function resolveDataAgentSettings(raw: unknown): DataAgentSettings {
  const parsed = dataAgentSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : dataAgentSettingsSchema.parse({});
}

/**
 * Ontology Doctor (epic #565; docs/research/ontology-doctor.md section 6.11).
 * Optional block with defaults so settings rows written before it existed
 * still parse.
 * - `enabled`: the Doctor as a whole.
 * - `schedule`: when the scheduled check-ups run (TZ.8, #1158;
 *   `docs/specs/TIME-ZONES.md`, "Schedules"): the quick one daily at
 *   `quickTime` in `quickTimeZone`, the full one on `fullWeekday` (0 = Sunday,
 *   a weekday in `fullTimeZone`) at `fullTime`. `*ChangedByUserId` and
 *   `*ChangedAt` are written by the server only. A block stored with only the
 *   former keys `quickTimeUtc` and `fullTimeUtc` is still read, as that time in
 *   UTC (#1203); they are never written or returned, and a request that sends
 *   them has them ignored like any unknown key.
 * - `quick.maxQueryDatasets`: most query datasets a check-up runs with zero
 *   rows (#675); the rest is reported as not checked.
 * - `quick` / `full`: time limit of a run; a full run also caps the
 *   relationships, metrics and verified queries it checks, how many checks run
 *   at once, and the share of orphan rows (percent) that raises a warning.
 * - `retention.runsPerOntology`: check-ups kept per ontology.
 * - `renameSuggestion.enabled`: suggest a rename for a missing column.
 */
const scheduleTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time is HH:mm');
const scheduleWeekdaySchema = z.number().int().min(0).max(6);

const DOCTOR_SCHEDULE_TIERS = ['quick', 'full'] as const;
type DoctorScheduleTier = (typeof DOCTOR_SCHEDULE_TIERS)[number];

/** Read-only: a block stored before the schedules had a zone, where `quickTimeUtc` is `quickTime` in UTC. */
function readLegacyScheduleTimes(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const schedule = { ...(raw as Record<string, unknown>) };
  for (const tier of DOCTOR_SCHEDULE_TIERS) {
    if (schedule[`${tier}Time`] === undefined && schedule[`${tier}TimeUtc`] !== undefined) {
      schedule[`${tier}Time`] = schedule[`${tier}TimeUtc`];
      schedule[`${tier}TimeZone`] = 'UTC';
    }
  }
  return schedule;
}

/** The stored `ontologyDoctor.schedule`. */
const doctorScheduleSchema = z.object({
  enabled: z.boolean().default(true),
  quickTime: scheduleTimeSchema.default('06:00'),
  quickTimeZone: timeZoneSchema.default('UTC'),
  fullWeekday: scheduleWeekdaySchema.default(0),
  fullTime: scheduleTimeSchema.default('02:00'),
  fullTimeZone: timeZoneSchema.default('UTC'),
  quickChangedByUserId: z.string().optional(),
  quickChangedAt: z.string().optional(),
  fullChangedByUserId: z.string().optional(),
  fullChangedAt: z.string().optional(),
});

/**
 * What a client may send as `ontologyDoctor.schedule`: no defaults, so that a
 * patch changes only what it names, and without the server-written keys (they
 * are stripped).
 */
export const doctorScheduleInputSchema = z.object({
  enabled: z.boolean().optional(),
  quickTime: scheduleTimeSchema.optional(),
  quickTimeZone: timeZoneSchema.optional(),
  fullWeekday: scheduleWeekdaySchema.optional(),
  fullTime: scheduleTimeSchema.optional(),
  fullTimeZone: timeZoneSchema.optional(),
});

export type DoctorScheduleSettings = z.infer<typeof doctorScheduleSchema>;
export type DoctorScheduleInput = z.infer<typeof doctorScheduleInputSchema>;

export const ontologyDoctorSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  schedule: z.preprocess(readLegacyScheduleTimes, doctorScheduleSchema).default({}),
  quick: z
    .object({
      timeoutSeconds: z.number().int().min(30).max(900).default(120),
      maxQueryDatasets: z.number().int().min(1).max(500).default(50),
    })
    .default({}),
  full: z
    .object({
      timeoutSeconds: z.number().int().min(60).max(7200).default(900),
      maxRelationships: z.number().int().min(1).max(2000).default(200),
      maxMetrics: z.number().int().min(1).max(2000).default(200),
      maxVerifiedQueries: z.number().int().min(1).max(2000).default(200),
      concurrency: z.number().int().min(1).max(8).default(2),
      orphanWarnPercent: z.number().min(0.1).max(50).default(1),
    })
    .default({}),
  retention: z
    .object({
      runsPerOntology: z.number().int().min(10).max(5000).default(200),
    })
    .default({}),
  renameSuggestion: z.object({ enabled: z.boolean().default(true) }).default({}),
});

export type OntologyDoctorSettings = z.infer<typeof ontologyDoctorSettingsSchema>;

/** Every Ontology Doctor setting at its default. */
export const DEFAULT_ONTOLOGY_DOCTOR_SETTINGS: OntologyDoctorSettings = ontologyDoctorSettingsSchema.parse({});

/** Partial form of the block: each sub-block and each of its keys optional, ranges still enforced. */
/** The block as a client sends it whole (PUT). */
export const ontologyDoctorSettingsInputSchema = ontologyDoctorSettingsSchema.extend({
  schedule: doctorScheduleInputSchema.default({}),
});

export const ontologyDoctorSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  schedule: doctorScheduleInputSchema.optional(),
  quick: ontologyDoctorSettingsSchema.shape.quick.removeDefault().partial().optional(),
  full: ontologyDoctorSettingsSchema.shape.full.removeDefault().partial().optional(),
  retention: ontologyDoctorSettingsSchema.shape.retention.removeDefault().partial().optional(),
  renameSuggestion: ontologyDoctorSettingsSchema.shape.renameSuggestion.removeDefault().partial().optional(),
});

export type OntologyDoctorSettingsPatch = z.infer<typeof ontologyDoctorSettingsPatchSchema>;

/** Resolve a stored (possibly missing or partial) `ontologyDoctor` block to full settings. */
export function resolveOntologyDoctorSettings(raw: unknown): OntologyDoctorSettings {
  const parsed = ontologyDoctorSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : ontologyDoctorSettingsSchema.parse({});
}

/** The clock schedule of one kind of check-up. */
export function doctorClockSchedule(schedule: DoctorScheduleSettings, tier: DoctorScheduleTier): ClockSchedule {
  return tier === 'quick'
    ? { time: schedule.quickTime, timeZone: schedule.quickTimeZone }
    : { time: schedule.fullTime, timeZone: schedule.fullTimeZone, weekday: schedule.fullWeekday };
}

/** Whether nobody has set this schedule: no recorded change and the default time, weekday and zone. */
export function isDefaultDoctorSchedule(schedule: DoctorScheduleSettings, tier: DoctorScheduleTier): boolean {
  const current = doctorClockSchedule(schedule, tier);
  const fallback = doctorClockSchedule(doctorScheduleSchema.parse({}), tier);
  return (
    schedule[`${tier}ChangedAt`] === undefined &&
    current.time === fallback.time &&
    current.timeZone === fallback.timeZone &&
    current.weekday === fallback.weekday
  );
}

export interface DoctorScheduleWriter {
  userId: string | null;
  /** The writer's profile zone, or null when none is saved. */
  timeZone: string | null;
  now: Date;
}

/**
 * The schedule a write leads to. `replace` starts from the default times,
 * `patch` from the current ones. A schedule that is set keeps its zone unless
 * the write names one; a change of the time or weekday of a default schedule
 * that names none gives it the writer's zone, else UTC. `*ChangedAt` and
 * `*ChangedByUserId` change only with that schedule's time, weekday or zone.
 */
export function writeDoctorSchedule(
  current: DoctorScheduleSettings,
  input: DoctorScheduleInput,
  writer: DoctorScheduleWriter,
  mode: 'replace' | 'patch',
): DoctorScheduleSettings {
  const base = mode === 'replace' ? doctorScheduleSchema.parse({}) : current;
  const next: DoctorScheduleSettings = {
    ...current,
    enabled: input.enabled ?? base.enabled,
    fullWeekday: input.fullWeekday ?? base.fullWeekday,
  };
  for (const tier of DOCTOR_SCHEDULE_TIERS) {
    const time = input[`${tier}Time`];
    const zone = input[`${tier}TimeZone`];
    next[`${tier}Time`] = time ?? base[`${tier}Time`];
    const timeChanged =
      next[`${tier}Time`] !== current[`${tier}Time`] || (tier === 'full' && next.fullWeekday !== current.fullWeekday);
    next[`${tier}TimeZone`] =
      zone ?? (timeChanged && isDefaultDoctorSchedule(current, tier) ? (writer.timeZone ?? 'UTC') : current[`${tier}TimeZone`]);
    if (timeChanged || next[`${tier}TimeZone`] !== current[`${tier}TimeZone`]) {
      next[`${tier}ChangedAt`] = writer.now.toISOString();
      if (writer.userId) next[`${tier}ChangedByUserId`] = writer.userId;
      else delete next[`${tier}ChangedByUserId`];
    }
  }
  return next;
}

/** Merge an `ontologyDoctor` patch over the current block, one sub-block at a time. */
export function mergeOntologyDoctorSettings(
  current: OntologyDoctorSettings,
  patch?: OntologyDoctorSettingsPatch | null,
  writer: DoctorScheduleWriter = { userId: null, timeZone: null, now: new Date() },
): OntologyDoctorSettings {
  const merged = { ...current } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === undefined) continue;
    merged[key] =
      key === 'schedule'
        ? writeDoctorSchedule(current.schedule, value as DoctorScheduleInput, writer, 'patch')
        : typeof value === 'object'
          ? { ...(current as unknown as Record<string, object>)[key], ...value }
          : value;
  }
  return merged as OntologyDoctorSettings;
}

/**
 * API reference settings (#808). Optional block with defaults so settings rows
 * written before it existed still parse.
 */
export const apiDocsSettingsSchema = z.object({
  /** Off: the page under /api/docs and the OpenAPI document answer 404. */
  enabled: z.boolean().default(true),
});

export type ApiDocsSettings = z.infer<typeof apiDocsSettingsSchema>;

/** Partial form used by PATCH /api/system-settings. */
export const apiDocsSettingsPatchSchema = apiDocsSettingsSchema.partial();

/**
 * Resolve a stored (possibly missing or partial) `apiDocs` block to full
 * settings. Unlike the other blocks, an invalid one means off: the reference
 * is public, so it is served only when the setting can be read.
 */
export function resolveApiDocsSettings(raw: unknown): ApiDocsSettings {
  const parsed = apiDocsSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : { enabled: false };
}

/** Limits of a daily token cap (#991), of a person and the default one. `users.daily_token_cap` has the same as a CHECK. */
export const DAILY_TOKEN_CAP_MIN = 1_000;
export const DAILY_TOKEN_CAP_MAX = 2_000_000_000;
export const WARN_AT_PERCENT_MIN = 50;
export const WARN_AT_PERCENT_MAX = 95;

/** Tokens in one UTC day; null: no cap. */
export const dailyTokenCapSchema = z.number().int().min(DAILY_TOKEN_CAP_MIN).max(DAILY_TOKEN_CAP_MAX).nullable();

/**
 * AI usage settings (#991, `docs/specs/AI-USAGE.md`). Optional block with
 * defaults so settings rows written before it existed still parse.
 */
export const aiUsageSettingsSchema = z.object({
  /** The cap of everyone without one of their own; null: no limit. */
  defaultDailyTokenCap: dailyTokenCapSchema.default(null),
  /** Percent of the cap at which a person is warned. */
  warnAtPercent: z.number().int().min(WARN_AT_PERCENT_MIN).max(WARN_AT_PERCENT_MAX).default(80),
  /** Days usage is kept; 0 keeps everything. */
  retentionDays: traceRetentionDaysSchema.default(AI_USAGE_RETENTION_DAYS_DEFAULT),
});

export type AiUsageSettings = z.infer<typeof aiUsageSettingsSchema>;

/** Partial form used by PATCH /api/system-settings. */
export const aiUsageSettingsPatchSchema = aiUsageSettingsSchema.partial();

/** Resolve a stored (possibly missing or partial) `aiUsage` block to full settings. */
export function resolveAiUsageSettings(raw: unknown): AiUsageSettings {
  const parsed = aiUsageSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : aiUsageSettingsSchema.parse({});
}

/** `changeHistory.retentionDays` (#1171): days a version of change history is kept. */
export const HISTORY_RETENTION_DAYS_DEFAULT = 365;
export const HISTORY_RETENTION_DAYS_MIN = 30;
export const HISTORY_RETENTION_DAYS_MAX = 3650;

export const historyRetentionDaysSchema = z
  .number()
  .int()
  .min(0)
  .max(HISTORY_RETENTION_DAYS_MAX)
  .refine((v) => v === 0 || v >= HISTORY_RETENTION_DAYS_MIN, {
    message: `retentionDays is 0 (keep everything) or ${HISTORY_RETENTION_DAYS_MIN}-${HISTORY_RETENTION_DAYS_MAX}`,
  });

/** `changeHistory.fullCopyEvery` (#1171): a full copy every this many versions. */
export const HISTORY_FULL_COPY_EVERY_DEFAULT = 25;

/**
 * Change history (#1171, `docs/specs/CHANGE-HISTORY.md`, "Settings"). Optional
 * block with defaults so settings rows written before it existed still parse.
 */
export const changeHistorySettingsSchema = z.object({
  /** Days a version is kept; 0 keeps everything. */
  retentionDays: historyRetentionDaysSchema.default(HISTORY_RETENTION_DAYS_DEFAULT),
  fullCopyEvery: z.number().int().min(5).max(200).default(HISTORY_FULL_COPY_EVERY_DEFAULT),
});

export type ChangeHistorySettings = z.infer<typeof changeHistorySettingsSchema>;

/** Partial form used by PATCH /api/system-settings. */
export const changeHistorySettingsPatchSchema = changeHistorySettingsSchema.partial();

/** Resolve a stored (possibly missing or partial) `changeHistory` block to full settings. */
export function resolveChangeHistorySettings(raw: unknown): ChangeHistorySettings {
  const parsed = changeHistorySettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : changeHistorySettingsSchema.parse({});
}

/**
 * The access switches (ACC.8, #1382; `docs/specs/ACCESS-CONTROL.md`,
 * "Switches"). Optional block; both are off until an administrator, or the
 * migration of an existing deployment, turns them on.
 */
export const accessSettingsSchema = z.object({
  publicChatLinks: z
    .object({
      /** Off: no new public link to a chat, and existing links answer 410. */
      enabled: z.boolean().default(false),
    })
    .default({}),
  /** On: Contributors create connections and test new settings, so Knecta connects to addresses they choose. */
  contributorsCreateConnections: z.boolean().default(false),
});

export type AccessSettings = z.infer<typeof accessSettingsSchema>;

/** Used by PATCH and by PUT: a replace that leaves a switch out keeps it. */
export const accessSettingsPatchSchema = z.object({
  publicChatLinks: z.object({ enabled: z.boolean().optional() }).optional(),
  contributorsCreateConnections: z.boolean().optional(),
});

export type AccessSettingsPatch = z.infer<typeof accessSettingsPatchSchema>;

/** Resolve a stored (possibly missing or partial) `access` block. One that cannot be read means both are off. */
export function resolveAccessSettings(raw: unknown): AccessSettings {
  const parsed = accessSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : accessSettingsSchema.parse({});
}

export function mergeAccessSettings(current: AccessSettings, patch: AccessSettingsPatch | undefined): AccessSettings {
  return {
    publicChatLinks: { enabled: patch?.publicChatLinks?.enabled ?? current.publicChatLinks.enabled },
    contributorsCreateConnections: patch?.contributorsCreateConnections ?? current.contributorsCreateConnections,
  };
}

/** How the LLM providers are called (#1562; `docs/specs/LLM-PROVIDERS.md`). Optional block. */
export const llmSettingsSchema = z.object({
  openaiResponsesApi: z
    .object({
      /** Off: calls to OpenAI go through Chat Completions, as before #1562. The other providers do not read it. */
      enabled: z.boolean().default(true),
    })
    .default({}),
  azureOpenaiResponsesApi: z
    .object({
      /** Off: calls to Azure OpenAI go to the deployment address with the saved API version, as before #1563. Off by default. */
      enabled: z.boolean().default(false),
    })
    .default({}),
});

export type LlmSettings = z.infer<typeof llmSettingsSchema>;

/** Used by PATCH and by PUT: a replace that leaves a switch out keeps it. */
export const llmSettingsPatchSchema = z.object({
  openaiResponsesApi: z.object({ enabled: z.boolean().optional() }).optional(),
  azureOpenaiResponsesApi: z.object({ enabled: z.boolean().optional() }).optional(),
});

export type LlmSettingsPatch = z.infer<typeof llmSettingsPatchSchema>;

/** Resolve a stored (possibly missing or partial) `llm` block to full settings: OpenAI on and Azure OpenAI off unless stated, both so for a block that cannot be read. */
export function resolveLlmSettings(raw: unknown): LlmSettings {
  const parsed = llmSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : llmSettingsSchema.parse({});
}

export function mergeLlmSettings(current: LlmSettings, patch: LlmSettingsPatch | undefined): LlmSettings {
  return {
    openaiResponsesApi: { enabled: patch?.openaiResponsesApi?.enabled ?? current.openaiResponsesApi.enabled },
    azureOpenaiResponsesApi: { enabled: patch?.azureOpenaiResponsesApi?.enabled ?? current.azureOpenaiResponsesApi.enabled },
  };
}

export const systemSettingsSchema = z.object({
  ui: z.object({
    allowUserThemeOverride: z.boolean(),
  }),
  features: z.record(z.string(), z.boolean()),
  agentConfigs: z
    .object({
      dataAgent: agentConfigSchema.optional(),
      semanticModel: semanticModelAgentConfigSchema.optional(),
    })
    .optional(),
  notifications: z
    .object({
      email: notificationChannelConfigSchema.optional(),
      sms: notificationChannelConfigSchema.optional(),
    })
    .optional(),
  mcp: mcpSettingsSchema.optional(),
  dataAgent: dataAgentSettingsSchema.optional(),
  benchmarks: benchmarksSettingsSchema.optional(),
  auth: authSettingsSchema.optional(),
  semanticModel: semanticModelSettingsSchema.optional(),
  ontologyDoctor: ontologyDoctorSettingsSchema.optional(),
  apiDocs: apiDocsSettingsSchema.optional(),
  aiUsage: aiUsageSettingsSchema.optional(),
  changeHistory: changeHistorySettingsSchema.optional(),
  access: accessSettingsSchema.optional(),
  llm: llmSettingsSchema.optional(),
});

export type SystemSettingsDto = z.infer<typeof systemSettingsSchema>;

// Partial schema for PATCH operations
export const systemSettingsPatchSchema = systemSettingsSchema.deepPartial();
