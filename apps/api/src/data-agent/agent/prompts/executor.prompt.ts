/**
 * Builds the SQL repair prompt. `failedSql` must be the step's FULL query
 * (never the LIMITed pilot), because the repaired text is executed as the full query.
 */
export function buildExecutorRepairPrompt(
  stepDescription: string,
  failedSql: string,
  errorMessage: string,
  databaseType: string,
  datasetSchemas?: string,
  /** DA3.5: the unknown-name line (`formatNameSuggestions`); omitted when the error names no unknown table or column. */
  nameSuggestions?: string,
  /** #558: the results of the steps this one depends on; omitted when there are none. */
  earlierResults?: string,
): string {
  const earlierSection = earlierResults
    ? `\n## Results of Earlier Steps\nUse the actual values below in place of any placeholder or bind variable, written as SQL literals.\n\n${earlierResults}\n`
    : '';
  const suggestionSection = nameSuggestions ? `\n## Unknown Name\n${nameSuggestions}\n` : '';
  const schemaSection = datasetSchemas
    ? `\n## Dataset Schemas (from semantic model)\n\nUse these column names and types to fix the SQL. CRITICAL: Use ONLY column names that appear in these schemas. Do NOT invent or guess column names.\n\n${datasetSchemas}\n`
    : '';

  return `Fix the following failed SQL query and return ONLY the corrected SQL query (no markdown fences, no explanation).

## Database Type
${databaseType}
${schemaSection}
## Step
${stepDescription}

## Failed SQL
${failedSql}

## Error Message
${errorMessage}
${suggestionSection}${earlierSection}
## Rules
- Fix only what the error requires. Keep the query's meaning, filters, grouping and joins.
- Do NOT reduce the size of the result set: do not add a LIMIT, TOP, FETCH FIRST or sampling clause, and do not lower an existing one.

Return ONLY the corrected SQL.`;
}

export function buildPythonGenerationPrompt(
  stepDescription: string,
  strategy: string,
  sqlData: string | null,
  priorContext: string,
  datasetSchemas?: string,
  webSearchEnabled: boolean = false,
): string {
  const dataSection = sqlData
    ? `\n## Data from SQL Query\n\`\`\`\n${sqlData}\n\`\`\``
    : '';

  const schemaSection = datasetSchemas
    ? `\n## Dataset Schemas (for reference)\n\nThese are the authoritative column definitions from the semantic model:\n\n${datasetSchemas}\n`
    : '';

  return `Write Python code for the following analysis step. Output ONLY executable Python code — no markdown fences, no explanation.

## Task
${stepDescription}
${dataSection}
${schemaSection}
${priorContext ? `\n## Results from Prior Steps\n${priorContext}` : ''}

## Available Libraries
pandas, numpy, matplotlib, seaborn, scipy

## Rules
- Use print() for text output
- Use matplotlib/seaborn for charts (they are auto-saved)
- If working with SQL result data, parse it from the pipe-delimited format
- Be concise — no unnecessary comments${webSearchEnabled ? `\n\nWeb search is available but AVOID using it during SQL execution or Python analysis. Focus on executing the provided queries.` : ''}`;
}
