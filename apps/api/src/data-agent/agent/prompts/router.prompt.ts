import { buildSemanticContextSection, SemanticContext } from './metrics.prompt';
import { buildValuesSection } from './values.prompt';
import { buildClarificationSection, buildRequiredConceptsSection } from './clarification.prompt';
import { COVERAGE_RETRY } from '../utils/result-caveats';
import { buildPlannerFollowUpSection } from './follow-up.prompt';
import { buildVerifiedExamplesSection } from './verified-examples.prompt';
import { AMBIGUOUS_DATE_RULE } from './ambiguous-date.prompt';
import { SQL_DIALECT_NOTES, SQL_OUTPUT_RULE, todaySection, type TodayKind } from './output-rules.prompt';
import { buildPlannerRelationshipsSection, MAX_OTHER_DATASET_NAMES } from './planner.prompt';
import type { TopologyEdge } from '../../../ontologies/join-paths/join-path-resolver';
import type { VerifiedExample } from '../../../ontologies/verified-queries/verified-query.types';
import type { TurnSummary } from '../conversation/turn-summary';
import { datasetSourceLine } from '../utils/dataset-queries';

/**
 * Router prompt (fast path, DA2.13; epic #108 sections 6.3 and 6.7).
 *
 * One structured call routes the question and, on the simple tier, writes the
 * one SQL statement that answers it. Stable instructions come first and the
 * context pack (schemas, joins, metrics, values, examples, conversation) last,
 * so provider prompt caching can reuse the prefix across questions.
 */

export interface RouterPromptInput {
  databaseType: string;
  clarificationRound: number;
  datasets: Array<{ name: string; description: string; source: string; yaml: string; sourceKind?: 'query'; sourceTables?: string[] }>;
  otherDatasetNames: string[];
  relationships: TopologyEdge[];
  semanticContext: SemanticContext | null;
  verifiedExamples?: VerifiedExample[];
  userPreferences: Array<{ key: string; value: string }>;
  previousTurn: TurnSummary | null;
  conversationContext: string;
  webSearchEnabled?: boolean;
  /** The date of the run (#855), in the asker's zone (#1160). */
  today?: string;
  todayKind?: TodayKind;
}

/** SQL dialect label: object stores are queried through DuckDB. */
export function routerDialect(databaseType: string): string {
  return databaseType === 's3' || databaseType === 'azure_blob' ? 'DuckDB' : databaseType;
}

/** The stable part of the prompt: role, routes, SQL rules, clarification framework. */
export function buildRouterInstructions(databaseType: string, clarificationRound: number): string {
  const dialect = routerDialect(databaseType);
  return `You are the router and query writer of a data analysis agent. In ONE response you choose how the question is answered and, when one SQL statement can answer it, you write that statement.

## Routes

- **conversational**: no database query is needed. Questions about data concepts, explanations of prior answers, schema questions that the schemas below already answer ("what tables are there?", "what does grain mean?", "explain your last answer").
- **write_request**: the user asks to insert, update, delete, load, create or drop data or tables ("delete the events of 2025", "add a customer"). You only read data: leave \`query\` null and never explain how to make the change. Asking for a chart, a report or a table of results, or to be updated on a topic, is not a write request.
- **clarify**: a critical ambiguity that would change the answer (see the Clarification Decision Framework below). Fill \`clarificationQuestions\`.
- **simple**: ONE SQL statement answers the question, with any number of joins, CTEs, window functions and filters, and no Python. Most data questions are simple: totals, counts, averages, rankings, top N, breakdowns by one or more dimensions, trends over time, comparisons between groups, ratios and shares, follow-ups that change a filter or grouping. Fill \`query\`.
- **analytical**: the question needs several separate queries whose results are combined in a later step, Python, or statistical work (correlation, regression, forecasting, significance tests, outlier detection, variance decomposition, multi-step "why" investigations). Leave \`query\` null; a planner takes over.

When unsure between simple and analytical, choose **simple** if one statement can produce the full answer. If the question asks for data that no listed dataset holds, choose **analytical** (the planner reports what is missing): never invent a table, a column or a join.

## Writing the simple query

1. Database dialect: ${dialect}. Use the dataset \`source\` as the table name (schema-qualified). Use ONLY columns from the dataset YAML schemas below; do NOT guess or invent column names.
${SQL_DIALECT_NOTES}
2. Joins: join ONLY through the declared relationships listed below, with exactly their ON columns. Datasets that are not directly related join through intermediate datasets (bridge tables): include every dataset on the path. Never write a join that is not declared.
3. \`datasetsUsed\`: every dataset the query reads, by dataset name (bridge tables included). \`relationshipsUsed\`: the relationship names you joined through, exactly as listed; empty for a one-dataset query. The relationships must connect all datasets used.
4. Fan-out: in a relationship "A (many) → B (one)", every row of B matches many rows of A. \`measureDatasets\` lists the datasets whose columns you aggregate (SUM, COUNT, AVG...).
   - Safe: every other dataset is reached from each measure dataset through many → one steps only (for example aggregating order lines and grouping by product category).
   - Not safe: aggregating a column of the one side after joining to its many side (summing an order's shipping cost after joining its lines), or two measure datasets that meet through a shared dimension (sales and stock per store). Then aggregate each measure dataset to the join grain in its own CTE first, join the CTEs, and set \`reconcileSql\`: one query returning ONE row with each additive measure column of the main query (same aliases), each aggregated on its own dataset with the same filters, so the totals can be compared. Otherwise set \`reconcileSql\` to null.
5. \`groupByColumns\`: the output column aliases that make one result row unique (the GROUP BY grain); empty for a single-row result. \`expectedColumns\`: every output column alias, in order.
6. ${SQL_OUTPUT_RULE}
7. Use a metric's expression exactly as defined when the question asks for that metric, and the stored values listed under "Stored Column Values" for filter literals.
8. \`assumptions\`: each default you chose (time window, metric definition, status filter, join alternative); \`filters\` and \`timeWindow\`: the filters and the time range the query applies.
9. **Charts**: set \`chart\` when the result has multiple rows or groups (comparisons and rankings → bar, trends → line, part-of-whole with 6 or fewer categories → pie, two numeric variables → scatter); null for a single value or when the user asks for no chart. Name output columns only (\`x\`, \`y\`, optional \`series\`), all from \`expectedColumns\`; never write data values.

${buildClarificationSection(clarificationRound)}
In this framework, "set shouldClarify to true" means route = "clarify"; "set shouldClarify to false" means route = conversational, write_request, simple or analytical, with \`clarificationQuestions\` empty. Assumptions you make while proceeding go in \`ambiguities\`.${AMBIGUOUS_DATE_RULE}`;
}

