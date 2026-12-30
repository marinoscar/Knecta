/**
 * QDS.9 (#675; docs/research/datasets-from-a-query.md, section 15): the full
 * examination of the datasets whose source is a query. The quick check-up ran
 * each with zero rows; this reads rows, so it proves what that cannot:
 *
 * - the query still runs when rows are read. A division by zero, or a value
 *   that no longer casts, is raised only then: a sample of the dataset is read
 *   through the checked relation, which makes the warehouse work out every
 *   field of those rows. The rows are dropped at once; only that it failed,
 *   and the engine's code, is kept;
 * - the primary key is still unique and holds no null;
 * - nothing in the query writes when it really runs. A function that writes
 *   passes the rules and a run of zero rows; the read-only session refuses it
 *   here, and nothing is written.
 *
 * Read-only: the session of `dataset-relation-session.ts`, whose every
 * statement passes the read-only validator. The sample is at most
 * `QUERY_ROW_SAMPLE` rows and a key statement at most one; no finding, log line
 * or result of this module holds the query, a row, a key value or a warehouse
 * message. A statement gets no more time than the examination has left.
 */
import { classifyWarehouseError } from '../../../../connections/drivers/warehouse-error';
import { keyStatements, primaryKeyColumns } from '../../../../semantic-models/dataset-queries/dataset-query-check';
import {
  INPUT_TOO_LARGE,
  INPUT_TYPE_NOT_SUPPORTED,
  isQueryFault,
  prepareDatasetRelation,
  relationFailureCode,
  relationFailureInput,
  withDatasetRelation,
  type RelationDiscovery,
  type RelationSource,
} from '../../../../semantic-models/sources/dataset-relation-session';
import type { DependencyIndex } from '../../dependency-index';
import { doctorSubject, type DoctorEvidence, type DoctorFindingCode, type DoctorSeverity, type RawFinding } from '../../doctor.types';
import { findingCause } from '../../fingerprint';
import { queryDatasetsOf, statementLimitMs, type QueryDatasetRead } from '../../query-dataset-reader';
import { WRITE_REFUSED } from '../query-dataset-checks';
import { aboutInput, examineElements, testedOn, type FullCheckContext, type FullCheckResult } from './examination';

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

/** Rows read from a query dataset to see that reading rows works. Never kept. */
export const QUERY_ROW_SAMPLE = 1000;
/** The query passes a run of zero rows and fails when rows are read. */
export const FAILS_ON_ROWS = 'fails_on_rows';
/** The key holds the same value twice. */
export const KEY_NOT_UNIQUE = 'key_not_unique';
/** A key column holds a null. */
export const KEY_HAS_NULLS = 'key_has_nulls';

/** Only the datasets whose query ran with zero rows, with the columns it gave. */
function datasetsToProve({ model, sources, reads }: Pick<QueryDatasetProofInput, 'model' | 'sources' | 'reads'>) {
  const ran = new Map(reads.flatMap((r) => (r.dryRun.status === 'ok' ? [[r.dataset, r.dryRun.columns] as const] : [])));
  return { ran, elements: queryDatasetsOf(model, sources).filter((d) => ran.has(d.name)) };
}

/** How many datasets `runQueryDatasetProofs` examines. */
export const countQueryDatasetProofs = (input: Pick<QueryDatasetProofInput, 'model' | 'sources' | 'reads' | 'max'>): number =>
  Math.min(input.max, datasetsToProve(input).elements.length);

