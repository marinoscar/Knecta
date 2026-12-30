import { Injectable, Logger } from '@nestjs/common';
import type { PersonActor } from '../../access/access-actor';
import { classifyWarehouseError } from '../../connections/drivers/warehouse-error';
import type { DatasetQueryTestBody } from '../dto/dataset-query-test.dto';
import { datasetRelationSql } from '../sources/dataset-query';
import { statedSourceKeys } from '../sources/dataset-source';
import type { ChosenSource } from '../sources/source-choice';
import {
  QUERY_REASON,
  checkOfInspection,
  compareFieldsWithResult,
  fieldsWithoutColumn,
  keyStatements,
  primaryKeyColumns,
  type DatasetQueryInspection,
  type QueryDatasetCheck,
  type QueryResultColumn,
} from './dataset-query-check';
import { TEST_PROBLEM_CODES, inconclusiveCode, isWriteRefusal, type DatasetQueryTestProblem, type DatasetQueryTestResponse } from './dataset-query-test';
import { DatasetQueryTestService, type InspectionContext, type InspectionStatement } from './dataset-query-test.service';

type Obj = Record<string, any>;

/** What the read-only rules say about the query of a dataset. Nothing connected. */
export interface QueryRules {
  ok: boolean;
  /** Why not: `QUERY_NOT_READ_ONLY`, or `QUERY_TABLE_NOT_FOUND` when only a table rule is broken. */
  code: string | null;
  /** Codes, positions and table names of the query: never its text. */
  problems: DatasetQueryTestProblem[];
  /** The source the query reads. */
  sourceKeys: string[];
  /** #1325: why the tables cannot be told although no rule is broken (`database_unknown`), or null. */
  open: string | null;
}

/** The columns of a query's result, or why they cannot be told. */
export type QueryColumns =
  | { status: 'found'; columns: QueryResultColumn[]; sourceKeys: string[] }
  | { status: 'failed' | 'inconclusive'; reasonCode: string; problems: DatasetQueryTestProblem[] };

/** What a new query does to the fields of the stored dataset it replaces. */
export type QueryFieldChanges =
  | {
      status: 'found';
      /** Fields of the new fragment whose column is not in the result. */
      dropped: string[];
      /** Stored fields the fragment leaves out whose column is not in the result: they may go. */
      removable: string[];
    }
  | { status: 'failed' | 'inconclusive'; reasonCode: string; problems: DatasetQueryTestProblem[] };

/**
 * #670: the check of a dataset whose source is a query, for the authoring
 * routes. Every statement goes through the session of the test service
 * (#669): the read-only rules before any connection, the drivers' validator
 * and the engine's read-only session, each under `testTimeoutSeconds`. No
 * statement reaches a warehouse another way.
 *
 * Steps: the rules; the tables in the live catalog; a zero-row run; every
 * field's column in the result, with a type that fits; the primary key without
 * a duplicate and without a null (one row read each). A step that cannot run
 * is `inconclusive`, never a pass. Nothing is stored and nothing is audited
 * here. Logs hold ids, codes and counts: never the query or a value.
 *
 * `scope` (#1325) is the source a request chose, with the sources the model
 * would then have: code resolves it, and no body carries one.
 *
 * Only a person's authoring request reaches this service: no MCP tool and no
 * Data Agent code (`test/architecture/semantic-model-authoring.spec.ts`).
 */
@Injectable()
export class DatasetQueryCheckService {
  private readonly logger = new Logger(DatasetQueryCheckService.name);

  constructor(private readonly tester: DatasetQueryTestService) {}

  /** Counts one request against the limit of the query test (20 per user per minute). */
  async checkRateLimit(userId: string): Promise<void> {
    await this.tester.checkRateLimit(userId);
  }

  /** 403 `QUERY_DATASETS_DISABLED` while datasets from a query are switched off. */
  assertEnabled(): Promise<void> {
    return this.tester.assertEnabled();
  }

  /** The test of #669, run on the server for a create: its result is never taken from the client. */
  test(modelId: string, body: DatasetQueryTestBody, person: PersonActor, scope?: ChosenSource | null): Promise<DatasetQueryTestResponse> {
    return this.tester.test(modelId, body, person, scope);
  }

  /** The read-only rules alone: no connection is opened. 403 `QUERY_DATASETS_DISABLED` when switched off. */
  async rules(modelId: string, dataset: Obj, scope?: ChosenSource | null): Promise<QueryRules> {
    const inspection = await this.tester.inspect(modelId, this.bodyOf(dataset), { rulesOnly: true, scope });
    const refused = checkOfInspection({ ...inspection, status: 'passed' });
    return {
      ok: refused === null,
      code: refused?.reasonCode ?? null,
      problems: inspection.problems,
      sourceKeys: inspection.sourceKeys,
      open: inspection.checks.find((c) => c.outcome === 'inconclusive')?.code ?? null,
    };
  }

