/**
 * Dry-runs the active verified queries on the warehouse (OD.10, #578). A query
 * that fails is reported by its id and stays active: nothing is stored here,
 * and no finding holds its question, its SQL or a warehouse message.
 */
import { dryRunVerifiedQuery } from '../../../verified-queries/verified-query-dry-run';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, emptyAffects, type RawFinding } from '../../doctor.types';
import type { QuerySourceDecision, QuerySourceRefusal } from '../../../verified-queries/verified-query-source';
import { connectionOfDecision } from '../../../verified-queries/verified-query-source';
import { examineElements, testedOn, type ExaminationWarehouse, type FullCheckContext, type FullCheckResult } from './examination';

export interface VerifiedQueryDryRunInput {
  /** The ontology's verified queries; only the active ones are run. `decision`: where, for a model with several sources; or why nowhere. */
  queries: readonly { id: string; sql: string; status: string; decision?: QuerySourceDecision }[];
  index: DependencyIndex;
  /** Ids of queries whose failure is known (`knownFailures`): not run, and not counted as unchecked. */
  known: ReadonlySet<string>;
  /** `ontologyDoctor.full.maxVerifiedQueries`. */
  max: number;
}

/** Why a query of a model with several sources is run on none. Its SQL is not at fault, so it is not "broken". */
const NOT_RUN: Record<QuerySourceRefusal, string> = {
  cross_source: 'verified_query_cross_source',
  ambiguous: 'source_ambiguous',
  invalid_source: 'verified_query_source_invalid',
};

export function runVerifiedQueryDryRuns(ctx: FullCheckContext, input: VerifiedQueryDryRunInput): Promise<FullCheckResult> {
  const { discovery } = ctx.warehouse;
  const placeOf = (decision: QuerySourceDecision | undefined): ExaminationWarehouse | 'source_unresolved' => {
    if (!decision) return ctx.warehouse;
    if (decision.status !== 'source') return 'source_unresolved';
    const { connectionId, databaseName, dbType } = connectionOfDecision(decision);
    return { discovery, connectionId, databaseName, databaseType: dbType, sourceKey: decision.source.key };
  };

  return examineElements(ctx, {
    layer: 'verified_queries',
    elements: input.queries.filter((q) => q.status === 'active' && !input.known.has(q.id)),
    max: input.max,
    place: ({ decision }) => placeOf(decision),
    unplaced: ({ id, decision }) => {
      const subject = doctorSubject.verifiedQuery(id);
      const refused = decision && decision.status !== 'source' ? decision : null;
      return {
        finding: {
          code: 'verified_query_dry_run_inconclusive',
          severity: 'inconclusive',
          layer: 'verified_queries',
          subject,
          concepts: input.index.conceptsOf(subject),
          affects: emptyAffects(),
          evidence: { reason: refused ? NOT_RUN[refused.status] : 'source_ambiguous', ...(refused ? { sourceKeys: refused.sourceKeys } : {}) },
        },
      };
    },
    examine: async ({ id, sql }, { client, warehouse }) => {
      const { connectionId, databaseName, databaseType: dbType } = warehouse;
      const run = await dryRunVerifiedQuery(client, { connectionId, databaseName, dbType }, sql);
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
          ...testedOn(warehouse),
        },
      };
      return { finding, connectionFailed: run.errorCode === 'connection_failed' };
    },
  });
}
