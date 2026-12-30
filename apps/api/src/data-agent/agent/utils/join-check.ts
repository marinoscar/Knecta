import type { GroundedStep, JoinCheckSource, JoinPath, JoinPlanArtifact, QuerySpec } from '../types';
import type { JoinTreeEdge } from '../../../ontologies/join-paths/join-path-resolver';
import { stepDatasetScope } from '../nodes/grounding.node';
import { analyzeSql, datasetOfTable, datasetsIn, hasNaturalJoin, tableKey, tableRef } from '../../../common/sql/sql-analysis';
import type { DatasetTableRef, SqlAnalysis, SqlDialect } from '../../../common/sql/sql-analysis';
import { neutraliseStepRefs } from '../sql/step-values';
import { inlinedQueryTableViolations, inlinedQueryTables, schemaQualifiedQueryDatasets, schemaQualifiedViolations } from './dataset-queries';

export { datasetOfTable };
export type { DatasetTableRef };

/**
 * Join check after SQL generation (DA2.7). A query must declare the
 * relationships it joins through and the datasets it reads; the
 * relationships must come from its step's join tree (or one of the
 * alternatives) and must connect the datasets. No free-form joins.
 */

const lower = (s: string) => s.toLowerCase();

const stepEdges = (step: GroundedStep): JoinTreeEdge[] => [...(step.tree?.edges ?? []), ...step.alternatives.flatMap((a) => a.edges)];

/**
 * Every relationship the step allows as a join in SQL: its tree, or all its
 * alternatives, without those between two connections (#649).
 */
function allowedEdges(step: GroundedStep): JoinTreeEdge[] {
  return stepEdges(step).filter((e) => !e.crossSource);
}

const betweenConnections = (names: string[]): string =>
  `${names.map((n) => `"${n}"`).join(', ')} ${names.length === 1 ? 'connects' : 'connect'} datasets of different connections and cannot be joined in SQL.`;

/** SQL analysis input of the join check (DA4.3): the dialect and the datasets the tables map to. */
export interface SqlJoinCheckInput {
  /** Null when the connection type has no parser dialect: the check stands on the declaration. */
  dialect: SqlDialect | null;
  datasets: DatasetTableRef[];
  /**
   * The statement comes with no plan (an investigation tool of Deep research,
   * #858): only its parsed joins are checked, against every relationship of
   * the step, and `joined` tells what they are.
   */
  noDeclaration?: true;
}

/** The joins of a statement that comes with no plan, as datasets and relationships. */
export interface ParsedJoins {
  /** Joins that are a declared relationship, or two of them over a shared key. */
  declared: Array<{ left: string; right: string; relationships: string[] }>;
  /** Pairs of datasets joined in a way that is not declared. */
  undeclared: Array<[string, string]>;
}

/** The join check of one query. `source` says whether the joins of the statement itself were checked. */
export interface QueryJoinCheck {
  stepId: number;
  violations: string[];
  /** `parsed_sql`: every join of the statement was compared with the step's relationships; `declared`: only the declaration was. */
  source: JoinCheckSource;
  /** Why the statement's joins were not checked (reason code and text); set when `source` is `declared`. */
  reason?: string;
  /** With `noDeclaration`, when the statement was parsed. */
  joined?: ParsedJoins;
}

/** The violations of one query against its step's grounding; empty when the query is valid. */
export function checkQueryJoins(spec: QuerySpec, step: GroundedStep | undefined, sql?: SqlJoinCheckInput): string[] {
  return checkQueryJoinsDetailed(spec, step, sql).violations;
}

/**
 * The join check of one query (DA2.7, DA4.3). The declaration check always
 * runs. With `sql`, the statement is also parsed and every join in it must be
 * a relationship of the step's join tree or alternatives, on the same ON
 * columns, and listed in `relationshipsUsed`. A statement that cannot be
 * parsed, or a join whose tables cannot be matched to datasets, leaves the
 * check to the declaration (`source: 'declared'`, with the reason).
 */
