import type { EmptyResultProbeInfo } from '../types';

/**
 * The text of the empty-result probe's outcome (DA3.2), shared by the
 * `empty_result_probe` verification check and `buildResultCaveats`, so the
 * caveat and the check finding are the same line and appear once.
 *
 * Column names only, except for a kept repair: its caveat names the change
 * ("Filter status = 'Shipped' matched no rows; used 'shipped'"), which the
 * user must see. It lives in message metadata and the Explainer prompt only,
 * never in a log.
 */
export function emptyResultProbeMessage(info: EmptyResultProbeInfo): string {
  switch (info.outcome) {
    case 'repaired': {
      const changes = (info.changes ?? []).map((c) => `Filter ${c.column} ${c.operator} ${c.from} matched no rows; used ${c.to}`);
      return `${changes.join('; ')}.`;
    }
    case 'genuine_empty':
      return 'No rows: every filter matches rows on its own, the combination does not.';
    case 'unmatched':
      return (
        `No rows: the filter on ${info.unmatched.join(', ')} matches no rows on its own, so the empty result may come from ` +
        `the filter value rather than missing data${info.reason ? ` (${info.reason})` : ''}.`
      );
    case 'inconclusive':
    default:
      return `No rows; the filters could not all be checked one by one${info.reason ? ` (${info.reason})` : ''}.`;
  }
}

/** The caveat line for a step (prefixed like the code check messages). */
export function emptyResultProbeCaveat(stepId: number, info: EmptyResultProbeInfo): string {
  return `Step ${stepId}: ${emptyResultProbeMessage(info)}`;
}
