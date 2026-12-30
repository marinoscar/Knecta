/** Timing of work that runs in an API process and outlives a request: ontology builds and deletions, semantic model runs, answers, imports. */

/** A sign of life while one batch, a count or a wait takes long. Well below `CLAIM_STALE_MS`. */
export const HEARTBEAT_INTERVAL_MS = 20_000;
/** A running row without a sign of life for this long has no process behind it. Several times the heartbeat interval. */
export const CLAIM_STALE_MS = 2 * 60_000;
/** How often an API process looks for work whose process died. */
export const ABANDONED_CHECK_INTERVAL_MS = 30_000;
/** Work that was asked for and never started within this time is not going to start: its request never came. */
export const NOT_STARTED_STALE_MS = 10 * 60_000;
/**
 * A running row that never had a heartbeat was started by a version without
 * one (#819). Its process can still be alive while an upgrade rolls out, so it
 * is ended only after a time no healthy one stays silent for.
 */
export const NO_HEARTBEAT_STALE_MS = 60 * 60_000;

/**
 * Answers of the Data Agent have their own, shorter timing (#1405): someone is
 * waiting, so one whose process died shows as interrupted within 30 seconds
 * (at most `ANSWER_STALE_MS` of silence plus `ANSWER_SWEEP_INTERVAL_MS`). The
 * gap between the interval and the limit is what a living process may stall,
 * by a busy event loop or a slow database, without losing an answer.
 */
export const ANSWER_HEARTBEAT_INTERVAL_MS = 5_000;
export const ANSWER_STALE_MS = 20_000;
export const ANSWER_SWEEP_INTERVAL_MS = 5_000;

export const ago = (ms: number): Date => new Date(Date.now() - ms);
