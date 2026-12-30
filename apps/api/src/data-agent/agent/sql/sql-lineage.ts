import type { DataLineage, JoinPlanArtifact, PlanArtifact, QuerySpec, StepResult } from '../types';
import { analyzeSql, datasetOfTable, datasetsIn, sqlDialectOf, tableKey, tableRef } from '../../../common/sql/sql-analysis';
import type { DatasetTableRef, SqlAnalysis } from '../../../common/sql/sql-analysis';

/**
 * Data lineage of an answer (DA4.3): datasets, joins and filters from the
 * SQL that ran (after any repair), mapped back to dataset names through the
 * context pack and the join plan. The plan is the fallback when a statement
 * cannot be analysed. Pure: no I/O, no logging.
 */
export interface LineageInput {
  plan: Pick<PlanArtifact, 'steps' | 'timeWindow' | 'filters' | 'grain'>;
  stepResults: StepResult[];
  querySpecs: QuerySpec[] | null | undefined;
  joinPlan: Pick<JoinPlanArtifact, 'joinPaths' | 'relevantDatasets'> | null | undefined;
  /** Context pack datasets (name and source table). */
  packDatasets: DatasetTableRef[] | null | undefined;
  databaseType: string | null | undefined;
  /** Per step, when the steps ran on several connections (#649). */
  databaseTypeOf?: (stepId: number) => string;
}

export interface LineageResult {
  lineage: DataLineage;
  /** Steps whose statement could not be analysed, with the reason (lineage then comes from the plan). */
  unanalysed: Array<{ stepId: number; reason: string }>;
}

/** The SQL each step ran: the repaired statement when there was a repair, else the generated one. */
export function executedSqlByStep(stepResults: StepResult[], querySpecs: QuerySpec[] | null | undefined): Array<{ stepId: number; sql: string }> {
  const specById = new Map((querySpecs ?? []).map((q) => [q.stepId, q]));
  return stepResults
    .filter((r) => r.sqlResult)
    .map((r) => ({ stepId: r.stepId, sql: r.repairedSql || specById.get(r.stepId)?.fullSql || '' }))
    .filter((s) => s.sql.trim().length > 0);
}

/** Row count of the final step that returned rows: the last SQL step in plan order. */
function finalRowCount(plan: LineageInput['plan'], stepResults: StepResult[]): number | null {
  const withRows = stepResults.filter((r) => r.sqlResult);
  if (withRows.length === 0) return null;
  const order = new Map((plan.steps ?? []).map((s, i) => [s.id, i]));
  const last = [...withRows].sort((a, b) => (order.get(a.stepId) ?? a.stepId) - (order.get(b.stepId) ?? b.stepId)).pop()!;
  return last.sqlResult!.rowCount;
}

function planLineage(input: LineageInput, rowCount: number | null, source: DataLineage['source']): DataLineage {
  const datasets = new Set<string>();
  for (const step of input.plan.steps ?? []) for (const ds of step.datasets) datasets.add(ds);
  const joins: DataLineage['joins'] = [];
  for (const jp of input.joinPlan?.joinPaths ?? []) {
    for (const edge of jp.edges) {
      joins.push({ from: edge.fromDataset, to: edge.toDataset, on: `${edge.fromColumns.join(', ')} = ${edge.toColumns.join(', ')}` });
    }
  }
  return {
    ...(source ? { source } : {}),
    datasets: [...datasets],
    joins,
    timeWindow: input.plan.timeWindow,
    filters: input.plan.filters,
    grain: input.plan.grain,
    rowCount,
  };
}

export function buildDataLineage(input: LineageInput): LineageResult {
  const rowCount = finalRowCount(input.plan, input.stepResults);
  const statements = executedSqlByStep(input.stepResults, input.querySpecs);
  // No SQL ran (python only, or nothing): the plan describes the data
  if (statements.length === 0) return { lineage: planLineage(input, rowCount, undefined), unanalysed: [] };

  const analyses: Array<SqlAnalysis & { sourceKey?: string }> = [];
  const sourceOf = new Map(input.stepResults.map((r) => [r.stepId, r.sourceKey]));
  const unanalysed: LineageResult['unanalysed'] = [];
  const combined = new Set(input.stepResults.filter((r) => r.combine).map((r) => r.stepId));
  for (const s of statements) {
    // A combine reads results of other steps: its joins are the relationships between the connections (#649)
    if (combined.has(s.stepId)) continue;
    const dialect = sqlDialectOf(input.databaseTypeOf ? input.databaseTypeOf(s.stepId) : input.databaseType);
    const a = dialect ? analyzeSql(s.sql, dialect) : { parsed: false as const, reason: 'unsupported_dialect: the SQL parser does not support this database' };
    if (a.parsed) analyses.push({ ...a, sourceKey: sourceOf.get(s.stepId) });
    else unanalysed.push({ stepId: s.stepId, reason: a.reason });
  }
  // One statement that cannot be analysed: the whole lineage comes from the plan
  if (unanalysed.length > 0) return { lineage: planLineage(input, rowCount, 'plan'), unanalysed };

  const allRefs: DatasetTableRef[] = [
    ...(input.packDatasets ?? []),
    ...(input.joinPlan?.relevantDatasets ?? []).map(tableRef),
  ];
  const datasets: string[] = [];
  const joins: DataLineage['joins'] = [];
  const filters: string[] = [];
  const seen = { datasets: new Set<string>(), joins: new Set<string>(), filters: new Set<string>() };
  const add = (list: string[], set: Set<string>, value: string) => {
    if (!set.has(value)) {
      set.add(value);
      list.push(value);
    }
  };

  for (const a of analyses) {
    const refs = datasetsIn(allRefs, a.sourceKey);
    const nameOf = new Map<string, string>();
    for (const t of a.tables) {
      const key = tableKey(t);
      const name = datasetOfTable(t, refs) ?? key;
      nameOf.set(key.toLowerCase(), name);
      add(datasets, seen.datasets, name);
    }
    const display = (key: string | null) => (key ? nameOf.get(key.toLowerCase()) ?? key : null);
    for (const j of a.joins) {
      const from = display(j.left)!;
      const to = display(j.right)!;
      const on = j.on.length > 0 ? `${j.on.map((p) => p.leftColumn).join(', ')} = ${j.on.map((p) => p.rightColumn).join(', ')}` : '(no column equality)';
      const k = `${from}|${to}|${on}`;
      if (!seen.joins.has(k)) {
        seen.joins.add(k);
        joins.push({ from, to, on });
      }
    }
    for (const f of a.filters) {
      const table = display(f.table);
      const column = table ? `${table}.${f.column}` : f.column;
      add(filters, seen.filters, `${column} ${f.operator} ${f.value ?? '(expression)'}${f.clause === 'having' ? ' (after aggregation)' : ''}`);
    }
  }

  for (const edge of combined.size > 0 ? (input.joinPlan?.joinPaths ?? []).flatMap((p) => p.edges) : []) {
    const known = [...combined].some((id) => input.stepResults.find((r) => r.stepId === id)!.combine!.links.some((l) => l.relationship === edge.relationshipName));
    if (known) joins.push({ from: edge.fromDataset, to: edge.toDataset, on: `${edge.fromColumns.join(', ')} = ${edge.toColumns.join(', ')}` });
  }

  return {
    lineage: {
      source: 'parsed_sql',
      datasets,
      joins,
      timeWindow: input.plan.timeWindow,
      filters,
      grain: input.plan.grain,
      rowCount,
    },
    unanalysed: [],
  };
}
