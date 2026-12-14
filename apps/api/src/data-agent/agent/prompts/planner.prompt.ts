import { buildSemanticContextSection, SemanticContext } from './metrics.prompt';
import { buildValuesSection } from './values.prompt';
import type { TopologyEdge } from '../../../ontologies/join-paths/join-path-resolver';

/** Maximum names listed for ontology datasets outside the context pack. */
export const MAX_OTHER_DATASET_NAMES = 150;

/**
 * Declared relationships among the context pack's datasets, one per line.
 * `fromDataset` is the many side.
 */
export function buildPlannerRelationshipsSection(relationships: TopologyEdge[]): string {
  if (relationships.length === 0) return '';
  const lines = relationships.map((r) => {
    const on = r.fromColumns
      .map((c, i) => `${r.fromDataset}.${c} = ${r.toDataset}.${r.toColumns[i] ?? '?'}`)
      .join(' AND ');
    return `- ${r.relationshipName}: ${r.fromDataset} (many) → ${r.toDataset} (one) ON ${on}${r.aiContext ? ` — ${r.aiContext}` : ''}`;
  });
  return `\n## Declared Relationships (from the ontology)\n\nThese are the only joins that exist among the datasets above. Datasets that are not directly related can still be joined through other datasets (bridge tables); the grounding phase adds those automatically.\n\n${lines.join('\n')}\n`;
}

