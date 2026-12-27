import { createHash } from 'crypto';
import { normalizeSql } from '../../ontologies/verified-queries/verified-query-match';
import { canonicalJson } from '../../semantic-models/utils/semantic-model-hash';
import { questionPeriod } from '../agent/utils/question-period';
import { reasonCode } from '../answers/insights';
import { finite, tierOf } from '../diagnostics/admin-diagnostics.service';
import { deriveMode, deriveOutcome } from '../diagnostics/outcome';
import { finalSql } from '../feedback/answer-feedback.types';
import { derivePattern, type PatternResult } from './derive-pattern';
import { missingElements } from './missing-elements';
import { list, record, text, type Meta } from './read-metadata';
import { EVIDENCE_SOURCES, USAGE_DERIVE_VERSION, USAGE_GAPS, type PeriodKind, type UsageGap } from './usage-codes';
import { withNamedUnits } from './named-units';
import { withoutChosenNames } from './statement-spelling';
import type { AnswerUsage, DeriveInput } from './usage.types';

/**
 * The usage record of an answer from its stored metadata (QU.2, #1053). Pure:
 * no Prisma, no I/O, no logging, no model call; it never throws. The question
 * gives a code and the SQL hashes: neither text, nor a filter value, a period,
 * a definition, a rule or an expression is in the result.
 *
 * Raise `USAGE_DERIVE_VERSION` when the same answer would give another record.
 *
 * Spec: docs/specs/QUESTION-USAGE.md.
 */
export function deriveAnswerUsage(input: DeriveInput): AnswerUsage {
  const usage = deriveUse(input);
  // Beside the pattern and its elements, not in them: what an answer missed is no use
  const missing = missingElements(input.metadata, input.businessItems);
  return missing.length > 0 ? { ...usage, missing } : usage;
}

function deriveUse(input: DeriveInput): AnswerUsage {
  try {
    return derive(input);
  } catch {
    return emptyUsage(input);
  }
}

const noPattern = (): PatternResult => ({ pattern: null, gaps: [], elements: [] });
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

function derive(input: DeriveInput): AnswerUsage {
  const usage = emptyUsage(input);
  const meta = record(input.metadata);
  // Nothing was stored for an answer that never started, or metadata of a shape nothing reads
  if (!meta) return usage;

  const statements = answerStatements(meta);
  const sql = finalSql(meta);
  const { pattern, gaps, elements } = usage.outcome === 'answer' ? derivePattern(meta, statements.count, sql, input.model) : noPattern();
  if (usage.mode === 'deep_research') gaps.push('deep_research');
  // A pattern that is missing is always explained
  if (usage.outcome === 'answer' && !pattern && gaps.length === 0) gaps.push('unreadable');

  const partial = pattern !== null && gaps.length > 0;
  if (partial && statements.fingerprint) pattern.sqlFingerprint = statements.fingerprint;
  const source = record(meta.evidence)?.source;
  return {
    ...usage,
    tier: tierOf(record(meta.routing)?.tier),
    cannotAnswerReason: usage.outcome === 'cannot_answer' ? reasonCode(record(meta.cannotAnswer) ?? {}) : null,
    durationMs: wholeNumber(meta.durationMs),
    llmCalls: wholeNumber(meta.llmCallCount),
    tokensTotal: tokensTotal(meta.tokensUsed),
    evidenceSource: EVIDENCE_SOURCES.find((s) => s === source) ?? null,
    statementCount: statements.count,
    sqlFingerprint: sql === null ? null : sqlFingerprint(sql),
    pattern,
    // Without its statements a partial pattern cannot be told from another: it is in no group
    patternKey: pattern && (!partial || statements.fingerprint) ? sha256(canonicalJson(pattern)) : null,
    patternStatus: !pattern ? 'none' : partial ? 'partial' : 'complete',
    patternGaps: USAGE_GAPS.filter((code) => gaps.includes(code)),
    verifiedQueryId: uuid(record(meta.verifiedQueryUsed)?.id),
    ...nearestVerified(meta.verifiedExamples),
    elements,
  };
}

