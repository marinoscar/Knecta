/**
 * QDS.9 (#675; docs/research/datasets-from-a-query.md, section 15): the full
 * examination of the datasets whose source is a query. The quick check-up ran
 * each with zero rows; this reads rows, so it proves what that cannot:
 *
 * - the primary key is still unique and holds no null;
 * - nothing in the query writes when it really runs. A function that writes
 *   passes the rules and a run of zero rows; the read-only session refuses it
 *   here, and nothing is written.
 *
 * Read-only: the session of `dataset-relation-session.ts`, whose every
 * statement passes the read-only validator. Each statement reads at most one
 * row, and no finding holds the query, a key value or a warehouse message.
 */
import { keyStatements, primaryKeyColumns } from '../../../../semantic-models/dataset-queries/dataset-query-check';
import {
  isQueryFault,
  prepareDatasetRelation,
  relationFailureCode,
  withDatasetRelation,
  type RelationDiscovery,
  type RelationSource,
} from '../../../../semantic-models/sources/dataset-relation-session';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, type DoctorEvidence, type DoctorFindingCode, type DoctorSeverity, type RawFinding } from '../../doctor.types';
import { QUERY_DRY_RUN_TIMEOUT_MS, queryDatasetsOf, type QueryDatasetRead } from '../../query-dataset-reader';
import { WRITE_REFUSED } from '../query-dataset-checks';
import { examineElements, testedOn, type FullCheckContext, type FullCheckResult } from './examination';

export interface QueryDatasetProofInput {
  /** The stored document; never changed. */
  model: unknown;
  sources: readonly RelationSource[];
  /** What the quick stages read: only a query that ran with zero rows is examined. */
  reads: readonly QueryDatasetRead[];
  index: DependencyIndex;
  /** Opens the read-only session (`DiscoveryService`). */
  discovery: RelationDiscovery;
  /** `ontologyDoctor.quick.maxQueryDatasets`. */
  max: number;
}

/** The key holds the same value twice. */
export const KEY_NOT_UNIQUE = 'key_not_unique';
/** A key column holds a null. */
export const KEY_HAS_NULLS = 'key_has_nulls';

export async function runQueryDatasetProofs(ctx: FullCheckContext, input: QueryDatasetProofInput): Promise<FullCheckResult> {
  const ran = new Map(input.reads.flatMap((r) => (r.dryRun.status === 'ok' ? [[r.dataset, r.dryRun.columns] as const] : [])));
  const elements = queryDatasetsOf(input.model, input.sources).filter((d) => ran.has(d.name));

  const findingOf = (dataset: string, code: DoctorFindingCode, severity: DoctorSeverity, evidence: DoctorEvidence): RawFinding => {
    const subject = doctorSubject.dataset(dataset);
    return {
      code,
      severity,
      layer: 'semantic_model',
      subject,
      concepts: input.index.conceptsOf(subject),
      // A key that repeats breaks nothing by itself; a query that writes breaks all that stands on it
      affects: input.index.impactOfDataset(dataset),
      evidence,
    };
  };

  return examineElements(ctx, {
    layer: 'semantic_model',
    elements,
    max: input.max,
    place: (dataset) => ctx.warehouseOf?.(dataset.name) ?? (ctx.warehouseOf ? 'source_unresolved' : ctx.warehouse),
    unplaced: (dataset) => ({ finding: findingOf(dataset.name, 'query_key_inconclusive', 'inconclusive', { reason: 'source_unresolved' }) }),
    examine: async (dataset, watched) => {
      const where = testedOn(watched.warehouse);
      const finding = (code: DoctorFindingCode, severity: DoctorSeverity, evidence: DoctorEvidence) =>
        findingOf(dataset.name, code, severity, { ...evidence, ...where });

      const key = primaryKeyColumns(dataset, ran.get(dataset.name) ?? []);
      if (key.fields.length === 0) return { finding: finding('query_key_inconclusive', 'inconclusive', { reason: 'no_primary_key' }) };
      // The quick check-up reports the missing column; without it there is no key to prove
      if (key.missing.length > 0 || key.columns.length === 0) return { finding: null };

      // The rules again: the stored query is judged on every read
      const prepared = prepareDatasetRelation(dataset, input.sources);
      if (!prepared.ok) return { finding: null };

      try {
        const found = await watched.watch(() =>
          withDatasetRelation(input.discovery, prepared, { statementTimeoutMs: QUERY_DRY_RUN_TIMEOUT_MS }, async (session) => {
            const statements = keyStatements(session.relation(), key.columns);
            const duplicates = (await session.query(statements.duplicates, 1)).rowCount > 0;
            const nulls = (await session.query(statements.nulls, 1)).rowCount > 0;
            return { duplicates, nulls };
          }),
        );
        if (!found.duplicates && !found.nulls) return { finding: null };
        return {
          finding: finding('query_key_not_unique', 'degraded', {
            columns: key.fields,
            reason: found.duplicates ? KEY_NOT_UNIQUE : KEY_HAS_NULLS,
            ...(found.duplicates && found.nulls ? { hasNulls: true } : {}),
          }),
        };
      } catch (error) {
        // Cut short by a limit of the examination: not checked, which the caller reports
        if (ctx.gate.signalOf(watched.warehouse).aborted) throw error;
        const reason = relationFailureCode(error);
        if (reason === 'query_not_read_only') return { finding: finding('query_not_read_only', 'breaking', { reason: WRITE_REFUSED }) };
        const connectionFailed = watched.lastFailure()?.class === 'connection';
        return {
          // A statement the warehouse refuses now ran with zero rows a moment ago: the key was not judged
          finding: finding('query_key_inconclusive', 'inconclusive', { reason: isQueryFault(reason) ? 'query_fails' : connectionFailed ? 'connection_failed' : reason }),
          connectionFailed,
        };
      }
    },
  });
}
