/**
 * What a build (#772) and a deletion (#748) of an ontology share: the process
 * that works on one holds it by a claim token in its row and gives a sign of
 * life. Work without either has no process behind it.
 */

import { CLAIM_STALE_MS } from '../common/jobs/job-timing';

export { ABANDONED_CHECK_INTERVAL_MS, CLAIM_STALE_MS, HEARTBEAT_INTERVAL_MS } from '../common/jobs/job-timing';

/** The rows nobody works on: given back by a shutdown, or without a sign of life. */
export const abandoned = () => ({
  status: 'running' as const,
  OR: [{ claimToken: null }, { heartbeatAt: { lt: new Date(Date.now() - CLAIM_STALE_MS) } }],
});
