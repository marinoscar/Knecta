/**
 * Outcome of the last assistant message of a chat (HOME.2, #399; reused by #405).
 *
 * Built from the message's `status` and `metadata` only, never from its text:
 * the function does not accept the message content.
 *
 * Status values written by the Data Agent today (`DataAgentService`):
 * - `generating`: the placeholder created with the user message, until the run ends
 * - `complete`: an answer, a "cannot answer" (`metadata.cannotAnswer`), or the
 *   "no datasets" end (`metadata.error = 'no_datasets'`)
 * - `clarification_needed`: the agent asked questions (`metadata.clarificationQuestions`)
 * - `cancelled`: the owner stopped it (#817)
 * - `failed`: planning failed or the run threw (`metadata.error`)
 */

export type LastAnswerStatus = 'running' | 'answered' | 'cannot_answer' | 'clarification' | 'failed' | 'stopped';
export type LastAnswerMode = 'standard' | 'deep_research';

export interface LastAnswer {
  status: LastAnswerStatus;
  mode: LastAnswerMode;
  /** True only when the metadata records that a verified query was used (`verifiedQueryUsed`). */
  verified: boolean;
  /** Number of caveats recorded in the metadata (`caveats`). */
  caveatCount: number;
}

/** The fields of a message this function reads: never `content`. */
export interface LastAnswerSource {
  status: string | null | undefined;
  metadata: unknown;
}

/** Message statuses of a run that has not ended. */
const RUNNING_STATUSES = new Set(['generating', 'pending', 'streaming']);
/** `metadata.error` codes that mean the ontology could not answer, not that the run broke. */
const CANNOT_ANSWER_ERRORS = new Set(['no_datasets']);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * `deep_research` only when the metadata marks a research run (epic #333):
 * `metadata.mode === 'deep_research'` or a `metadata.research` object. #348
 * writes `mode` at every stage of a research message: `{ mode }` when it is
 * created, `{ claimed: true, mode }` while the stream runs it (status
 * `generating`, so `running`), and `mode` with `research` once it ends (also on
 * a failure). A Standard message has no `mode`, so `standard`.
 */
function modeOf(meta: Record<string, unknown>): LastAnswerMode {
  if (meta.mode === 'deep_research') return 'deep_research';
  const research = meta.research;
  if (research && typeof research === 'object') return 'deep_research';
  return 'standard';
}

function statusOf(status: string, meta: Record<string, unknown>): LastAnswerStatus {
  if (RUNNING_STATUSES.has(status)) return 'running';
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'stopped';
  if (status === 'clarification_needed') return 'clarification';
  if (status === 'complete') {
    if (meta.cannotAnswer && typeof meta.cannotAnswer === 'object') return 'cannot_answer';
    if (typeof meta.error === 'string') return CANNOT_ANSWER_ERRORS.has(meta.error) ? 'cannot_answer' : 'failed';
    return 'answered';
  }
  // An unknown status is never shown as an answer.
  return 'failed';
}

/**
 * Derive the outcome of the last assistant message. `null` when there is no
 * such message (a chat with no answer yet).
 */
export function deriveLastAnswer(message: LastAnswerSource | null | undefined): LastAnswer | null {
  if (!message) return null;
  const meta = asRecord(message.metadata);
  const status = statusOf(String(message.status ?? ''), meta);
  const verifiedUsed = meta.verifiedQueryUsed;
  const verified =
    status === 'answered' &&
    !!verifiedUsed &&
    typeof verifiedUsed === 'object' &&
    typeof (verifiedUsed as Record<string, unknown>).id === 'string';
  const caveatCount = Array.isArray(meta.caveats) ? meta.caveats.length : 0;
  return { status, mode: modeOf(meta), verified, caveatCount };
}