export function checkQueryJoinsDetailed(spec: QuerySpec, step: GroundedStep | undefined, sql?: SqlJoinCheckInput): QueryJoinCheck {
  const declared = sql?.noDeclaration ? [] : declaredViolations(spec, step);
  if (!step) return { stepId: spec.stepId, violations: declared, source: 'declared', reason: 'no_step: the query has no step' };
  if (!sql) return { stepId: spec.stepId, violations: declared, source: 'declared', reason: 'not_analysed: the statement was not analysed' };
  if (!sql.dialect) {
    return { stepId: spec.stepId, violations: declared, source: 'declared', reason: 'unsupported_dialect: the SQL parser does not support this database' };
  }
  // A reference to an earlier step is a value (#558): it must not make the statement unreadable
  const analysis = analyzeSql(neutraliseStepRefs(spec.fullSql ?? '', sql.dialect), sql.dialect);
  if (!analysis.parsed) {
    // No grammar reads NATURAL JOIN after an alias (#736): it names no key, so it is never a declared relationship
    const natural = hasNaturalJoin(spec.fullSql ?? '', sql.dialect)
      ? [`Step ${spec.stepId}: the SQL uses NATURAL JOIN, which names no columns. Join with ON and the columns of a relationship of the step.`]
      : [];
    return { stepId: spec.stepId, violations: [...declared, ...natural], source: 'declared', reason: analysis.reason };
  }
  const parsed = parsedJoinViolations(analysis, step, sql.datasets, spec, sql.noDeclaration === true);
  return {
    stepId: spec.stepId,
    violations: [...declared, ...parsed.violations],
    source: parsed.unverified ? 'declared' : 'parsed_sql',
    ...(parsed.unverified ? { reason: parsed.unverified } : {}),
    ...(sql.noDeclaration ? { joined: parsed.joined } : {}),
  };
}

