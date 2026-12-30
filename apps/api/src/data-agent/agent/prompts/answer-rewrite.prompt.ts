import { PlanArtifact, StepResultData } from '../types';

/**
 * Prompt for the one rewrite of a data answer whose numbers failed the answer
 * numbers check (DA3.4, #171). It carries the rows (the full structured result,
 * already bounded by the check's size limit), the plan and the caveats, and
 * asks for an answer written from these rows only.
 */
export function buildAnswerRewritePrompt(
  userQuestion: string,
  plan: PlanArtifact,
  steps: Array<{ stepId: number; description: string; data: StepResultData }>,
  caveats: string[],
  /** `buildNumberFormatsSection` of the answering steps (NF.8); empty: the prompt is unchanged. */
  numberFormats: string = '',
): string {
  const resultsSection = steps
    .map(({ stepId, description, data }) => {
      const header = data.columns.join(' | ');
      const separator = data.columns.map(() => '---').join(' | ');
      const rows = data.rows
        .map((row) => data.columns.map((_, i) => formatCell(row?.[i])).join(' | '))
        .join('\n');
      return `### Step ${stepId}: ${description}\n**Rows** (${data.rowCount}):\n${header}\n${separator}\n${rows}`;
    })
    .join('\n\n');

  const caveatsSection = caveats.length
    ? `\n## Limitations (state these briefly in a caveats note)\n${caveats.map((c) => `- ${c}`).join('\n')}\n`
    : '';

  return `You are a data storyteller. The previous answer cited figures that are not in the result; write the answer from these rows only.

## User's Question
${userQuestion}

## Plan
Intent: ${plan.intent}
Grain: ${plan.grain}

## Result rows
${resultsSection}
${caveatsSection}${numberFormats}
## Instructions

1. Start with a direct answer to the question.
2. Every number you write must be a value from the rows above, a row count, or a sum, average, minimum, maximum, difference or ratio of values in the rows. Do not write any other figure.
3. Copy values as they appear; you may round them.
4. Use a markdown table where it helps.
5. Be concise.`;
}

function formatCell(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
