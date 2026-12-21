/**
 * Context-pack recall (BM.7, #244; docs/specs/BENCHMARKS.md §7): for each
 * question with reference SQL, are all tables the reference SQL reads in the
 * pack `GroundingService.buildContextPack` returns? Pure: the runner builds
 * the pack and passes what it needs here.
 */
import { retrievalRecall, tableKey } from '../grading/retrieval';
import {
  CHECK_NAMES,
  type CheckQuestionResult,
  type CheckResult,
  checkOutcome,
  counts,
  mean,
  round,
} from './check-types';

/** The parts of a context pack this check reads (names and sizes only). */
export interface PackSnapshot {
  datasets: Array<{ name: string; source?: string | null }>;
  /** Estimated tokens of the pack's dataset YAML after trimming. */
  schemaTokens: number;
  retrievalMode: string;
  warnings: string[];
  totalMs: number;
}

export interface ContextPackQuestionInput {
  questionId: string;
  /** Table keys of the reference SQL (`extractReferenceTables`). */
  referenceTables: string[];
  /** The pack, or null when building it threw (`error` says why, no values). */
  pack: PackSnapshot | null;
  error?: string;
}

/** Warnings that mean the pack was not built as in production: the question is inconclusive. */
export const INCONCLUSIVE_PACK_WARNINGS = ['question_embedding_failed'] as const;

/** Table keys a pack covers: the source table and the name of each dataset. */
export function packTableKeys(pack: PackSnapshot): string[] {
  const keys = new Set<string>();
  for (const d of pack.datasets) {
    if (d.source) keys.add(tableKey(d.source));
    if (d.name) keys.add(tableKey(d.name));
  }
  return [...keys].sort();
}

export function gradeContextPackQuestion(input: ContextPackQuestionInput): CheckQuestionResult {
  const { questionId, referenceTables } = input;
  if (referenceTables.length === 0) {
    return { questionId, outcome: 'skipped', detail: 'The reference SQL reads no table' };
  }
  if (!input.pack) {
    return {
      questionId,
      outcome: 'inconclusive',
      detail: `The context pack could not be built: ${input.error ?? 'unknown error'}`,
      data: { referenceTables },
    };
  }
  const pack = input.pack;
  const packTables = packTableKeys(pack);
  const recall = retrievalRecall(referenceTables, packTables) ?? 0;
  const inPack = new Set(packTables);
  const missing = referenceTables.filter((t) => !inPack.has(tableKey(t)));
  const data = {
    referenceTables,
    packDatasets: pack.datasets.map((d) => d.name),
    missingTables: missing,
    recall: round(recall),
    packDatasetCount: pack.datasets.length,
    packTokens: pack.schemaTokens,
    retrievalMode: pack.retrievalMode,
    warnings: pack.warnings,
    durationMs: pack.totalMs,
  };
  const blocking = pack.warnings.filter((w) => (INCONCLUSIVE_PACK_WARNINGS as readonly string[]).includes(w));
  if (blocking.length > 0) {
    return {
      questionId,
      outcome: 'inconclusive',
      detail: `The pack was built without the question embedding (${blocking.join(', ')}): lexical match only`,
      data,
    };
  }
  return {
    questionId,
    outcome: missing.length === 0 ? 'passed' : 'failed',
    detail:
      missing.length === 0
        ? `All ${referenceTables.length} reference table(s) in a pack of ${pack.datasets.length} dataset(s)`
        : `Missing ${missing.length} of ${referenceTables.length} reference table(s): ${missing.join(', ')}`,
    data,
  };
}

/**
 * The check from its graded questions: recall per question, strict recall
 * (share of questions fully covered), mean pack size in datasets and tokens.
 * Means are over questions whose pack was built normally.
 */
export function summarizeContextPackRecall(perQuestion: CheckQuestionResult[], durationMs?: number): CheckResult {
  const graded = perQuestion.filter((q) => q.outcome === 'passed' || q.outcome === 'failed');
  const num = (q: CheckQuestionResult, key: string) => Number((q.data as Record<string, unknown>)[key]);
  const { total, passed } = counts(perQuestion);
  const outcome = checkOutcome(perQuestion);
  const inconclusive = perQuestion.filter((q) => q.outcome === 'inconclusive').length;
  return {
    name: CHECK_NAMES.contextPackRecall,
    outcome,
    total,
    passed,
    ...(outcome === 'inconclusive'
      ? { reason: graded.length === 0 ? 'No question could be checked' : `${inconclusive} question(s) could not be checked` }
      : {}),
    metrics: {
      questions: graded.length,
      meanRecall: mean(graded.map((q) => num(q, 'recall'))),
      strictRecall: graded.length > 0 ? round(graded.filter((q) => q.outcome === 'passed').length / graded.length) : null,
      meanPackDatasets: mean(graded.map((q) => num(q, 'packDatasetCount'))),
      meanPackTokens: mean(graded.map((q) => num(q, 'packTokens'))),
      inconclusive,
    },
    ...(durationMs !== undefined ? { durationMs } : {}),
    perQuestion,
  };
}