function declaredViolations(spec: QuerySpec, step: GroundedStep | undefined): string[] {
  if (!step) {
    return [`Step ${spec.stepId}: no SQL step with this id exists in the plan.`];
  }
  const violations: string[] = [];
  const prefix = `Step ${spec.stepId}`;
  const relationshipsUsed = [...new Set(spec.relationshipsUsed ?? [])];
  const datasetsUsed = [...new Set((spec.datasetsUsed ?? []).map((d) => d.trim()).filter(Boolean))];

  const scope = stepDatasetScope(step);
  const scopeByLower = new Map(scope.map((d) => [lower(d), d]));
  // A combine in memory joins through the relationships between connections, and only those (#649)
  const combine = spec.engine === 'duckdb' ? step.combine : undefined;
  const edges = combine ? stepEdges(step).filter((e) => e.crossSource) : allowedEdges(step);
  const allowedNames = [...new Set(edges.map((e) => e.relationshipName))];

  if (datasetsUsed.length === 0) {
    violations.push(`${prefix}: datasetsUsed is empty; list every dataset the query reads.`);
  }
  const unknownDatasets = datasetsUsed.filter((d) => !scopeByLower.has(lower(d)));
  if (unknownDatasets.length > 0) {
    violations.push(
      `${prefix}: datasets ${unknownDatasets.join(', ')} are not part of the step's datasets or bridge tables (allowed: ${scope.join(', ') || 'none'}).`,
    );
  }

  const crossing = relationshipsUsed.filter((r) => !allowedNames.includes(r) && stepEdges(step).some((e) => e.crossSource && e.relationshipName === r));
  if (crossing.length > 0) violations.push(`${prefix}: ${betweenConnections(crossing)}`);

  const unknownRelationships = relationshipsUsed.filter((r) => !allowedNames.includes(r) && !crossing.includes(r));
  if (unknownRelationships.length > 0) {
    violations.push(
      allowedNames.length > 0
        ? `${prefix}: relationships ${unknownRelationships.map((r) => `"${r}"`).join(', ')} are not in the step's join tree or alternatives (allowed: ${allowedNames.map((r) => `"${r}"`).join(', ')}).`
        : `${prefix}: the step reads one dataset and allows no join, but the query uses relationships ${unknownRelationships.map((r) => `"${r}"`).join(', ')}.`,
    );
  }

  // With alternatives, every relationship used must belong to one alternative.
  const knownUsed = relationshipsUsed.filter((r) => allowedNames.includes(r));
  if (!step.tree && step.alternatives.length > 0 && knownUsed.length > 0) {
    const fits = step.alternatives.some((alt) => {
      const names = new Set(alt.edges.map((e) => e.relationshipName));
      return knownUsed.every((r) => names.has(r));
    });
    if (!fits) {
      violations.push(`${prefix}: relationshipsUsed mixes join alternatives; choose one alternative and use only its relationships.`);
    }
  }

  // The relationships used must join datasets the query reads, and connect all of them.
  const usedDatasets = datasetsUsed
    .map((d) => scopeByLower.get(lower(d)))
    .filter((d): d is string => d !== undefined);
  const usedSet = new Set(usedDatasets);
  const usedEdges = edges.filter((e) => knownUsed.includes(e.relationshipName));
  const parent = new Map<string, string>(usedDatasets.map((d) => [d, d]));
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  for (const { datasets } of combine?.inputs ?? []) {
    // One result: its datasets were joined by the query of their connection
    const own = datasets.filter((d) => usedSet.has(d));
    for (const d of own.slice(1)) parent.set(find(d), find(own[0]));
  }
  const reported = new Set<string>();
  for (const e of usedEdges) {
    if (!usedSet.has(e.fromDataset) || !usedSet.has(e.toDataset)) {
      if (!reported.has(e.relationshipName)) {
        reported.add(e.relationshipName);
        violations.push(
          `${prefix}: relationship "${e.relationshipName}" joins ${e.fromDataset} and ${e.toDataset}, but datasetsUsed does not list both.`,
        );
      }
      continue;
    }
    parent.set(find(e.fromDataset), find(e.toDataset));
  }
  if (usedDatasets.length > 1) {
    const root = find(usedDatasets[0]);
    const unjoined = usedDatasets.filter((d) => find(d) !== root);
    if (unjoined.length > 0) {
      violations.push(
        `${prefix}: relationshipsUsed do not connect datasetsUsed: ${unjoined.join(', ')} ${unjoined.length === 1 ? 'is' : 'are'} not joined to ${usedDatasets[0]}.`,
      );
    }
  }

  return violations;
}

/** Options of `checkAllQueryJoins`: with a dialect, the statements themselves are checked (DA4.3). */
export interface JoinCheckOptions {
  /** The dialect of the statements; per step when they run on several connections (#649). */
  dialect: SqlDialect | null | ((stepId: number) => SqlDialect | null);
}

/**
 * The join check of every SQL query of a version 2 join plan, per query.
 * Without `options`, only the declarations are checked (the benchmark's
 * `declared_joins` grading). Older join plans are not checked.
 */
export function joinCheckReport(
  querySpecs: QuerySpec[],
  joinPlan: JoinPlanArtifact | null,
  options?: JoinCheckOptions,
): { violations: string[]; checks: QueryJoinCheck[] } {
  if (!joinPlan?.steps || joinPlan.steps.length === 0) return { violations: [], checks: [] };
  const byId = new Map(joinPlan.steps.map((s) => [s.stepId, s]));
  const datasets = (joinPlan.relevantDatasets ?? []).map(tableRef);
  const sqlOf = (stepId: number): SqlJoinCheckInput | undefined =>
    options ? { dialect: typeof options.dialect === 'function' ? options.dialect(stepId) : options.dialect, datasets: datasetsIn(datasets, byId.get(stepId)?.sourceKey) } : undefined;
  const checks = querySpecs.map((spec) => checkQueryJoinsDetailed(spec, byId.get(spec.stepId), sqlOf(spec.stepId)));
  return { violations: checks.flatMap((c) => c.violations), checks };
}

