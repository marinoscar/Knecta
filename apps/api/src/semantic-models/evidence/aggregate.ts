/**
 * From statements to the claims of a source (#1346): each statement is read
 * once, each claim counts once per statement, and a claim keeps how many
 * statements, distinct fingerprints and logins it has. No text of a statement
 * is kept, returned or logged. No I/O.
 */
import { createHash } from 'crypto';
import {
  byText,
  EVIDENCE_PARSER_VERSION,
  expressionHash,
  subjectHash,
  type EvidenceClaim,
  type EvidenceReadSummary,
  type EvidenceSourceKind,
  type ExpressionFilter,
  type StatementClaim,
} from './claims';
import { extractExpressions } from './extract/expressions';
import { extractFilters, extractGroupings } from './extract/filters';
import { extractJoins } from './extract/joins';
import { extractTableUse } from './extract/table-use';
import { readEvidenceStatement, type StatementContext, type StatementFailure } from './read-statement';
import type { EvidenceVocabulary } from './vocabulary';

export const MAX_FINGERPRINT_HASHES = 500;
export const MAX_LOGIN_HASHES = 200;
/** Filters kept beside an expression. */
export const MAX_EXPRESSION_FILTERS = 20;
/** Claims of one kind that one read keeps, those of most distinct statements first. */
export const MAX_CLAIMS_PER_KIND = 5_000;
/** Claims counted at once; a new one over it is left out. */
const MAX_COUNTED_CLAIMS = 100_000;

/** One statement of an evidence source. */
export interface EvidenceStatement extends StatementContext {
  text: string;
  sourceKind: EvidenceSourceKind;
  /** Context part id or view name; none for query history. */
  sourceRef?: string | null;
  /** A hash made before it gets here; never a login. */
  loginHash?: string | null;
  /** When it ran. */
  at?: Date | null;
}

export type StatementClaims = { parsed: true; fingerprint: string; claims: StatementClaim[] } | { parsed: false; reason: StatementFailure };

const claimKey = (c: StatementClaim) => JSON.stringify([c.kind, subjectHash(c.subject), expressionHash(c)]);

/** The claims of one statement, each once. */
export function claimsOfStatement(statement: Pick<EvidenceStatement, 'text' | keyof StatementContext>, vocabulary: EvidenceVocabulary): StatementClaims {
  const result = readEvidenceStatement(statement.text, statement, vocabulary);
  if (!result.parsed) return result;
  try {
    const all = [
      ...extractTableUse(result.statement),
      ...extractJoins(result.statement),
      ...extractFilters(result.statement, vocabulary),
      ...extractGroupings(result.statement),
      ...extractExpressions(result.statement, vocabulary),
    ];
    return { parsed: true, fingerprint: result.statement.fingerprint, claims: [...new Map(all.map((c) => [claimKey(c), c])).values()] };
  } catch {
    // As in `readEvidenceStatement`: an unknown shape gives no claim, and the error goes nowhere
    return { parsed: false, reason: 'parse_failed' };
  }
}

interface Counted {
  claim: StatementClaim;
  subjectHash: string;
  expressionHash: string;
  sourceKind: EvidenceSourceKind;
  sourceRef: string;
  statements: number;
  fingerprints: Set<string>;
  logins: Set<string>;
  filters: Map<string, ExpressionFilter>;
  firstSeen: Date | null;
  lastSeen: Date | null;
}

const earlier = (a: Date | null, b: Date | null): Date | null => (!a ? b : !b ? a : a <= b ? a : b);
const later = (a: Date | null, b: Date | null): Date | null => (!a ? b : !b ? a : a >= b ? a : b);
const shortHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** Counts claims statement by statement, so that no list of statements has to be held. */
export class ClaimAggregator {
  private readonly counted = new Map<string, Counted>();
  private readonly failed: EvidenceReadSummary['failed'] = {};
  private readonly refused = new Set<string>();
  private read = 0;
  private parsed = 0;

