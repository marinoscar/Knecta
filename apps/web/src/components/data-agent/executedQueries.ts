// The Insights panel's "SQL queries" section (DA4.20, #353): one entry per
// statement that ran, built from `metadata.executedQueries` (or, live, from the
// `query_database` tool events; for messages stored before #353, from the trace
// parser). Pure functions only: the component renders what these return.
import type { ExecutedQuery, ExecutedQueryKind, ExecutedQueryOrigin, StepCombineOutcome } from '../../types';
import { JOINED_IN_KNECTA, linkColumns, matchText, partLabel, type PartRead } from './answerSources';
import type { ReceiptEvidence } from './EvidenceReceipt';
import type { SqlQueryInfo } from './traceInsightsParser';

/** One query as the panel shows it. */
export interface SqlQueryEntry {
  key: string;
  label: string;
  stepId: number | null;
  kind: ExecutedQueryKind;
  origin: ExecutedQueryOrigin;
  engine: 'warehouse' | 'duckdb' | null;
  dialect: string | null;
  sql: string;
  standaloneSql?: string;
  runnableOnSource: boolean;
  rowCount: number | null;
  truncated: boolean;
  durationMs: number | null;
  error?: string;
  findingId: string | null;
  subQuestionId: string | null;
  /** The connection it ran on, in a model with several (#649). */
  sourceKey?: string;
  /** It read an input of the join in memory: no answer of its own (#649). */
  part?: boolean;
  /** The query datasets the statement names (#674); Knecta adds their queries when it runs. */
  queryDatasets?: string[];
  /** It joined results of several connections in memory (#649). */
  joined?: boolean;
  /** What the join used and how many keys matched, one line per relationship. */
  joinedOn?: string[];
}

/** A finding of a research message and its queries. */
export interface SqlQueryGroup {
  key: string;
  /** "Finding 2", or "Other queries" for statements that belong to no finding. */
  title: string;
  /** The sub-question the finding answers, when known. */
  subtitle: string | null;
  main: SqlQueryEntry[];
  supporting: SqlQueryEntry[];
}

export interface SqlQueriesView {
  research: boolean;
  total: number;
  /** Standard message: the queries in run order (answer and combine). */
  main: SqlQueryEntry[];
  /** Standard message: reconcile, probe, corroboration and exploration queries. */
  supporting: SqlQueryEntry[];
  /** Research message: the queries grouped by finding. */
  groups: SqlQueryGroup[];
}

/** Context that names the queries: the plan's steps, the research brief and findings. */
export interface SqlQueryLabelContext {
  planSteps?: Array<{ id: number; description: string }>;
  subQuestions?: Array<{ id: string; text: string }>;
  findings?: Array<{ id: string; subQuestionId: string }>;
  /** `metadata.mode === 'deep_research'` or a `metadata.research` block. */
  research?: boolean;
  /** The steps that read an input of another one (#649). */
  parts?: ReadonlyMap<number, PartRead>;
  /** How the steps joined several connections (#649). */
  combines?: ReadonlyArray<{ stepId: number; combine: StepCombineOutcome }>;
  /** Names the key columns of those joins. */
  evidence?: ReceiptEvidence | null;
}

export const SUPPORTING_KINDS: ReadonlySet<ExecutedQueryKind> = new Set(['probe', 'corroboration', 'reconcile', 'exploration']);

export const KIND_LABELS: Record<ExecutedQueryKind, string> = {
  answer: 'Answer',
  reconcile: 'Reconcile',
  probe: 'Probe',
  corroboration: 'Corroboration',
  combine: 'Combine',
  exploration: 'Exploration',
};

/** The origin chip; a model-written statement gets none. */
export const ORIGIN_LABELS: Record<ExecutedQueryOrigin, string | null> = {
  model: null,
  compiled: 'Compiled',
  repaired: 'Repaired',
  code: 'Built in code',
};

export const COMBINE_NOTE =
  'This step ran on combined results. Run the queries above first; it cannot run on your database as one statement.';

export const JOINED_NOTE =
  'Knecta joined the results of the connections in memory. It cannot run on one of your databases.';

/** The names of the query datasets a statement reads: trimmed, once each. */
export function queryDatasetNames(names: unknown): string[] {
  if (!Array.isArray(names)) return [];
  return [...new Set(names.filter((n): n is string => typeof n === 'string').map((n) => n.trim()).filter(Boolean))];
}

/**
 * Under a statement that reads query datasets (#674): why a name after FROM is
 * no table of the database. Names only, never a query. Null when it reads none.
 */
export function queryDatasetsNote(names: unknown): string | null {
  const list = queryDatasetNames(names);
  if (list.length === 0) return null;
  return list.length === 1
    ? `Reads the table from a query: ${list[0]}. Its query is added by Knecta when the statement runs.`
    : `Reads the tables from a query: ${list.join(', ')}. Their queries are added by Knecta when the statement runs.`;
}

/**
 * The query datasets of a statement of the evidence receipt: those of the
 * executed query with its id, else of one with the same text (a shared message
 * has no ids).
 */
