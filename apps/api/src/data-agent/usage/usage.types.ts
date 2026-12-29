import type { DatasetTableRef } from '../../common/sql/sql-analysis';
import type { DiagnosticMode, DiagnosticOutcome } from '../diagnostics/outcome';
import type { ElementKind, ElementRole, EvidenceSource, MISSING_ROLE, MissingKind, PatternStatus, PeriodKind, UsageGap } from './usage-codes';

/** The semantic model as a derivation reads it (docs/specs/QUESTION-USAGE.md, "Deriving it"). */
export interface UsageModelFacts {
  datasets: DatasetTableRef[];
  /** Connection types: of a model with one connection, and by source key. */
  databaseTypes: { common: string | null; bySourceKey: Record<string, string> };
  /** `dataset.column` (lower case) to `dataset.field`, for the fields that are one bare column. */
  columns: ReadonlyMap<string, string>;
  /** `dataset.field` of the time fields. */
  timeFields: ReadonlySet<string>;
  /** Relationships of a pair of datasets that has several: a label names them. */
  pairedRelationships: ReadonlySet<string>;
  /** The datasets the formula of each metric names; none for `COUNT(*)`. */
  metricDatasets: ReadonlyMap<string, readonly string[]>;
}

export interface DeriveInput {
  /** The assistant message's metadata: any shape, possibly old. */
  metadata: unknown;
  /** The message status. */
  status: string;
  /** Only for `periodKind`; never returned. */
  question: string | null;
  /** Null when the model could not be read. */
  model: UsageModelFacts | null;
  /** The elements of the business model by name; absent when they were not or could not be read, and then nothing is recorded as missing. */
  businessItems?: ReadonlyMap<string, Pick<MissingElement, 'kind' | 'name'>> | null;
}

/** What an answer computed, in business terms (v1). Arrays are sorted, without duplicates. */
export interface UsagePattern {
  v: 1;
  /** Metrics applied as defined, by name. */
  metrics: string[];
  /** Metrics computed differently, by evidence fingerprint. */
  adaptedMetrics: string[];
  groupBy: string[];
  filters: Array<{ field: string; op: string }>;
  time: { field: string; grain: string | null } | null;
  datasets: string[];
  /** The declared relationships the datasets are joined through, by name. */
  relationships: string[];
  /** Partial patterns only: the statements that make the answer, as one hash. */
  sqlFingerprint?: string;
}

export interface UsageElement {
  kind: ElementKind;
  name: string;
  role: ElementRole;
}

/** What the question needed of the business model and no data is mapped to; an attribute and a relationship as `Concept.name`. */
export interface MissingElement {
  kind: MissingKind;
  name: string;
  role: typeof MISSING_ROLE;
}

/** The usage record of one answer without its ids: names of model elements, codes, hashes, counts and ids of verified queries only. */
export interface AnswerUsage {
  mode: DiagnosticMode;
  tier: string | null;
  outcome: DiagnosticOutcome;
  cannotAnswerReason: string | null;
  durationMs: number | null;
  llmCalls: number | null;
  tokensTotal: number | null;
  evidenceSource: EvidenceSource | null;
  statementCount: number;
  sqlFingerprint: string | null;
  pattern: UsagePattern | null;
  patternKey: string | null;
  patternStatus: PatternStatus;
  patternGaps: UsageGap[];
  periodKind: PeriodKind | null;
  verifiedQueryId: string | null;
  nearestVerifiedQueryId: string | null;
  nearestVerifiedScore: number | null;
  deriveVersion: number;
  elements: UsageElement[];
  /** What the question needed and has no data; absent when nothing. */
  missing?: MissingElement[];
}