  add(statement: Omit<EvidenceStatement, 'text' | keyof StatementContext>, result: StatementClaims): void {
    this.read++;
    if (!result.parsed) {
      this.failed[result.reason] = (this.failed[result.reason] ?? 0) + 1;
      return;
    }
    this.parsed++;
    const sourceRef = statement.sourceRef ?? '';
    for (const claim of result.claims) {
      const hashes = { subjectHash: subjectHash(claim.subject), expressionHash: expressionHash(claim) };
      const key = [claim.kind, hashes.subjectHash, hashes.expressionHash, statement.sourceKind, sourceRef].join('|');
      let entry = this.counted.get(key);
      if (!entry) {
        if (this.counted.size >= MAX_COUNTED_CLAIMS) {
          if (this.refused.size < MAX_COUNTED_CLAIMS) this.refused.add(shortHash(key));
          continue;
        }
        entry = {
          claim,
          ...hashes,
          sourceKind: statement.sourceKind,
          sourceRef,
          statements: 0,
          fingerprints: new Set(),
          logins: new Set(),
          filters: new Map(),
          firstSeen: null,
          lastSeen: null,
        };
        this.counted.set(key, entry);
      }
      entry.statements++;
      entry.fingerprints.add(result.fingerprint.slice(0, 16));
      if (statement.loginHash) entry.logins.add(statement.loginHash.slice(0, 16));
      entry.firstSeen = earlier(entry.firstSeen, statement.at ?? null);
      entry.lastSeen = later(entry.lastSeen, statement.at ?? null);
      for (const filter of claim.filters) {
        const filterKey = JSON.stringify(filter);
        entry.filters.set(filterKey, { ...filter, statements: (entry.filters.get(filterKey)?.statements ?? 0) + 1 });
      }
    }
  }

  finish(): { claims: EvidenceClaim[]; summary: EvidenceReadSummary } {
    const all = [...this.counted.values()].map(
      (c): EvidenceClaim => ({
        kind: c.claim.kind,
        subject: c.claim.subject,
        subjectHash: c.subjectHash,
        expression: c.claim.expression,
        expressionHash: c.expressionHash,
        alias: c.claim.alias,
        filters: topFilters([...c.filters.values()]),
        sourceKind: c.sourceKind,
        sourceRef: c.sourceRef,
        sourceKey: c.claim.subject.tables[0].sourceKey,
        statements: c.statements,
        fingerprints: c.fingerprints.size,
        logins: c.logins.size,
        fingerprintHashes: [...c.fingerprints].slice(0, MAX_FINGERPRINT_HASHES),
        loginHashes: [...c.logins].slice(0, MAX_LOGIN_HASHES),
        firstSeen: c.firstSeen,
        lastSeen: c.lastSeen,
        parserVersion: EVIDENCE_PARSER_VERSION,
      }),
    );
    const { claims, leftOut } = limitClaims(all);
    return { claims, summary: { read: this.read, parsed: this.parsed, failed: { ...this.failed }, claims: countByKind(claims), claimsLeftOut: leftOut + this.refused.size } };
  }
}

const topFilters = (filters: ExpressionFilter[]): ExpressionFilter[] =>
  filters.sort((a, b) => b.statements - a.statements || byText(JSON.stringify(a), JSON.stringify(b))).slice(0, MAX_EXPRESSION_FILTERS);

const countByKind = (claims: EvidenceClaim[]): EvidenceReadSummary['claims'] => {
  const counts: EvidenceReadSummary['claims'] = {};
  for (const c of claims) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
  return counts;
};

/** The claims in a fixed order, most used first, at most `MAX_CLAIMS_PER_KIND` of a kind. */
export function limitClaims(claims: EvidenceClaim[]): { claims: EvidenceClaim[]; leftOut: number } {
  const kept = new Map<string, number>();
  const sorted = [...claims].sort(
    (a, b) =>
      byText(a.kind, b.kind) ||
      b.fingerprints - a.fingerprints ||
      b.statements - a.statements ||
      byText(a.subjectHash + a.expressionHash + a.sourceKind + a.sourceRef, b.subjectHash + b.expressionHash + b.sourceKind + b.sourceRef),
  );
  const out = sorted.filter((c) => {
    const n = (kept.get(c.kind) ?? 0) + 1;
    kept.set(c.kind, n);
    return n <= MAX_CLAIMS_PER_KIND;
  });
  return { claims: out, leftOut: sorted.length - out.length };
}

/** The claims of a list of statements, in one go: for a few. A long list goes through `collectClaims`. */
export function aggregateClaims(statements: readonly EvidenceStatement[], vocabulary: EvidenceVocabulary): { claims: EvidenceClaim[]; summary: EvidenceReadSummary } {
  const aggregator = new ClaimAggregator();
  for (const s of statements) aggregator.add(s, claimsOfStatement(s, vocabulary));
  return aggregator.finish();
}