/** The record of an answer of which only the status and the question were read. */
function emptyUsage(input: DeriveInput): AnswerUsage {
  const meta = record(input.metadata);
  const outcome = deriveOutcome(input.status, meta);
  const mode = deriveMode(meta);
  const gaps: UsageGap[] = [...(mode === 'deep_research' ? (['deep_research'] as const) : []), ...(outcome === 'answer' ? (['unreadable'] as const) : [])];
  return {
    mode,
    tier: null,
    outcome,
    cannotAnswerReason: null,
    durationMs: null,
    llmCalls: null,
    tokensTotal: null,
    evidenceSource: null,
    statementCount: 0,
    sqlFingerprint: null,
    pattern: null,
    patternKey: null,
    patternStatus: 'none',
    patternGaps: gaps,
    periodKind: periodKindOf(input.question),
    verifiedQueryId: null,
    nearestVerifiedQueryId: null,
    nearestVerifiedScore: null,
    deriveVersion: USAGE_DERIVE_VERSION,
    elements: [],
  };
}

function periodKindOf(question: string | null): PeriodKind | null {
  return typeof question === 'string' && question.trim() ? questionPeriod(question).kind : null;
}

// ─── Statements ───

/**
 * The statements that make the answer: of `executedQueries` those of kind
 * `answer` and `combine` that did not fail, else (older answers) the queries
 * of the evidence. No fingerprint when there is none or the text of one is missing.
 */
function answerStatements(meta: Meta): { count: number; fingerprint: string | null } {
  const executed = list(meta.executedQueries).map(record);
  const made =
    executed.length > 0
      ? executed.filter((q) => (q?.kind === 'answer' || q?.kind === 'combine') && !q.error)
      : list(record(meta.evidence)?.queries).map(record).filter((q) => q !== null);
  const texts = made.map((q) => text(q?.sql));
  return { count: made.length, fingerprint: texts.every((t) => t !== null) ? fingerprint(texts as string[]) : null };
}

/**
 * The `sql_fingerprint` of one statement: equal for statements that differ only in values, layout and
 * the names their author chose (#1094). Verified queries are hashed with it too.
 */
export const sqlFingerprint = (sql: string): string | null => fingerprint([sql]);

/** The hash of statements without their values, in order; null when they have no text. */
function fingerprint(statements: string[]): string | null {
  const normalized = statements.map(comparable);
  return normalized.length > 0 && normalized.every(Boolean) ? sha256(normalized.join('\n')) : null;
}

/** A statement as it is compared. One that cannot be renamed keeps the text it had before #1094. */
function comparable(sql: string): string {
  const renamed = withoutChosenNames(sql);
  if (!renamed) return valueless(sql);
  const text = valueless(renamed.sql);
  // The line break keeps the quoted names apart from the statement
  return text && renamed.places.length > 0 ? `${text}\n${JSON.stringify(renamed.places)}` : text;
}

const valueless = (sql: string): string => normalizeSql(withNamedUnits(sql));

// ─── Numbers and ids ───

const INT_MAX = 2_147_483_647;

/** A whole number the column holds, else null. */
function wholeNumber(value: unknown): number | null {
  const n = finite(value);
  return n !== null && n >= 0 && n <= INT_MAX ? Math.round(n) : null;
}

/** The agent stores a total of 0 when the provider reported no usage: not recorded. */
function tokensTotal(stored: unknown): number | null {
  const used = record(stored) ?? {};
  const prompt = finite(used.prompt);
  const completion = finite(used.completion);
  const total = finite(used.total) ?? (prompt !== null && completion !== null ? prompt + completion : null);
  return wholeNumber(total) || null;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const uuid = (value: unknown): string | null => (typeof value === 'string' && UUID.test(value) ? value : null);

function nearestVerified(stored: unknown): Pick<AnswerUsage, 'nearestVerifiedQueryId' | 'nearestVerifiedScore'> {
  let best: { id: string; score: number } | null = null;
  for (const example of list(stored).map(record)) {
    const id = uuid(example?.id);
    const score = finite(example?.score);
    if (id !== null && score !== null && (!best || score > best.score)) best = { id, score };
  }
  return { nearestVerifiedQueryId: best?.id ?? null, nearestVerifiedScore: best?.score ?? null };
}
