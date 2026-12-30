/**
 * What people queried, from the history of each connection that has it
 * switched on (#1349). A page of statements is parsed in memory and dropped:
 * its text is never stored, logged, reported or part of an error, and a login
 * comes here as a keyed hash. Of a filter only the column and the operator are
 * kept: every value is replaced, also one that a view or a SQL file may show.
 *
 * Read are the statements that ended after the last run read, and up to where
 * the source surely holds them all: each is read once. Everything is read
 * again when the settings or the parser changed, and for the tables that the
 * last read did not look for.
 *
 * The switches are read from the database before each connection and again
 * after it: another server may have changed them. When they changed, what was
 * read is thrown away.
 *
 * A connection that cannot be read is recorded with a code, and what the model
 * knows of it stays. An abort is no failure: it ends the step.
 */
import type { DiscoveryService } from '../../discovery/discovery.service';
import { sqlDialectOf, type SqlDialect } from '../../common/sql/sql-analysis';
import type { QueryHistoryAccess, QueryHistoryStatement } from '../../connections/drivers';
import type { RunSource } from '../sources/run-sources';
import { claimsOfStatement, collectClaims, type EvidenceStatement } from './aggregate';
import type { EvidenceClaim, EvidenceReadSummary } from './claims';
import { codeOfError, historyRecord, NOTHING_READ, type EvidenceReadCode, type EvidenceSourceReport } from './collect-run-evidence';
import type { EvidenceStore } from './evidence-store';
import { mergeHistoryClaims, namesTable, type FreshTables, type HistoryRead } from './history-claims';
import { MAX_STATEMENT_LENGTH } from './read-statement';
import type { HistoryConnection, RunHistoryService, StoredHistory } from './run-history.service';
import { evidenceTableId } from './run-tables';
import { compileVocabulary, type EvidenceTableInput } from './vocabulary';

const DAY_MS = 86_400_000;
/** Limits of one connection in one run, besides the number of statements. */
const ACCESS_TIMEOUT_MS = 60_000;
const COUNT_TIMEOUT_MS = 2 * 60_000;
export const HISTORY_READ_TIMEOUT_MS = 10 * 60_000;
export const MAX_HISTORY_CHARACTERS = 256_000_000;

export interface CollectHistoryInput {
  runId: string;
  /** Of a regeneration. */
  semanticModelId: string | null;
  sources: readonly RunSource[];
  /** The tables of the run. */
  tables: EvidenceTableInput[];
  /** The other tables of the model. */
  otherTables: EvidenceTableInput[];
  maxStatements: number;
  denyPatterns: string[];
  maxValuesPerField: number;
}

export interface CollectHistoryDeps {
  discovery: Pick<DiscoveryService, 'queryHistoryAccess' | 'countQueryHistory' | 'readQueryHistory'>;
  store: Pick<EvidenceStore, 'replaceClaims' | 'recordRead'>;
  history: Pick<RunHistoryService, 'connectionOf' | 'storedOf'>;
  signal?: AbortSignal;
  /** Statements read so far, of all there are. */
  onProgress?: (done: number, total: number) => void;
}

export interface CollectedHistory {
  sources: EvidenceSourceReport[];
  /** What the end of the run adds to the model. */
  reads: HistoryRead[];
  /** The history claims about the tables of the run, those of earlier runs included. */
  claims: EvidenceClaim[];
}

type Readable = Extract<QueryHistoryAccess, { access: 'yes' }>;

