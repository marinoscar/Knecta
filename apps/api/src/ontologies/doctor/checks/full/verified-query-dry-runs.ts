/**
 * Dry-runs the active verified queries on the warehouse (OD.10, #578). A query
 * that fails is reported by its id and stays active: nothing is stored here,
 * and no finding holds its question, its SQL or a warehouse message.
 *
 * A query of a model with query datasets (#675) is sent as the Data Agent and
 * the validate route send it (#674): `discoveryOverModel` puts the checked
 * query of each dataset it reads in front, the read-only validator reads the
 * final statement, and the statement is dry-run only. What refuses it is
 * reported by its code: never by the sentence of the refusal, which names
 * tables.
 */
import {
  DATASET_NAME_REDEFINED,
  DATASET_REFERENCE_NOT_SUPPORTED,
  QUERY_DATASET_ENGINE_NOT_SUPPORTED,
  QUERY_DATASET_FAILS,
  QUERY_DATASET_OTHER_CONNECTION,
  STATEMENT_NOT_READ,
  TABLE_NOT_A_DATASET,
  type StatementRefusalCode,
  type StatementSource,
} from '../../../../semantic-models/sources/dataset-statement';
import { discoveryOverModel } from '../../../sources/load-query-datasets';
import { dryRunVerifiedQuery } from '../../../verified-queries/verified-query-dry-run';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, emptyAffects, type DoctorEvidence, type RawFinding } from '../../doctor.types';
import type { QuerySourceDecision, QuerySourceRefusal } from '../../../verified-queries/verified-query-source';
import { connectionOfDecision } from '../../../verified-queries/verified-query-source';
import { doctorReason, firstNames } from '../check-helpers';
import { examineElements, testedOn, type ExaminationWarehouse, type FullCheckContext, type FullCheckResult } from './examination';

export interface VerifiedQueryDryRunInput {
  /** The ontology's verified queries; only the active ones are run. `decision`: where, for a model with several sources; or why nowhere. */
  queries: readonly { id: string; sql: string; status: string; decision?: QuerySourceDecision }[];
  index: DependencyIndex;
  /**
   * The stored document and its sources (#675): with a query dataset in the model, each statement
   * is sent with the checked query of the datasets it reads in front, and reads datasets only.
   * Absent, or a model without a query dataset: every statement is sent as written.
   */
  model?: unknown;
  sources?: readonly StatementSource[];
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

/** The query of a dataset the statement reads fails on the warehouse: the dataset is at fault, not the SQL of the verified query. */
export const QUERY_DATASET_FAILS_REASON = 'query_dataset_fails';

/**
 * A refusal of the statement as a statement over query datasets. `failed`: it can no longer be
 * validated, here or by the validate route, which a rebuild follows by disabling it. Otherwise
 * nothing judged it. A code that is not listed keeps its own name, in lower case, and is not judged.
 */
const REFUSALS: Partial<Record<StatementRefusalCode, { failed: boolean; reason: string }>> = {
  [TABLE_NOT_A_DATASET]: { failed: true, reason: 'table_not_a_dataset' },
  [STATEMENT_NOT_READ]: { failed: true, reason: 'statement_not_read' },
  [DATASET_REFERENCE_NOT_SUPPORTED]: { failed: true, reason: 'dataset_reference_not_supported' },
  [DATASET_NAME_REDEFINED]: { failed: true, reason: 'dataset_name_redefined' },
  [QUERY_DATASET_FAILS]: { failed: true, reason: QUERY_DATASET_FAILS_REASON },
  [QUERY_DATASET_OTHER_CONNECTION]: { failed: false, reason: 'verified_query_cross_source' },
  [QUERY_DATASET_ENGINE_NOT_SUPPORTED]: { failed: false, reason: 'unsupported_engine' },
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
    examine: async ({ id, sql }, watched) => {
      const { warehouse } = watched;
      const { connectionId, databaseName, databaseType: dbType } = warehouse;
      // The watched client is the one wrapped: the gate sees what the warehouse answered, before it is reduced
      const client = input.model === undefined ? watched.client : discoveryOverModel(watched.client, input.model, input.sources ?? []);
      const run = await dryRunVerifiedQuery(client, { connectionId, databaseName, dbType }, sql);
      if (run.outcome === 'ok') return { finding: null };
      const subject = doctorSubject.verifiedQuery(id);
      const finding = (failed: boolean, evidence: DoctorEvidence): RawFinding => ({
        code: failed ? 'verified_query_dry_run_failed' : 'verified_query_dry_run_inconclusive',
        severity: failed ? 'breaking' : 'inconclusive',
        layer: 'verified_queries',
        subject,
        concepts: input.index.conceptsOf(subject),
        affects: emptyAffects(),
        evidence: { ...evidence, ...testedOn(warehouse) },
      });
      if (run.refusal) {
        const { code, datasets } = run.refusal;
        const refusal = REFUSALS[code] ?? { failed: false, reason: doctorReason(code) };
        // The engine's code of a dataset query that fails is that of the statement last sent
        const engineCode = code === QUERY_DATASET_FAILS ? watched.lastFailure()?.engineCode : undefined;
        return {
          finding: finding(refusal.failed, {
            reason: refusal.reason,
            ...(datasets.length > 0 ? { datasets: firstNames(datasets) } : {}),
            ...(engineCode ? { engineCode: String(engineCode) } : {}),
          }),
        };
      }
      return {
        finding: finding(run.outcome === 'failed', {
          reason: run.outcome === 'skipped' ? 'dry_run_skipped' : (run.errorCode ?? 'query_failed'),
          ...(run.engineCode ? { engineCode: run.engineCode } : {}),
        }),
        connectionFailed: run.errorCode === 'connection_failed',
      };
    },
  });
}
