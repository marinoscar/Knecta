/**
 * SQL output rules that are not the ontology itself (BM.18, #255;
 * docs/specs/BENCHMARKS.md §14).
 *
 * Shared by the router prompt (the simple tier's one SQL statement) and the
 * benchmark's schema-only control prompt (`apps/api/src/benchmarks/control/`),
 * so that a paired benchmark measures the ontology and not a difference in
 * instructions. The router's text is unchanged by the extraction
 * (`benchmarks/control/__tests__/output-rules-parity.spec.ts`): changing a
 * rule here changes both arms and the agent's prompt.
 */

/** Dialect notes, one indented bullet per warehouse dialect. */
export const SQL_DIALECT_NOTES = `   - PostgreSQL: double-quoted identifiers, \`::type\` casts, \`ILIKE\` for case-insensitive matching.
   - Snowflake: identifiers are case-insensitive (stored uppercase); double-quote to preserve case; \`DATE_TRUNC\`, \`ILIKE\`, \`::type\` casts.
   - DuckDB (s3, azure_blob): PostgreSQL-compatible syntax; write every table with its full name as given, all parts of it (double-quote a part with special characters), never the table name alone.`;

/** Shape of the result: no artificial LIMIT, NULLs, time groupings, aliases and row order. */
export const SQL_OUTPUT_RULE =
  'Write the complete query without an artificial LIMIT unless the question asks for top N; the system applies a row cap and runs a dry run first. ' +
  'Handle NULLs explicitly, use DATE_TRUNC for time groupings, alias every output column, and order the rows as a reader expects (time ascending for trends, value descending for rankings).';