export async function runQueryDatasetProofs(ctx: FullCheckContext, input: QueryDatasetProofInput): Promise<FullCheckResult> {
  const { ran, elements } = datasetsToProve(input);

  const findingOf = (dataset: string, code: DoctorFindingCode, severity: DoctorSeverity, evidence: DoctorEvidence, cause?: string): RawFinding => {
    // The cause is part of the identity: another failure under the same dataset is another finding
    const subject = doctorSubject.queryDataset(dataset, cause);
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
      const finding = (code: DoctorFindingCode, severity: DoctorSeverity, evidence: DoctorEvidence, cause?: string) =>
        findingOf(dataset.name, code, severity, { ...evidence, ...where, ...sourceKeys }, cause);

      // The rules again: the stored query is judged on every read
      // (#676: also a query over several sources, whose tables are read whole, up to the row cap)
      const prepared = prepareDatasetRelation(dataset, input.sources, { crossSource: true });
      if (!prepared.ok) return { finding: null };
      const across = prepared.crossSource !== undefined;
      const sourceKeys: DoctorEvidence = across ? { sourceKeys: [...new Set(prepared.reads.map((r) => r.sourceKey ?? '').filter(Boolean))] } : {};

      const key = primaryKeyColumns(dataset, ran.get(dataset.name) ?? []);
      // The quick check-up reports a key column that is missing; without it there is no key to prove
      const provable = key.fields.length > 0 && key.missing.length === 0 && key.columns.length > 0;
      const keyNotProven = (reason: string, about: DoctorEvidence = {}) => finding('query_key_inconclusive', 'inconclusive', { reason, ...about });

      const statementTimeoutMs = statementLimitMs(ctx.gate.deadlineAt);
      // No time left to start a statement: not checked, which the examination reports
      if (statementTimeoutMs === null) return { finding: keyNotProven('timeout') };

      let opened = false;
      /** Set once the sample was read: a failure after it is one of a key statement. */
      let rowsRead = false;
      try {
        const found = await watched.watch(() =>
          withDatasetRelation(
            input.discovery,
            prepared,
            {
              statementTimeoutMs,
              onOpened: () => (opened = true),
              ...(across ? { deadlineAt: ctx.gate.deadlineAt, signal: ctx.gate.signalOf(watched.warehouse) } : {}),
            },
            async (session) => {
            // Rows first. The session drops them: not even their number is kept here
            await session.sampleRows(QUERY_ROW_SAMPLE);
            rowsRead = true;
            if (!provable) return null;
            const statements = keyStatements(session.relation(), key.columns, session.dialect);
            const duplicates = (await session.query(statements.duplicates, 1)).rowCount > 0;
            const nulls = (await session.query(statements.nulls, 1)).rowCount > 0;
            return { duplicates, nulls };
            },
          ),
        );
        if (!found) return { finding: key.fields.length === 0 ? keyNotProven('no_primary_key') : null };
        if (!found.duplicates && !found.nulls) return { finding: null };
        const reason = found.duplicates ? KEY_NOT_UNIQUE : KEY_HAS_NULLS;
        return {
          finding: finding(
            'query_key_not_unique',
            'degraded',
            { columns: key.fields, reason, ...(found.duplicates && found.nulls ? { hasNulls: true } : {}) },
            findingCause([reason], key.fields),
          ),
        };
      } catch (error) {
        // Cut short by a limit of the examination: not checked, which the caller reports
        if (ctx.gate.signalOf(watched.warehouse).aborted) throw error;
        const code = relationFailureCode(error, !opened);
        // A session that did not open judged nothing, whatever its error looks like
        // (a failed read of a query over several sources carries its own code, exact wherever it failed)
        const reason = !across && !opened && isQueryFault(code) ? 'connection_unavailable' : code;
        const about = aboutInput(across ? relationFailureInput(error) : undefined);
        // #676: a table over the row cap; nothing was read in part, and neither the rows nor the key were judged
        if (reason === INPUT_TOO_LARGE) return { finding: keyNotProven(INPUT_TOO_LARGE, about) };
        // #676: a column that cannot be loaded exactly, or a table the login may no longer read: not judged, and said so
        if (reason === INPUT_TYPE_NOT_SUPPORTED || (across && reason === 'permission_denied')) return { finding: keyNotProven(reason, about) };
        if (reason === 'query_not_read_only') return { finding: finding('query_not_read_only', 'breaking', { reason: WRITE_REFUSED }, findingCause([WRITE_REFUSED])) };
        if (isQueryFault(reason) && !rowsRead) {
          // The same relation ran with zero rows a moment ago: it is reading rows that fails
          const { engineCode } = classifyWarehouseError(error);
          return {
            finding: finding(
              'query_dry_run_failed',
              'breaking',
              { reason: FAILS_ON_ROWS, ...(engineCode ? { engineCode } : {}), sampleRows: QUERY_ROW_SAMPLE },
              findingCause([FAILS_ON_ROWS, engineCode]),
            ),
          };
        }
        const lost = watched.lastFailure()?.class === 'connection';
        return {
          // A key statement the warehouse refuses over a query that reads rows: the key was not judged
          finding: keyNotProven(isQueryFault(reason) ? 'query_fails' : lost ? 'connection_failed' : reason, about),
          connectionFailed: lost || (!across && !opened) || reason === 'connection_unavailable',
        };
      }
    },
  });
}
