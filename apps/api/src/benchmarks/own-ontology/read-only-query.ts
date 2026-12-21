/**
 * Runs a reference or final SQL of an ontology suite (BM.20, #257) on the
 * owner's warehouse: through the ontology's existing connection and
 * `runValidatedQuery` (read-only validator, dry run, then the full query with
 * the row cap pushed to the warehouse). No repair: a reference answer is the
 * owner's approved SQL and is never rewritten.
 *
 * The rows stay in memory for the comparison and are never stored, logged or
 * audited. An error raised while the statement ran is redacted
 * (`redactExecutionError`): it can quote a value it read.
 */
import type { DiscoveryService } from '../../discovery/discovery.service';
import { runValidatedQuery } from '../../data-agent/agent/utils/validated-query';
import type { ResultSet } from '../grading/types';
import { redactExecutionError } from './ontology-suite';

export interface WarehouseTarget {
  connectionId: string;
  databaseName?: string | null;
}

export interface ReadOnlyQueryResult {
  result: ResultSet | null;
  /** Null when the query ran; otherwise the (redacted) reason. */
  error: string | null;
  /** Where it stopped: the dry run (`validate`), the execution, or the row cap. */
  stage: 'validate' | 'execute' | 'row_cap' | null;
}

export async function runReadOnlyQuery(
  discovery: Pick<DiscoveryService, 'validateQuery' | 'executeQuery'>,
  target: WarehouseTarget,
  sql: string,
  maxRows: number,
): Promise<ReadOnlyQueryResult> {
  const outcome = await runValidatedQuery({
    discoveryService: discovery,
    connectionId: target.connectionId,
    databaseName: target.databaseName ?? undefined,
    sql,
    maxRows,
    repair: async () => null,
  });
  if (!outcome.ok) {
    const error = outcome.stage === 'execute' ? redactExecutionError(outcome.error) : outcome.error;
    return { result: null, error, stage: outcome.stage };
  }
  if (outcome.result.truncated) {
    return { result: null, error: `the result has more than ${maxRows} rows`, stage: 'row_cap' };
  }
  return { result: { columns: outcome.result.columns, rows: outcome.result.rows }, error: null, stage: null };
}
