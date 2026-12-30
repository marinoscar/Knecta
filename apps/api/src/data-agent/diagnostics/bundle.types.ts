import { z } from 'zod';
import { DIAGNOSTIC_ERROR_CATEGORIES, ERROR_ENGINES } from './error-info';
import { SQL_ERROR_ATTEMPTS, SQL_ERROR_KINDS, SQL_ERROR_STAGES } from './sql-error-log';

/**
 * The diagnostic bundle of one assistant message (DIAG.2, #516; epic #514):
 * one versioned, portable document built on request from stored data (the
 * message and its metadata, its `llm_traces` rows, its feedback rows and its review).
 * JSON is the source of truth; Markdown is rendered from the same object.
 *
 * Rules:
 * - No field of a bundle holds result rows, at any level. Row counts and
 *   column names have fields. Level `full` keeps what is stored as it is:
 *   the filter values of the evidence, the finding statements, the answer
 *   text and the stored prompts and responses, all of which can hold data
 *   values. Level `shareable` removes or masks them, and keeps a result
 *   column name only when its own SQL names it.
 * - A bundle, a question, SQL or a prompt is never written to a log or an
 *   audit row.
 * - Every section builds from partial or old metadata: a missing key is
 *   `null` or an empty list, never an error.
 */

/** Version of the bundle shape. Separate from `DIAGNOSTICS_SCHEMA_VERSION` (the stored run context). */
export const DIAGNOSTIC_BUNDLE_SCHEMA_VERSION = 1 as const;

export const DIAGNOSTIC_BUNDLE_LEVELS = ['shareable', 'full'] as const;
export type DiagnosticBundleLevel = (typeof DIAGNOSTIC_BUNDLE_LEVELS)[number];

/**
 * Why a text was replaced at level `shareable`:
 * - `contains_result_values`: the text embeds result rows or is written from
 *   them (the answer, the Explainer's and verifier's prompts and replies, ...);
 * - `error_text`: an engine, provider or exception message, which can quote a value;
 * - `unparseable`: SQL or a prompt block whose literals could not be delimited;
 * - `sensitive_values_unavailable`: the value list could not be loaded, so no
 *   free text can be cleaned;
 * - `see_steps_sql`: a repair call whose statement is already in `steps` or `queries`;
 * - `unknown_tool_arguments`: arguments of a tool the redaction does not know;
 * - `model_written_code`: Python a model wrote from result data;
 * - `omitted`: a field the level leaves out (feedback comment, review note, reasoning summary).
 */
export const REDACTION_REASONS = [
  'contains_result_values',
  'error_text',
  'unparseable',
  'sensitive_values_unavailable',
  'see_steps_sql',
  'unknown_tool_arguments',
  'model_written_code',
  'omitted',
] as const;
export type RedactionReason = (typeof REDACTION_REASONS)[number];

const RedactedSchema = z.object({ redacted: z.literal(true), reason: z.string() });
export type Redacted = z.infer<typeof RedactedSchema>;

/** A text, or the marker that replaced it at level `shareable`. */
const Text = z.union([z.string(), RedactedSchema]);
export type BundleText = z.infer<typeof Text>;

const TextOrNull = Text.nullable();
const str = z.string();
const strOrNull = z.string().nullable();
const num = z.number();
const numOrNull = z.number().nullable();
const bool = z.boolean();
const boolOrNull = z.boolean().nullable();
const names = z.array(z.string());

/**
 * What is safe to say about an error whose text level `shareable` removes
 * (DIAG2.2): derived in code from the stored text when the bundle is built,
 * so older messages have it too. Kept at both levels.
 */
const ErrorInfoSchema = z.object({
  category: z.enum(DIAGNOSTIC_ERROR_CATEGORIES),
  /** The engine's own code (SQLSTATE, `ER_...` or errno, Snowflake number, Databricks error class); null when none is known. */
  engineCode: strOrNull,
  /** Dataset, source table and field names of the semantic model the error is about, as the model spells them; at most 10. */
  identifiers: names,
});
export type DiagnosticErrorInfo = z.infer<typeof ErrorInfoSchema>;
const ErrorInfoOrNull = ErrorInfoSchema.nullable();