export function queryDatasetsOfStatement(
  statement: { queryId?: string; sql: string },
  executed: ReadonlyArray<{ id?: string; sql?: string; queryDatasets?: string[] }> | null | undefined,
): string[] {
  const list = executed ?? [];
  const match = (statement.queryId ? list.find((q) => q.id === statement.queryId) : undefined) ?? list.find((q) => q.sql === statement.sql && q.queryDatasets?.length);
  return queryDatasetNames(match?.queryDatasets);
}

/** The kind of a query as its chip says it: a read for the join is no answer, and the join says where it ran (#649). */
export function kindLabelOf(entry: Pick<SqlQueryEntry, 'kind' | 'part' | 'joined'>): string {
  if (entry.joined) return JOINED_IN_KNECTA;
  return entry.part && entry.kind === 'answer' ? 'Read for the join' : KIND_LABELS[entry.kind];
}

/** What Copy puts on the clipboard: the warehouse statement when there is one, else the text that ran. */
export function copyTextOf(entry: Pick<SqlQueryEntry, 'sql' | 'standaloneSql'>): string {
  return entry.standaloneSql || entry.sql;
}

/** A combine step that cannot be copied as one statement for the user's database. */
export function needsCombineNote(entry: Pick<SqlQueryEntry, 'runnableOnSource' | 'standaloneSql'>): boolean {
  return !entry.runnableOnSource && !entry.standaloneSql;
}

function labelOf(q: ExecutedQuery, index: number, ctx: SqlQueryLabelContext): string {
  // A probe says what it looked at (#860); a statement sent back has no purpose
  if (q.kind === 'exploration') return (typeof q.purpose === 'string' && q.purpose.trim()) || 'Exploration query';
  if (q.subQuestionId) {
    const sq = ctx.subQuestions?.find((s) => s.id === q.subQuestionId);
    if (sq?.text) return sq.text;
  }
  if (q.stepId != null && !q.subQuestionId) {
    const part = ctx.parts?.get(q.stepId);
    if (part) return partLabel(part);
    const step = ctx.planSteps?.find((s) => s.id === q.stepId);
    if (step?.description) return step.description;
  }
  if (q.stepId != null) return `Step ${q.stepId}`;
  return `Query ${index + 1}`;
}

/** Entries from `metadata.executedQueries` (or the live list), in run order. */
export function entriesFromExecutedQueries(queries: ExecutedQuery[], ctx: SqlQueryLabelContext = {}): SqlQueryEntry[] {
  // An answer over several connections (#649); none of it is set for a model with one
  const several = new Set(queries.map((q) => q.sourceKey).filter(Boolean)).size > 1;
  const isJoin = (q: ExecutedQuery) => several && q.kind === 'combine' && q.engine === 'duckdb';
  const joinedSubQuestions = new Set(queries.filter((q) => q.subQuestionId && isJoin(q)).map((q) => q.subQuestionId));
  const across = (q: ExecutedQuery): Partial<SqlQueryEntry> => {
    if (isJoin(q)) {
      const links = q.subQuestionId ? [] : (ctx.combines ?? []).filter((c) => c.stepId === q.stepId).flatMap((c) => c.combine.links);
      return { joined: true, joinedOn: links.map((l) => `${linkColumns(l, ctx.evidence) ?? l.relationship}: ${matchText(l)}`) };
    }
    if (!q.sourceKey) return {};
    const part = q.subQuestionId ? joinedSubQuestions.has(q.subQuestionId) : q.stepId != null && Boolean(ctx.parts?.has(q.stepId));
    return { sourceKey: q.sourceKey, ...(part ? { part } : {}) };
  };
  return queries.map((q, i) => ({
    key: q.id || `q-${i}`,
    label: labelOf(q, i, ctx),
    stepId: q.stepId ?? null,
    kind: q.kind,
    origin: q.origin,
    engine: q.engine ?? null,
    dialect: q.dialect || null,
    sql: q.sql,
    standaloneSql: q.standaloneSql,
    runnableOnSource: q.runnableOnSource !== false,
    rowCount: q.rowCount ?? null,
    truncated: Boolean(q.truncated),
    durationMs: Number.isFinite(q.durationMs) ? q.durationMs : null,
    error: q.error,
    findingId: q.findingId ?? null,
    subQuestionId: q.subQuestionId ?? null,
    ...(queryDatasetNames(q.queryDatasets).length > 0 ? { queryDatasets: queryDatasetNames(q.queryDatasets) } : {}),
    ...across(q),
  }));
}

/** Entries for a message stored before #353: the SQL read out of the LLM traces, unchanged. */
export function entriesFromTraceQueries(queries: SqlQueryInfo[]): SqlQueryEntry[] {
  return queries.map((q, i) => ({
    key: `trace-${q.stepId}-${i}`,
    label: q.description ? `Step ${q.stepId}: ${q.description}` : `Step ${q.stepId}`,
    stepId: q.stepId,
    kind: 'answer',
    origin: 'model',
    engine: null,
    dialect: null,
    sql: q.sql,
    runnableOnSource: true,
    rowCount: null,
    truncated: false,
    durationMs: null,
    findingId: null,
    subQuestionId: null,
  }));
}