export async function collectRunHistory(input: CollectHistoryInput, deps: CollectHistoryDeps): Promise<CollectedHistory> {
  const { signal, history, store } = deps;
  const { runId } = input;
  const own = new Set(input.tables.map(evidenceTableId));
  const collected: CollectedHistory = { sources: [], reads: [], claims: [] };
  if (own.size === 0) return collected;
  // The history of a connection without a table of the run has nothing to tell about one
  const ownKeys = new Set(input.tables.map((t) => t.sourceKey));
  const bySource = new Map(input.sources.map((s) => [s.key, s]));
  const byConnection = new Map<string, RunSource[]>();
  for (const s of bySource.values()) byConnection.set(s.connectionId, [...(byConnection.get(s.connectionId) ?? []), s]);
  const wanted = [...byConnection].filter(([, sources]) => sources.some((s) => ownKeys.has(s.key))).map(([id]) => id);

  for (const connectionId of wanted) {
    signal?.throwIfAborted();
    const connection = await history.connectionOf(runId, connectionId);
    if (!connection) continue;
    const started = Date.now();
    const sources = byConnection.get(connectionId)!;
    const sourceKeys = sources.map((s) => s.key);
    const end = (
      part: Pick<EvidenceSourceReport, 'status' | 'code'> & Partial<Pick<EvidenceSourceReport, 'leftOut' | 'people' | 'since' | 'until'>>,
      summary: EvidenceReadSummary = NOTHING_READ,
    ): EvidenceSourceReport => ({
      sourceKind: 'query_history',
      sourceKey: sourceKeys[0],
      partId: null,
      ...summary,
      unreadable: 0,
      leftOut: 0,
      databasesFailed: 0,
      durationMs: Date.now() - started,
      ...part,
    });
    let stored: StoredHistory = { claims: [], readUntil: null, tables: [] };
    const notRead = async (status: 'failed' | 'skipped', code: EvidenceReadCode) => {
      const source = end({ status, code });
      await store.recordRead({ runId }, historyRecord(source, connectionId, null, null));
      collected.sources.push(source);
      collected.claims.push(...stored.claims);
    };

    try {
      if (input.semanticModelId) stored = await history.storedOf(input.semanticModelId, connection, sourceKeys, null);
      const dialect = sqlDialectOf(sources[0].dbType);
      const access = dialect ? await deps.discovery.queryHistoryAccess(connectionId, { signal, timeoutMs: ACCESS_TIMEOUT_MS }) : null;
      if (!dialect || access?.access === 'not_supported') {
        await notRead('skipped', 'not_supported');
        continue;
      }
      if (access?.access !== 'yes') {
        await notRead('failed', 'permission_denied');
        continue;
      }
      const windowDays = Math.min(connection.days, access.windowDays);
      if (input.semanticModelId) stored = await history.storedOf(input.semanticModelId, connection, sourceKeys, windowDays);
      const tables = [...new Map([...input.otherTables, ...input.tables].map((t) => [evidenceTableId(t), t])).values()].filter((t) => sourceKeys.includes(t.sourceKey));
      const { fresh, from } = whatIsNew(stored, tables, windowDays);
      const result = await readConnection({ input, deps, connection, tables, dialect, access, windowDays, fresh, from });
      const now = await history.connectionOf(runId, connectionId);
      if (now?.settingsAt.getTime() !== connection.settingsAt.getTime()) {
        // What the model has was read with settings that no longer hold, too
        stored = { ...stored, claims: [] };
        await notRead('skipped', 'settings_changed');
        continue;
      }
      const { claims, summary, people, leftOut, since, until } = result;
      const source = end({ status: leftOut > 0 ? 'partial' : 'read', code: null, leftOut, people, since: since.toISOString(), until: until.toISOString() }, summary);
      await store.replaceClaims({ runId }, { sourceKind: 'query_history', sourceKeys }, claims, historyRecord(source, connectionId, until, windowDays));
      collected.sources.push(source);
      collected.reads.push({ connectionId, sourceKeys, from, until, fresh, settingsAt: connection.settingsAt, windowDays, tables: tables.map(evidenceTableId) });
      collected.claims.push(...mergeHistoryClaims(stored.claims, claims, fresh));
    } catch (error) {
      signal?.throwIfAborted();
      // The error goes no further than its code: the one of a data source can quote a statement
      await notRead('failed', codeOfError(error));
    }
  }
  collected.claims = collected.claims.filter((c) => namesTable(c, own));
  return collected;
}

