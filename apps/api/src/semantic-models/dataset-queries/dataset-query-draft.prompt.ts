/**
 * QDS.5 (#671): the prompt of the dataset query draft. It holds the saved
 * generation context (first, whole), the rules of a dataset query, the
 * catalog of the source as names only (`dataset-query-draft.catalog.ts`), the
 * current query, the earlier turns and the request, the last three as the
 * person typed them. Knecta adds no data value, sample, row or test result.
 * The prompt is stored in the call's LLM trace and never logged.
 */
import { contextBlock } from '../context/context-block';

export interface DraftTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface QueryDraftPromptParams {
  /** The SQL engine in plain words, for example "PostgreSQL". */
  engine: string;
  /** The database the tables are in; null when the source names none. */
  database: string | null;
  /** The catalog block; names only. */
  catalog: string;
  /** Tables of the catalog that are not in the block. */
  omittedTables: number;
  request: string;
  currentSql: string | null;
  history: readonly DraftTurn[];
  context: string | null;
}

const fenced = (sql: string) => `\`\`\`sql\n${sql}\n\`\`\``;

export function buildQueryDraftPrompt(p: QueryDraftPromptParams): string {
  const refine = p.currentSql !== null;
  const parts = [
    `${contextBlock(p.context)}You write the SQL query of a dataset of a semantic model. A person describes the dataset in plain language; you answer with one read-only query in the ${p.engine} dialect${refine ? ', by changing their current query' : ''}. The query is checked in code before the person sees it and is refused when it breaks a rule below.`,
    `## Rules
- Dialect: ${p.engine}. Use only syntax this engine accepts.
- One statement: a single SELECT, which may start with WITH. No second statement and no trailing semicolon.
- Read only. Never INSERT, UPDATE, DELETE, MERGE, TRUNCATE, CREATE, ALTER, DROP, GRANT, COPY, CALL or EXECUTE, never SELECT ... INTO, never a session or transaction statement, and never a locking clause or hint (FOR UPDATE, FOR SHARE, LOCK IN SHARE MODE, WITH (NOLOCK) and the like).
- Write every table with its schema, exactly as the catalog lists it (schema.table). A table name without a schema is refused. Only the names of your own WITH queries are written without one.
- No function in FROM except generate_series and unnest. Never read a file, a path or an address.
- Use only tables and columns of the catalog below, spelled as listed. Never invent a table or a column. When the catalog does not hold what the request needs, set "sql" to null and say in "explanation" what is missing.
- Join tables on declared keys and foreign keys where the catalog lists them.
- Give every result column a plain, distinct name: alias every expression, and alias columns of different tables that share a name.
- You see names only, never data. Filter on a value only when the person stated it; do not guess a code or a status value.
- No ORDER BY and no LIMIT unless the person asks for them: a dataset is the whole set of rows.
- A dataset query can only read. When the person asks to change, add or remove data or tables (for example "delete the inactive customers"), set "write_requested" to true and "sql" to null, and say in "explanation" that a dataset query can only read.${
      refine
        ? `
- Keep the person's current query. Change only what the request asks for; keep its tables, joins, names, comments, line breaks and indentation everywhere else, so the change is easy to see.`
        : ''
    }`,
    `## Catalog${p.database ? ` of database ${p.database}` : ''} (names only; you see no data)
${p.catalog || '(no table could be listed)'}${p.omittedTables > 0 ? `\n\n${p.omittedTables} more tables of the source are not listed here. Use only the tables listed.` : ''}`,
  ];
  if (p.history.length > 0) {
    parts.push(`## Earlier turns\n${p.history.map((t) => `${t.role === 'user' ? 'Person' : 'Assistant'}: ${t.text}`).join('\n')}`);
  }
  if (refine) parts.push(`## Current query\n${fenced(p.currentSql!)}`);
  parts.push(`## Request\n${p.request}`);
  parts.push(`## Answer
Return JSON with:
- "sql": the whole query as text, or null when you write none.
- "explanation": two or three plain sentences for the person: what the query returns, the tables it reads and how they are joined${refine ? ', and what you changed' : ''}. No SQL in it.
- "write_requested": true only when the person asked to change data.`);
  return parts.join('\n\n');
}

export interface RefusedDraft {
  sql: string;
  /** Each problem in words: its code and place, the table and the nearest name. Names only. */
  problems: readonly string[];
}

/** The prompt of the one retry: the same prompt, the refused query and what was wrong with it. */
export function buildQueryDraftRetryPrompt(prompt: string, refused: RefusedDraft): string {
  return `${prompt}

## Your previous answer was refused
${fenced(refused.sql)}
The check in code found:
${refused.problems.map((line) => `- ${line}`).join('\n')}
Write the query again so that it passes every rule. When that is not possible, set "sql" to null and say why in "explanation".`;
}