/** One entry of `metadata.diagnostics.sqlErrors` (DIAG2.2): recorded while the run was going, without the text. */
const SqlErrorSchema = ErrorInfoSchema.extend({
  kind: z.enum(SQL_ERROR_KINDS),
  stepId: numOrNull,
  subQuestionId: strOrNull,
  /** The executed query it belongs to; null when the statement stopped at its dry run. */
  queryId: strOrNull,
  /** `first`: a repair replaced the statement; `final`: the statement ended with this error. */
  attempt: z.enum(SQL_ERROR_ATTEMPTS),
  stage: z.enum(SQL_ERROR_STAGES),
  engine: z.enum(ERROR_ENGINES).nullable(),
});
export type DiagnosticSqlError = z.infer<typeof SqlErrorSchema>;

const TokensSchema = z.object({ prompt: num, completion: num, total: num });

// ─── header ───

const HeaderSchema = z.object({
  schemaVersion: z.literal(DIAGNOSTIC_BUNDLE_SCHEMA_VERSION),
  level: z.enum(DIAGNOSTIC_BUNDLE_LEVELS),
  /** ISO 8601. */
  generatedAt: str,
  ids: z.object({ messageId: str, chatId: str, ontologyId: strOrNull, userId: strOrNull }),
  /** When the assistant message was created (ISO 8601). */
  createdAt: strOrNull,
  /** True for a benchmark trial chat. */
  benchmark: bool,
  /** `metadata.diagnostics.context` (DIAG.1): commit, mode, provider, models, settings, versions (DIAG2.1). Null on older messages. */
  context: z.record(z.string(), z.unknown()).nullable(),
  /** `metadata.answerModel` (#1388): the display names of the model and of its provider, as they were then. Null on older messages. */
  answerModel: z.object({ name: str, provider: strOrNull }).nullable(),
});

// ─── question, outcome ───

const QuestionSchema = z.object({
  /** The user message the answer replied to; null when it could not be found. */
  text: TextOrNull,
  messageId: strOrNull,
  createdAt: strOrNull,
});

const OutcomeSchema = z.object({
  /** The stored message status: `complete`, `failed`, `clarification_needed`, `cancelled`, `generating`. */
  status: str,
  /** `answer`, `clarification`, `cannot_answer` or `error` (`answerOutcome`). */
  outcome: z.enum(['answer', 'clarification', 'cannot_answer', 'error', 'stopped']),
  mode: z.enum(['standard', 'deep_research']),
  /** `metadata.routing`: the tier that answered, the router's choice, escalation. */
  tier: strOrNull,
  route: strOrNull,
  fastPath: boolOrNull,
  escalated: boolOrNull,
  escalationReason: TextOrNull,
  /** Null when the reason is not a recognised error. */
  escalationErrorInfo: ErrorInfoOrNull,
  /** Repair calls of the simple tier. */
  simpleTierRepairs: numOrNull,
  /** The check violations of the simple tier's first attempt. */
  routingViolations: z.array(Text),
  /** One per violation, in the same order; null for a violation that is not a recognised error. */
  routingViolationsErrorInfo: z.array(ErrorInfoOrNull),
  revisionsUsed: numOrNull,
  durationMs: numOrNull,
  /** `metadata.llmCallCount`, else the number of trace rows. */
  llmCalls: numOrNull,
  tokens: TokensSchema,
  /** From the trace rows and the price table (`costOfAnswer`); `usd` null when no trace is left to price. */
  cost: z.object({ usd: numOrNull, known: bool, unpricedModels: names }),
  /** `metadata.error` (a code or an error text) and the phase a failed run stopped in. */
  error: TextOrNull,
  errorInfo: ErrorInfoOrNull,
  failedPhase: strOrNull,
  cannotAnswer: z
    .object({
      /** A reason code (`no_matching_data`, `no_data_yet`, `source_changed`, `read_only`, `sql_generation_failed`) or a sentence. */
      reason: Text,
      detail: TextOrNull,
      /** Null when the detail is not a recognised error. */
      detailErrorInfo: ErrorInfoOrNull,
      missingDatasets: names,
      missingJoins: names,
      /** Keys of the connections a refusal is about (#649); absent for another reason. */
      sourceKeys: names.optional(),
      /** Concepts of the question, in the user's words. */
      missingConcepts: z.array(Text),
      /** Business concepts with no data mapped yet (names). */
      concepts: names,
      /** Elements the Ontology Doctor reports as broken (reason `source_changed`, OD.17); absent for another reason. */
      changedElements: z.array(z.object({ kind: strOrNull, name: z.string(), findingCode: strOrNull })).optional(),
    })
    .nullable(),
  clarificationQuestions: z.array(
    z.object({ question: Text, assumption: TextOrNull, options: z.array(z.object({ label: Text, interpretation: Text })) }),
  ),
  datasetsUsed: names,
  /** Keys of the connections the answer read (#649); absent while the model has one. */
  sourceKeys: names.optional(),
  /** The answer joins results of several connections. */
  crossSource: bool.optional(),
  /** Kinds of the follow-up suggestions (their text can name a result value and is never copied). */
  followUpKinds: names,
});

