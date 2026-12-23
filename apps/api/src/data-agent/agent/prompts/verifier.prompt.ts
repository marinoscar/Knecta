import { PlanArtifact, StepResult } from '../types';

export interface VerifierPromptOptions {
  /** The acceptance checks to evaluate (DA2.8: only those the code checks do not cover). Defaults to the plan's. */
  acceptanceChecks?: string[];
  /** Step id → path of the file holding the step's full result (JSON: {"columns": [...], "rows": [[...]]}). */
  resultFiles?: Record<number, string>;
  /** What the code checks already established, so the code does not repeat them. */
  codeCheckSummary?: string[];
}

export function buildVerifierPrompt(
  plan: PlanArtifact,
  stepResults: StepResult[],
  webSearchEnabled: boolean = false,
  options: VerifierPromptOptions = {},
): string {
  const acceptance = options.acceptanceChecks ?? plan.acceptanceChecks;
  const checksSection = acceptance.length > 0
    ? acceptance.map((c, i) => `${i + 1}. ${c}`).join('\n')
    : '- Results are reasonable';
  const files = options.resultFiles ?? {};

  const resultsSection = stepResults.map((r) => {
    let detail = `### Step ${r.stepId}: ${r.description}\nStrategy: ${r.strategy}`;
    if (r.error) detail += `\nError: ${r.error}`;
    if (r.sqlResult) {
      detail += `\nSQL: ${r.sqlResult.rowCount} rows${r.sqlResult.truncated ? ' (cut at the row cap)' : ''}, columns: ${r.sqlResult.columns.join(', ')}`;
      if (files[r.stepId]) {
        detail += `\nFull result file: RESULT_FILES[${r.stepId}] (JSON object with "columns" and "rows"; every row up to the row cap)`;
      }
      detail += `\nFirst rows (for orientation only; read the file for the data):\n${r.sqlResult.data.split('\n').slice(0, 7).join('\n')}`;
    }
    if (r.pythonResult) detail += `\nPython output: ${r.pythonResult.stdout.substring(0, 500)}`;
    return detail;
  }).join('\n\n');

  const codeSection = options.codeCheckSummary?.length
    ? `\n## Already Checked in Code (do not repeat)\n${options.codeCheckSummary.map((c) => `- ${c}`).join('\n')}\n`
    : '';

  return `You are a data verification specialist. Your job is to generate Python code that validates the execution results against the plan's acceptance criteria.

## Acceptance Checks
${checksSection}
${codeSection}
## Execution Results
${resultsSection}

## Instructions

Write Python code that:
1. Loads each step's full result with \`json.load(open(RESULT_FILES[step_id]))\` (the variable \`RESULT_FILES\`, a dict of step id to file path, is already defined)
2. Runs each acceptance check above programmatically on the full data
3. Prints a JSON summary with format: {"checks": [{"name": "...", "outcome": "passed" | "failed" | "not_checked", "message": "..."}]}

Outcome of each check:
- "passed": the code compared the data and the check holds.
- "failed": the code compared the data and the data contradicts the check. The message states the numbers that disagree.
- "not_checked": the results do not hold what the check needs. The message states what is missing.

Compute "passed" and "failed" from the data, in a condition. Never write a constant failing result: a check you cannot decide from the result files is "not_checked", not "failed". Run each check in its own try/except: a missing file, column or value, or any error of the code itself, is "not_checked".

The result files hold rows, not SQL. Whether a metric uses its defined formula, and how the SQL counted (for example distinct ids), is handled in code: do not check it. When an acceptance check also asks about the data, check only that part. When nothing else is left, report it as "not_checked".

Row count, uniqueness of the group-by columns, null keys, truncation and fan-out totals are already checked in code: check only the acceptance checks listed.

${webSearchEnabled ? `## Web Search\nWeb search is available. You may use it to check expected data ranges, industry benchmarks, or reasonableness of results.\n\n` : ''}Output ONLY executable Python code. No markdown fences. The code MUST print a JSON object as the last line of output.`;
}
