/**
 * Run report of a semantic-model generation run (SMQ.2, #310).
 *
 * Stored in `semantic_model_runs.report` (JSON). Version 1 is defined in
 * `docs/research/semantic-model-quality.md` §5.4. Later issues add fields;
 * a rewrite keeps the fields it does not know (`mergeRunReport`).
 *
 * The report holds counts, names, reason codes and short messages. It never
 * holds a prompt, SQL text or a warehouse value.
 */
import type { RunContextReport } from '../../context/run-call-context';
import type { RunEvidenceReport } from '../../evidence/collect-run-evidence';
import type { MetricOutcome } from '../metrics/metric-checks';
import type { AgentStateType } from '../state';
import { readNumberFormat } from '../osi/number-format-value';
import { summarizeTableProfile, TableProfileSummary } from '../profile/table-profile';
import { severalSources } from '../../sources/run-sources';
import type { RunRelationshipsDetail } from '../relationships/relationship-outcome';

/** `interrupted`: the API stopped while the run worked; `abandoned`: the run never started (#819). */
export type RunReportOutcome = 'completed' | 'completed_with_warnings' | 'failed' | 'interrupted' | 'abandoned';
const OUTCOMES: readonly unknown[] = ['completed', 'completed_with_warnings', 'failed', 'interrupted', 'abandoned'] satisfies RunReportOutcome[];
export type RunPhaseStatus = 'done' | 'partial' | 'skipped' | 'failed';

/** Why a selected table did not become a dataset. */
export type FailedTableReasonCode =
  /** A discovery query (columns, sample, stats) failed on the warehouse */
  | 'discovery_failed'
  /** The model call failed (provider error, timeout) */
  | 'llm_error'
  /** The provider refused the key (#1370) */
  | 'llm_key_refused'
  /** The model answered, but not with an answer that matches the output schema, after one retry (SMQ.6) */
  | 'invalid_response'
  | 'unknown_error';

export interface FailedTable {
  table: string;
  /** Its source, in a run with several (#644). */
  sourceKey?: string | null;
  /** Its database, when the source covers every database of its connection. */
  database?: string | null;
  reasonCode: FailedTableReasonCode | string;
  message: string;
  /** Set when what failed is a query dataset of a regeneration (#673): `table` is `(query).<dataset>`. */
  sourceKind?: 'query';
  /** The query dataset that failed. */
  dataset?: string;
}

/** What the run read in one source (#644). Counts and a time only: never a connection name, host or value. */
export interface RunSourceReport {
  sourceKey: string;
  /** Tables of the run in this source, and how many of them failed. */
  tables: number;
  failedTables: number;
  /** Time spent reading the source: profile, relationship checks and metric dry runs. */
  durationMs: number;
}

export interface RunPhaseReport {
  name: string;
  status: RunPhaseStatus;
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  warehouseQueries: number;
  ms: number;
}

export interface RunValidationReport {
  fatal: string[];
  warnings: string[];
  autoFixes: string[];
}

/**
 * One finding of `verify_model` (SMQ.9) as the report holds it. Older reports
 * have `{ message }` only. Never a suggested fix text.
 */
export interface RunReviewFinding {
  elementKey?: string;
  elementKind?: string;
  source?: 'consistency' | 'reviewer';
  kind?: string;
  message: string;
  /** The source of the element's dataset, in a run with several (#644). */
  sourceKey?: string;
  status?: 'open' | 'repaired';
  pass?: number;
  informational?: boolean;
  hasSuggestedFix?: boolean;
}

/** One pass of `verify_model` (SMQ.9): what the reviewer call did. */
export interface RunVerifyPass {
  pass: number;
  /** `ran`: every group reviewed; `partial`: some groups skipped or failed; `skipped`: none reviewed. */
  reviewer: 'ran' | 'partial' | 'skipped';
  skippedReason?: string;
  calls: number;
  groups: number;
  groupsSkipped: number;
  failedCalls: number;
  consistencyFindings: number;
  reviewerFindings: number;
  /** Reviewer findings for an element key not in the document. */
  droppedFindings: number;
  /** Reviewer entries that did not match the finding schema. */
  invalidFindings: number;
  /** Consistency checks that could not run for want of a profile. */
  inconclusiveChecks: number;
}

export interface RunReviewReport {
  ran: boolean;
  skippedReason?: string;
  findings: RunReviewFinding[];
  /** SMQ.9: one entry per verify pass (at most two). */
  passes?: RunVerifyPass[];
}