/** Where a read goes on from, and the tables for which it starts again. */
function whatIsNew({ readUntil, tables: read }: StoredHistory, tables: readonly EvidenceTableInput[], windowDays: number): { from: Date | null; fresh: FreshTables } {
  // Older than the window: what lies between was never read
  if (!readUntil || readUntil.getTime() < Date.now() - windowDays * DAY_MS) return { from: null, fresh: 'all' };
  const known = new Set(read);
  return { from: readUntil, fresh: new Set(tables.map(evidenceTableId).filter((table) => !known.has(table))) };
}

interface ReadInput {
  input: CollectHistoryInput;
  deps: CollectHistoryDeps;
  connection: HistoryConnection;
  /** The tables of the run and of its model on this connection. */
  tables: EvidenceTableInput[];
  dialect: SqlDialect;
  access: Readable;
  windowDays: number;
  from: Date | null;
  fresh: FreshTables;
}

/** The claims of the statements of one connection: all of what is newer than `from`, and of what is older those about the fresh tables. */
async function readConnection({ input, deps, connection, tables, dialect, access, windowDays, from, fresh }: ReadInput) {
  const { discovery, signal, onProgress } = deps;
  const now = Date.now();
  const until = new Date(Math.max(now - access.settleMs, from?.getTime() ?? 0));
  const start = new Date(now - windowDays * DAY_MS);
  const since = from && fresh !== 'all' && fresh.size === 0 ? from : start;
  if (since >= until) return { claims: [], summary: NOTHING_READ, people: 0, leftOut: 0, since, until };

  const databases = [...new Set(tables.flatMap((t) => t.database ?? []))].sort();
  const window = { source: access.source, since, until, databases, excludeLogins: connection.excludeLogins };
  const { queries: total } = await discovery.countQueryHistory(connection.connectionId, window, { signal, timeoutMs: COUNT_TIMEOUT_MS });
  const expected = Math.min(total, input.maxStatements);
  onProgress?.(0, expected);

  await nextTurn();
  const vocabulary = compileVocabulary({ tables, denyPatterns: input.denyPatterns, maxValuesPerField: input.maxValuesPerField, keepsValues: false });
  await nextTurn();
  const people = new Set<string>();
  const pages = discovery.readQueryHistory(
    connection.connectionId,
    { ...window, limit: input.maxStatements, maxTextLength: MAX_STATEMENT_LENGTH, maxCharacters: MAX_HISTORY_CHARACTERS },
    { signal, timeoutMs: HISTORY_READ_TIMEOUT_MS },
  );
  // Statements whose text was too long to be read
  const withoutText = new WeakSet<EvidenceStatement>();
  const { claims, summary } = await collectClaims(statements(pages, dialect, people, withoutText), vocabulary, {
    signal,
    read: (s) => (withoutText.has(s) ? { parsed: false, reason: 'too_long' } : claimsOfStatement(s, vocabulary)),
    keep: (claim, s) => fresh === 'all' || !from || !s.at || s.at >= from || namesTable(claim, fresh),
    onProgress: (done) => onProgress?.(Math.min(done, expected), expected),
  });
  return { claims, summary, people: people.size, leftOut: Math.max(0, total - summary.read), since, until };
}

async function* statements(
  pages: AsyncIterable<QueryHistoryStatement[]>,
  dialect: SqlDialect,
  people: Set<string>,
  withoutText: WeakSet<EvidenceStatement>,
): AsyncGenerator<EvidenceStatement, void, undefined> {
  for await (const page of pages) {
    for (const { text, database, schema, loginHash, endedAt } of page) {
      if (loginHash) people.add(loginHash);
      const statement: EvidenceStatement = { text: text ?? '', dialect, defaultDatabase: database, defaultSchema: schema, sourceKind: 'query_history', loginHash, at: endedAt };
      if (text === null) withoutText.add(statement);
      yield statement;
    }
  }
}

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
