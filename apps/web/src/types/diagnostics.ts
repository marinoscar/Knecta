// Data Agent diagnostics (epic #514, docs/specs/DATA_AGENT.md section 17):
// the downloads of the chat owner (DIAG.3) and the administrator's export
// (DIAG.4, #518). The administrator's list is in `types/answers.ts`.

/** `shareable` is redacted; `full` is the stored record and can hold data values. */
export type DiagnosticsLevel = 'shareable' | 'full';

/** `jsonl` only where several answers are downloaded (a chat, an export). */
export type DiagnosticsFormat = 'json' | 'jsonl' | 'md';

/** Derived signals of an answer (`metadata.diagnostics.signals[].code`). */
export type DiagnosticsSignalCode =
  | 'repair_used'
  | 'fallback_taken'
  | 'stream_fallback'
  | 'llm_retry'
  | 'llm_timeout'
  | 'degenerate_output'
  | 'slow_call'
  | 'result_truncated'
  | 'guard_fired'
  | 'check_inconclusive'
  | 'clarification_asked'
  | 'cannot_answer'
  | 'budget_exhausted'
  | 'submit_rejected';

export type DiagnosticsOutcome = 'answer' | 'clarification' | 'cannot_answer' | 'error' | 'stopped';
export type DiagnosticsMode = 'standard' | 'deep_research';
export type DiagnosticsRating = 'up' | 'down';

/** The filters of the administrator's export, and of the Answers list. Dates are days of `timeZone`, `YYYY-MM-DD`, both included; `from` can be an instant (ISO 8601) in the diagnostics export. */
export interface DiagnosticsFilters {
  from?: string;
  to?: string;
  /** The zone `from` and `to` are days of; without it, the display zone. */
  timeZone?: string;
  outcome?: DiagnosticsOutcome;
  mode?: DiagnosticsMode;
  rating?: DiagnosticsRating;
  signal?: string;
  userId?: string;
}

/** A downloaded diagnostics file. */
export interface DiagnosticsFile {
  blob: Blob;
  filename: string;
  /** `X-Diagnostics-Truncated`: the export held only the newest answers. */
  truncated: boolean;
  /** `X-Diagnostics-Count`: answers in the file; null when the header is absent. */
  count: number | null;
  /** `X-Diagnostics-Total`: answers that match the filters; null when the header is absent. */
  total: number | null;
}
