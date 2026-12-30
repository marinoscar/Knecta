/**
 * What a run learns from the SQL people wrote (#1347, SCE.13): the views of
 * the schemas of its tables and the SQL files of its context. The claims are
 * stored for the run, and its later steps read them (`observed-usage.ts`).
 * View definitions and statements are read and dropped: they are never stored, logged or returned.
 *
 * A source that cannot be read is recorded with a code and the others go on.
 * An abort is no failure of a source: it ends the step.
 */
import { classifyWarehouseError, isWarehouseTimeout, NoWarehouseError } from '../../connections/drivers/warehouse-error';
import type { DiscoveryService } from '../../discovery/discovery.service';
import { sqlDialectOf, type SqlDialect } from '../../common/sql/sql-analysis';
import type { RunContextPart } from '../context/run-context.service';
import type { RunSource } from '../sources/run-sources';
import { collectClaims, type EvidenceStatement } from './aggregate';
import type { ClaimKind, EvidenceClaim, EvidenceReadSummary, EvidenceSourceKind } from './claims';
import type { EvidenceReadRecord, EvidenceStore } from './evidence-store';
import { evidenceTableId } from './run-tables';
import { createFileReader, type FileReader } from './statement-reader';
import { compileVocabulary, type EvidenceTableInput } from './vocabulary';

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Most views one run reads, over all its connections. */
export const MAX_VIEWS_PER_RUN = 2_000;

export const EVIDENCE_READ_CODES = [
  /** The login may not read some of the views, or any. */
  'permission_denied',
  /** Snowflake: the views are listed by a warehouse, and none runs for this login. */
  'no_warehouse',
  /** The connection type tells no view definitions. */
  'not_supported',
  /** More views than one run reads. */
  'limit_reached',
  /** Query history: its settings changed during the read, or it was switched off. */
  'settings_changed',
  'timeout',
  'connection_failed',
  'query_failed',
] as const;
export type EvidenceReadCode = (typeof EVIDENCE_READ_CODES)[number];

/** One source of the run, as its report holds it. Ids, codes and counts only. */
export interface EvidenceSourceReport extends EvidenceReadSummary {
  sourceKind: EvidenceSourceKind;
  /** Of views, and of a query history the first source on its connection. */
  sourceKey: string | null;
  /** Of a SQL file: the part of the context. */
  partId: string | null;
  /** Of a SQL file: the sources whose tables its claims name (#1350). Absent when it was not read. */
  sourceKeys?: string[];
  status: EvidenceReadRecord['status'];
  code: EvidenceReadCode | null;
  /** Views the login may not read. */
  unreadable: number;
  /** Views, or past statements, over the limits of a run. */
  leftOut: number;
  /** Databases whose views could not be listed. */
  databasesFailed: number;
  /** Of a query history: how many people ran what was read, and the time it covers. */
  people?: number;
  since?: string;
  until?: string;
  durationMs: number;
}

export interface RunEvidenceReport {
  statementsRead: number;
  statementsParsed: number;
  /** Of each kind, over all sources. */
  claims: Partial<Record<ClaimKind, number>>;
  sources: EvidenceSourceReport[];
}

export interface CollectRunEvidenceInput {
  runId: string;
  sources: readonly RunSource[];
  /** The tables of the run. */
  tables: EvidenceTableInput[];
  /** Of a regeneration: the other tables of the model. A claim that names none of `tables` is dropped. */
  otherTables: EvidenceTableInput[];
  parts: readonly RunContextPart[];
  readViews: boolean;
  denyPatterns: string[];
  maxValuesPerField: number;
}

export interface CollectRunEvidenceDeps {
  discovery: Pick<DiscoveryService, 'listViewDefinitions'>;
  store: Pick<EvidenceStore, 'replaceClaims' | 'recordRead'>;
  signal?: AbortSignal;
  /** Statements read so far, of all there are. */
  onProgress?: (done: number, total: number) => void;
}

export function codeOfError(error: unknown): EvidenceReadCode {
  if (error instanceof NoWarehouseError) return 'no_warehouse';
  if (isWarehouseTimeout(error)) return 'timeout';
  switch (classifyWarehouseError(error).class) {
    case 'permission':
      return 'permission_denied';
    case 'timeout':
      return 'timeout';
    case 'connection':
    case 'unavailable':
      return 'connection_failed';
    case 'unsupported':
      return 'not_supported';
    default:
      return 'query_failed';
  }
}

/** The views of one connection, before they are parsed. */
interface ReadViews {
  source: RunSource;
  tables: EvidenceTableInput[];
  statements: EvidenceStatement[];
  status: EvidenceReadRecord['status'];
  code: EvidenceReadCode | null;
  unreadable: number;
  leftOut: number;
  databasesFailed: number;
  durationMs: number;
}

