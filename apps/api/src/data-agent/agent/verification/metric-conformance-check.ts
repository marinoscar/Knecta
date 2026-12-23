import type { VerificationCheck } from '../types';
import type { MetricConformanceOutcome } from '../evidence/types';
import { metricNotAppliedCaveat, sqlAnalysisReasonText } from '../utils/result-caveats';

/** Name of the check, in the verification report and in the evidence receipt. */
export const METRIC_CONFORMANCE_CHECK = 'metric_conformance';

/**
 * The metric conformance outcome as a code check (#564). It never fails the
 * report: a metric computed differently from its definition is a `finding`,
 * and an outcome that could not be decided is `not_applicable`.
 */
export function metricConformanceCheck(outcome: MetricConformanceOutcome): VerificationCheck {
  const check = (result: 'ok' | 'finding' | 'not_applicable', message: string): VerificationCheck => ({
    name: METRIC_CONFORMANCE_CHECK,
    outcome: result,
    passed: true,
    source: 'code',
    message,
  });
  if (!outcome.checked) {
    return check('not_applicable', `Whether the defined metrics were applied could not be checked: ${sqlAnalysisReasonText(outcome.reason)}.`);
  }
  if (outcome.adapted.length > 0) return check('finding', outcome.adapted.map(metricNotAppliedCaveat).join(' '));
  if (outcome.verbatim === 0) return check('not_applicable', 'The queries neither apply nor name a defined metric.');
  return check('ok', `${outcome.verbatim} defined metric(s) applied as defined.`);
}