// ─── timeline ───

const TimelineSchema = z.object({
  /** Start of the run (ISO 8601) from `metadata.startedAt`; null when not recorded. */
  startedAt: strOrNull,
  /** Phases in order of first appearance, from the activity events and the trace rows. */
  phases: z.array(
    z.object({
      phase: str,
      /** Milliseconds since the run started; null when the run start is not recorded. */
      startMs: numOrNull,
      durationMs: numOrNull,
      llmCalls: num,
      /** Sum of the durations of the phase's model calls. */
      llmMs: num,
      events: num,
    }),
  ),
  /** `metadata.activity`, at most 200 events: names, counts and timings (`llm_thinking` text only at level `full`). */
  events: z.array(
    z.object({
      atMs: numOrNull,
      phase: str,
      kind: str,
      subQuestionId: strOrNull,
      detail: z.record(z.string(), z.unknown()),
    }),
  ),
});

// ─── plan ───

const PlanSchema = z
  .object({
    complexity: strOrNull,
    intent: TextOrNull,
    metrics: z.array(Text),
    dimensions: z.array(Text),
    timeWindow: TextOrNull,
    filters: z.array(Text),
    grain: TextOrNull,
    confidenceLevel: strOrNull,
    shouldClarify: boolOrNull,
    followUpOf: strOrNull,
    ambiguities: z.array(z.object({ question: Text, assumption: TextOrNull })),
    acceptanceChecks: z.array(Text),
    requiredConcepts: z.array(z.object({ phrase: Text, kind: strOrNull, mappedTo: strOrNull })),
    stepCount: num,
  })
  .nullable();

// ─── grounding ───

const JoinEdgeSchema = z.object({
  relationship: strOrNull,
  from: strOrNull,
  to: strOrNull,
  fromColumns: names,
  toColumns: names,
});

/** Why a pack holds its datasets and concepts and what it left out (DIAG2.1): names, scores and codes only. */
const DecisionsSchema = z.object({
  datasets: z.array(z.object({ name: str, role: strOrNull, score: numOrNull, reasons: names, matchedFields: names })),
  omittedDatasets: z.array(z.object({ name: str, score: numOrNull, rank: numOrNull, reason: str })),
  concepts: z.array(
    z.object({ name: str, score: numOrNull, source: strOrNull, status: strOrNull, mapsTo: names, inPack: boolOrNull }),
  ),
  matchedConceptCount: numOrNull,
  timeRangeCount: numOrNull.optional(),
  metrics: z.array(z.object({ name: str, score: numOrNull, source: strOrNull })),
  caps: z.object({ maxDatasets: numOrNull, maxConcepts: numOrNull, maxConceptDatasets: numOrNull }),
  trimming: z
    .object({
      applied: boolOrNull,
      budgetTokens: numOrNull,
      estimatedTokensBefore: numOrNull,
      estimatedTokensAfter: numOrNull,
      trimmedDatasets: names,
    })
    .nullable(),
});
export type DiagnosticDecisions = z.infer<typeof DecisionsSchema>;