/** `repair_model` (SMQ.9): at most one pass. Property names, keys and reason codes only. */
export interface RunRepairsReport {
  attempted: boolean;
  /** The repair call answered. */
  ran: boolean;
  skippedReason?: string;
  applied: number;
  notApplied: number;
  /** Edits for an element key not in the document. */
  dropped: number;
  items: {
    elementKey: string;
    elementKind: string;
    status: 'applied' | 'not_applied';
    fields: string[];
    reason?: string;
    /** Properties of an applied edit that were refused (`reason` says why). */
    notAppliedFields?: string[];
  }[];
}

/** Profile of the selected tables (SMQ.6): flags, counts and column names, never a value. */
export interface RunProfileReport {
  sampleRows: number;
  tables: TableProfileSummary[];
}

/** describe_datasets (SMQ.6): calls, batches, retries, invented names dropped, fields to review. */
export interface RunDescribeReport {
  calls: number;
  batches: number;
  retries: number;
  droppedNames: number;
  needsReview: { elementKey: string; reasonCode: string }[];
  /** Fields of the described datasets with an empty synonym list after sanitizing (SMS.5, #464). Absent in older reports. */
  fieldsWithoutSynonyms?: number;
  /** Fields with an instruction: one meaning stored in several forms (#1556). A number only. Absent in older reports. */
  fieldsWithInstructions?: number;
  /** NF.6: proposed number formats, for the report's `numberFormats`; not part of this section. */
  numberFormats?: { accepted: number; dropped: number };
}

/** propose_metrics (SMQ.8): how the answer went. Counts and reason codes only. */
export interface MetricsProposalReport {
  /** `proposed`: at least one metric; `empty`: a valid empty answer; `failed`: no usable answer; `skipped`: nothing to ask about. */
  answer: 'proposed' | 'empty' | 'failed' | 'skipped';
  /** Why the answer failed or was skipped (`llm_error`, `invalid_response`, `no_datasets`). */
  reason?: string;
  /** Model calls (one per model, or one per connected group of a large model). */
  calls: number;
  groups: number;
  proposed: number;
  /** Entries without a usable name, expression or question. */
  dropped: number;
  /** Entries over `semanticModel.metrics.maxPerModel`. */
  truncated: number;
  /** Names made unique or snake_case. */
  renamed: number;
  /** NF.6: proposed number formats dropped whole. */
  numberFormatsDropped?: number;
  /** `semanticModel.metrics.dryRun.enabled` when check_metrics ran (set by check_metrics). */
  dryRunEnabled?: boolean;
  /** #563: metrics the warehouse refused that went to the one repair call, and how many it repaired (set by check_metrics). */
  repairAttempted?: number;
  repaired?: number;
}

/**
 * suggest_domains (SMQ.19): how the domain suggestion went. Counts and reason
 * codes only: never a domain description or a reason text.
 */
export interface RunDomainsReport {
  /**
   * `suggested`: the model call answered; `schema_only`: the call failed and
   * the schema domains were used; `failed`: the call failed and there was no
   * schema domain to fall back on; `skipped`: the step did not run.
   */
  answer: 'suggested' | 'schema_only' | 'skipped' | 'failed';
  /** Domains suggested by this run. */
  suggested: number;
  /** Of those, schema domains kept as they were. */
  fromSchema: number;
  /** Of those, domains the model named, split or merged. */
  fromAi: number;
  /** Datasets the run looked at and left without a domain. */
  unassignedDatasets: number;
  /** Dataset names in the answer that the model does not hold. */
  droppedNames: number;
  /** Why the schema domains were used instead of the model's answer. */
  fallback?: 'llm_error' | 'invalid_response';
  /** Why the step did not run (`domains_disabled`, `fewer_than_two_datasets`, `nothing_to_assign`, `model_has_no_domains`). */
  skippedReason?: string;
}

/** Metric section of the report (SMQ.8). `kept` and `rejected` are the version 1 fields. */
export interface RunMetricsReport {
  kept: number;
  rejected: number;
  proposed?: number;
  answer?: MetricsProposalReport['answer'];
  answerReason?: string;
  dropped?: number;
  truncated?: number;
  /** Kept metrics whose dry run could not run. */
  inconclusive?: number;
  /** Kept metrics over several sources, which nothing can check (#644). Absent when there are none. */
  notChecked?: number;
  dryRunEnabled?: boolean;
  /** #1350: all checked metrics by check status, kept or not, and how many of them the warehouse ran or refused. */
  checks?: { passed: number; inconclusive: number; failed: number; notChecked: number };
  ran?: number;
  /** #563: metrics sent to the one repair call, and how many it repaired; absent without a call. */
  repairAttempted?: number;
  repaired?: number;
  rejectedByReason?: Record<string, number>;
  /** Fields that got a default aggregation from a plain-aggregate rejection. */
  defaultAggregations?: string[];
  /** One line per checked metric: name, kept or rejected, reason code. */
  items?: { name: string; status: 'kept' | 'rejected'; checkStatus: string; reasonCode?: string }[];
}

