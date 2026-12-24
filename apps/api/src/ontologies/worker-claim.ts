/**
 * What a build (#772) and a deletion (#748) of an ontology share: the process
 * that works on one holds it by a claim token in its row and gives a sign of
 * life. Work without either has no process behind it.
 */

/** A sign of life while one batch, a count or a wait takes long. Well below `CLAIM_STALE_MS`. */
export const HEARTBEAT_INTERVAL_MS = 20_000;
/** A running row without a sign of life for this long has no process behind it. Several times the heartbeat interval. */
export const CLAIM_STALE_MS = 2 * 60_000;
/** How often an API process looks for work whose process died. */
export const ABANDONED_CHECK_INTERVAL_MS = 30_000;

/** The rows nobody works on: given back by a shutdown, or without a sign of life. */
export const abandoned = () => ({
  status: 'running' as const,
  OR: [{ claimToken: null }, { heartbeatAt: { lt: new Date(Date.now() - CLAIM_STALE_MS) } }],
});
