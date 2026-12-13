/**
 * Follow-up prompt sections (DA2.16, issue #124).
 *
 * Kept separate from the Planner and SQL Builder prompts and appended to them
 * by their nodes, so a follow-up ("now by region", "only last year") starts
 * from the previous query instead of re-deriving it.
 */
import type { PlanArtifact } from '../types';
import type { TurnSummary } from '../conversation/turn-summary';

/**
 * Planner (router) rule. With a previous data turn it explains how to decide
 * `followUpOf` and what to keep; without one it tells the model to set null.
 */
export function buildPlannerFollowUpSection(previousTurn: TurnSummary | null): string {
  if (!previousTurn) {
    return `

## Follow-up Questions

There is no previous data answer in this conversation. Set \`followUpOf\` to null.`;
  }
  return `

## Follow-up Questions

The most recent data answer is summarised under "Previous Conversation" (its question, datasets, metrics, filters, time window and SQL).

1. Decide whether the question refers to that previous result (for example "now by region", "only last year", "what about New York?", "show that again without X", "why is that one so high?").
   - If it does, set \`followUpOf\` to "previous".
   - If it is a new topic, set \`followUpOf\` to null and ignore the previous SQL, filters and time window entirely.
2. For a follow-up, start from the previous query and change only what the user asked to change:
   - Keep the metric definitions, the filters, the time window and the datasets of the previous turn unless the user changed them. Repeat the kept filters in \`filters\` and the kept time window in \`timeWindow\`, alongside any new ones.
   - When the user replaces a value (another state, another year), replace that filter; do not keep both.
   - List every change you made relative to the previous query in \`ambiguities\`, each with question "What changed from the previous query?" and the change as the assumption (for example "grouped by region instead of category; filters and time window unchanged").
   - Apply every change the user asked for: a new grouping, a ranking or top N ("which one has the most" means order and keep the top row), an added, removed or replaced filter, another time window. Describe the change in the step description.
   - The previous result rows are NOT available in this turn. A follow-up always queries the data again: plan SQL steps that start from the previous query, never a Python step that reads "the previous result".
   - A follow-up rarely needs clarification: the previous turn already settled the definitions.`;
}

/**
 * SQL Builder section: the previous SQL to start from. Returned only when the
 * plan is a follow-up of a previous data turn that has SQL; empty otherwise.
 */
export function buildSqlBuilderFollowUpSection(
  plan: Pick<PlanArtifact, 'followUpOf'> | null | undefined,
  previousTurn: TurnSummary | null,
): string {
  if (!plan || plan.followUpOf !== 'previous' || !previousTurn || previousTurn.sql.length === 0) return '';

  const definitions = (previousTurn.metricDefinitions ?? [])
    .map((m) => `- ${m.name} = ${m.expression}`)
    .join('\n');
  const sql = previousTurn.sql
    .map((s, i) => `${previousTurn.sql.length > 1 ? `Step ${i + 1}:\n` : ''}\`\`\`sql\n${s}\n\`\`\``)
    .join('\n\n');

  return `

## Previous Query (this question is a follow-up)

The plan is a follow-up of the previous answer. Start from the previous SQL below and change only what the plan says changed:
- Keep the metric expressions, joins, filters (WHERE and HAVING) and time window exactly as they are, unless the plan or the question changes them.
- Apply every change the plan and the question ask for (grouping, ordering, a top N or LIMIT, a filter added, removed or replaced, the time window). Returning the previous SQL unchanged is wrong unless the user asked to see the same result again.
- Do not re-derive a metric definition or switch to another dataset or column for the same concept.
- Say in \`notes\` what you changed relative to the previous SQL.

Previous question: ${previousTurn.question || '(not recorded)'}
Previous filters: ${previousTurn.filters.length ? previousTurn.filters.join('; ') : 'none'}
Previous time window: ${previousTurn.timeWindow || 'none'}
${definitions ? `Metric definitions used:\n${definitions}\n` : ''}
Previous SQL:
${sql}`;
}