function findingNumber(id: string, ctx: SqlQueryLabelContext, order: string[]): number {
  const idx = ctx.findings?.findIndex((f) => f.id === id) ?? -1;
  if (idx >= 0) return idx + 1;
  const m = /^f(\d+)$/.exec(id);
  if (m) return Number(m[1]);
  return order.indexOf(id) + 1;
}

/** Splits entries into the answer queries and the supporting ones, and groups a research message by finding. */
export function buildSqlQueriesView(entries: SqlQueryEntry[], ctx: SqlQueryLabelContext = {}): SqlQueriesView {
  const research = Boolean(ctx.research) || entries.some((e) => e.findingId || e.subQuestionId);
  const isSupporting = (e: SqlQueryEntry) => SUPPORTING_KINDS.has(e.kind);
  if (!research) {
    return {
      research: false,
      total: entries.length,
      main: entries.filter((e) => !isSupporting(e)),
      supporting: entries.filter(isSupporting),
      groups: [],
    };
  }

  // The finding of a query: its own, else the finding of its sub-question.
  const findingOf = (e: SqlQueryEntry): string | null => {
    if (e.findingId) return e.findingId;
    if (e.subQuestionId) {
      const f = ctx.findings?.find((x) => x.subQuestionId === e.subQuestionId);
      return f ? f.id : `sq:${e.subQuestionId}`;
    }
    return null;
  };

  const order: string[] = [];
  const byKey = new Map<string, SqlQueryEntry[]>();
  const OTHER = '__other__';
  for (const e of entries) {
    const k = findingOf(e) ?? OTHER;
    if (!byKey.has(k)) {
      byKey.set(k, []);
      if (k !== OTHER) order.push(k);
    }
    byKey.get(k)!.push(e);
  }

  const findingKeys = order.filter((k) => !k.startsWith('sq:'));
  const groups: SqlQueryGroup[] = order.map((k) => {
    const list = byKey.get(k)!;
    let title: string;
    let subQuestionId: string | null = null;
    if (k.startsWith('sq:')) {
      subQuestionId = k.slice(3);
      const n = ctx.subQuestions?.findIndex((s) => s.id === subQuestionId) ?? -1;
      title = n >= 0 ? `Sub-question ${n + 1}` : 'Sub-question';
    } else {
      title = `Finding ${findingNumber(k, ctx, findingKeys)}`;
      subQuestionId = ctx.findings?.find((f) => f.id === k)?.subQuestionId ?? list.find((e) => e.subQuestionId)?.subQuestionId ?? null;
    }
    const subtitle = subQuestionId ? ctx.subQuestions?.find((s) => s.id === subQuestionId)?.text ?? null : null;
    return { key: k, title, subtitle, main: list.filter((e) => !isSupporting(e)), supporting: list.filter(isSupporting) };
  });
  const other = byKey.get(OTHER);
  if (other?.length) {
    groups.push({ key: OTHER, title: 'Other queries', subtitle: null, main: other.filter((e) => !isSupporting(e)), supporting: other.filter(isSupporting) });
  }
  return { research: true, total: entries.length, main: [], supporting: [], groups };
}

function withTerminator(sql: string): string {
  const trimmed = sql.trimEnd();
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`;
}

/**
 * Copy all: the answer and combine queries in run order, each preceded by a
 * comment line naming it, with its connection in a model with several (#649)
 * and the query datasets it reads (#674).
 * Supporting queries are left out.
 */
export function buildCopyAllText(entries: SqlQueryEntry[], connectionName: (key: string) => string = (key) => key): string {
  const parts: string[] = [];
  let n = 0;
  const where = (e: SqlQueryEntry) =>
    e.joined ? ' (joined in Knecta)' : e.kind === 'combine' ? ' (combine)' : e.sourceKey ? ` (connection ${connectionName(e.sourceKey).replace(/\s+/g, ' ')})` : '';
  for (const e of entries) {
    if (e.kind !== 'answer' && e.kind !== 'combine') continue;
    n += 1;
    const name = `-- ${n}. ${e.label.replace(/\s+/g, ' ').trim()}${where(e)}`;
    const lines = [name];
    if (needsCombineNote(e)) lines.push('-- Ran on combined results of the queries above; it cannot run on your database as one statement.');
    const reads = queryDatasetsNote(e.queryDatasets);
    if (reads) lines.push(`-- ${reads}`);
    lines.push(withTerminator(copyTextOf(e)));
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

/** "6 rows · 412 ms", with "truncated" when the result was cut. */
export function describeQueryResult(entry: Pick<SqlQueryEntry, 'rowCount' | 'durationMs' | 'truncated'>): string {
  const bits: string[] = [];
  if (entry.rowCount != null) bits.push(`${entry.rowCount.toLocaleString()} ${entry.rowCount === 1 ? 'row' : 'rows'}${entry.truncated ? ' (truncated)' : ''}`);
  if (entry.durationMs != null) bits.push(entry.durationMs < 1000 ? `${Math.round(entry.durationMs)} ms` : `${(entry.durationMs / 1000).toFixed(1)} s`);
  return bits.join(' · ');
}
