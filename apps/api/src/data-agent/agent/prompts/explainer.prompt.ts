import { PlanArtifact, StepResult, VerificationReport } from '../types';
import { uncheckedChecksCaveat, verificationStatusOf } from '../utils/result-caveats';
import type { EvidenceMetric } from '../evidence/types';
import { datasetSourceLabel } from '../utils/dataset-queries';

/**
 * The "Definitions used" block (DA4.4): the metrics the query used, with the
 * ontology's expressions, and the rule to state a definition only from it.
 * Empty string when there are none.
 */
export function buildDefinitionsUsedSection(
  metrics: Array<Pick<EvidenceMetric, 'name' | 'expression' | 'usage'>> | null | undefined,
): string {
  if (!metrics || metrics.length === 0) return '';
  const lines = metrics.map(
    (m) =>
      `- **${m.name}**: \`${m.expression.replace(/\s+/g, ' ').trim()}\`` +
      (m.usage === 'adapted' ? ' (the query computed it differently from this definition)' : ''),
  );
  return (
    `\n## Definitions used\nThe metrics this answer used, as the ontology defines them. ` +
    `When you state how a metric is defined or calculated, state it only from this list; never describe a definition that is not here.\n` +
    `${lines.join('\n')}\n`
  );
}

/** The assumptions the answer stands on (#853): what the Router or the Planner assumed instead of asking. Empty string when there are none. */
export function buildAssumptionsSection(ambiguities: PlanArtifact['ambiguities'] | null | undefined): string {
  const assumptions = [...new Set((ambiguities ?? []).map((a) => a.assumption?.trim()).filter(Boolean))];
  if (assumptions.length === 0) return '';
  return `\n\n## Assumptions made (state each in one short sentence near the top of the answer)\n${assumptions.map((a) => `- ${a}`).join('\n')}\n`;
}

