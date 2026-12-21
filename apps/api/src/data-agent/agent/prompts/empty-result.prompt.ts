/**
 * The one repair call of the empty-result probe (DA3.2, #169): the query
 * returned no rows, and running each literal filter alone showed which
 * filters match nothing. The model may only change those filters' literals;
 * the Executor checks that in code and discards anything else.
 *
 * Idea ported from NVIDIA Auto Ontology `react/empty_result.py`
 * (Apache-2.0, NVIDIA/auto-ontology commit 6fd52f0); wording is Knecta's.
 */

export interface EmptyResultRepairFilter {
  /** The filter as written, e.g. `o.status = 'Shipped'`. */
  condition: string;
  column: string;
  /** Stored values close to the literal, or a sample. */
  values?: string[];
  /** The stored range. */
  range?: { min: string | null; max: string | null };
}

export function buildEmptyResultRepairPrompt(sql: string, filters: EmptyResultRepairFilter[], databaseType: string): string {
  const lines = filters.map((f) => {
    let evidence: string;
    if (f.values && f.values.length > 0) {
      evidence = `stored values: ${f.values.map((v) => JSON.stringify(v)).join(', ')}`;
    } else if (f.range) {
      evidence = `stored range: ${f.range.min ?? 'NULL'} to ${f.range.max ?? 'NULL'}`;
    } else {
      evidence = 'no stored values available';
    }
    return `- \`${f.condition}\` (column ${f.column}): matches no rows on its own; ${evidence}`;
  });
  return `The SQL query below ran on ${databaseType} and returned no rows. Each filter was then run alone on its table. These filters match no rows even on their own:

${lines.join('\n')}

## Query
${sql}

## Rules
- Change ONLY the literal value(s) of the filters listed above, to the stored form of the same value (for example a different letter case, a zero-padded code, a number instead of a string).
- Keep everything else exactly as written: every table, join, column, function, operator, grouping, ordering, limit and every other filter. Do not add or remove conditions or literals.
- If no stored value means the same thing as the filter's literal, return the query unchanged.

Return ONLY the SQL query (no markdown fences, no explanation).`;
}
