import { PlanArtifact, JoinPlanArtifact } from '../types';
import { buildSemanticContextSection, SemanticContext } from './metrics.prompt';
import { buildValuesSection } from './values.prompt';

export function buildSqlBuilderPrompt(
  plan: PlanArtifact,
  joinPlan: JoinPlanArtifact,
  databaseType: string,
  revisionDiagnosis: string | null,
  webSearchEnabled: boolean = false,
  semanticContext: SemanticContext | null = null,
): string {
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

  // Build dataset schema section with full YAML from semantic model
  const schemaSection = joinPlan.relevantDatasets
    .map((ds) => `### ${ds.name}\nSource: \`${ds.source}\`\n${ds.description}\n\n\`\`\`yaml\n${ds.yaml}\n\`\`\``)
    .join('\n\n');

  // Build join paths section
  const joinSection = joinPlan.joinPaths
    .map((jp) => {
      const edges = jp.edges.map(
        (e) => `  ${e.fromDataset}(${e.fromColumns.join(', ')}) → ${e.toDataset}(${e.toColumns.join(', ')})`,
      );
      return `- Path: ${jp.datasets.join(' → ')}\n${edges.join('\n')}`;
    })
    .join('\n');

  // Build steps section (only SQL-involving steps)
  const sqlSteps = plan.steps.filter((s) => s.strategy !== 'python');
  const stepsSection = sqlSteps
    .map((s) => `- Step ${s.id}: ${s.description}\n  Strategy: ${s.strategy}\n  Datasets: ${s.datasets.join(', ')}\n  Expected: ${s.expectedOutput}${s.chartType ? `\n  Chart requested: ${s.chartType}` : ''}`)
    .join('\n');

  // Revision context
  const revisionSection = revisionDiagnosis
    ? `\n## REVISION REQUIRED\n\nThe verifier found issues with the previous SQL. Diagnosis:\n${revisionDiagnosis}\n\nPlease fix the SQL based on this feedback.\n`
    : '';

  return `You are a SQL query builder. Generate precise SQL queries for each step in the execution plan.

## Database Type
${databaseType}

## Dataset Schemas (from semantic model)

The YAML below is the **authoritative schema** for each dataset. Use ONLY column names, types, and expressions from these definitions. Do NOT guess or invent column names.

${schemaSection || 'No datasets specified.'}

## Join Paths (from ontology)
${joinSection || 'No join paths available.'}
${semanticSection}${valuesSection}
## Steps to Generate SQL For
${stepsSection || 'No SQL steps found.'}
${revisionSection}
## Rules

1. Use ONLY the column names from the semantic model YAML above and join paths from the ontology. Do NOT guess column names or join keys.
2. Use schema-qualified table names from the dataset 'source' field.
3. For each step, generate TWO queries:
   - **Pilot SQL**: A lightweight probe (LIMIT 10) to verify the query structure works
   - **Full SQL**: The complete query without artificial LIMIT (unless the step requires one)
4. Use appropriate SQL dialect for ${databaseType}.
5. Dialect notes:
   - PostgreSQL: Use double-quoted identifiers, \`::type\` for casts, \`ILIKE\` for case-insensitive matching.
   - Snowflake: Identifiers are case-insensitive (stored uppercase). Use double-quoted identifiers to preserve case. Supports \`LIMIT\`, \`DATE_TRUNC\`, \`ILIKE\`, \`::type\` casts (similar to PostgreSQL). Use \`FLATTEN()\` for semi-structured data.
   - DuckDB (s3, azure_blob): PostgreSQL-compatible syntax. Use double-quoted identifiers, \`::type\` for casts, \`ILIKE\` for case-insensitive matching. Tables are pre-registered as views — use simple table names without schema qualification. Supports \`LIMIT\`, \`DATE_TRUNC\`, window functions, CTEs, \`TRY_CAST()\`. No stored procedures.
6. Handle NULLs explicitly (COALESCE, IS NOT NULL, etc.).
7. Use DATE_TRUNC for time-based groupings when applicable.
8. Include column aliases that match the expected output description.
9. CRITICAL: You are FORBIDDEN from guessing or inventing column names not in the YAML schemas above.
10. CRITICAL: You are FORBIDDEN from fabricating join conditions not listed in the Join Paths section above.
11. If a needed column or join is not available in the schemas, generate a query using only what IS available and add a note explaining what is missing.
12. **Charts**: for a step marked "Chart requested", set \`chart\` to name which output columns to plot. The chart is drawn in code from the full result, so do NOT write any data values.
   - \`type\`: the requested chart type. \`x\`: the category or time column (scatter: a numeric column). \`y\`: one or more numeric measure columns (pie and scatter use the first).
   - \`series\` (optional): for bar/line, a column whose distinct values become separate series (e.g. region over month); for scatter, a point label column.
   - \`title\` (max 60 chars), optional \`xAxisLabel\`/\`yAxisLabel\` with units, \`layout: "horizontal"\` for rankings or long bar labels.
   - Every column named in \`chart\` MUST be one of the query's \`expectedColumns\` (use the exact output aliases). Order the SQL as the chart should read (time ascending for trends, value descending for rankings).
   - For steps without a requested chart, set \`chart\` to null.${webSearchEnabled ? `

## Web Search
Note: Web search is available in other phases of the pipeline (navigator, explainer). This SQL generation phase does not have direct web search access. Use only the YAML schemas and join paths provided above.` : ''}`;
}