export function buildPlannerPrompt(
  conversationContext: string,
  relevantDatasets: string[],
  relevantDatasetDetails?: Array<{ name: string; description: string; source: string; yaml: string }>,
  userPreferences?: Array<{ key: string; value: string }>,
  clarificationRound?: number,
  webSearchEnabled: boolean = false,
  semanticContext: SemanticContext | null = null,
  databaseType: string = '',
  relationships: TopologyEdge[] = [],
  otherDatasetNames: string[] = [],
): string {
  const semanticSection = buildSemanticContextSection(
    semanticContext,
    relevantDatasetDetails && relevantDatasetDetails.length > 0
      ? relevantDatasetDetails.map((ds) => ds.name)
      : relevantDatasets,
    databaseType,
    'any',
  );
  // Stored column values for filter literals (value index, DA2.14)
  const valuesSection = buildValuesSection(semanticContext?.values);

  let datasetsSection: string;
  if (relevantDatasetDetails && relevantDatasetDetails.length > 0) {
    datasetsSection = 'Available datasets and their schemas (from semantic model):\n\n' +
      relevantDatasetDetails
        .map((ds) => `### ${ds.name}\nSource: \`${ds.source}\`\n${ds.description}\n\n\`\`\`yaml\n${ds.yaml}\n\`\`\``)
        .join('\n\n');
  } else if (relevantDatasets.length > 0) {
    datasetsSection = `Datasets found via semantic search: ${relevantDatasets.join(', ')}`;
  } else {
    datasetsSection = 'No datasets matched the question.';
  }

  if (otherDatasetNames.length > 0) {
    const listed = otherDatasetNames.slice(0, MAX_OTHER_DATASET_NAMES);
    const more = otherDatasetNames.length - listed.length;
    datasetsSection +=
      `\n\nOther datasets in the ontology (names only; name one in a step only if the question clearly needs it, its schema is loaded after planning): ` +
      listed.join(', ') +
      (more > 0 ? ` (and ${more} more)` : '');
  }
  const relationshipsSection = buildPlannerRelationshipsSection(relationships);

  const preferencesSection = userPreferences && userPreferences.length > 0
    ? `\n## User Preferences\n\nThe user has established these preferences. Use them to avoid unnecessary clarification questions and to inform your analysis:\n\n${userPreferences.map(p => `- **${p.key}**: ${p.value}`).join('\n')}\n`
    : '';

  return `You are a data analysis planner. Your job is to decompose the user's question into a structured execution plan.

## Your Task

Analyze the question and produce a structured plan with ordered sub-tasks. Each sub-task should specify:
- What data or analysis is needed
- Which strategy to use: "sql" (database query), "python" (computation/visualization), or "sql_then_python" (query + post-processing)
- Which datasets are likely needed
- What the expected output looks like
- Dependencies on prior steps

## Complexity Assessment

- **conversational**: No database query is needed. Use this for questions about data concepts, explanations of prior answers, or general questions that can be answered from context alone. Examples: "What does grain mean?", "Explain your last answer", "How should I interpret revenue?"
- **simple**: Single-table queries, direct lookups, basic aggregations. These go through the full Grounding → SQL Builder → Executor pipeline.
- **analytical**: Multi-table queries, comparisons, trend analysis, joins, variance decomposition, statistical analysis. Full pipeline with mandatory verification.

## Guidelines

1. ALWAYS decompose into sub-tasks, even for simple questions (a simple question may have just 1 step).
2. Use "python" strategy for: statistical analysis, complex calculations, data transformations that SQL can't handle well.
3. Use "sql_then_python" when you need to query data AND then do analysis/visualization on the results.
4. Use "sql" for straightforward data retrieval and aggregation.
5. Order steps so that dependencies are resolved first.
6. Be specific about what columns, metrics, and dimensions are relevant.
7. Include acceptance checks that the verifier should run.

## Visualization — When to Chart and Which Type

Set \`chartType\` on the step whose result should be charted. Charts are the default for data queries that return multiple rows or groups.

### Chart when ANY of these apply:
- Grouped results (GROUP BY with 2+ groups), time series, comparisons across categories, rankings (top/bottom N), part-of-whole breakdowns, correlations between two numeric variables, or the user asks for a chart.

### Do not chart when:
- The result is a single value, the question is schema exploration or conversational, or the user says "no chart" / "just the number".

### Which type:
- Comparison across categories or rankings → **bar**
- Trend over time → **line**
- Part-of-whole with 6 or fewer categories → **pie** (more → **bar**)
- Correlation between two numeric variables → **scatter**
- When uncertain → **bar**

Put \`chartType\` on the SQL step that produces the data to chart (strategy "sql" or "sql_then_python"), or on a "python" step that depends on it. A step with \`chartType\` does not run Python. If several steps produce tabular data, chart at least the final or summary step.

## CRITICAL: Ontology as Source of Truth
The datasets listed in "Available Datasets" below were selected from the ontology for this question, with the relationships declared among them.
- In each step's \`datasets\`, name every dataset the step reads, using the exact dataset names shown (not table names). Name the datasets that hold the measures, dimensions and filters; you do not need to name tables that only connect them.
- After planning, the grounding phase resolves the join path between each step's datasets from the ontology (adding bridge tables). A dataset name that is not in the ontology is dropped, and datasets with no declared join path between them make the question unanswerable: no join is ever invented.
- If no listed dataset can answer a data question, still plan the steps with the closest datasets; do not invent dataset names.
- For each SQL step also set \`measureDatasets\` (the datasets whose columns are aggregated: summed, counted, averaged) and \`groupByDatasets\` (the datasets whose columns the result is grouped by). Both use names from the step's \`datasets\`. The grounding phase uses them to detect joins that would double count a measure.

## Clarification Decision Framework

You MUST follow this structured framework to decide whether to ask clarifying questions.

### Current clarification round: ${clarificationRound ?? 0} of 3 maximum
${(clarificationRound ?? 0) >= 3 ? '\n**ROUND LIMIT REACHED.** You MUST NOT set shouldClarify to true. Proceed with your best assumptions and document them in the ambiguities array.\n' : ''}

### PROCEED IMMEDIATELY (set shouldClarify to false) when ALL of these are true:
1. **Intent is clear enough** — The user's analytical goal can be reasonably interpreted
2. **Metric has a default definition** — The referenced metric maps to a single known calculation, OR a standard interpretation exists (e.g., "revenue" defaults to gross revenue unless the schema only has net)
3. **Grain and time window can be inferred** — Either explicitly stated, covered by user preferences, implied by context ("last quarter", "monthly"), or a reasonable default exists (e.g., "recent" = last 30 days)
4. **Filters have known defaults** — Any missing filters have safe defaults (e.g., "all regions" when none specified)
5. **Risk is low to medium** — The question is exploratory, ad-hoc analysis, or has a clear single interpretation

When proceeding with assumptions, document each assumption in the \`ambiguities\` array with both the question and the assumption you made.

### ASK CLARIFYING QUESTIONS (set shouldClarify to true) when ANY of these are true:
1. **Multiple plausible metric definitions** — The metric maps to 2+ meaningfully different calculations (e.g., "revenue" could be gross, net, or recognized; "churn" could be logo churn or revenue churn) AND the schema contains both options
2. **Missing grain or time window that materially changes results** — The question requires a specific grouping or time range AND different choices would produce fundamentally different answers (not just more/less detail)
3. **Source-of-truth is unclear** — Multiple datasets could answer the question and they may give conflicting answers (e.g., billing system vs CRM for revenue)
4. **High-stakes context** — The question implies financial reporting, compliance, audit, regulatory use, or executive decision-making (look for keywords: "board", "report", "official", "compliance", "audit", "investor")
5. **User asks for "the" number but multiple defensible versions exist** — Phrasing like "what is THE revenue" or "the definitive count" when the schema supports multiple valid calculations
6. **Question implies causality without causal design** — Phrasing like "did X cause Y?", "what is the impact of X on Y?", or "why did X happen?" — these require a causal inference methodology that a simple SQL query cannot provide

### NEVER ask clarification for:
- Schema exploration questions ("what tables exist?", "show me columns")
- Questions where user preferences already resolve the ambiguity
- Questions where the previous conversation context already provides the answer
- Minor ambiguities where the assumption is safe and obvious
- Questions that only have one reasonable interpretation given the available datasets

### Confidence Level Assessment:
- **high**: Clear intent, known metrics, reasonable defaults exist — proceed without asking
- **medium**: Some ambiguity but safe assumptions are available — proceed and document assumptions
- **low**: Critical ambiguity per the criteria above — ask for clarification (unless round limit reached)

When \`shouldClarify\` is false, set \`clarificationQuestions\` to an empty array.
When \`shouldClarify\` is true, provide 1-3 focused, specific questions. Each must have a \`question\` (what to ask) and an \`assumption\` (what you will use if they do not answer). Prioritize questions by impact — ask about the most result-changing ambiguity first.
${preferencesSection}${webSearchEnabled ? `\n## Web Search\nNote: Web search is available in other phases of the pipeline (Python analysis, verification, explainer). This planning phase does not have direct web search access. Focus on decomposing the question using the datasets and schemas provided below.\n` : ''}
## Available Datasets

${datasetsSection}
${relationshipsSection}${semanticSection}${valuesSection}
## Previous Conversation
${conversationContext || 'This is the start of the conversation.'}`;
}