/** Violations of every SQL query of a version 2 join plan. Older join plans are not checked. */
export function checkAllQueryJoins(querySpecs: QuerySpec[], joinPlan: JoinPlanArtifact | null, options?: JoinCheckOptions): string[] {
  return joinCheckReport(querySpecs, joinPlan, options).violations;
}

// ─── Parsed joins (DA4.3) ───

const pairKey = (l: string, r: string) => `${lower(l)}=${lower(r)}`;
const sameSet = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));

/** Relationships of `edges` that are this join: same two datasets and exactly the same ON column pairs. */
export function matchingEdges(left: string, right: string, on: Array<{ leftColumn: string; rightColumn: string }>, edges: JoinTreeEdge[]): JoinTreeEdge[][] {
  const pairs = on.map((p) => pairKey(p.leftColumn, p.rightColumn));
  if (pairs.length === 0) return [];
  const matches: JoinTreeEdge[][] = [];
  for (const e of edges) {
    const forward = e.fromColumns.map((c, i) => pairKey(c, e.toColumns[i] ?? ''));
    const backward = e.fromColumns.map((c, i) => pairKey(e.toColumns[i] ?? '', c));
    if ((e.fromDataset === left && e.toDataset === right && sameSet(pairs, forward)) ||
        (e.fromDataset === right && e.toDataset === left && sameSet(pairs, backward))) {
      matches.push([e]);
    }
  }
  if (matches.length > 0) return matches;
  // Shared key (fan-out guard pattern): both sides are the "many" columns of relationships
  // to the same dataset on the same key, e.g. two CTEs pre-aggregated per store joined on store_id.
  for (const a of edges) {
    if (a.fromDataset !== left) continue;
    for (const b of edges) {
      if (b === a || b.fromDataset !== right || b.toDataset !== a.toDataset) continue;
      if (!sameSet(a.toColumns.map(lower), b.toColumns.map(lower))) continue;
      const shared = a.toColumns.map((t, i) => pairKey(a.fromColumns[i], b.fromColumns[b.toColumns.map(lower).indexOf(lower(t))] ?? ''));
      if (sameSet(pairs, shared)) matches.push([a, b]);
    }
  }
  return matches;
}