const GroundingSchema = z.object({
  /** `metadata.discovery`. Null on messages that never reached grounding. */
  discovery: z
    .object({
      retrievalMode: strOrNull,
      joinStatus: strOrNull,
      trimmed: boolOrNull,
      datasetsWithYaml: numOrNull,
      preferencesLoaded: numOrNull,
      timings: z.record(z.string(), z.number()),
      matchedDatasets: z.array(z.object({ name: str, score: numOrNull })),
      packDatasets: z.array(z.object({ name: str, source: strOrNull, role: strOrNull, trimmed: boolOrNull })),
      /** Retrieval hits: why a dataset is in the pack (`node`, `type`, `source` of the hit, score). */
      retrieval: z.array(z.object({ node: str, type: strOrNull, source: strOrNull, score: numOrNull, dataset: strOrNull })),
      warnings: z.array(Text),
    })
    .nullable(),
  /** `metadata.discovery.decisions`. Null on older messages. */
  decisions: DecisionsSchema.nullable(),
  /** `metadata.joinPlan`: per step, the datasets, the join tree or alternatives and the warnings. */
  joinPlan: z
    .object({
      version: numOrNull,
      datasets: z.array(z.object({ name: str, source: strOrNull })),
      notes: TextOrNull,
      warnings: z.array(Text),
      /** Version 1 join paths (older messages). */
      joinPaths: z.array(z.object({ datasets: names, edges: z.array(JoinEdgeSchema) })),
      steps: z.array(
        z.object({
          stepId: numOrNull,
          strategy: strOrNull,
          status: strOrNull,
          datasets: names,
          bridgeDatasets: names,
          droppedDatasets: names,
          disconnected: z.array(names),
          tree: z.array(JoinEdgeSchema),
          alternatives: num,
          alternativesTruncated: boolOrNull,
          relationshipsUsed: names,
          joinCheckSource: strOrNull,
          joinCheckReason: TextOrNull,
          fanOut: z.object({ classification: strOrNull, measureDatasets: names, reasons: z.array(Text) }).nullable(),
          warnings: z.array(Text),
        }),
      ),
      timings: z.record(z.string(), z.number()),
    })
    .nullable(),
  /** Verified examples the context pack carried (ids and scores) and the verified query the SQL matched. */
  verifiedExamples: z.array(z.object({ id: str, score: numOrNull })),
  verifiedQueryUsed: z.object({ id: str, question: TextOrNull }).nullable(),
});

// ─── steps, queries ───

const StepSchema = z.object({
  stepId: numOrNull,
  description: TextOrNull,
  strategy: strOrNull,
  sql: z.object({
    /** The statement that ran for the step (`metadata.executedQueries`, else the `query_database` tool call). */
    executed: TextOrNull,
    /** The SQL Builder's statement, when a repair replaced it. */
    original: TextOrNull,
    /** The repaired statement that ran. */
    repaired: TextOrNull,
    /** The fan-out reconcile statement. */
    reconcile: TextOrNull,
  }),
  repaired: bool,
  /** Closest ontology names given to the repair call (names only). */
  repairSuggestions: names,
  /** `validate` (dry run failed after the one repair) or `execute`; null on success. */
  failedStage: strOrNull,
  error: TextOrNull,
  errorInfo: ErrorInfoOrNull,
  /** The error of the first attempt of a repaired step; null when no repair ran and on messages recorded before DIAG2.2. A simple tier repair is a `simple_query` entry of `sqlErrors` instead. */
  firstErrorInfo: ErrorInfoOrNull,
  /** Result shape only: never a row or a cell value. */
  rowCount: numOrNull,
  columns: z.array(z.object({ name: str, label: strOrNull, type: strOrNull })),
  truncated: boolOrNull,
  rowCap: numOrNull,
  executedAt: strOrNull,
  queryId: strOrNull,
  python: z.object({ stdoutChars: num, charts: num }).nullable(),
  chart: z.object({ type: strOrNull, alternatives: names }).nullable(),
  chartCaveats: z.array(Text),
  reconcile: z.object({ columns: names, returnedRow: bool, error: TextOrNull, errorInfo: ErrorInfoOrNull }).nullable(),
  emptyResultProbe: z
    .object({
      outcome: strOrNull,
      filters: numOrNull,
      unmatched: names,
      repaired: boolOrNull,
      unparsed: numOrNull,
      overCap: numOrNull,
      probeErrors: names,
      reason: TextOrNull,
      /** Columns and operators whose literal a kept repair changed (never the literals). */
      changes: z.array(z.object({ column: strOrNull, operator: strOrNull })),
      originalSql: TextOrNull,
      repairedSql: TextOrNull,
      probeMs: numOrNull,
    })
    .nullable(),
  metricRepair: z.object({ metrics: names, outcome: strOrNull }).nullable(),
  /** The connection the step ran on (#649); absent while the model has one. */
  sourceKey: str.optional(),
  /** The combine step this step's result went into; absent on every other step. */
  partOf: num.optional(),
  /** The join in memory of results of several connections: names and counts, never a key. */
  combine: z
    .object({
      inputs: z.array(z.object({ stepId: numOrNull, sourceKey: strOrNull, datasets: names, rowCount: numOrNull })),
      links: z.array(
        z.object({
          relationship: strOrNull,
          from: strOrNull,
          to: strOrNull,
          fromKeys: numOrNull,
          toKeys: numOrNull,
          matchedKeys: numOrNull,
          unmatchedRows: numOrNull,
        }),
      ),
    })
    .optional(),
});