export interface SemanticModelRunReport {
  version: 1;
  outcome: RunReportOutcome;
  datasets: { selected: number; generated: number; failed: FailedTable[] };
  /** SMQ.7 adds the selection and proof counts (`RunRelationshipsDetail`). */
  relationships: { kept: number; rejected: number } & RunRelationshipsDetail;
  metrics: RunMetricsReport;
  validation: RunValidationReport;
  review: RunReviewReport;
  phases: RunPhaseReport[];
  /** #644: only for a run on a model with several sources; the sources the run read. */
  sources?: RunSourceReport[];
  /** SMQ.6 */
  profile?: RunProfileReport;
  /** SMQ.6 */
  describe?: RunDescribeReport;
  /** NF.6: number formats the run proposed and code kept, and proposals dropped. Counts only. */
  numberFormats?: { fields: number; metrics: number; dropped: number };
  /** SMQ.9: the single repair pass, when one was attempted */
  repairs?: RunRepairsReport;
  /** SMQ.19: the domain suggestion */
  domains?: RunDomainsReport;
  /** SCE.5: how the calls read the context; absent without one */
  context?: RunContextReport;
  /** SCE.13: views, SQL files and query history (SCE.15) read; absent when the step was skipped */
  evidence?: RunEvidenceReport;
}

/** Review skip reasons (`review.skippedReason`). */
export const REVIEW_SKIPPED = {
  fatalIssues: 'fatal_validation_issues',
  modelTooLarge: 'model_too_large',
  reviewError: 'review_error',
  noModel: 'no_model',
  runFailed: 'run_failed',
  /** SMQ.9: `semanticModel.verifier.enabled` is off */
  verifierDisabled: 'verifier_disabled',
} as const;

/** Most entries kept per validation list; the rest are counted in a last line. */
export const MAX_REPORT_LIST = 200;
/** Longest message kept for a failed table or a review finding. */
export const MAX_REPORT_MESSAGE = 500;

