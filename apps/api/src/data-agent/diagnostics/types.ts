/**
 * Data Agent diagnostics (DIAG.1, #515; epic #514). Stored with each finished
 * assistant message at `metadata.diagnostics`:
 *
 * - `context`: what the answer ran with (commit, mode, provider, the model of
 *   each phase and the effective settings);
 * - `signals`: a short list of things that happened during the run, derived
 *   in code from data the run already records (message metadata, activity
 *   events, trace summaries).
 *
 * Privacy rules (AGENTS.md, Data Agent rules): the object holds codes, names
 * defined in code, numbers and switches only. Never a question, a phrase, a
 * value, SQL, an error text, a secret or a credential. Of
 * `dataAgent.valueIndex.denyPatterns` only the count is kept.
 */

import type { DiagnosticSqlError } from './bundle.types';

/** Version of the `metadata.diagnostics.context` shape. Raise it when a field changes meaning. */
export const DIAGNOSTICS_SCHEMA_VERSION = 1 as const;

/** The signal codes, in the order signals are stored. */
export const DIAGNOSTIC_SIGNAL_CODES = [
  /** A generated statement failed its checks or its dry run and one repair call rewrote it. */
  'repair_used',
  /** A step did not go as designed and a declared fallback answered (`name` says which). */
  'fallback_taken',
  /** A structured call meant to stream did not (`name`: `not_streamed` or `stream_error`). */
  'stream_fallback',
  /** A model call was requested again after a timeout or a retryable error (`count`: extra requests). */
  'llm_retry',
  /** A model call's last attempt was stopped: idle or total time limit, or blank text only. */
  'llm_timeout',
  /** A model request was stopped because its reply went on with blank text only (`count`: requests; DA6.2). */
  'degenerate_output',
  /** A model call took at least `dataAgent.activity.slowCallSeconds`. */
  'slow_call',
  /** A result was cut at its row cap. */
  'result_truncated',
  /** An answer-time guard found something (`name`: the guard). */
  'guard_fired',
  /** A check could not run or could not decide (`name`: the check); never a pass. */
  'check_inconclusive',
  /** The run ended with clarification questions (`count`: questions). */
  'clarification_asked',
  /** The run ended with `cannotAnswer` (`name`: the reason code, when it is one). */
  'cannot_answer',
  /** Deep research: a cap of `dataAgent.research` stopped the run (`name`: the cap). */
  'budget_exhausted',
  /** Deep research: the checks did not accept a submitted statement of the investigation loop (`count`: submits; #859). */
  'submit_rejected',
] as const;

export type DiagnosticSignalCode = (typeof DIAGNOSTIC_SIGNAL_CODES)[number];

/**
 * One derived signal. `name` is always an identifier defined in code (a guard,
 * a check, a fallback, a cap or a reason code), never text from a user, a
 * model or the warehouse.
 */
export interface DiagnosticSignal {
  code: DiagnosticSignalCode;
  /** The phase the signal belongs to (`router`, `executor`, `research_report`, ...), when one applies. */
  phase?: string;
  /** The plan step, when the signal belongs to one. */
  stepId?: number;
  /** How many times it happened (calls, steps, checks or questions); absent means once. */
  count?: number;
  /** Which guard, check, fallback, cap or reason code. */
  name?: string;
}

/** `guard_fired` names: the guards of `dataAgent.guards` plus the fan-out guard (DA2.8). */
export const DIAGNOSTIC_GUARD_NAMES = [
  'conceptCoverage',
  'ambiguousDate',
  'competingMeasures',
  'emptyResultProbe',
  'periodCoverage',
  'requirementsCheck',
  'answerNumbers',
  'metricConformance',
  'sourceChanges',
  'datasetsOnly',
  'fanOut',
] as const;

export type DiagnosticGuardName = (typeof DIAGNOSTIC_GUARD_NAMES)[number];

/** `fallback_taken` names. */
export const DIAGNOSTIC_FALLBACK_NAMES = [
  /** The simple tier failed its checks twice (or the router failed): the analytical tier answered. */
  'route_escalated',
  /** The question could not be embedded: retrieval matched by words only. */
  'lexical_retrieval',
  /** Answer numbers check: the answer text was replaced with the result rows. */
  'answer_rows',
  /** Deep research: the report text was replaced with the row fallback. */
  'report_rows',
  /** Deep research: a reflection call failed or was refused and the loop continued with the plan. */
  'reflection',
  /** Deep research: the concept tools could not run; the brief was written from the starting concepts (#848). */
  'concept_tools_unavailable',
  /** Deep research: the investigation tools could not run; the sub-question was answered in one pass (#859). */
  'investigation_pipeline',
] as const;

export type DiagnosticFallbackName = (typeof DIAGNOSTIC_FALLBACK_NAMES)[number];

