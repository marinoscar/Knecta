import { PlanArtifact, JoinPlanArtifact, GroundedStep, GroundedJoinTree, PlanStep } from '../types';
import { buildSemanticContextSection, SemanticContext } from './metrics.prompt';
import { buildValuesSection } from './values.prompt';
import type { JoinTreeEdge } from '../../../ontologies/join-paths/join-path-resolver';
import { datasetSourceLine } from '../utils/dataset-queries';
import { todaySection, type TodayKind } from './output-rules.prompt';

/** One join edge as an ordered line: tables, ON condition, relationship name, direction and context. */
export function formatJoinEdge(e: JoinTreeEdge, index: number, indent: string): string {
  const on = e.fromColumns
    .map((c, i) => `${e.fromDataset}.${c} = ${e.toDataset}.${e.toColumns[i] ?? '?'}`)
    .join(' AND ');
  const line =
    `${indent}${index + 1}. ${e.fromDataset} JOIN ${e.toDataset} ON ${on} ` +
    `[relationship "${e.relationshipName}"; ${e.fromDataset} many → ${e.toDataset} one]`;
  return e.aiContext ? `${line}\n${indent}   Context: ${e.aiContext}` : line;
}

function formatTree(tree: GroundedJoinTree, indent: string): string {
  if (tree.edges.length === 0) return `${indent}(no join)`;
  return tree.edges.map((e, i) => formatJoinEdge(e, i, indent)).join('\n');
}

/** The grounding of one step: datasets, bridge tables, join tree or alternatives, warnings. */
export function buildStepGroundingSection(grounded: GroundedStep): string {
  const lines: string[] = [];
  if (grounded.bridgeDatasets.length > 0) {
    lines.push(`  Bridge tables (needed to join the datasets; schemas above): ${grounded.bridgeDatasets.join(', ')}`);
  }
  if (grounded.tree) {
    if (grounded.tree.edges.length > 0) {
      lines.push('  Join tree (use exactly these joins; relationshipsUsed must list their names):');
      lines.push(formatTree(grounded.tree, '    '));
    } else {
      lines.push('  Join tree: none (one dataset; no join allowed)');
    }
  } else if (grounded.alternatives.length > 0) {
    lines.push(
      '  Join alternatives (equally short; choose ONE by relationship name and context, use all of its joins, and state the choice in notes):',
    );
    grounded.alternatives.forEach((alt, i) => {
      const label = String.fromCharCode(65 + i);
      const via = alt.bridgeDatasets.length > 0 ? ` via ${alt.bridgeDatasets.join(', ')}` : '';
      lines.push(`    Alternative ${label}${via}:`);
      lines.push(formatTree(alt, '      '));
    });
  }
  if (grounded.fanOut) {
    const measures = grounded.fanOut.measureDatasets.join(', ') || 'none';
    lines.push(`  Fan-out classification: ${grounded.fanOut.classification} (measure datasets: ${measures})`);
  }
  if (grounded.warnings.length > 0) {
    lines.push('  Warnings:');
    for (const w of grounded.warnings) lines.push(`    - ${w}`);
  }
  return lines.join('\n');
}

/**
 * The required pre-aggregation pattern (DA2.8) for steps whose fan-out
 * classification is not safe. Empty when every step is safe.
 */
