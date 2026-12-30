/**
 * QDS.5 (#671): the prompt of the dataset query draft. It holds the saved
 * generation context (first, whole), the rules of a dataset query, the
 * catalog of the source as names only (`dataset-query-draft.catalog.ts`), the
 * current query, the earlier turns and the request, the last three as the
 * person typed them. Knecta adds no data value, sample, row or test result.
 * The prompt is stored in the call's LLM trace and never logged.
 */
import { contextBlock, type PromptContext } from '../context/context-block';

export interface DraftTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface QueryDraftPromptParams {
  /** The SQL engine in plain words, for example "PostgreSQL". */
  engine: string;
  /** The database the tables are in; null when the source names none. */
  database: string | null;
  /** #1325: every table has to be written with that database in front, as the catalog lists it. */
  nameDatabase?: boolean;
  /** The catalog block; names only. */
  catalog: string;
  /** Tables of the catalog that are not in the block. */
  omittedTables: number;
  /** Schemas of the source whose tables could not be listed for the draft. */
  omittedSchemas?: number;
  /** Tables of the block that are shown without all their columns. */
  shortenedTables?: number;
  request: string;
  currentSql: string | null;
  history: readonly DraftTurn[];
  context: PromptContext;
  /**
   * #676: the sources of a query over several. The query is then DuckDB SQL,
   * and each table is written with its source in front, as the catalog lists it.
   */
  sources?: readonly { name: string; engine: string }[];
}

const fenced = (sql: string) => `\`\`\`sql\n${sql}\n\`\`\``;

/** What the catalog block leaves out, said after it; empty when it holds the whole catalog. */
function notListed(p: QueryDraftPromptParams): string {
  const schemas = p.omittedSchemas ?? 0;
  const lines = [
    p.omittedTables > 0 ? `${p.omittedTables} more tables of the source are not listed here. Use only the tables listed.` : null,
    schemas > 0 ? `The tables of ${schemas} more ${schemas === 1 ? 'schema' : 'schemas'} of the source are not listed here. Use only the tables listed.` : null,
    (p.shortenedTables ?? 0) > 0 ? 'The tables above are too wide to show whole: some of their columns are not listed here. Use only the columns listed.' : null,
  ].filter((line) => line !== null);
  return lines.length > 0 ? `\n\n${lines.join('\n')}` : '';
}

export function buildQueryDraftPrompt(p: QueryDraftPromptParams): string {
  const refine = p.currentSql !== null;
  const parts = [
    `${contextBlock(p.context)}You write the SQL query of a dataset of a semantic model. A person describes the dataset in plain language; you answer with one read-only query in the ${p.engine} dialect${refine ? ', by changing their current query' : ''}. The query is checked in code before the person sees it and is refused when it breaks a rule below.`,
    `## Rules
- Dialect: ${p.engine}. Use only syntax this engine accepts.
- One statement: a single SELECT, which may start with WITH. No second statement and no trailing semicolon.
- Read only. Never INSERT, UPDATE, DELETE, MERGE, TRUNCATE, CREATE, ALTER, DROP, GRANT, COPY, CALL or EXECUTE, never SELECT ... INTO, never a session or transaction statement, and never a locking clause or hint (FOR UPDATE, FOR SHARE, LOCK IN SHARE MODE, WITH (NOLOCK) and the like).
${
      p.sources
        ? `- The query reads tables of ${p.sources.length} sources (${p.sources.map((s) => `${s.name}: ${s.engine}`).join('; ')}). Each table is read on its own connection and the join runs in DuckDB: no source sees the tables of another.
- Write every table with its source in front, exactly as the catalog lists it (source.schema.table, or source.database.schema.table where the catalog lists a database). A table name without its source is refused. Only the names of your own WITH queries are written without one.
- No function in FROM except generate_series and unnest. Never read a file, a path or an address, and never ATTACH anything.`
        : `- ${p.nameDatabase ? 'Write every table with its database and schema, exactly as the catalog lists it (database.schema.table). A table name without its database is refused.' : 'Write every table with its schema, exactly as the catalog lists it (schema.table). A table name without a schema is refused.'} Only the names of your own WITH queries are written without one.
- No function in FROM except generate_series and unnest. Never read a file, a path or an address.`
    }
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
${p.catalog || '(no table could be listed)'}${notListed(p)}`,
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

/** Characters of the refused query the retry prompt carries: a longer one is cut, so a huge answer cannot fill the model's window. */
export const MAX_REFUSED_SQL_IN_RETRY = 4000;
/** Problems named in the retry prompt; the rest are counted. */
export const MAX_PROBLEMS_IN_RETRY = 20;

/** The prompt of the one retry: the same prompt, the refused query (its start, when long) and what was wrong with it. */
export function buildQueryDraftRetryPrompt(prompt: string, refused: RefusedDraft): string {
  const cut = refused.sql.length - MAX_REFUSED_SQL_IN_RETRY;
  const sql = cut > 0 ? refused.sql.slice(0, MAX_REFUSED_SQL_IN_RETRY) : refused.sql;
  const problems = refused.problems.slice(0, MAX_PROBLEMS_IN_RETRY);
  const more = refused.problems.length - problems.length;
  return `${prompt}

## Your previous answer was refused
${fenced(sql)}${cut > 0 ? `\n(The refused query is cut here: ${cut} more characters are not shown.)` : ''}
The check in code found:
${problems.map((line) => `- ${line}`).join('\n')}${more > 0 ? `\n- and ${more} more problems` : ''}
Write the query again so that it passes every rule. When that is not possible, set "sql" to null and say why in "explanation".`;
}
