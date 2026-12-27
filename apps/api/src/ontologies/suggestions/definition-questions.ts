/**
 * Questions about what a term of the business model means (BF.5, #1232):
 * built in code, for an ontology that has business concepts and no data.
 */

/** "What is a Supplier?", "What is an Order?" */
export function definitionQuestion(term: string): string {
  const name = term.trim();
  return `What is ${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}?`;
}

/** Concepts read to find enough with a definition: value types stand between the entities of a layer. */
export const DEFINITION_CANDIDATES = 60;

/** The first `max` entity concepts that have a definition, as questions. */
export function definitionQuestions(
  concepts: ReadonlyArray<{ name: string; type: string; displayName: string | null; document: { description?: string } }>,
  max: number,
): string[] {
  const names = concepts
    .filter((c) => c.type === 'EntityType' && !!c.document.description?.trim())
    .map((c) => c.displayName?.trim() || c.name);
  return [...new Set(names)].slice(0, max).map(definitionQuestion);
}
