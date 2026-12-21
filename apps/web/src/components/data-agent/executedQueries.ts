// The Insights panel's "SQL queries" section (DA4.20, #353): one entry per
// statement that ran, built from `metadata.executedQueries` (or, live, from the
// `query_database` tool events; for messages stored before #353, from the trace
// parser). Pure functions only: the component renders what these return.
import type { ExecutedQuery, ExecutedQueryKind, ExecutedQueryOrigin } from '../../types';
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
  /** Standard message: reconcile, probe and corroboration queries. */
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
}

export const SUPPORTING_KINDS: ReadonlySet<ExecutedQueryKind> = new Set(['probe', 'corroboration', 'reconcile']);

export const KIND_LABELS: Record<ExecutedQueryKind, string> = {
  answer: 'Answer',
  reconcile: 'Reconcile',
  probe: 'Probe',
  corroboration: 'Corroboration',
  combine: 'Combine',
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

/** What Copy puts on the clipboard: the warehouse statement when there is one, else the text that ran. */
export function copyTextOf(entry: Pick<SqlQueryEntry, 'sql' | 'standaloneSql'>): string {
  return entry.standaloneSql || entry.sql;
}

/** A combine step that cannot be copied as one statement for the user's database. */
export function needsCombineNote(entry: Pick<SqlQueryEntry, 'runnableOnSource' | 'standaloneSql'>): boolean {
  return !entry.runnableOnSource && !entry.standaloneSql;
}

function labelOf(q: ExecutedQuery, index: number, ctx: SqlQueryLabelContext): string {
  if (q.subQuestionId) {
    const sq = ctx.subQuestions?.find((s) => s.id === q.subQuestionId);
    if (sq?.text) return sq.text;
  }
  if (q.stepId != null && !q.subQuestionId) {
    const step = ctx.planSteps?.find((s) => s.id === q.stepId);
    if (step?.description) return step.description;
  }
  if (q.stepId != null) return `Step ${q.stepId}`;
  return `Query ${index + 1}`;
}

/** Entries from `metadata.executedQueries` (or the live list), in run order. */
export function entriesFromExecutedQueries(queries: ExecutedQuery[], ctx: SqlQueryLabelContext = {}): SqlQueryEntry[] {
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
 * comment line naming it. Supporting queries are left out.
 */
export function buildCopyAllText(entries: SqlQueryEntry[]): string {
  const parts: string[] = [];
  let n = 0;
  for (const e of entries) {
    if (e.kind !== 'answer' && e.kind !== 'combine') continue;
    n += 1;
    const name = `-- ${n}. ${e.label.replace(/\s+/g, ' ').trim()}${e.kind === 'combine' ? ' (combine)' : ''}`;
    const lines = [name];
    if (needsCombineNote(e)) lines.push('-- Ran on combined results of the queries above; it cannot run on your database as one statement.');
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