export function buildFanOutPatternSection(steps: GroundedStep[]): string {
  const risky = steps.filter((g) => g.fanOut && g.fanOut.classification !== 'safe');
  if (risky.length === 0) return '';
  const list = risky
    .map((g) => `- Step ${g.stepId} (${g.fanOut!.classification}; measure datasets: ${g.fanOut!.measureDatasets.join(', ') || 'none'})`)
    .join('\n');
  return `
## REQUIRED: Pre-aggregate Before Joining (fan-out guard)

These steps join a measure dataset in a way that repeats its rows (a one-to-many join, or two fact tables joined through a shared dimension). A plain JOIN followed by SUM/COUNT/AVG double counts:
${list}

For each of these steps you MUST:
1. Aggregate each measure dataset to the join grain (the keys you will join or group on) in its OWN CTE, joining only what that measure needs, many-to-one outward (dimensions and filters).
2. Join the CTEs (and the dimension tables for labels) on those keys. Never aggregate a measure after joining it to a table on the many side, and never join two fact tables row by row.
3. Apply the same filters inside every CTE that needs them.
4. Supply \`reconcileSql\`: one query returning ONE row with each additive measure column (SUM or COUNT) of the main query, under the same column alias, aggregated on its own dataset with the same filters and no join to the other fact. Leave it empty when the main query has a LIMIT/top-N, a HAVING, or only non-additive measures (averages, ratios, distinct counts). The system compares its totals with the main result.
5. Set \`groupByColumns\` to the output columns that identify one row.

Worked example: "shipping cost and revenue per store", where orders (shipping_cost) is the one side of order_items (line_total):

WRONG (shipping_cost is repeated once per order item):
  SELECT s.store_name, SUM(o.shipping_cost), SUM(oi.line_total)
  FROM orders o JOIN order_items oi ON oi.order_id = o.order_id JOIN stores s ON s.store_id = o.store_id
  GROUP BY s.store_name

RIGHT:
  WITH ship AS (
    SELECT o.store_id, SUM(o.shipping_cost) AS shipping_total FROM orders o GROUP BY o.store_id
  ), rev AS (
    SELECT o.store_id, SUM(oi.line_total) AS revenue_total
    FROM order_items oi JOIN orders o ON o.order_id = oi.order_id GROUP BY o.store_id
  )
  SELECT s.store_name, ship.shipping_total, rev.revenue_total
  FROM stores s LEFT JOIN ship ON ship.store_id = s.store_id LEFT JOIN rev ON rev.store_id = s.store_id

  groupByColumns: ["store_name"]
  reconcileSql: SELECT (SELECT SUM(shipping_cost) FROM orders) AS shipping_total, (SELECT SUM(oi.line_total) FROM order_items oi) AS revenue_total
`;
}

/** The SQL steps a step depends on: only their results are query columns another query can use (#558). */
function sqlDependencies(s: PlanStep, plan: PlanArtifact): number[] {
  return plan.steps.filter((d) => d.id !== s.id && d.strategy !== 'python' && (s.dependsOn ?? []).includes(d.id)).map((d) => d.id);
}

/** How a query uses the result of an earlier step (#558). Empty when no SQL step depends on another. */
function buildStepValuesSection(plan: PlanArtifact, sqlSteps: PlanStep[]): string {
  if (!sqlSteps.some((s) => sqlDependencies(s, plan).length > 0)) return '';
  return `
## Values From an Earlier Step

You write every query now, before any of them runs, so you cannot see the result of an earlier step. When a step needs values that a step it depends on will find, write the reference \`{{step<N>.<column>}}\`. The system replaces it with the actual values of that result column, as SQL literals, before the query runs.

- \`<column>\` is the exact output alias in that step's \`expectedColumns\`.
- Several values are allowed only directly inside \`IN ( ... )\` or \`NOT IN ( ... )\`. Anywhere else the earlier result must hold exactly one distinct value.
- Write the reference without quotes, and never as part of a longer string.
- Refer only to the steps listed under "Depends on".
- Do NOT compute the earlier step again in this query, and do NOT read datasets outside the step's own.
- Never write a bind variable (\`:class_1\`) or an invented placeholder (\`'<CLASS_1_FROM_STEP_1>'\`): nothing fills them in and the query is rejected.

Example: Step 1 returns one row per top category with the column category_name. Step 2 depends on Step 1:
  WHERE c.category_name IN ({{step1.category_name}})
Step 3 depends on Step 2, which returns one row with the column start_date:
  WHERE o.order_date >= {{step2.start_date}}
`;
}