async function readViews(
  source: RunSource,
  dialect: SqlDialect | null,
  tables: EvidenceTableInput[],
  limit: number,
  { discovery, signal }: CollectRunEvidenceDeps,
): Promise<ReadViews> {
  const started = Date.now();
  const statements: EvidenceStatement[] = [];
  const codes: EvidenceReadCode[] = [];
  let unreadable = 0;
  let leftOut = 0;
  let answered = 0;
  const databases = new Map<string, Set<string>>();
  for (const t of tables) databases.set(t.database ?? '', (databases.get(t.database ?? '') ?? new Set<string>()).add(t.schema));
  for (const [database, schemas] of dialect ? databases : []) {
    signal?.throwIfAborted();
    try {
      const { data } = await discovery.listViewDefinitions(source.connectionId, database, [...schemas].sort(), Math.max(0, limit - statements.length));
      if (!data) codes.push('not_supported');
      else if (!data.views) codes.push(data.reason);
      else {
        answered++;
        unreadable += data.unreadable;
        leftOut += data.leftOut;
        for (const view of data.views) {
          statements.push({
            text: view.definition,
            dialect: dialect as SqlDialect,
            defaultDatabase: database || null,
            defaultSchema: view.schema,
            sourceKind: 'view',
            // With its database only where the source has several
            sourceRef: [...(source.databaseName || !database ? [] : [database]), view.schema, view.name].join('.'),
          });
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      codes.push(codeOfError(error));
    }
  }
  if (!dialect) codes.push('not_supported');
  if (unreadable > 0) codes.push('permission_denied');
  if (leftOut > 0) codes.push('limit_reached');
  const nothingRead = answered === 0 || (statements.length === 0 && unreadable > 0);
  return {
    source,
    tables,
    statements,
    status: codes.length === 0 ? 'read' : !nothingRead ? 'partial' : codes.every((c) => c === 'not_supported') ? 'skipped' : 'failed',
    code: codes[0] ?? null,
    unreadable,
    leftOut,
    databasesFailed: databases.size - answered,
    durationMs: Date.now() - started,
  };
}

const emptyReport = (): RunEvidenceReport => ({ statementsRead: 0, statementsParsed: 0, claims: {}, sources: [] });

function addSource(report: RunEvidenceReport, source: EvidenceSourceReport): void {
  report.sources.push(source);
  report.statementsRead += source.read;
  report.statementsParsed += source.parsed;
  for (const [kind, n] of Object.entries(source.claims) as Array<[ClaimKind, number]>) report.claims[kind] = (report.claims[kind] ?? 0) + n;
}

/** The report with more sources: those of the query history (#1349). */
export function withSources(report: RunEvidenceReport | null, sources: readonly EvidenceSourceReport[]): RunEvidenceReport | null {
  if (sources.length === 0) return report;
  const all = emptyReport();
  for (const source of [...(report?.sources ?? []), ...sources]) addSource(all, source);
  return all;
}

/** Null when there is no source to read: no views and no SQL file. */
export async function collectRunEvidence(input: CollectRunEvidenceInput, deps: CollectRunEvidenceDeps): Promise<RunEvidenceReport | null> {
  const { signal, store, onProgress } = deps;
  const { runId, sources, denyPatterns, maxValuesPerField } = input;
  const own = new Set(input.tables.map(evidenceTableId));
  const vocabularyTables = [...input.tables, ...input.otherTables.filter((t) => !own.has(evidenceTableId(t)))];
  if (own.size === 0) return null;
  const tablesOf = (source: RunSource) => vocabularyTables.filter((t) => t.sourceKey === source.key);

  const views: ReadViews[] = [];
  let left = MAX_VIEWS_PER_RUN;
  for (const source of input.readViews ? sources : []) {
    const tables = tablesOf(source);
    // A source with no table of the run has nothing new to tell about one
    if (!tables.some((t) => own.has(evidenceTableId(t)))) continue;
    const read = await readViews(source, sqlDialectOf(source.dbType), tables, left, deps);
    left -= read.statements.length;
    views.push(read);
  }

  const files: Array<{ partId: string; statements: EvidenceStatement[]; status: EvidenceReadRecord['status']; durationMs: number }> = [];
  let reader: FileReader | null = null;
  const sqlParts = input.parts.filter((p) => p.kind === 'sql');
  if (sqlParts.length > 0) {
    const readable = sources.flatMap((source) => {
      const dialect = sqlDialectOf(source.dbType);
      const tables = tablesOf(source);
      return dialect && tables.length > 0 ? [{ dialect, tables }] : [];
    });
    if (readable.length > 0) {
      // Compiling the names of thousands of tables takes a while: other work gets a turn before and after
      await nextTurn();
      reader = createFileReader(readable, { denyPatterns, maxValuesPerField });
      await nextTurn();
    }
    for (const part of sqlParts) {
      signal?.throwIfAborted();
      const started = Date.now();
      // Without a reader no connection of the run says how its SQL is written
      const statements = (reader ? await reader.split(part.text, signal) : []).map((s): EvidenceStatement => ({ ...s, sourceKind: 'sql_file', sourceRef: part.id }));
      files.push({ partId: part.id, statements, status: reader ? 'read' : 'skipped', durationMs: Date.now() - started });
    }
  }

  const total = [...views, ...files].reduce((sum, s) => sum + s.statements.length, 0);
  // Not one view, and no code to tell why: the same as none asked for
  if (files.length === 0 && views.every((v) => v.statements.length === 0 && (v.status === 'read' || v.status === 'skipped'))) {
    for (const v of views) await store.recordRead({ runId }, record(sourceReport(v, 'view', NOTHING_READ), v.source.connectionId));
    return null;
  }

  const report = emptyReport();
  const aboutTheRun = (claim: EvidenceClaim) => claim.subject.tables.some((t) => own.has(evidenceTableId({ ...t, name: t.table })));
  const learn = async (statements: EvidenceStatement[], vocabulary: FileReader['vocabulary'], read?: FileReader['read']) => {
    const { claims, summary } = await collectClaims(statements, vocabulary, {
      signal,
      read,
      onProgress: (done) => onProgress?.(report.statementsRead + done, total),
    });
    const kept = claims.filter(aboutTheRun);
    return { claims: kept, summary: { ...summary, claims: countByKind(kept) } };
  };
  const add = (source: EvidenceSourceReport) => addSource(report, source);

  onProgress?.(0, total);
  for (const v of views) {
    const started = Date.now();
    await nextTurn();
    const vocabulary = compileVocabulary({ tables: v.tables, denyPatterns, maxValuesPerField });
    await nextTurn();
    const { claims, summary } = await learn(v.statements, vocabulary);
    const source = sourceReport({ ...v, durationMs: v.durationMs + Date.now() - started }, 'view', summary);
    if (v.status === 'read' || v.status === 'partial') {
      await store.replaceClaims({ runId }, { sourceKind: 'view', sourceKeys: [v.source.key] }, claims, record(source, v.source.connectionId));
    } else await store.recordRead({ runId }, record(source, v.source.connectionId));
    add(source);
  }
  for (const f of files) {
    const started = Date.now();
    const { claims, summary } = reader ? await learn(f.statements, reader.vocabulary, reader.read) : { claims: [], summary: NOTHING_READ };
    const source = sourceReport({ ...f, code: reader ? null : 'not_supported', unreadable: 0, leftOut: 0, databasesFailed: 0, durationMs: f.durationMs + Date.now() - started }, 'sql_file', summary);
    if (!reader) await store.recordRead({ runId }, record(source, null));
    else await store.replaceClaims({ runId }, { sourceKind: 'sql_file', sourceRefs: [f.partId] }, claims, record(source, null));
    add(reader ? { ...source, sourceKeys: [...new Set(claims.flatMap((c) => c.subject.tables.map((t) => t.sourceKey)))].sort() } : source);
  }
  return report;
}

/** The connections whose views were all listed: what an earlier run claimed from one of them and this one did not is no more. Some of the views may be closed to the login. */
export const allViewsListed = (report: RunEvidenceReport | null): string[] =>
  (report?.sources ?? []).flatMap((s) => (s.sourceKind === 'view' && s.sourceKey && (s.status === 'read' || s.status === 'partial') && s.leftOut + s.databasesFailed === 0 ? [s.sourceKey] : []));

export const NOTHING_READ: EvidenceReadSummary = { read: 0, parsed: 0, failed: {}, claims: {}, claimsLeftOut: 0 };

function sourceReport(
  from: Pick<ReadViews, 'status' | 'code' | 'unreadable' | 'leftOut' | 'databasesFailed' | 'durationMs'> & { source?: RunSource; partId?: string },
  sourceKind: EvidenceSourceReport['sourceKind'],
  summary: EvidenceReadSummary,
): EvidenceSourceReport {
  const { status, code, unreadable, leftOut, databasesFailed, durationMs } = from;
  return { sourceKind, sourceKey: from.source?.key ?? null, partId: from.partId ?? null, status, code, ...summary, unreadable, leftOut, databasesFailed, durationMs };
}

function record(source: EvidenceSourceReport, connectionId: string | null): EvidenceReadRecord {
  const { sourceKind, sourceKey, partId, status, code, read, parsed, failed, claims, claimsLeftOut, durationMs } = source;
  return { sourceKind, sourceKey, sourceRef: partId, connectionId, status, code, summary: { read, parsed, failed, claims, claimsLeftOut }, durationMs };
}

/** With the end of what has been read, from which the next run goes on once the claims are the model's. */
export const historyRecord = (source: EvidenceSourceReport, connectionId: string, watermark: Date | null, windowDays: number | null): EvidenceReadRecord => ({
  ...record(source, connectionId),
  watermark,
  windowDays,
});

function countByKind(claims: readonly EvidenceClaim[]): EvidenceReadSummary['claims'] {
  const counts: EvidenceReadSummary['claims'] = {};
  for (const c of claims) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  return counts;
}