const QuerySchema = z.object({
  id: strOrNull,
  stepId: numOrNull,
  subQuestionId: strOrNull,
  findingId: strOrNull,
  kind: strOrNull,
  origin: strOrNull,
  engine: strOrNull,
  dialect: strOrNull,
  sourceKey: str.optional(),
  /** What a probe of the investigation loop looked at (#859): text of the model. */
  purpose: TextOrNull.optional(),
  sql: TextOrNull,
  standaloneSql: TextOrNull,
  runnableOnSource: boolOrNull,
  rowCount: numOrNull,
  truncated: boolOrNull,
  durationMs: numOrNull,
  executedAt: strOrNull,
  error: TextOrNull,
  errorInfo: ErrorInfoOrNull,
});

// ─── checks ───

const EvidenceSchema = z.object({
  source: strOrNull,
  datasets: names,
  columns: names,
  joins: z.array(z.object({ relationship: strOrNull, from: strOrNull, to: strOrNull, on: TextOrNull })),
  metrics: z.array(z.object({ name: str, usage: strOrNull, fingerprint: strOrNull, expression: TextOrNull })),
  /** `value` is a filter literal: always removed at level `shareable`. */
  filters: z.array(z.object({ column: strOrNull, operator: strOrNull, value: TextOrNull, resolvedFrom: strOrNull })),
  timeWindow: TextOrNull,
  grain: TextOrNull,
  concepts: z.array(z.object({ name: str, rulesApplied: num })),
  mappings: z.array(z.object({ concept: strOrNull, dataset: strOrNull, fields: names })),
  queries: z.array(z.object({ queryId: strOrNull, engine: strOrNull, sourceKey: str.optional(), rowCount: numOrNull, truncated: boolOrNull, executedAt: strOrNull })),
  verifiedQuery: z.object({ id: strOrNull, verifiedAt: strOrNull }).nullable(),
  checks: z.array(z.object({ name: str, outcome: strOrNull, detail: TextOrNull })),
  caveats: z.array(Text),
});

const ChecksSchema = z.object({
  /** `metadata.verificationReport`. */
  verification: z
    .object({
      status: strOrNull,
      passed: boolOrNull,
      checks: z.array(
        z.object({ name: str, passed: boolOrNull, outcome: strOrNull, source: strOrNull, stepId: numOrNull, message: TextOrNull }),
      ),
    })
    .nullable(),
  /** Answer-time guards (`dataAgent.guards`); a guard that did not run is null. */
  guards: z.object({
    conceptCoverage: z
      .object({
        checked: boolOrNull,
        missing: z.array(Text),
        noDataYet: names,
        /** Counts only (#852); null when the message recorded none. */
        unresolved: numOrNull,
        reclassified: numOrNull,
        retried: z.object({ phrases: numOrNull, recovered: numOrNull, failed: z.boolean() }).nullable(),
      })
      .nullable(),
    ambiguousDate: z
      .object({
        checked: boolOrNull,
        skippedReason: strOrNull,
        timeIntent: boolOrNull,
        candidates: names,
        joinAlternatives: names,
        resolvedBy: strOrNull,
        resolvedTo: names,
        clarified: boolOrNull,
      })
      .nullable(),
    /** Competing measures guard (#853); absent when it was off or did not run. Names only. */
    competingMeasures: z
      .object({
        checked: boolOrNull,
        reason: strOrNull,
        phrases: numOrNull,
        candidates: names,
        resolvedBy: strOrNull,
        resolvedTo: names,
        clarified: boolOrNull,
        assumed: strOrNull,
      })
      .optional(),
    requirements: z
      .object({
        extracted: numOrNull,
        dropped: numOrNull,
        sentBack: boolOrNull,
        checked: z.array(z.object({ kind: strOrNull, phrase: TextOrNull, value: TextOrNull, outcome: strOrNull })),
      })
      .nullable(),
    answerNumbers: z.object({ outcome: strOrNull, cited: numOrNull, supported: numOrNull }).nullable(),
    metricConformance: z
      .object({ checked: boolOrNull, verbatim: numOrNull, adapted: names, reason: TextOrNull, repairRequested: names })
      .nullable(),
    /** Absent when the guard is off or did not run (OD.17). `reason` is a code. */
    sourceChanges: z
      .object({ checked: boolOrNull, matched: names, findingCodes: names, runId: strOrNull, ageHours: numOrNull, reason: strOrNull })
      .optional(),
    /** Absent when the guard is off or no statement was looked at (#736). Counts only: what was refused may be any name the model wrote. */
    datasetsOnly: z.object({ checked: boolOrNull, statements: numOrNull, refusedStatements: numOrNull, inconclusive: numOrNull }).optional(),
    /**
     * Absent when the guard is off or no query asked for a period (#855).
     * `overlap` and `reason` are codes. The dates (`requested`, `covered`) are
     * in the full level only.
     */
    periodCoverage: z
      .object({
        overlap: strOrNull,
        reason: strOrNull,
        filters: z.array(
          z.object({
            dataset: strOrNull,
            field: strOrNull,
            subQuestionId: strOrNull,
            overlap: strOrNull,
            reason: strOrNull,
            /** The question states no period: the filter is the agent's own (#962). Absent on older bundles. */
            assumed: z.boolean().optional(),
            requested: TextOrNull,
            covered: TextOrNull,
          }),
        ),
      })
      .optional(),
    fanOut: z.array(z.object({ stepId: numOrNull, classification: strOrNull, measureDatasets: names, reasons: z.array(Text) })),
  }),
  /** `metadata.evidence` without its SQL (see `queries`) and without concept definitions. */
  evidence: EvidenceSchema.nullable(),
  /** `metadata.dataLineage`. */
  dataLineage: z
    .object({
      source: strOrNull,
      datasets: names,
      joins: z.array(z.object({ from: strOrNull, to: strOrNull, on: TextOrNull })),
      timeWindow: TextOrNull,
      filters: z.array(Text),
      grain: TextOrNull,
      rowCount: numOrNull,
    })
    .nullable(),
  /** `metadata.caveats`: what was changed or not checked. */
  caveats: z.array(Text),
});

