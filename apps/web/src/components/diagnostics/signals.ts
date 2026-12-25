// Words for the diagnostics codes (docs/specs/DATA_AGENT.md section 17).
import type { DiagnosticsFormat, DiagnosticsMode, DiagnosticsOutcome, DiagnosticsSignalCode } from '../../types/diagnostics';

export const SIGNAL_LABELS: Record<DiagnosticsSignalCode, string> = {
  repair_used: 'Query repaired',
  fallback_taken: 'Fallback taken',
  stream_fallback: 'Streaming fallback',
  llm_retry: 'Model call retried',
  llm_timeout: 'Model call timed out',
  degenerate_output: 'Model stopped making progress',
  slow_call: 'Slow model call',
  result_truncated: 'Result truncated',
  guard_fired: 'Guard fired',
  check_inconclusive: 'Check inconclusive',
  clarification_asked: 'Asked for clarification',
  cannot_answer: 'Could not answer',
  budget_exhausted: 'Budget used up',
  submit_rejected: 'Statement not accepted',
};

export const SIGNAL_CODES = Object.keys(SIGNAL_LABELS) as DiagnosticsSignalCode[];

/** The label of a signal; a code this build does not know reads as words ("new_code" → "New code"). */
export function signalLabel(code: string): string {
  const known = SIGNAL_LABELS[code as DiagnosticsSignalCode];
  if (known) return known;
  const words = code.replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : code;
}

export const OUTCOME_LABELS: Record<DiagnosticsOutcome, string> = {
  answer: 'Answered',
  clarification: 'Asked for clarification',
  cannot_answer: 'Could not answer',
  error: 'Failed',
  stopped: 'Stopped',
};

export const MODE_LABELS: Record<DiagnosticsMode, string> = {
  standard: 'Standard',
  deep_research: 'Deep research',
};

export const FORMAT_LABELS: Record<DiagnosticsFormat, string> = {
  json: 'JSON',
  jsonl: 'JSON Lines',
  md: 'Markdown',
};
