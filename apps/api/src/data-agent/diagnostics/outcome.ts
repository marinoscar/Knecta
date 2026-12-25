/**
 * The outcome and the mode of a finished assistant message, from its status
 * and metadata (epic #514). Pure: the bundle builder and the administrator
 * list (#518) both use these, and the list's SQL filter mirrors them
 * (`admin-diagnostics.sql.ts`); change the three together.
 */

export const DIAGNOSTIC_OUTCOMES = ['answer', 'clarification', 'cannot_answer', 'error', 'stopped'] as const;
export type DiagnosticOutcome = (typeof DIAGNOSTIC_OUTCOMES)[number];

export const DIAGNOSTIC_MODES = ['standard', 'deep_research'] as const;
export type DiagnosticMode = (typeof DIAGNOSTIC_MODES)[number];

/** What the derivations read: the values themselves or, for the list, whether each is set. */
export interface OutcomeMetadata {
  cannotAnswer?: unknown;
  error?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * `failed` is an error, `cancelled` (the owner stopped it, #817) is stopped
 * and `clarification_needed` a clarification, whatever
 * the metadata says; then a recorded `cannotAnswer` wins over a recorded
 * `error`; anything else is an answer.
 */
export function deriveOutcome(status: string, metadata: OutcomeMetadata | null | undefined): DiagnosticOutcome {
  if (status === 'failed') return 'error';
  if (status === 'cancelled') return 'stopped';
  if (status === 'clarification_needed') return 'clarification';
  if (metadata?.cannotAnswer) return 'cannot_answer';
  if (metadata?.error) return 'error';
  return 'answer';
}

/** Deep research when the metadata says so or holds a research record. */
export function deriveMode(metadata: { mode?: unknown; research?: unknown } | null | undefined): DiagnosticMode {
  return metadata?.mode === 'deep_research' || asRecord(metadata?.research) ? 'deep_research' : 'standard';
}