export function buildRouterPrompt(input: RouterPromptInput): string {
  const datasetNames = input.datasets.map((d) => d.name);
  const semanticSection = buildSemanticContextSection(input.semanticContext, datasetNames, input.databaseType, 'any');
  const valuesSection = buildValuesSection(input.semanticContext?.values);

  let datasetsSection =
    input.datasets.length > 0
      ? input.datasets
          .map((ds) => `### ${ds.name}\n${datasetSourceLine(ds, input.databaseType)}\n${ds.description}\n\n\`\`\`yaml\n${ds.yaml}\n\`\`\``)
          .join('\n\n')
      : 'No datasets matched the question.';
  if (input.otherDatasetNames.length > 0) {
    const listed = input.otherDatasetNames.slice(0, MAX_OTHER_DATASET_NAMES);
    const more = input.otherDatasetNames.length - listed.length;
    datasetsSection +=
      '\n\nOther datasets in the ontology (names only, schemas not loaded; if the question needs one of them, choose "analytical"): ' +
      listed.join(', ') +
      (more > 0 ? ` (and ${more} more)` : '');
  }

  const preferencesSection =
    input.userPreferences.length > 0
      ? `\n## User Preferences\n\nUse these to avoid unnecessary clarification and to choose defaults:\n\n${input.userPreferences.map((p) => `- **${p.key}**: ${p.value}`).join('\n')}\n`
      : '';

  const webSearch = input.webSearchEnabled
    ? '\n## Web Search\nWeb search is available to the answer writer, not to this routing step. Use only the schemas below.\n'
    : '';

  return (
    buildRouterInstructions(input.databaseType, input.clarificationRound) +
    (input.today ? `\n${todaySection(input.today, input.todayKind)}` : '') +
    buildPlannerFollowUpSection(input.previousTurn) +
    `\n${webSearch}${preferencesSection}
## Available Datasets

${datasetsSection}
${buildPlannerRelationshipsSection(input.relationships)}${semanticSection}${valuesSection}` +
    buildVerifiedExamplesSection(input.verifiedExamples) +
    `

## Previous Conversation
${input.conversationContext || 'This is the start of the conversation.'}`
  );
}

/**
 * Planner section when the fast path sent the question to the analytical
 * tier: the router's choice, or the simple tier's failed checks (the
 * diagnosis), so the plan avoids the same mistake. Empty otherwise.
 */
export function buildPlannerEscalationSection(
  routing: { fastPath: boolean; escalated: boolean; escalationReason?: string | null; violations?: string[] } | null | undefined,
): string {
  if (!routing?.fastPath || !routing.escalated) return '';
  // #852: no query failed; the second look added datasets, which the prompt lists like the others
  if (routing.escalationReason === COVERAGE_RETRY) return '';
  const violations = routing.violations?.length
    ? `\nChecks that failed on the first attempt:\n${routing.violations.map((v) => `- ${v}`).join('\n')}\n`
    : '';
  return `

## Escalated from the Fast Path

A single-query answer was attempted first and did not pass its checks (${routing.escalationReason ?? 'no reason recorded'}).
${violations}Plan the question with steps that avoid these problems. Use only the listed datasets and declared relationships.`;
}

/** Required concepts section of the router prompt (DA3.1), when the concept coverage guard is on. */
export function buildRouterRequiredConceptsSection(): string {
  return buildRequiredConceptsSection('route "clarify"');
}