// ─── research ───

const ResearchSchema = z
  .object({
    scopeOutcome: strOrNull,
    /** How a clarification was settled without asking again (#961): `option`, `ordinal`, `proceed` or `repeated`. Absent on older bundles. */
    clarificationResolved: strOrNull.optional(),
    /** Code removed a period the model added to a question that names none (#962). Absent on older bundles. */
    periodDropped: z.boolean().optional(),
    /** Where the brief's time scope comes from when not from the question (#962): `none` or `data`; null when the question states it. Absent on older bundles. */
    periodSource: strOrNull.optional(),
    brief: z
      .object({
        interpretation: TextOrNull,
        population: TextOrNull,
        timeScope: TextOrNull,
        concepts: z.array(z.object({ name: str, role: strOrNull, status: strOrNull, source: strOrNull })),
        noData: names,
        assumptions: z.array(Text),
        alternatives: z.array(z.object({ label: Text, interpretation: Text })),
        dropped: z.object({ concepts: numOrNull, subQuestions: numOrNull }),
        /** Concept tool calls of the scope stage. */
        toolCalls: numOrNull,
      })
      .nullable(),
    /** The brief's sub-questions joined with where their data is, their finding and its corroboration. */
    subQuestions: z.array(
      z.object({
        id: str,
        text: TextOrNull,
        purpose: TextOrNull,
        dependsOn: names,
        concepts: names,
        located: z
          .object({
            datasets: names,
            metrics: names,
            joinStatus: strOrNull,
            warnings: z.array(Text),
            notAnswerable: z.object({ reason: strOrNull, detail: TextOrNull }).nullable(),
          })
          .nullable(),
        /** Grounding decisions of the sub-question's pack. Null when it had none and on older messages. */
        decisions: DecisionsSchema.nullable(),
        finding: z
          .object({
            id: strOrNull,
            status: strOrNull,
            reason: TextOrNull,
            primary: boolOrNull,
            statement: TextOrNull,
            columns: names,
            rowCount: numOrNull,
            truncated: boolOrNull,
            checks: z.array(z.object({ name: str, outcome: strOrNull, detail: TextOrNull })),
          })
          .nullable(),
        corroboration: z
          .object({
            status: strOrNull,
            totalCheck: z.object({ outcome: strOrNull, detail: TextOrNull }).nullable(),
            secondRoute: z.object({ outcome: strOrNull, detail: TextOrNull }).nullable(),
          })
          .nullable(),
        dropped: z.object({ reason: TextOrNull }).nullable(),
        /** What the sub-question's investigation did (#859): counts and codes. Absent on older messages. */
        investigation: z
          .object({
            mode: strOrNull,
            toolCalls: numOrNull,
            retrieves: numOrNull,
            probes: numOrNull,
            submits: numOrNull,
            rejected: names,
            fallback: strOrNull,
            crossSource: strOrNull,
          })
          .optional(),
      }),
    ),
    reflections: z.array(
      z.object({
        afterSubQuestionIds: names,
        decision: strOrNull,
        reason: TextOrNull,
        added: names,
        dropped: names,
        refused: names,
        fallback: bool,
      }),
    ),
    limits: z.record(z.string(), z.number()),
    budget: z.record(z.string(), z.union([z.number(), z.boolean(), z.null()])),
    report: z
      .object({
        stoppedBy: strOrNull,
        writer: strOrNull,
        totals: z.record(z.string(), z.union([z.number(), z.boolean(), z.null()])),
        slots: z.object({ placed: numOrNull, unknown: numOrNull }),
        answerCheck: z.object({ outcome: strOrNull, cited: numOrNull, supported: numOrNull }).nullable(),
        unanswered: z.array(z.object({ what: Text, reason: TextOrNull })),
        assumptions: z.array(Text),
        /** Text of the separate outside-context call (web search on). */
        outsideContext: TextOrNull,
      })
      .nullable(),
  })
  .nullable();