function parsedJoinViolations(
  analysis: SqlAnalysis,
  step: GroundedStep,
  datasets: DatasetTableRef[],
  spec: QuerySpec,
  noDeclaration = false,
): { violations: string[]; unverified: string | null; joined: ParsedJoins } {
  const prefix = `Step ${spec.stepId}`;
  const datasetByKey = new Map<string, string | null>();
  for (const t of analysis.tables) datasetByKey.set(lower(tableKey(t)), datasetOfTable(t, datasets));
  const edges = allowedEdges(step);
  const used = new Set(spec.relationshipsUsed ?? []);
  // A table that the query of a query dataset reads, written in place of the dataset (#674): refused, never run
  const violations: string[] = inlinedQueryTableViolations(
    inlinedQueryTables(analysis.tables, datasets, (t) => datasetOfTable(t, datasets)),
    `${prefix}: `,
  );
  // The name of a query dataset with a schema in front: a table of the database, not the dataset
  violations.push(...schemaQualifiedViolations(schemaQualifiedQueryDatasets(analysis.tables, datasets, (t) => datasetOfTable(t, datasets)), `${prefix}: `));
  let unverified: string | null = null;
  const joined: ParsedJoins = { declared: [], undeclared: [] };

  for (const join of analysis.joins) {
    const sides = [join.left, join.right].map((k) => ({ known: datasetByKey.has(lower(k)), dataset: datasetByKey.get(lower(k)) ?? null }));
    if (!sides[0].known || !sides[1].known) {
      unverified ??= 'join_not_traced: a join on a CTE or subquery could not be traced to its tables';
      continue;
    }
    if (!sides[0].dataset || !sides[1].dataset) {
      unverified ??= 'table_not_mapped: a joined table could not be matched to a dataset';
      continue;
    }
    const left = sides[0].dataset;
    const right = sides[1].dataset;
    const onText = join.on.length > 0
      ? `ON ${join.on.map((p) => `${left}.${p.leftColumn} = ${right}.${p.rightColumn}`).join(' AND ')}`
      : 'without a column equality';
    const matches = matchingEdges(left, right, join.on, edges);
    const crossed = matches.length === 0 ? matchingEdges(left, right, join.on, stepEdges(step).filter((e) => e.crossSource)) : [];
    if (crossed.length > 0) {
      joined.undeclared.push([left, right]);
      violations.push(`${prefix}: the SQL joins ${left} and ${right}, but ${betweenConnections([...new Set(crossed[0].map((e) => e.relationshipName))])}`);
      continue;
    }
    if (matches.length === 0) {
      joined.undeclared.push([left, right]);
      const declaredForPair = edges.filter(
        (e) => (e.fromDataset === left && e.toDataset === right) || (e.fromDataset === right && e.toDataset === left),
      );
      const hint = declaredForPair.length > 0
        ? ` (the step allows: ${[...new Set(declaredForPair.map((e) => `"${e.relationshipName}" ON ${e.fromDataset}.${e.fromColumns.join(', ')} = ${e.toDataset}.${e.toColumns.join(', ')}`))].join('; ')})`
        : '';
      violations.push(
        `${prefix}: the SQL joins ${left} and ${right} ${onText}, which is not a relationship of the step's join tree or alternatives${hint}.`,
      );
      continue;
    }
    if (noDeclaration) {
      joined.declared.push({ left, right, relationships: matches[0].map((e) => e.relationshipName) });
      continue;
    }
    if (!matches.some((m) => m.every((e) => used.has(e.relationshipName)))) {
      const names = [...new Set(matches[0].map((e) => `"${e.relationshipName}"`))].join(' and ');
      violations.push(`${prefix}: the SQL joins ${left} and ${right} through ${names}, but relationshipsUsed does not list it.`);
    }
  }
  return { violations, unverified, joined };
}

/**
 * The join plan after a successful check: each step records the relationships
 * its query used, and the top-level join paths (web panel, lineage) become the
 * edges actually joined.
 */
export function applyUsedJoins(joinPlan: JoinPlanArtifact, querySpecs: QuerySpec[], checks?: QueryJoinCheck[]): JoinPlanArtifact {
  if (!joinPlan.steps || joinPlan.steps.length === 0) return joinPlan;
  const specById = new Map(querySpecs.map((q) => [q.stepId, q]));
  const checkById = new Map((checks ?? []).map((c) => [c.stepId, c]));
  const joinPaths: JoinPath[] = [];
  const steps = joinPlan.steps.map((step) => {
    const spec = specById.get(step.stepId);
    if (!spec) return step;
    const used = [...new Set(spec.relationshipsUsed ?? [])];
    const seen = new Set<string>();
    const edges = (spec.engine === 'duckdb' && step.combine ? stepEdges(step).filter((e) => e.crossSource) : allowedEdges(step)).filter((e) => {
      if (!used.includes(e.relationshipName) || seen.has(e.relationshipName)) return false;
      seen.add(e.relationshipName);
      return true;
    });
    if (edges.length > 0) {
      const datasets = [...new Set(edges.flatMap((e) => [e.fromDataset, e.toDataset]))];
      joinPaths.push({
        datasets,
        edges: edges.map((e) => ({
          fromDataset: e.fromDataset,
          toDataset: e.toDataset,
          fromColumns: [...e.fromColumns],
          toColumns: [...e.toColumns],
          relationshipName: e.relationshipName,
        })),
      });
    }
    const check = checkById.get(step.stepId);
    return {
      ...step,
      relationshipsUsed: used,
      // What the join check compared (DA4.3): the statement's joins, or only the declaration
      ...(check ? { joinCheckSource: check.source, ...(check.reason ? { joinCheckReason: check.reason } : {}) } : {}),
    };
  });
  return { ...joinPlan, steps, joinPaths };
}