  /** The columns of the query's result, by a zero-row run. */
  async columns(modelId: string, dataset: Obj): Promise<QueryColumns> {
    const inspection = await this.tester.inspect(modelId, this.bodyOf(dataset));
    const refused = checkOfInspection(inspection);
    if (refused) return { status: refused.status === 'failed' ? 'failed' : 'inconclusive', reasonCode: refused.reasonCode!, problems: inspection.problems };
    return { status: 'found', columns: inspection.columns, sourceKeys: inspection.sourceKeys };
  }

  /** Which fields lose their column when `fragment` replaces `stored` with another query. */
  async fieldChanges(modelId: string, stored: Obj, fragment: Obj): Promise<QueryFieldChanges> {
    const result = await this.columns(modelId, fragment);
    if (result.status !== 'found') return result;
    const kept = new Set((Array.isArray(fragment.fields) ? fragment.fields : []).map((f: Obj) => f?.name));
    return {
      status: 'found',
      dropped: fieldsWithoutColumn(fragment, result.columns),
      removable: fieldsWithoutColumn(stored, result.columns).filter((name) => !kept.has(name)),
    };
  }

  /** The whole check of a query dataset (section 8.4). */
  async check(modelId: string, dataset: Obj, scope?: ChosenSource | null): Promise<QueryDatasetCheck> {
    let inSession: QueryDatasetCheck | null = null;
    const inspection: DatasetQueryInspection = await this.tester.inspect(modelId, this.bodyOf(dataset), {
      scope,
      withSession: async (run, columns, context) => {
        inSession = await this.fieldsAndKey(dataset, columns, run, context);
      },
    });
    const refused = checkOfInspection(inspection);
    const result: QueryDatasetCheck =
      refused ?? inSession ?? { status: 'inconclusive', reasonCode: 'not_run', evidence: {} };
    this.logger.log(`Model ${modelId}: query dataset check ${result.status}${result.reasonCode ? ` ${result.reasonCode}` : ''}`);
    return result.status === 'passed' ? { ...result, evidence: { ...result.evidence, readOnlySession: inspection.readOnlySession } } : result;
  }

  private bodyOf(dataset: Obj): DatasetQueryTestBody {
    const keys = statedSourceKeys(dataset);
    return { sql: String(dataset.source ?? ''), ...(keys.length > 0 ? { sourceKeys: keys } : {}) };
  }

  /** The steps after the zero-row run: fields against the result, then the key, in the session of the inspection. */
  private async fieldsAndKey(
    dataset: Obj,
    columns: readonly QueryResultColumn[],
    run: InspectionStatement,
    context: InspectionContext,
  ): Promise<QueryDatasetCheck> {
    const found = compareFieldsWithResult(dataset, columns);
    const evidence: Obj = { fields: found.fields, computedFields: found.computedFields, resultColumns: columns.length };
    if (found.missingColumns.length > 0) {
      return { status: 'failed', reasonCode: QUERY_REASON.columnMissing, evidence: { ...evidence, missingColumns: found.missingColumns } };
    }
    if (found.mismatched.length > 0) {
      return { status: 'failed', reasonCode: QUERY_REASON.typeMismatch, evidence: { ...evidence, mismatched: found.mismatched } };
    }
    const key = primaryKeyColumns(dataset, columns);
    if (key.fields.length === 0) return { status: 'failed', reasonCode: QUERY_REASON.primaryKeyRequired, evidence };
    evidence.primaryKey = key.fields;
    if (key.missing.length > 0) {
      return { status: 'failed', reasonCode: QUERY_REASON.columnMissing, evidence: { ...evidence, missingColumns: key.missing } };
    }

    const statements = keyStatements(datasetRelationSql(dataset, context.dialect, 'q', context.sources), key.columns, context.dialect);
    // Nulls first: two rows without a key also count as a key held twice, and the null is the cause
    for (const [step, sql, reasonCode] of [
      ['key_not_null', statements.nulls, QUERY_REASON.keyHasNulls],
      ['key_unique', statements.duplicates, QUERY_REASON.keyNotUnique],
    ] as const) {
      try {
        const result = await run(sql, 1);
        if (result.rows.length > 0) return { status: 'failed', reasonCode, evidence };
      } catch (error) {
        return this.statementFailed(error, step, evidence);
      }
    }
    return { status: 'passed', reasonCode: null, evidence };
  }

  /** Only a refusal of the statement itself is a failure; a lost connection, the time limit or a missing permission leave the step open. */
  private statementFailed(error: unknown, step: string, evidence: Obj): QueryDatasetCheck {
    const failure = classifyWarehouseError(error);
    // The drivers' validator, or the read-only session of the database, refused a write
    if (failure.class === 'read_only' || isWriteRefusal(failure)) {
      return { status: 'failed', reasonCode: QUERY_REASON.notReadOnly, evidence: { ...evidence, step, problems: [{ code: TEST_PROBLEM_CODES.writeRefused }] } };
    }
    if (failure.class === 'sql') return { status: 'failed', reasonCode: QUERY_REASON.fails, evidence: { ...evidence, step } };
    return { status: 'inconclusive', reasonCode: inconclusiveCode(failure), evidence: { ...evidence, step } };
  }
}