export interface CollectOptions {
  signal?: AbortSignal;
  /** With the number of statements read so far, each time the work pauses. */
  onProgress?: (read: number) => void;
  /** How a statement is read, when its connection is not known; `claimsOfStatement` when absent. */
  read?: (statement: EvidenceStatement) => StatementClaims;
  /** Which claims of a statement count; all when absent. */
  keep?: (claim: StatementClaim, statement: EvidenceStatement) => boolean;
}

/** Work goes on for this long before other work of the process gets its turn. */
const SLICE_MS = 20;
/** Results of texts already read: one query often runs many times. */
const MAX_REMEMBERED = 2_000;

/**
 * The claims of any number of statements, for a background job: the event loop
 * gets a turn after every 20 ms of work, between two statements. The
 * statements may come from pages of a source; none is held after it is read.
 * Throws the reason of the signal when it is aborted.
 */
export async function collectClaims(
  statements: Iterable<EvidenceStatement> | AsyncIterable<EvidenceStatement>,
  vocabulary: EvidenceVocabulary,
  { signal, onProgress, read: readOne = (s) => claimsOfStatement(s, vocabulary), keep }: CollectOptions = {},
): Promise<{ claims: EvidenceClaim[]; summary: EvidenceReadSummary }> {
  const aggregator = new ClaimAggregator();
  const remembered = new Map<string, StatementClaims>();
  let read = 0;
  let since = performance.now();
  for await (const s of statements) {
    signal?.throwIfAborted();
    const key = createHash('sha256').update(JSON.stringify([s.dialect, s.defaultDatabase ?? '', s.defaultSchema ?? '', s.text])).digest('hex');
    let result = remembered.get(key);
    if (!result) {
      result = readOne(s);
      if (remembered.size >= MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
      remembered.set(key, result);
    }
    aggregator.add(s, keep && result.parsed ? { ...result, claims: result.claims.filter((c) => keep(c, s)) } : result);
    read++;
    if (performance.now() - since >= SLICE_MS) {
      onProgress?.(read);
      await new Promise<void>((resolve) => setImmediate(resolve));
      since = performance.now();
    }
  }
  signal?.throwIfAborted();
  onProgress?.(read);
  return aggregator.finish();
}

/** Two lists of hashes: exact while each holds all it counted, else the least it can be. */
function mergeDistinct(a: { count: number; hashes: string[] }, b: { count: number; hashes: string[] }, max: number): { count: number; hashes: string[] } {
  const union = [...new Set([...a.hashes, ...b.hashes])];
  return { count: Math.max(a.count, b.count, union.length), hashes: union.slice(0, max) };
}

/**
 * The same claim from two reads that share no statement (a watermark): counts
 * add up, distinct ones are merged by their hashes. Over the number of hashes
 * a claim keeps, the distinct count is the least it can be, never a guess.
 */
export function mergeClaim(stored: EvidenceClaim, added: EvidenceClaim): EvidenceClaim {
  const prints = mergeDistinct({ count: stored.fingerprints, hashes: stored.fingerprintHashes }, { count: added.fingerprints, hashes: added.fingerprintHashes }, MAX_FINGERPRINT_HASHES);
  const logins = mergeDistinct({ count: stored.logins, hashes: stored.loginHashes }, { count: added.logins, hashes: added.loginHashes }, MAX_LOGIN_HASHES);
  const filters = new Map<string, ExpressionFilter>();
  for (const f of [...stored.filters, ...added.filters]) {
    const key = JSON.stringify([f.sourceKey, f.database, f.schema, f.table, f.column, f.expression]);
    filters.set(key, { ...f, statements: (filters.get(key)?.statements ?? 0) + f.statements });
  }
  return {
    ...added,
    alias: stored.alias,
    filters: topFilters([...filters.values()]),
    statements: stored.statements + added.statements,
    fingerprints: prints.count,
    fingerprintHashes: prints.hashes,
    logins: logins.count,
    loginHashes: logins.hashes,
    firstSeen: earlier(stored.firstSeen, added.firstSeen),
    lastSeen: later(stored.lastSeen, added.lastSeen),
  };
}

/** What makes two claims of a model one row. */
export const claimIdentity = (c: Pick<EvidenceClaim, 'kind' | 'subjectHash' | 'expressionHash' | 'sourceKind' | 'sourceRef'>): string =>
  [c.kind, c.subjectHash, c.expressionHash, c.sourceKind, c.sourceRef].join('|');
