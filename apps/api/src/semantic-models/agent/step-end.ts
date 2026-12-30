import { METRICS_NOT_IN_SCOPE } from '../regeneration/regeneration-graph';
import { describeFailure } from './describe/describe-failure';
import { DOMAINS_SKIPPED } from './nodes/suggest-domains';
import type { RunPhaseStatus } from './report/run-report';
import type { StepEnd } from './run-progress';
import type { AgentStateType } from './state';

const DONE: StepEnd = { state: 'done' };
const failed = (code: Extract<StepEnd, { code: unknown }>['code']): StepEnd => ({ state: 'failed', code });
/** A step that a setting switches off, or that found nothing to do. */
const skipped = (switchedOff: boolean): StepEnd => ({ state: 'skipped', code: switchedOff ? 'switched_off' : 'nothing_to_do' });

/**
 * How the step of a node ended (#821), from the status of its phase; null when
 * a later node goes on with the step. Pure.
 */
export function stepEnd(
  node: string,
  status: RunPhaseStatus,
  state: AgentStateType,
  out: Record<string, any>,
  settings: { crossSource: { enabled: boolean; maxCandidates: number }; evidence: { enabled: boolean } },
): StepEnd | null {
  switch (node) {
    case 'read_context':
      return status === 'skipped' ? skipped(false) : DONE;
    case 'profile_tables':
      return status === 'failed' ? failed('no_tables_read') : DONE;
    case 'collect_evidence':
      return status === 'skipped' ? skipped(!settings.evidence.enabled) : DONE;
    case 'describe_datasets':
      if (status !== 'failed') return DONE;
      return (state.tableProfiles ?? []).length === 0 ? skipped(false) : failed(describeFailure({ ...state, ...out }) ?? 'no_tables_described');
    case 'prove_relationships':
      if (out.relationshipDetail?.proofEnabled === false) return skipped(true);
      return status === 'skipped' && state.datasets.length < 2 ? skipped(false) : DONE;
    case 'cross_source_relationships':
      return status === 'skipped' ? skipped(!settings.crossSource.enabled || settings.crossSource.maxCandidates < 1) : DONE;
    case 'suggest_domains':
      if (status === 'failed') return failed('llm_error');
      return status === 'skipped' ? skipped(out.domainProposal?.report?.skippedReason === DOMAINS_SKIPPED.disabled) : DONE;
    case 'propose_metrics': {
      if (status === 'failed') return failed('llm_error');
      if (status !== 'skipped') return null;
      const reason = out.metricsProposal?.reason;
      return reason === METRICS_NOT_IN_SCOPE ? { state: 'skipped', code: 'not_requested' } : skipped(reason === 'max_per_model_zero');
    }
    case 'check_metrics':
      return DONE;
    default:
      return null;
  }
}