// ─── llmCalls, feedback, signals, answer, redaction ───

/** The shape of a structured reply: schema keys known in code, with safe leaves only. */
export type ReplyShape = boolean | string | { count: number; items: ReplyShape[] } | { [key: string]: ReplyShape };
export const ReplyShapeSchema: z.ZodType<ReplyShape> = z.lazy(() =>
  z.union([bool, str, z.object({ count: num, items: z.array(ReplyShapeSchema) }), z.record(z.string(), ReplyShapeSchema)]),
);

/**
 * What a removed prompt or reply looked like (DIAG2.2): lengths, roles and
 * text proven to be fixed text of a prompt template. Never free text, a
 * column name, a value or a number of a result.
 */
const CallStructureSchema = z.object({
  /** The prompt template (a name defined in code); null when the call is not one we know. */
  template: strOrNull,
  promptChars: num,
  replyChars: num,
  /** One per prompt message, in order. */
  messages: z.array(
    z.object({
      role: str,
      chars: num,
      /** Headings that are fixed text of the template. */
      headings: names,
      /** Lines that equal a static line of the template. Headings are not repeated here. */
      instructions: names,
    }),
  ),
  reply: z.object({
    format: z.enum(['empty', 'json', 'text']),
    /** Headings the template asks for. */
    headings: names,
    /** Null for a text reply and for a schema that is not known. */
    shape: ReplyShapeSchema.nullable(),
  }),
  /** Verifier only: how many acceptance checks were asked for and, on the last verifier call, how each check ended. */
  checks: z
    .object({ requested: num, results: z.array(z.object({ name: str, outcome: strOrNull })) })
    .nullable(),
});
export type DiagnosticCallStructure = z.infer<typeof CallStructureSchema>;

const LlmCallSchema = z.object({
  phase: str,
  callIndex: numOrNull,
  stepId: numOrNull,
  purpose: strOrNull,
  provider: strOrNull,
  model: strOrNull,
  temperature: numOrNull,
  reasoningEffort: strOrNull,
  structuredOutput: boolOrNull,
  promptMessages: z.array(z.object({ role: str, content: Text })),
  responseContent: Text,
  /** `args` is the JSON text of the tool call's arguments. */
  toolCalls: z.array(z.object({ name: str, args: Text })),
  tokens: TokensSchema,
  startedAt: strOrNull,
  completedAt: strOrNull,
  durationMs: numOrNull,
  timeToFirstTokenMs: numOrNull,
  error: TextOrNull,
  errorInfo: ErrorInfoOrNull,
  reasoningSummary: TextOrNull,
  /** Level `shareable`, on a call whose prompt or reply was removed; null otherwise. */
  structure: CallStructureSchema.nullable(),
});
export type DiagnosticLlmCall = z.infer<typeof LlmCallSchema>;

/**
 * `{ purged: true }` when retention (DIAG.5, #519) deleted the trace rows of
 * the message: its metadata carries the marker `diagnostics.tracesPurgedAt`,
 * or it made model calls and none of its rows is left. `purgedAt` and
 * `retentionDays` come from the marker and are absent without one.
 */
const LlmCallsSchema = z.union([
  z.object({
    purged: z.literal(true),
    /** ISO time of the retention run that deleted the rows. */
    purgedAt: str.optional(),
    /** `dataAgent.diagnostics.retentionDays` of that run. */
    retentionDays: num.optional(),
  }),
  z.array(LlmCallSchema),
]);

