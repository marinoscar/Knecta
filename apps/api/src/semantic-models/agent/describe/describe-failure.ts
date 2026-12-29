/**
 * Why a run has no dataset (#1370): none of its tables could be read, or the AI
 * model described none of them. Such a run ends there, a regeneration too: it
 * has nothing to put into its model. Pure.
 */
import type { RunCode } from '../../runs/run-steps';
import type { AgentStateType } from '../state';

export type DescribeFailure = Extract<RunCode, 'no_tables_read' | 'llm_key_refused' | 'llm_error' | 'no_tables_described'>;

/** The `errorMessage` of the run. */
export const DESCRIBE_FAILURE_MESSAGE: Record<DescribeFailure, string> = {
  no_tables_read: 'No table could be read from the data source',
  llm_key_refused: 'No table could be described: the AI provider refused the key',
  llm_error: 'No table could be described: the calls to the AI provider failed',
  no_tables_described: 'No table could be described: the answers of the AI model could not be used',
};

/** Null while there is a dataset, and for a run that has no table to read. */
export function describeFailure(state: Partial<Pick<AgentStateType, 'datasets' | 'selectedTables' | 'tableProfiles' | 'failedTableDetails'>>): DescribeFailure | null {
  if (state.datasets?.length) return null;
  if (!state.tableProfiles?.length) return state.selectedTables?.length ? 'no_tables_read' : null;
  const reasons = new Set((state.failedTableDetails ?? []).map((table) => table.reasonCode));
  if (reasons.has('llm_key_refused')) return 'llm_key_refused';
  return reasons.has('llm_error') ? 'llm_error' : 'no_tables_described';
}