function buildStepLine(s: PlanStep, grounded: GroundedStep | undefined, dependsOn: number[], engine?: string): string {
  const base =
    `- Step ${s.id}: ${s.description}\n  Strategy: ${s.strategy}\n  Datasets: ${s.datasets.join(', ') || '(none)'}` +
    `\n  Expected: ${s.expectedOutput}${s.chartType ? `\n  Chart requested: ${s.chartType}` : ''}` +
    (engine ? `\n  SQL dialect: ${engine}` : '') +
    (dependsOn.length > 0 ? `\n  Depends on: ${dependsOn.map((id) => `Step ${id}`).join(', ')}` : '');
  if (!grounded) return base;
  const section = buildStepGroundingSection(grounded);
  return section ? `${base}\n${section}` : base;
}

export function buildSqlBuilderPrompt(
  plan: PlanArtifact,
  joinPlan: JoinPlanArtifact,
  databaseType: string,
  revisionDiagnosis: string | null,
  webSearchEnabled: boolean = false,
  semanticContext: SemanticContext | null = null,
  /** The SQL dialect per step, when the steps run on connections with different ones (#649). */
  stepDialects: Readonly<Record<number, string>> | null = null,
  /** The date of the run (#855), in the asker's zone (#1160). */
  today?: string,
  todayKind?: TodayKind,
): string {
  const dialect = stepDialects ? 'the SQL dialect named for each step' : databaseType;
  // Metrics whose datasets are all in the join plan, plus the model context
  const semanticSection = buildSemanticContextSection(
    semanticContext,
    joinPlan.relevantDatasets.map((ds) => ds.name),
    databaseType,
    'all',
  );
  // Stored column values for filter literals (value index, DA2.14)
  const valuesSection = buildValuesSection(
    semanticContext?.values,
    joinPlan.relevantDatasets.map((ds) => ds.name),
  );

  // Grounding per step (join plan version 2); absent for older join plans
  const groundedSteps = new Map((joinPlan.steps ?? []).map((g) => [g.stepId, g]));
  const bridgeNames = new Set((joinPlan.steps ?? []).flatMap((g) => g.bridgeDatasets));

  // Build dataset schema section with full YAML from semantic model
  const schemaSection = joinPlan.relevantDatasets
    .map((ds) => `### ${ds.name}${bridgeNames.has(ds.name) ? ' (bridge table)' : ''}\n${datasetSourceLine(ds, databaseType)}\n${ds.description}\n\n\`\`\`yaml\n${ds.yaml}\n\`\`\``)
    .join('\n\n');

  // Join paths section (older join plans only; version 2 lists joins per step)
  const joinSection = groundedSteps.size > 0 ? '' : joinPlan.joinPaths
    .map((jp) => {
      const edges = jp.edges.map(
        (e) => `  ${e.fromDataset}(${e.fromColumns.join(', ')}) → ${e.toDataset}(${e.toColumns.join(', ')})`,
      );
      return `- Path: ${jp.datasets.join(' → ')}\n${edges.join('\n')}`;
    })
    .join('\n');

  // Build steps section (only SQL-involving steps)
  const sqlSteps = plan.steps.filter((s) => s.strategy !== 'python' && !s.combine);
  const stepsSection = sqlSteps
    .map((s) => buildStepLine(s, groundedSteps.get(s.id), sqlDependencies(s, plan), stepDialects?.[s.id]))
    .join('\n');

  const planWarnings = joinPlan.warnings?.length
    ? `\n## Grounding Warnings\n${joinPlan.warnings.map((w) => `- ${w}`).join('\n')}\n`
    : '';

  // Revision context
  const revisionSection = revisionDiagnosis
    ? `\n## REVISION REQUIRED\n\nThe verifier found issues with the previous SQL. Diagnosis:\n${revisionDiagnosis}\n\nPlease fix the SQL based on this feedback.\n`
    : '';

  return `You are a SQL query builder. Generate precise SQL queries for each step in the execution plan.

## Database Type
${dialect}

## Dataset Schemas (from semantic model)

The YAML below is the **authoritative schema** for each dataset. Use ONLY column names, types, and expressions from these definitions. Do NOT guess or invent column names.

${schemaSection || 'No datasets specified.'}

${groundedSteps.size > 0 ? '' : `## Join Paths (from ontology)\n${joinSection || 'No join paths available.'}\n`}${semanticSection}${valuesSection}
## Steps to Generate SQL For

Each step lists its datasets and the joins resolved from the ontology (dataset names; use each dataset's \`source\` as the table name). "many → one" gives each relationship's direction.

${stepsSection || 'No SQL steps found.'}
${planWarnings}${buildStepValuesSection(plan, sqlSteps)}${buildFanOutPatternSection(joinPlan.steps ?? [])}${revisionSection}
## Rules

1. Use ONLY the column names from the semantic model YAML above and the joins listed for each step. Do NOT guess column names or join keys.
2. Use schema-qualified table names from the dataset 'source' field.
3. For each step, generate ONE query (\`fullSql\`): the complete query without an artificial LIMIT (unless the step requires one). It is checked with a dry run before it runs, and the row cap is applied by the system.
4. Use appropriate SQL dialect for ${dialect}.
5. Dialect notes:
   - PostgreSQL: Use double-quoted identifiers, \`::type\` for casts, \`ILIKE\` for case-insensitive matching.
   - Snowflake: Identifiers are case-insensitive (stored uppercase). Use double-quoted identifiers to preserve case. Supports \`LIMIT\`, \`DATE_TRUNC\`, \`ILIKE\`, \`::type\` casts (similar to PostgreSQL). Use \`FLATTEN()\` for semi-structured data.
   - DuckDB (s3, azure_blob): PostgreSQL-compatible syntax. Use double-quoted identifiers, \`::type\` for casts, \`ILIKE\` for case-insensitive matching. Write every table with the full name its dataset's \`source\` gives, all parts of it (double-quote a part with special characters), never the table name alone. Supports \`LIMIT\`, \`DATE_TRUNC\`, window functions, CTEs, \`TRY_CAST()\`. No stored procedures.
6. Handle NULLs explicitly (COALESCE, IS NOT NULL, etc.).
7. Use DATE_TRUNC for time-based groupings when applicable.
8. Include column aliases that match the expected output description.
9. CRITICAL: You are FORBIDDEN from guessing or inventing column names not in the YAML schemas above.
10. CRITICAL: You are FORBIDDEN from fabricating join conditions. Join only through the relationships listed for the step (its join tree, or the one alternative you chose), including every bridge table on the path, with exactly the listed ON columns.
11. For every query report \`relationshipsUsed\` (the relationship names you joined through, exactly as listed; empty for a one-dataset query) and \`datasetsUsed\` (every dataset the query reads, by dataset name, bridge tables included). The relationships must connect all datasets used. A query that joins through anything else is rejected and must be regenerated.
12. For every query report \`measureDatasets\` (datasets whose columns it aggregates) and \`groupByColumns\` (the output column names that identify one result row; empty for a single total). The result is checked: each combination of the group-by columns must appear once.
13. If a needed column or join is not available in the schemas, generate a query using only what IS available and add a note explaining what is missing.
14. **Charts**: for a step marked "Chart requested", set \`chart\` to name which output columns to plot. The chart is drawn in code from the full result, so do NOT write any data values.
   - \`type\`: the requested chart type. \`x\`: the category or time column (scatter: a numeric column). \`y\`: one or more numeric measure columns (pie and scatter use the first).
   - \`series\` (optional): for bar/line, a column whose distinct values become separate series (e.g. region over month); for scatter, a point label column.
   - \`title\` (max 60 chars), optional \`xAxisLabel\`/\`yAxisLabel\` with units, \`layout: "horizontal"\` for rankings or long bar labels.
   - Every column named in \`chart\` MUST be one of the query's \`expectedColumns\` (use the exact output aliases). Order the SQL as the chart should read (time ascending for trends, value descending for rankings).
   - For steps without a requested chart, set \`chart\` to null.${webSearchEnabled ? `

## Web Search
Note: Web search is available in other phases of the pipeline (Python analysis, verification, explainer). This SQL generation phase does not have direct web search access. Use only the YAML schemas and joins provided above.` : ''}${today ? `\n${todaySection(today, todayKind)}` : ''}`;
}
