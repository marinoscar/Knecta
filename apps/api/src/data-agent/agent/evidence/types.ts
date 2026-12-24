/**
 * The evidence receipt of a data answer (DA4.4, #337): built in code from the
 * SQL that ran, the context pack and the verification report, never by a
 * model. The same type serves a Standard answer and each research finding.
 *
 * Spec: docs/specs/DATA_AGENT_RESEARCH.md (section 3, `Evidence`; section 8,
 * evidence rules) and docs/specs/DATA_AGENT.md (section 8).
 *
 * The object can hold filter literals and SQL: it is message metadata and is
 * never logged.
 */

/** How the query applied a pack metric: its normalized definition is in the SQL, or the query names it but computes it differently. */
export type EvidenceMetricUsage = 'verbatim' | 'adapted';

export interface EvidenceMetric {
  name: string;
  /** The metric's expression for the connection's dialect, as the ontology defines it. */
  expression: string;
  /** SHA-256 (hex) of the expression after `normalizeSql`. */
  fingerprint: string;
  usage: EvidenceMetricUsage;
}

/** Where a filter literal came from, when not from the model alone. */
export type EvidenceFilterOrigin = 'value_index' | 'empty_result_repair';

/** `passed` and `not_checked` come from the checks of the LLM-written Python (#564). */
export type EvidenceCheckOutcome = 'ok' | 'passed' | 'finding' | 'failed' | 'inconclusive' | 'not_checked' | 'not_applicable';

export interface EvidenceQuery {
  /** Id of the statement in `metadata.executedQueries` (DA4.20); `step-<stepId>` on answers stored before it. */
  queryId: string;
  sql: string;
  engine: 'warehouse' | 'duckdb';
  /** The connection it ran on, by source key (#649). Absent while the model has one connection, and on a combine. */
  sourceKey?: string;
  rowCount: number;
  truncated: boolean;
  executedAt: string;
}

export interface Evidence {
  /** Business concepts whose mapped datasets the query read (only with the business layer on, or in a research run). */
  concepts: Array<{ name: string; definition: string | null; rulesApplied: string[] }>;
  /** Business sentences of the relationships between the cited concepts (Ossie verbalizations). Meaning only, never a join. */
  path: string[];
  /** Concept, dataset and the fields of that dataset the query used. */
  mappings: Array<{ concept: string; dataset: string; fields: string[] }>;
  metrics: EvidenceMetric[];
  datasets: string[];
  /** `dataset.field`, from the parsed SQL. */
  columns: string[];
  /** Declared relationships of the semantic model the query joined through. */
  joins: Array<{ relationship: string; from: string; to: string; on: string }>;
  filters: Array<{ column: string; operator: string; value: string; resolvedFrom?: EvidenceFilterOrigin }>;
  timeWindow: string | null;
  grain: string | null;
  queries: EvidenceQuery[];
  verifiedQuery?: { id: string; question: string; verifiedBy: string | null; verifiedAt: string | null };
  checks: Array<{ name: string; outcome: EvidenceCheckOutcome; detail?: string }>;
  caveats: string[];
  /** `declared` when a statement could not be parsed: the fields then come from the plan and the declaration. */
  source: 'parsed_sql' | 'declared';
}

/**
 * Outcome of the metric conformance guard (DA4.4), at
 * `metadata.guards.metricConformance`. `checked: false` when a statement
 * could not be parsed: never a pass.
 */
export interface MetricConformanceOutcome {
  checked: boolean;
  /** Pack metrics the query applied as defined. */
  verbatim: number;
  /** Names of pack metrics the query named but computed differently. */
  adapted: string[];
  /** Why the check did not run (reason code and text); set with `checked: false`. */
  reason?: string;
  /** Metrics whose definition was sent back to the model once (`guards.metricConformance.repair`). */
  repairRequested?: string[];
}

/**
 * Source changes guard (OD.17): what the Ontology Doctor's latest diagnosis
 * said about the elements the answer needed. `checked: false` is never a pass.
 */
export interface SourceChangesOutcome {
  checked: boolean;
  /** Names of the needed elements an open breaking finding names; empty when none. */
  matched: string[];
  /** Codes of those findings. */
  findingCodes: string[];
  /** The Doctor run that was read; null when there is none. */
  runId: string | null;
  /** Age of that run when it was read. */
  ageHours: number | null;
  /** Why the check did not run; set with `checked: false`. */
  reason?: 'no_diagnosis' | 'diagnosis_too_old' | 'diagnosis_unavailable';
}

/**
 * Datasets-only guard (#736): each warehouse statement of the answer reads
 * datasets of the model only. `checked: false` when a statement was read in
 * one way only (no grammar reads it): never a full pass. Relation names and
 * counts, never SQL.
 */
export interface DatasetsOnlyOutcome {
  checked: boolean;
  /** Statements looked at, refused ones included. */
  statements: number;
  /** Statements that were refused and not sent. */
  refusedStatements: number;
  /** Names those statements read that are no dataset; at most 20. */
  refused: string[];
  /** Statements sent after one reading only. */
  inconclusive: number;
}

/** Guard outcomes recorded at `metadata.guards` (DA4.4, OD.17, #736). */
export interface MessageGuardOutcomes {
  metricConformance?: MetricConformanceOutcome;
  /** Present only with `dataAgent.guards.sourceChanges` on, when the answer needed data. */
  sourceChanges?: SourceChangesOutcome;
  /**
   * Present only with `dataAgent.guards.datasetsOnly` on, when a statement was looked at. Absent for a model
   * with a query dataset, whose own rule (#674) has no switch.
   */
  datasetsOnly?: DatasetsOnlyOutcome;
}
