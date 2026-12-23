/**
 * Dry-runs the active verified queries on the warehouse (OD.10, #578). A query
 * that fails is reported by its id and stays active: nothing is stored here,
 * and no finding holds its question, its SQL or a warehouse message.
 */
import { dryRunVerifiedQuery } from '../../../verified-queries/verified-query-dry-run';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, emptyAffects, type RawFinding } from '../../doctor.types';
import { examineElements, type FullCheckContext, type FullCheckResult } from './examination';

export interface VerifiedQueryDryRunInput {
  /** The ontology's verified queries; only the active ones are run. */
  queries: readonly { id: string; sql: string; status: string }[];
  index: DependencyIndex;
  /** Ids of queries whose failure is known (`knownFailures`): not run, and not counted as unchecked. */
  known: ReadonlySet<string>;
  /** `ontologyDoctor.full.maxVerifiedQueries`. */
  max: number;
}

export function runVerifiedQueryDryRuns(ctx: FullCheckContext, input: VerifiedQueryDryRunInput): Promise<FullCheckResult> {
  const { connectionId, databaseName, databaseType } = ctx.warehouse;

  return examineElements(ctx, {
    layer: 'verified_queries',
    elements: input.queries.filter((q) => q.status === 'active' && !input.known.has(q.id)),
    max: input.max,
    examine: async ({ id, sql }, { client }) => {
      const run = await dryRunVerifiedQuery(client, { connectionId, databaseName, dbType: databaseType }, sql);
      if (run.outcome === 'ok') return { finding: null };
      const subject = doctorSubject.verifiedQuery(id);
      const failed = run.outcome === 'failed';
      const finding: RawFinding = {
        code: failed ? 'verified_query_dry_run_failed' : 'verified_query_dry_run_inconclusive',
        severity: failed ? 'breaking' : 'inconclusive',
        layer: 'verified_queries',
        subject,
        concepts: input.index.conceptsOf(subject),
        affects: emptyAffects(),
        evidence: {
          reason: run.outcome === 'skipped' ? 'dry_run_skipped' : (run.errorCode ?? 'query_failed'),
          ...(run.engineCode ? { engineCode: run.engineCode } : {}),
        },
      };
      return { finding, connectionFailed: run.errorCode === 'connection_failed' };
    },
  });
}