export function truncateMessage(message: string, max = MAX_REPORT_MESSAGE): string {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Keep at most `max` entries; the rest become one "+N more" line, never dropped silently. */
export function capList(list: string[], max = MAX_REPORT_LIST, noun = 'entries'): string[] {
  if (list.length <= max) return [...list];
  return [...list.slice(0, max), `+${list.length - max} more ${noun} not listed`];
}

function countMetrics(model: Record<string, unknown> | null): number {
  const def = (model as any)?.semantic_model?.[0];
  const top = Array.isArray(def?.metrics) ? def.metrics.length : 0;
  return top;
}

function countRelationships(model: Record<string, unknown> | null): number {
  const def = (model as any)?.semantic_model?.[0];
  return Array.isArray(def?.relationships) ? def.relationships.length : 0;
}

/**
 * Outcome of a run. `failed` when validation found a fatal issue (or there is
 * no model); `completed_with_warnings` when a table failed, the review did
 * not run, the metrics call failed or the domain suggestion fell back to the
 * schema domains (a skipped domain step is not a warning); `completed` otherwise. Validator warnings (a missing label, a
 * missing data type) are routine and do not change the outcome.
 */
export function deriveOutcome(input: {
  fatal: number;
  failedTables: number;
  reviewRan: boolean;
  hasModel: boolean;
  /** SMQ.8: the metrics call failed (the model is valid, without metrics) */
  metricsFailed?: boolean;
  /** SMQ.19: the domains call failed and the schema domains were used */
  domainsFallback?: boolean;
}): RunReportOutcome {
  if (!input.hasModel || input.fatal > 0) return 'failed';
  if (input.failedTables > 0 || !input.reviewRan || input.metricsFailed || input.domainsFallback) return 'completed_with_warnings';
  return 'completed';
}

/** Build the version 1 report from the final graph state. Pure. */
export function buildRunReport(state: AgentStateType, opts: { failed?: boolean } = {}): SemanticModelRunReport {
  const validation: RunValidationReport = state.validation ?? { fatal: [], warnings: [], autoFixes: [] };
  const review: RunReviewReport = state.review ?? {
    ran: false,
    skippedReason: state.semanticModel ? REVIEW_SKIPPED.runFailed : REVIEW_SKIPPED.noModel,
    findings: [],
  };
  const failed = state.failedTableDetails.length > 0
    ? state.failedTableDetails
    : state.failedTables.map((table) => ({ table, reasonCode: 'unknown_error', message: 'The table failed' }));

  const fatal = [...validation.fatal];
  if (opts.failed && fatal.length === 0 && state.error) {
    fatal.push(truncateMessage(state.error));
  }

  const outcome = opts.failed
    ? 'failed'
    : deriveOutcome({
        fatal: fatal.length,
        failedTables: failed.length,
        // SMQ.9: a verifier switched off by an administrator is recorded, not a warning
        reviewRan: review.ran || review.skippedReason === REVIEW_SKIPPED.verifierDisabled,
        hasModel: !!state.semanticModel,
        metricsFailed: state.metricsProposal?.answer === 'failed',
        domainsFallback: !!state.domainProposal?.report.fallback,
      });

  return {
    version: 1,
    outcome,
    datasets: {
      selected: state.selectedTables?.length ?? 0,
      generated: state.datasets?.length ?? 0,
      failed,
    },
    relationships: {
      kept: countRelationships(state.semanticModel),
      rejected: state.rejectedRelationshipCandidates ?? 0,
      ...(state.relationshipDetail ?? {}),
    },
    metrics: metricsSection(state),
    validation: {
      fatal: capList(fatal, MAX_REPORT_LIST, 'fatal issues'),
      warnings: capList(validation.warnings, MAX_REPORT_LIST, 'warnings'),
      autoFixes: capList(validation.autoFixes, MAX_REPORT_LIST, 'auto-fixes'),
    },
    review,
    phases: state.phases ?? [],
    ...sourcesSection(state, failed),
    ...profileAndDescribe(state),
    ...numberFormatsSection(state),
    ...(state.repairs ? { repairs: capRepairs(state.repairs) } : {}),
    ...(state.domainProposal ? { domains: { ...state.domainProposal.report } } : {}),
    ...(state.context ? { context: state.context.report() } : {}),
    ...(state.evidence ? { evidence: state.evidence } : {}),
  };
}

function sourcesSection(state: AgentStateType, failed: FailedTable[]): Pick<SemanticModelRunReport, 'sources'> {
  if (!severalSources(state.sources ?? [])) return {};
  const tablesOf = (key: string) => state.tables.filter((t) => t.sourceKey === key).length;
  return {
    sources: state.sources
      .filter((s) => tablesOf(s.key) > 0)
      .map((s) => ({
        sourceKey: s.key,
        tables: tablesOf(s.key),
        failedTables: failed.filter((f) => f.sourceKey === s.key).length,
        durationMs: state.sourceDurations?.[s.key] ?? 0,
      })),
  };
}

function capRepairs(repairs: RunRepairsReport): RunRepairsReport {
  return { ...repairs, items: repairs.items.slice(0, MAX_REPORT_LIST) };
}

/** The metric section (SMQ.8): counts, the answer, reason codes and names. Pure. */
function metricsSection(state: AgentStateType): RunMetricsReport {
  const outcomes = state.metricOutcomes ?? [];
  const proposal = state.metricsProposal;
  const section: RunMetricsReport = {
    kept: countMetrics(state.semanticModel),
    rejected: outcomes.filter((o) => !o.kept).length,
  };
  if (!proposal) return section;
  const rejectedByReason: Record<string, number> = {};
  for (const o of outcomes) if (!o.kept && o.reasonCode) rejectedByReason[o.reasonCode] = (rejectedByReason[o.reasonCode] ?? 0) + 1;
  const notChecked = outcomes.filter((o) => o.kept && o.checkStatus === 'not_checked').length;
  const having = (status: MetricOutcome['checkStatus']) => outcomes.filter((o) => o.checkStatus === status).length;
  const defaults = outcomes
    .filter((o) => o.reasonCode === 'plain_aggregate' && o.evidence.defaultAggregation?.aggregation)
    .map((o) => o.evidence.defaultAggregation!.field);
  return {
    ...section,
    proposed: proposal.proposed,
    answer: proposal.answer,
    ...(proposal.reason ? { answerReason: proposal.reason } : {}),
    dropped: proposal.dropped,
    truncated: proposal.truncated,
    inconclusive: outcomes.filter((o) => o.kept && o.checkStatus === 'inconclusive').length,
    ...(notChecked > 0 ? { notChecked } : {}),
    ...(proposal.dryRunEnabled !== undefined ? { dryRunEnabled: proposal.dryRunEnabled } : {}),
    ...(proposal.repairAttempted !== undefined ? { repairAttempted: proposal.repairAttempted, repaired: proposal.repaired ?? 0 } : {}),
    checks: { passed: having('passed'), inconclusive: having('inconclusive'), failed: having('failed'), notChecked: having('not_checked') },
    ran: outcomes.filter((o) => ['passed', 'failed'].includes(o.evidence.checks.dry_run ?? '')).length,
    rejectedByReason,
    defaultAggregations: [...new Set(defaults)],
    items: outcomes.slice(0, MAX_REPORT_LIST).map((o) => ({
      name: o.name,
      status: o.kept ? ('kept' as const) : ('rejected' as const),
      checkStatus: o.checkStatus,
      ...(o.reasonCode ? { reasonCode: o.reasonCode } : {}),
    })),
  };
}

/** NF.6: a metric counts when it was kept with its format. Pure. */
function numberFormatsSection(state: AgentStateType): Pick<SemanticModelRunReport, 'numberFormats'> {
  if (!state.describeReport && !state.metricsProposal) return {};
  const fields = state.describeReport?.numberFormats;
  return {
    numberFormats: {
      fields: fields?.accepted ?? 0,
      metrics: (state.metricOutcomes ?? []).filter((o) => o.kept && readNumberFormat(o.metric)).length,
      dropped: (fields?.dropped ?? 0) + (state.metricsProposal?.numberFormatsDropped ?? 0),
    },
  };
}

/** The SMQ.6 report sections, when the run profiled anything. Pure. */
function profileAndDescribe(state: AgentStateType): Pick<SemanticModelRunReport, 'profile' | 'describe'> {
  const out: Pick<SemanticModelRunReport, 'profile' | 'describe'> = {};
  const profiles = state.tableProfiles ?? [];
  if (profiles.length > 0) {
    out.profile = {
      sampleRows: profiles[0].sampleRowsLimit,
      tables: profiles.map(summarizeTableProfile),
    };
  }
  if (state.describeReport) {
    const { numberFormats: _numberFormats, ...describe } = state.describeReport;
    const needsReview = describe.needsReview;
    out.describe = {
      ...describe,
      needsReview: needsReview.length > MAX_REPORT_LIST
        ? [...needsReview.slice(0, MAX_REPORT_LIST), { elementKey: `+${needsReview.length - MAX_REPORT_LIST} more`, reasonCode: 'not_listed' }]
        : [...needsReview],
    };
  }
  return out;
}

/**
 * Minimal report for a run that ended with an error before the graph could
 * write one (an exception in a node, a provider outage). Pure.
 */
export function buildErrorRunReport(input: { selectedTables: number; errorMessage?: string | null }): SemanticModelRunReport {
  return {
    version: 1,
    outcome: 'failed',
    datasets: { selected: input.selectedTables, generated: 0, failed: [] },
    relationships: { kept: 0, rejected: 0 },
    metrics: { kept: 0, rejected: 0 },
    validation: {
      fatal: input.errorMessage ? [truncateMessage(input.errorMessage)] : ['The run failed'],
      warnings: [],
      autoFixes: [],
    },
    review: { ran: false, skippedReason: REVIEW_SKIPPED.runFailed, findings: [] },
    phases: [],
  };
}

/**
 * Merge a new report over a stored one: the new report's fields win, fields
 * the new report does not have (added by later issues) are kept.
 */
export function mergeRunReport(existing: unknown, next: SemanticModelRunReport): Record<string, unknown> {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? (existing as Record<string, unknown>) : {};
  return { ...base, ...next };
}

/** Outcome and failed tables of a stored report, or nulls for a run without one. */
export function summarizeStoredReport(report: unknown): { outcome: RunReportOutcome | null; failedTables: FailedTable[] } {
  if (!report || typeof report !== 'object') return { outcome: null, failedTables: [] };
  const r = report as any;
  const outcome = OUTCOMES.includes(r.outcome) ? (r.outcome as RunReportOutcome) : null;
  const failedTables = Array.isArray(r.datasets?.failed) ? (r.datasets.failed as FailedTable[]) : [];
  return { outcome, failedTables };
}
