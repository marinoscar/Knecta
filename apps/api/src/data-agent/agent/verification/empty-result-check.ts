import type { EmptyResultProbeInfo } from '../types';
import type { CodeCheckResult } from './checks';
import { emptyResultProbeMessage } from '../utils/empty-result-caveat';

/**
 * The `empty_result_probe` code check (DA3.2). Reads the outcome the Executor
 * recorded on the step result; no warehouse or LLM call.
 *
 * - `ok`: every filter matches rows on its own (a genuine empty intersection)
 * - `finding`: a filter matched nothing (repaired, or not repaired)
 * - `not_applicable`: the filters could not all be checked (inconclusive; never reported as passed)
 */
export function checkEmptyResultProbe(info: EmptyResultProbeInfo): CodeCheckResult {
  const message = emptyResultProbeMessage(info);
  const outcome: CodeCheckResult['outcome'] =
    info.outcome === 'genuine_empty' ? 'ok' : info.outcome === 'inconclusive' ? 'not_applicable' : 'finding';
  return { name: 'empty_result_probe', outcome, passed: true, message };
}
