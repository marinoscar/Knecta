import type { FieldValueList, ValueMatch } from '../../../ontologies/value-index/value-index.types';

/**
 * Stored column values from the value index (DA2.14), as the context pack
 * carries them: every value of small fields, and the phrases of the question
 * that matched a stored value.
 */
export interface ValueContext {
  matches: ValueMatch[];
  fieldValues: FieldValueList[];
}

/** A value as a quoted literal, so the model copies it exactly. */
function literal(value: string): string {
  return JSON.stringify(value);
}

/**
 * Build the "Column Values" prompt section for the given datasets in scope
 * (all datasets when the scope is empty). Returns an empty string when there
 * is nothing to show, so prompts are unchanged without a value index.
 */
export function buildValuesSection(context: ValueContext | null | undefined, scopeDatasets: string[] = []): string {
  if (!context) return '';
  const scope = new Set(scopeDatasets.map((d) => d.toLowerCase()));
  const inScope = (dataset: string) => scope.size === 0 || scope.has(dataset.toLowerCase());
  const lists = (context.fieldValues ?? []).filter((f) => inScope(f.dataset) && f.values.length > 0);
  const matches = (context.matches ?? []).filter((m) => inScope(m.dataset));
  if (lists.length === 0 && matches.length === 0) return '';

  const parts: string[] = [
    '## Column Values (from the value index)',
    'These are values the columns actually store, read from the warehouse. Rules:\n' +
      '- A filter literal on one of these columns (=, IN, <>) MUST be one of the values listed for it, written exactly as listed (case, spelling, codes).\n' +
      '- Map the user\'s words to the stored value (for example "California" to "CA" when the column stores state codes).\n' +
      '- If the user\'s term matches none of the listed values, do not guess a literal: say so in your assumptions (the plan\'s ambiguities, or the query notes).',
  ];
  if (matches.length > 0) {
    parts.push(
      '### Terms in the question that match stored values\n' +
        matches
          .map(
            (m) =>
              `- "${m.phrase}" → ${m.dataset}.${m.field} = ${literal(m.value)} (${m.matchType}${m.matchType === 'exact' ? '' : ', check that this is what the user means'})`,
          )
          .join('\n'),
    );
  }
  if (lists.length > 0) {
    parts.push(
      '### All values of small columns\n' +
        lists.map((f) => `- ${f.dataset}.${f.field}: ${f.values.map(literal).join(', ')}`).join('\n'),
    );
  }
  return `\n${parts.join('\n\n')}\n`;
}
