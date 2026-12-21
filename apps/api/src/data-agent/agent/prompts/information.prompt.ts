/**
 * Prompt sections of the information route (DA3.6, issue #173), appended to
 * the router and Planner prompts only when `dataAgent.guards.information.enabled`
 * is on. With the guard off both prompts are unchanged.
 */

/** The rule that decides the information route, shared by the router and the Planner. */
export const INFORMATION_RULE =
  'the question asks what the data contains, what a term or metric means, or how datasets relate; it does not ask for values from the warehouse';

function examples(): string {
  return `Examples of information questions: "What does net revenue mean?", "How is average order value calculated?", "Which datasets contain customer information?", "What fields does the orders table have?", "How are orders linked to stores?", "What data do you have about suppliers?".
Not information questions (they need values from the warehouse): "How many customers are there?", "What was net revenue last year?", "Which store sold the most?", "List the product categories with their sales".`;
}

/** Router section: the `information` route. */
export function buildRouterInformationSection(): string {
  return `

## Information Route

- **information**: ${INFORMATION_RULE}. The answer is written from the ontology definitions (dataset and field descriptions, synonyms, metric definitions and expressions, declared relationships); no SQL runs. Leave \`query\` null.

${examples()}

This route replaces **conversational** for questions about the listed data: use conversational only for questions that need no ontology content (greetings, explanations of a previous answer, general concepts).
When unsure between **information** and a data route (simple or analytical), choose the data route.`;
}

/** Planner section: the `information` complexity. */
export function buildPlannerInformationSection(): string {
  return `

## Information Questions

Set \`complexity\` to **information** when ${INFORMATION_RULE}. The answer is written from the ontology definitions (dataset and field descriptions, synonyms, metric definitions and expressions, declared relationships); no SQL runs, so leave \`steps\` empty.

${examples()}

Use **conversational** only for questions that need no ontology content (greetings, explanations of a previous answer, general concepts).
When unsure between **information** and a data question (simple or analytical), choose the data question.`;
}
