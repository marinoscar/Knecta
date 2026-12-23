import type { VerifiedExample } from '../../../ontologies/verified-queries/verified-query.types';

/**
 * The "Verified question and SQL pairs" prompt section (DA2.15).
 *
 * The examples come from the context pack (`contextPack.verifiedExamples`):
 * pairs a person with `ontologies:write` marked as verified for this
 * ontology, retrieved by similarity to the question. The section is appended
 * to the Planner and SQL Builder system prompts (and to the router's when it
 * exists). With no examples it is the empty string, so the prompts are
 * unchanged.
 */
export function buildVerifiedExamplesSection(
  examples: ReadonlyArray<Pick<VerifiedExample, 'question' | 'sql' | 'notes' | 'sourceKey'>> | null | undefined,
): string {
  if (!examples || examples.length === 0) return '';
  const entries = examples.map((e, i) => {
    const lines = [`### Example ${i + 1}`, `Question: ${e.question}`];
    if (e.sourceKey) lines.push(`Connection: ${e.sourceKey}`);
    if (e.notes) lines.push(`Notes: ${e.notes}`);
    lines.push('```sql', e.sql.trim(), '```');
    return lines.join('\n');
  });
  return (
    `\n\n## Verified question and SQL pairs for this ontology\n\n` +
    `People responsible for this ontology verified these questions and their SQL as correct. ` +
    `They also encode business rules that the schemas do not hold.\n\n` +
    `Rule: when the user's question is the same as an example apart from literals (names, ids, thresholds) ` +
    `or the time window, follow the example's structure (tables, joins, filters, grouping, expressions) ` +
    `and change only what differs. When the question is only related, use the examples as guidance ` +
    `for definitions and joins; do not copy parts that do not apply.\n\n` +
    entries.join('\n\n') +
    '\n'
  );
}