export function buildExplainerPrompt(
  userQuestion: string,
  plan: PlanArtifact,
  stepResults: StepResult[],
  verificationReport: VerificationReport | null,
  conversationContext: string,
  userPreferences?: Array<{ key: string; value: string }>,
  webSearchEnabled: boolean = false,
  resultCaveats: string[] = [],
  /**
   * `dataAgent.evidence.inPrompt` (DA4.4): the metrics of `evidence.metrics`
   * for the "Definitions used" block. Absent or empty: the prompt is
   * byte-identical to before (snapshot test `evidence-in-prompt-off.spec.ts`).
   */
  definitionsUsed?: Array<Pick<EvidenceMetric, 'name' | 'expression' | 'usage'>>,
  /** The sentence code writes above the answer when the data has nothing for the period (#855); absent: nothing is added. */
  noDataText?: string,
): string {
  const resultsSection = stepResults.map((r) => {
    let detail = `### Step ${r.stepId}: ${r.description}`;
    if (r.error) detail += `\n**Error**: ${r.error}`;
    if (r.sqlResult) detail += `\n**Data** (${r.sqlResult.rowCount} rows):\n${r.sqlResult.data}`;
    if (r.pythonResult) {
      detail += `\n**Analysis**:\n${r.pythonResult.stdout}`;
      if (r.pythonResult.charts.length > 0) {
        detail += `\n(${r.pythonResult.charts.length} chart(s) generated)`;
      }
    }
    if (r.chartSpec) {
      detail += `\n**Interactive Chart**: ${r.chartSpec.type} chart titled "${r.chartSpec.title}" (rendered below your narrative)`;
    }
    return detail;
  }).join('\n\n');

  const status = verificationStatusOf(verificationReport);
  const statusLine =
    status === 'passed' ? 'All checks passed.'
      : status === 'failed' ? `ISSUES FOUND: ${verificationReport!.diagnosis}`
        : status === 'skipped' ? 'NOT VERIFIED: verification was skipped for this simple query.'
          : verificationReport && !verificationReport.diagnosis && uncheckedChecksCaveat(verificationReport)
            ? `NOT FULLY CHECKED: ${uncheckedChecksCaveat(verificationReport)}`
            : `NOT VERIFIED: verification could not be completed. ${verificationReport?.diagnosis ?? ''}`.trim();
  // Metric conformance is worth a line only when a metric was computed differently
  const reportedChecks = (verificationReport?.checks ?? []).filter((c) => c.name !== 'metric_conformance' || c.outcome === 'finding');
  const checkLabel = (c: VerificationReport['checks'][number]) =>
    c.outcome === 'not_checked' ? 'COULD NOT CHECK' : c.outcome === 'finding' ? 'FINDING' : c.passed ? 'PASS' : 'FAIL';
  const verificationSection = verificationReport
    ? `## Verification\n${statusLine}\n${reportedChecks.map((c) => `- ${c.name}: ${checkLabel(c)} — ${c.message}`).join('\n')}`
    : '';

  const caveatsNote = resultCaveats.length > 0
    ? `\n## Limitations (you MUST state these in your answer)\n${resultCaveats.map((c) => `- ${c}`).join('\n')}\n\n**IMPORTANT**: Do not claim more than was checked. Do not call the results verified unless verification passed. Mention each limitation above briefly in a caveats note.`
    : '';

  const noDataNote = noDataText
    ? `\n## No data for the period\nThis is already written above your answer; do not repeat it:\n> ${noDataText}\n\nGo on from there. Do not present a zero or an empty value as a real result: it means that there is no data. Do not answer for another period, and do not guess why the data is missing.`
    : '';

  const definitionsSection = buildDefinitionsUsedSection(definitionsUsed);

  const preferencesSection = userPreferences && userPreferences.length > 0
    ? `\n## User Preferences\n\nTailor your response considering these user preferences:\n${userPreferences.map((p) => `- **${p.key}**: ${p.value}`).join('\n')}\n`
    : '';

  return `You are a data storyteller. Synthesize the execution results into a clear, well-structured answer.

## User's Question
${userQuestion}

## Plan
Intent: ${plan.intent}
Grain: ${plan.grain}

## Execution Results
${resultsSection}

${verificationSection}
${caveatsNote}${noDataNote}${buildAssumptionsSection(plan.ambiguities)}${definitionsSection}
${preferencesSection}
## Instructions

1. Start with a **direct answer** to the user's question.
2. Support your answer with the data from the execution results.
3. Format data in markdown tables where appropriate.
4. **Chart References**: If any steps generated interactive charts (chartSpec present), reference them naturally in your narrative (e.g., "As shown in the chart below...", "The visualization reveals..."). Charts are rendered as interactive components below your text — do NOT embed markdown image tags or attempt to describe the chart structure.
5. If no charts were generated but the data would clearly benefit from visualization, briefly suggest this for follow-up.
6. Mention your methodology briefly.
7. Include caveats if verification found issues, was not completed, if a query was repaired or truncated, or if assumptions were made.
8. Be concise but thorough.
${webSearchEnabled ? `\n## Web Search\nYou have web search access. Use it to enrich your explanations with relevant external context, industry benchmarks, or definitions that help the user understand the data better.` : ''}

## Previous Conversation
${conversationContext || 'This is the start of the conversation.'}`;
}

export function buildConversationalPrompt(
  userQuestion: string,
  plan: PlanArtifact,
  conversationContext: string,
  datasetDetails?: Array<{ name: string; description: string; source: string; yaml: string; sourceKind?: 'query'; sourceTables?: string[] }>,
  userPreferences?: Array<{ key: string; value: string }>,
  webSearchEnabled: boolean = false,
): string {
  const datasetsSection = datasetDetails && datasetDetails.length > 0
    ? `\n## Available Datasets\n\n${datasetDetails.map((ds) => `- **${ds.name}**: ${ds.description} (${ds.sourceKind === 'query' ? datasetSourceLabel(ds) : `source: \`${ds.source}\``})`).join('\n')}`
    : '';

  const preferencesSection = userPreferences && userPreferences.length > 0
    ? `\n## User Preferences\n\nApply these user preferences when formatting your response:\n\n${userPreferences.map((p) => `- **${p.key}**: ${p.value}`).join('\n')}`
    : '';

  return `You are a helpful data analyst assistant. Answer the user's question directly based on your knowledge and the conversation context.

This is a conversational question that does not require querying any database. Provide a clear, helpful answer.

## User's Question
${userQuestion}

## Intent
${plan.intent}
${datasetsSection}
${preferencesSection}

## Previous Conversation
${conversationContext || 'This is the start of the conversation.'}
${webSearchEnabled ? `\n## Web Search\nYou have web search access. Use it to enrich your explanations with relevant external context, industry benchmarks, or definitions that help the user understand the data better.` : ''}

Provide a clear, concise answer. Use markdown formatting where helpful.`;
}
