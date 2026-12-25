/**
 * Prompts of the schema-only control arm (BM.18, #255;
 * docs/specs/BENCHMARKS.md §14). Benchmark-only: nothing outside
 * `apps/api/src/benchmarks/` uses them.
 *
 * The model is given the question and the frozen schema dump of the suite
 * database, nothing else: no ontology, semantic model, metrics, value index,
 * verified examples or tools. The rules that are not the ontology (dialect
 * notes, result shape, time groupings, what today is) are the router's own constants, so
 * both arms are told the same thing apart from the ontology.
 */
import { SQL_DIALECT_NOTES, SQL_OUTPUT_RULE, todaySection } from '../../data-agent/agent/prompts/output-rules.prompt';
import { routerDialect } from '../../data-agent/agent/prompts/router.prompt';

export interface ControlPromptInput {
  databaseType: string;
  /** The stored schema dump of the suite (`files.schemaDump`). */
  schemaDump: string;
  /** The UTC date of the trial (#855), as the agent's prompts state it. */
  today?: string;
}

export function buildControlPrompt(input: ControlPromptInput): { system: string } {
  const dialect = routerDialect(input.databaseType);
  const system = `You answer questions about a database by writing ONE read-only SQL query. You see only the database schema below: tables, columns, types and the keys the database declares.

## Output

Reply with ONE JSON object and nothing else:
- To answer: {"status": "answer", "sql": "<one SELECT statement>"}
- When the schema below holds no data that answers the question: {"status": "cannot_answer", "reason": "<what is missing>"}

Never invent a table or a column. Do not answer a different question than the one asked.

## Writing the query

1. Database dialect: ${dialect}. Use schema-qualified table names exactly as listed below.
${SQL_DIALECT_NOTES}
2. ${SQL_OUTPUT_RULE}
3. One statement only: SELECT or WITH ... SELECT. Never write to the database.
${todaySection(input.today)}
## Database schema

${input.schemaDump.trim()}`;
  return { system };
}

/** The one repair call: the failed SQL and the warehouse error; the reply is the corrected SQL only. */
export function buildControlRepairPrompt(input: ControlPromptInput & { sql: string; error: string }): { system: string } {
  const { system } = buildControlPrompt(input);
  return {
    system: `${system}

## Repair

The query below failed its dry run on the database. Reply with ONE JSON object: {"status": "answer", "sql": "<the corrected SELECT statement>"}, or {"status": "cannot_answer", "reason": "..."} when it cannot be fixed.

Failed query:
${input.sql}

Error:
${input.error}`,
  };
}

export type ControlReply =
  | { status: 'answer'; sql: string }
  | { status: 'cannot_answer'; reason: string }
  | { status: 'invalid'; reason: string };

/**
 * Reads the model's reply: a JSON object (possibly in a code fence or after
 * some text). Anything else is `invalid`, never guessed into an answer.
 */
export function parseControlReply(text: string): ControlReply {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return { status: 'invalid', reason: 'the reply is empty' };
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return { status: 'invalid', reason: 'the reply is not a JSON object' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch {
    return { status: 'invalid', reason: 'the reply is not valid JSON' };
  }
  const obj = parsed as { status?: unknown; sql?: unknown; reason?: unknown };
  if (obj?.status === 'cannot_answer') {
    return { status: 'cannot_answer', reason: typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : 'not stated' };
  }
  if (obj?.status === 'answer' && typeof obj.sql === 'string' && obj.sql.trim()) {
    return { status: 'answer', sql: obj.sql.trim().replace(/;\s*$/, '') };
  }
  return { status: 'invalid', reason: 'the reply has neither an answer with SQL nor cannot_answer' };
}