/** Tool calls the agent tracked in `metadata.toolCalls` (`query_database`, `run_python`, ...). Results are never copied. */
const ToolCallSchema = z.object({
  phase: strOrNull,
  stepId: numOrNull,
  name: str,
  /** JSON text of the arguments. */
  args: Text,
  /** Rows a `query_database` call returned. */
  rowCount: numOrNull,
});

const FeedbackSchema = z.object({
  id: strOrNull,
  userId: strOrNull,
  rating: strOrNull,
  reason: strOrNull,
  comment: TextOrNull,
  reviewRequested: boolOrNull,
  reviewStatus: strOrNull,
  createdAt: strOrNull,
  updatedAt: strOrNull,
  resolvedAt: strOrNull,
});

/**
 * A reviewer's diagnosis of the answer (DIAG2.3, #545); no person. The
 * expected names were checked against the semantic model and the business
 * concepts when they were stored, so both levels keep them.
 */
const ReviewSchema = z.object({
  rootCause: strOrNull,
  /** `answer`, `clarification` or `cannot_answer`; null when the reviewer did not say. */
  expectedOutcome: strOrNull,
  expectedDatasets: names,
  expectedConcepts: names,
  /** Level `shareable`: literals replaced. */
  correctedSql: TextOrNull,
  /** Level `shareable`: left out. */
  note: TextOrNull,
  /** The answer's traces are exempt from retention. */
  tracesKept: bool,
  reviewedAt: strOrNull,
});

const SignalSchema = z.object({
  code: str,
  phase: z.string().optional(),
  stepId: z.number().optional(),
  count: z.number().optional(),
  name: z.string().optional(),
});

const RedactionSchema = z.object({
  level: z.enum(DIAGNOSTIC_BUNDLE_LEVELS),
  counts: z.object({
    /** SQL statements and fenced SQL blocks rewritten. */
    sqlStatements: num,
    /** String and numeric literals replaced by `'?'` and `0`. */
    sqlLiterals: num,
    /** SQL comments removed. */
    sqlComments: num,
    /** Occurrences of a sensitive value replaced by `[value]`. */
    values: num,
    /** Single-quoted literals in free text replaced by `'?'`. */
    quotedLiterals: num,
    /** Numbers replaced by `0`: in code-written texts (check messages, caveats) and in structured replies and tool arguments. */
    numbers: num,
    /** Known prompt blocks removed (value lists, previous messages, verifier diagnosis). */
    promptBlocks: num,
    /** Free texts that were cleaned and kept. */
    texts: num,
    /** Result column names replaced by `[column]` (not an identifier of their own SQL). */
    columns: num,
    /** Texts replaced by a marker. */
    redactedTexts: num,
    /** Fields the level leaves out (feedback comment, review note, reasoning summary, filter literals). */
    omitted: num,
  }),
  /** What was done and why, one line per rule that applied. */
  notes: z.array(z.string()),
});
export type DiagnosticRedaction = z.infer<typeof RedactionSchema>;

export const DiagnosticBundleSchema = z.object({
  header: HeaderSchema,
  question: QuestionSchema,
  outcome: OutcomeSchema,
  timeline: TimelineSchema,
  plan: PlanSchema,
  grounding: GroundingSchema,
  steps: z.array(StepSchema),
  /** `metadata.diagnostics.sqlErrors`: errors a repair replaced or whose text is not stored. Empty on messages recorded before DIAG2.2. */
  sqlErrors: z.array(SqlErrorSchema),
  /** `metadata.executedQueries`: every statement that ran, in run order (probes, reconcile, corroboration and combine included). */
  queries: z.array(QuerySchema),
  checks: ChecksSchema,
  /** Deep research only; null on a Standard message. */
  research: ResearchSchema,
  toolCalls: z.array(ToolCallSchema),
  llmCalls: LlmCallsSchema,
  feedback: z.array(FeedbackSchema),
  /** The answer review (DIAG2.3); null when nobody reviewed the answer. */
  review: ReviewSchema.nullable(),
  /** `metadata.diagnostics.signals` (DIAG.1); empty on older messages. */
  signals: z.array(SignalSchema),
  /** The assistant's final text. */
  answer: z.object({ text: TextOrNull, chars: num }),
  redaction: RedactionSchema,
});

export type DiagnosticBundle = z.infer<typeof DiagnosticBundleSchema>;

export const isRedacted = (value: unknown): value is Redacted =>
  !!value && typeof value === 'object' && (value as Redacted).redacted === true;

export const redacted = (reason: RedactionReason): Redacted => ({ redacted: true, reason });
