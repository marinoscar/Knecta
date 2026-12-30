/**
 * The claims of evidence from SQL (#1346, docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md
 * section 5): what each is, and what makes two the same. Pure.
 */
import { createHash } from 'crypto';
import type { StatementFailure } from './read-statement';
import type { VocabularyTable } from './vocabulary';

/** Raised by any change that can alter the claims of a statement: the sources are then read again. */
export const EVIDENCE_PARSER_VERSION = 1;

export const CLAIM_KINDS = ['table_use', 'join', 'filter', 'grouping', 'expression'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export const EVIDENCE_SOURCE_KINDS = ['view', 'sql_file', 'query_history'] as const;
export type EvidenceSourceKind = (typeof EVIDENCE_SOURCE_KINDS)[number];

/** A table of the vocabulary and the columns a claim is about. */
export interface ClaimTable {
  sourceKey: string;
  database: string | null;
  schema: string;
  table: string;
  columns: string[];
}

/**
 * What a claim is about, tables in a fixed order:
 * - `table_use`: one table, no column;
 * - `filter`, `grouping`: one table, one column;
 * - `join`: two tables; the first column of one equals the first of the other, and so on;
 * - `expression`: the tables it reads with the columns it uses. `COUNT(*)` uses none.
 */
export interface ClaimSubject {
  tables: ClaimTable[];
}

/** A filter that stood beside an expression. */
export interface ExpressionFilter {
  sourceKey: string;
  database: string | null;
  schema: string;
  table: string;
  column: string;
  /** As the expression of a `filter` claim. */
  expression: string;
  /** Statements that had it. */
  statements: number;
}

/** A claim of one statement. */
export interface StatementClaim {
  kind: ClaimKind;
  subject: ClaimSubject;
  /** `filter`: the comparison without its column (`<> 'TEST'`); `expression`: the SQL, columns as `table.column`. Literals are `?` except an allowed filter value. */
  expression: string | null;
  alias: string | null;
  filters: Array<Omit<ExpressionFilter, 'statements'>>;
}

/** A claim over the statements of one source. */
export interface EvidenceClaim {
  kind: ClaimKind;
  subject: ClaimSubject;
  subjectHash: string;
  expression: string | null;
  /** Of the expression and its alias; empty without an expression. */
  expressionHash: string;
  alias: string | null;
  /** Of an expression, most used first, at most 20. */
  filters: ExpressionFilter[];
  sourceKind: EvidenceSourceKind;
  /** Context part id or view name; empty for query history. */
  sourceRef: string;
  /** Of the first table of the subject. */
  sourceKey: string;
  statements: number;
  /** Distinct statements, values aside. More than `fingerprintHashes` holds: after a merge, at least that many. */
  fingerprints: number;
  logins: number;
  /** 16 hex characters each, at most 500 and 200. */
  fingerprintHashes: string[];
  loginHashes: string[];
  firstSeen: Date | null;
  lastSeen: Date | null;
  parserVersion: number;
}

/** What reading a source came to. Counts only. */
export interface EvidenceReadSummary {
  read: number;
  parsed: number;
  failed: Partial<Record<StatementFailure, number>>;
  claims: Partial<Record<ClaimKind, number>>;
  /** Claims over the limits, which were not kept. */
  claimsLeftOut: number;
}

export const claimTable = (table: VocabularyTable, columns: string[] = []): ClaimTable => ({
  sourceKey: table.sourceKey,
  database: table.database,
  schema: table.schema,
  table: table.name,
  columns,
});

export const tableId = (t: { sourceKey: string; database: string | null; schema: string; table: string }): string => JSON.stringify([t.sourceKey, t.database ?? '', t.schema, t.table]);

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export const subjectHash = (subject: ClaimSubject): string => sha256(subject.tables.map((t) => JSON.stringify([tableId(t), t.columns])).join('\n'));

/** The alias is part of it: the same formula under two names is two claims. */
export const expressionHash = (claim: Pick<StatementClaim, 'expression' | 'alias'>): string =>
  claim.expression === null ? '' : sha256(JSON.stringify([claim.expression, claim.alias?.toLowerCase() ?? '']));

/** Plain order of characters, the same on every machine. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
