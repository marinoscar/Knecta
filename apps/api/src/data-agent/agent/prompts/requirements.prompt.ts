/**
 * Explicit requirements (DA3.3, issue #170), shared by the router and the
 * Planner when `dataAgent.guards.requirementsCheck.enabled` is on. The model
 * only extracts what the question states; code (`utils/question-requirements.ts`)
 * keeps those grounded in the question and checks them against the SQL.
 */
export function buildRequirementsSection(): string {
  return `
## Explicit Requirements

Fill \`requirements\` with what the question explicitly states about the result, one entry each. Only what the question states in words: never infer one, never add a default (no year, top-N or order the question does not name). An empty list is correct when the question states none.
- \`kind\`: "year" (a calendar year: "in 2024"), "date_range" (explicit dates or periods: "Q1 2024", "from March to June 2024"), "relative_window" (a period relative to today: "last 30 days", "this month"), "top_n" ("top 5", "ten largest"), "order" ("highest first", "sorted by date"), "distinct" ("unique", "distinct", "how many different"), "ratio" ("percentage", "share", "rate", "average per"), "scale" ("in thousands"), "quantifier" ("every", "all", "none", "at least 3"), "filter_value" (a literal value to filter on: "Texas", "Electronics"), "output" (a requested output form: "as a list", "a chart").
- \`phrase\`: the exact words of the question that state it, copied from the question (do not paraphrase).
- \`value\`: the value as stated: the year ("2024"), the number for top_n ("5"), "asc" or "desc" for order, "percent" for a percentage, the quantifier ("every", "none", "at least 3"), the literal for filter_value; null when there is none.

A query you write must satisfy every requirement you list.
`;
}