/** The model one phase sent its calls to. */
export interface DiagnosticPhaseModel {
  model: string;
  /** Effort sent (OpenAI), thinking setting (Anthropic), or null for none. */
  reasoningEffort: string | null;
  /** Temperature sent; absent when it is left out of the request. */
  temperature?: number;
}

/** A settings snapshot: switches, numbers and short names only; a list is stored as `<key>Count`. */
export type DiagnosticSettingsValue = boolean | number | string | null | { [key: string]: DiagnosticSettingsValue };

/**
 * What the answer was grounded on (DIAG2.1, #543), captured when grounding
 * starts, so an edit made during the run is not attributed to it. A value
 * that could not be read is null.
 */
export interface AnswerVersions {
  semanticModelId: string | null;
  semanticModelVersion: number | null;
  /** Hash of the semantic model the ontology's graph was last built from; null when none was recorded. */
  ontologySourceModelHash: string | null;
  /** The semantic model changed after the graph was built; null when it cannot be told (no recorded hash, a failed read). */
  ontologyOutOfDate: boolean | null;
  /** Version of the business layer; 0 before its first write. */
  businessLayerVersion: number | null;
  graphVersion: number | null;
}

export interface DiagnosticRunContext {
  schemaVersion: typeof DIAGNOSTICS_SCHEMA_VERSION;
  /** The deployed commit (`KNECTA_GIT_SHA`, as the About page reads it); null when not recorded. */
  commit: string | null;
  mode: 'standard' | 'deep_research';
  /** The provider in use; null when the run ended before one was resolved. */
  provider: string | null;
  /** Phase key (`default`, `router`, `planner`, ...) to the model its calls used; empty when the run ended before the models were built. */
  modelsByPhase: Record<string, DiagnosticPhaseModel>;
  /** Versions the answer was grounded on (DIAG2.1). Absent on messages recorded before it. */
  versions?: AnswerVersions;
  settings: {
    /** The effective `dataAgent` block (defaults filled in). `valueIndex.denyPatterns` is `denyPatternsCount`. */
    dataAgent: { [key: string]: DiagnosticSettingsValue };
    /** The `agentConfigs.dataAgent` entry of the provider in use; null when there is none. */
    agentConfig: { [key: string]: DiagnosticSettingsValue } | null;
  };
}

/** `metadata.diagnostics` of an assistant message. */
export interface MessageDiagnostics {
  context: DiagnosticRunContext;
  signals: DiagnosticSignal[];
  /**
   * SQL errors nothing else in the message keeps (DIAG2.2, #544): categories,
   * codes and semantic model names, never a text. Absent when there is none.
   */
  sqlErrors?: DiagnosticSqlError[];
  /**
   * Set by trace retention (DIAG.5, #519), never by a run: the ISO time at
   * which the `llm_traces` rows of the message were deleted and
   * `metadata.activity` removed. A message that predates diagnostics can
   * carry this marker with no `context` and no `signals`: read both as
   * optional on stored data.
   */
  tracesPurgedAt?: string;
  /** `dataAgent.diagnostics.retentionDays` of the run that set `tracesPurgedAt`. */
  tracesRetentionDays?: number;
}

/** The retention marker of stored message metadata; null when the traces were not purged. */
export function readTracesPurged(metadata: unknown): { purgedAt: string; retentionDays: number | null } | null {
  const diagnostics =
    metadata && typeof metadata === 'object' && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>).diagnostics
      : null;
  if (!diagnostics || typeof diagnostics !== 'object' || Array.isArray(diagnostics)) return null;
  const { tracesPurgedAt, tracesRetentionDays } = diagnostics as Record<string, unknown>;
  if (typeof tracesPurgedAt !== 'string' || !tracesPurgedAt) return null;
  return {
    purgedAt: tracesPurgedAt,
    retentionDays: typeof tracesRetentionDays === 'number' && Number.isFinite(tracesRetentionDays) ? tracesRetentionDays : null,
  };
}

/**
 * What `deriveSignals` needs from one model call: timings and outcomes only,
 * never a prompt, a reply or an error text.
 */
export interface DiagnosticTraceSummary {
  phase: string;
  stepId?: number;
  durationMs: number;
  /** Requests made for the call when more than one. */
  attempts?: number;
  streamFallback?: 'not_streamed' | 'stream_error';
  /** The call ended with an error. */
  failed?: boolean;
  /** The call's last attempt was stopped (a time limit, or blank text only). */
  timedOut?: boolean;
  /** Requests of the call stopped because the reply went on with blank text only (DA6.2). */
  degenerateOutput?: number;
  /** The call is a node's second try after a reply that did not match its schema (DA6.2). */
  invalidOutputRetry?: boolean;
}
