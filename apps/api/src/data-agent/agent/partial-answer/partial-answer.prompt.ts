import type { PartialAnswer } from './partial-answer';

/** Prompt text of mode `on` (BF.6, #1233). In every other mode nothing here reaches a prompt. */

/** After "Required Concepts and Missing Data", in the Router's and the Planner's prompt. */
export function buildEssentialSection(): string {
  return `
## Extras With No Data

Set \`essential\` on every entry of \`requiredConcepts\`:
- \`true\` for what the question is about: the measure, the entity, and what the result is broken down or ranked by.
- \`false\` only when the question still has a useful, true answer without it: one more column to show, or one more filter.
- When you are not sure, \`true\`.

A filter on a property gets two entries: the property (kind "attribute", for example "risk level") and the value (kind "filter_value", for example "high").

When an entry of kind "attribute" has \`mappedTo\` null and is not essential, plan and write the rest of the question without it and without the filter on it. Do not select it, filter on it, group by it, put a placeholder or a NULL column for it, or use another column in its place, and make no assumption about it. Code tells the user what was left out.

This holds for those entries only. Never leave out anything else because it has no data: a value alone ("gold clients"), a measure, an entity and an essential entry follow the rules above.
`;
}

/** The words of the question only: the names in the business model stay out of every prompt. */
const list = (partial: PartialAnswer): string => partial.phrases.map((p) => `- ${p}`).join('\n');

/** For the SQL Builder and the repair of a simple query; empty when nothing is left out. */
export function buildLeftOutSqlSection(partial: PartialAnswer | null | undefined): string {
  if (!partial) return '';
  return `

## Left Out: No Data

The question also asks for these. They have no data, and the user is told so:
${list(partial)}

Write the SQL without them. Do not select them, filter on them or group by them, do not return a placeholder or a NULL column for them, and do not use another column in their place. Make no assumption about them.
`;
}

/** For the Explainer; empty when nothing is left out. */
export function buildLeftOutAnswerSection(partial: PartialAnswer | null | undefined): string {
  if (!partial) return '';
  return `

## Left out of the answer
The question also asks for these. They have no data:
${list(partial)}

The user is already told, above your answer, that they are not shown and that nothing is filtered by them. Do not repeat it. The results say nothing about them: do not describe, estimate or guess them, do not say or imply that the results are filtered by them, and do not present another column in their place.`;
}
