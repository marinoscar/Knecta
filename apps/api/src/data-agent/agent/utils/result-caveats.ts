import { AnswerCheckMetadata, CannotAnswerArtifact, ConversationUse, JoinPlanArtifact, CannotAnswerConcept, RequirementsReport, RoutingInfo, StepResult, WebSearchCode, VerificationReport, VerificationStatus } from '../types';
import type { MetricConformanceOutcome, DatasetsOnlyOutcome, SourceChangesOutcome } from '../evidence/types';
import { combineCaveats } from '../combine/combine-caveats';
import { requirementCaveats } from './question-requirements';
import { emptyResultProbeCaveat } from './empty-result-caveat';
import { ambiguousDateCaveats } from './ambiguous-date';
import { competingMeasuresCaveats } from './competing-measures';

/** Maximum rows fetched by a step's full query */
export const FULL_QUERY_ROW_CAP = 500;
/** Rows of a result kept in state (and shown to later phases, including the Explainer) */
export const STATE_ROW_LIMIT = 100;

/** `routing.escalationReason` when a second look found the data the question lacked (#852). */
export const COVERAGE_RETRY = 'coverage_retry';

const truncate = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The verification status of a report. Reports stored before the status field
 * existed only carry `passed`, which maps to passed/failed.
 */
export function verificationStatusOf(
  report: Pick<VerificationReport, 'passed'> & { status?: VerificationStatus } | null | undefined,
): VerificationStatus | null {
  if (!report) return null;
  if (report.status) return report.status;
  return report.passed ? 'passed' : 'failed';
}

/** Names of unmade checks listed in a caveat; the rest are counted. */
const MAX_UNCHECKED_NAMES = 3;

/**
 * The checks that could not be made (#564), by name; null when there is none.
 * The names can be model text: the shareable diagnostics remove this sentence
 * (`redact.ts`, by its first words).
 */
export function uncheckedChecksCaveat(report: Pick<VerificationReport, 'checks'> | null | undefined): string | null {
  const names = (report?.checks ?? []).filter((c) => c.outcome === 'not_checked').map((c) => truncate(c.name.replace(/\s+/g, ' ').trim(), 120));
  if (names.length === 0) return null;
  const more = names.length - MAX_UNCHECKED_NAMES;
  return `Some checks could not be made from the results, so they do not confirm the answer: ${names.slice(0, MAX_UNCHECKED_NAMES).join('; ')}${more > 0 ? ` and ${more} more` : ''}.`;
}

/**
 * Caveats about what was changed or not checked while producing the results:
 * an automatic SQL repair, verification that failed, was skipped or was inconclusive,
 * and results cut at the row cap. They go into the Explainer prompt (so the narrative
 * does not claim more than was checked), the Explainer's caveats, the message
 * metadata and the MCP answer.
 */
export function buildResultCaveats(
  stepResults: StepResult[] | null | undefined,
  verificationReport: VerificationReport | null | undefined,
  routing?: RoutingInfo | null,
  /** Requirements check of the final query (DA3.3): one caveat per unmet requirement. */
  requirements?: RequirementsReport | null,
): string[] {
  const caveats: string[] = [];

  // Fast path (DA2.13): a repair or an escalation is always stated
  if (routing?.tier === 'simple' && routing.repairs > 0) {
    caveats.push(
      'The first query failed its checks and was repaired automatically before it ran; the repaired query may not match the original intent exactly.',
    );
  }
  // Ambiguous date or join answered at the clarification round limit (#147)
  caveats.push(...ambiguousDateCaveats(routing?.ambiguousDate));
  caveats.push(...competingMeasuresCaveats(routing?.competingMeasures));
  // The second look for missing data (#852) has its own caveat (`conceptCoverageCaveats`)
  if (routing?.escalated && routing.escalationReason !== COVERAGE_RETRY) {
    caveats.push(
      `The fast path could not answer this question with one checked query, so it was answered with the multi-step pipeline (${truncate(routing.escalationReason ?? 'reason not recorded', 300)}).`,
    );
  }

  for (const r of stepResults || []) {
    if (r.repaired) {
      caveats.push(
        `Step ${r.stepId}: the generated SQL failed and was repaired automatically before it ran; the repaired query may not match the original intent exactly.`,
      );
    }
    if (r.sqlResult?.truncated) {
      const cap = r.sqlResult.rowCap ?? FULL_QUERY_ROW_CAP;
      caveats.push(
        `Step ${r.stepId}: showing the first ${cap} rows; the query returned more rows than the ${cap}-row limit, so anything computed from them may be incomplete.`,
      );
    }
    if (r.sqlResult && r.partOf === undefined && r.sqlResult.rowCount > STATE_ROW_LIMIT) {
      caveats.push(
        `Step ${r.stepId}: only the first ${STATE_ROW_LIMIT} of ${r.sqlResult.rowCount} rows were used to write this answer.`,
      );
    }
  }

  // Several connections (#649): what was joined, and keys that did not match
  caveats.push(...combineCaveats(stepResults));

  // Empty-result probe (DA3.2): a repair, a genuine empty intersection, a filter that matched nothing,
  // or filters that could not be checked. The matching check finding has the same text (deduplicated below).
  for (const r of stepResults || []) {
    if (r.emptyResultProbe) caveats.push(emptyResultProbeCaveat(r.stepId, r.emptyResultProbe));
  }

  // Code check findings (DA2.8): zero rows, many null keys, an undeclared grain.
  // Truncation is already stated above from the step result; metric conformance has its own caveats
  // (`metricConformanceCaveats`).
  for (const c of verificationReport?.checks ?? []) {
    if (c.outcome === 'finding' && c.name !== 'truncated' && c.name !== 'metric_conformance' && !caveats.includes(c.message)) {
      caveats.push(c.message);
    }
  }

  const status = verificationStatusOf(verificationReport);
  if (status === 'failed') {
    caveats.push(`Verification found issues: ${verificationReport!.diagnosis || 'see the verification checks'}`);
  } else if (status === 'skipped') {
    caveats.push('The results were not verified: verification is skipped for simple queries.');
  } else if (status === 'inconclusive' && (verificationReport!.diagnosis || !uncheckedChecksCaveat(verificationReport))) {
    caveats.push(
      `The results were not verified: verification could not be completed${verificationReport!.diagnosis ? ` (${verificationReport!.diagnosis})` : ''}.`,
    );
  }
  // Checks the results could not decide (#564). A report with its own diagnosis (no code, an error) states it above.
  const unchecked = status === 'inconclusive' && verificationReport!.diagnosis ? null : uncheckedChecksCaveat(verificationReport);
  if (unchecked) caveats.push(unchecked);

  // Requirements check (DA3.3): what the question states and the final query does not do
  for (const c of requirementCaveats(requirements)) {
    if (!caveats.includes(c)) caveats.push(c);
  }

  return caveats;
}

/** Caveat when the answer numbers check (DA3.4) regenerated the answer text. */
export const ANSWER_REWRITTEN_CAVEAT = 'The answer text was regenerated because its figures did not match the result.';
/** Caveat when the answer numbers check (DA3.4) replaced the answer text with the result rows. */
export const ANSWER_FALLBACK_CAVEAT =
  'The answer text cited figures that did not match the result, so it was replaced with the result rows.';

/** Caveat when the text of the answer was cut at the output-token limit (DA6.1). */
export const ANSWER_CUT_CAVEAT = 'The answer was cut at the output limit.';

/** `ANSWER_CUT_CAVEAT` when the call that wrote the shown text was cut. */
export function outputLimitCaveats(trace: { outputLimit?: boolean } | null | undefined): string[] {
  return trace?.outputLimit ? [ANSWER_CUT_CAVEAT] : [];
}

/**
 * Caveats from the answer numbers check (DA3.4): a rewritten or a fallback
 * answer is always stated; `ok` and `not_applicable` add nothing.
 */
export function buildAnswerCheckCaveats(answerCheck: Pick<AnswerCheckMetadata, 'outcome'> | null | undefined): string[] {
  if (answerCheck?.outcome === 'rewritten') return [ANSWER_REWRITTEN_CAVEAT];
  if (answerCheck?.outcome === 'fallback') return [ANSWER_FALLBACK_CAVEAT];
  return [];
}

/** "The business model defines Supplier, but no data is mapped to it yet." (BO.13, reason `no_data_yet`) */
export function noDataYetSentence(concept: Pick<CannotAnswerConcept, 'displayName'>): string {
  return `The business model defines ${concept.displayName}, but no data is mapped to it yet.`;
}

/**
 * One caveat per business concept of a refusal that has no data mapped to it
 * yet (BO.13): the concept exists in the business model, so the refusal is
 * not "nothing like this exists". None otherwise.
 */
export function noDataYetCaveats(cannotAnswer: Pick<CannotAnswerArtifact, 'concepts' | 'queriesRan'> | null | undefined): string[] {
  const ran = cannotAnswer?.queriesRan ? 'the result of the query was not used' : 'no query was run';
  return (cannotAnswer?.concepts ?? []).map(
    (c) => `The business model defines ${c.displayName}, but no data is mapped to it yet; ${ran}.`,
  );
}

/** Context pack warnings of the business layer (BO.13) that the answer must state. */
const BUSINESS_TERMS_WARNINGS: Record<string, string> = {
  business_terms_failed: 'The business model could not be read, so business terms were not used for this answer.',
  business_terms_unavailable: 'The business model is not available to the agent, so business terms were not used for this answer.',
  business_vector_search_failed: 'Business terms were matched by name only: the similarity search over the business model failed.',
  business_rules_failed: 'The rules of the matched business concepts could not be read.',
};

/** Caveats for business-layer failures recorded in the context pack's warnings (nothing fails silently). */
export function businessTermsCaveats(warnings: string[] | null | undefined): string[] {
  return (warnings ?? []).filter((w) => w in BUSINESS_TERMS_WARNINGS).map((w) => BUSINESS_TERMS_WARNINGS[w]);
}

/** The text of an analysis reason code (`code: text`), without the code. */
export function sqlAnalysisReasonText(reason: string | null | undefined): string {
  if (!reason) return 'the statement was not analysed';
  const i = reason.indexOf(': ');
  return i >= 0 ? reason.slice(i + 2) : reason;
}

/**
 * One caveat per step whose join check stood on the declaration alone (DA4.3):
 * the statement could not be parsed (or a join could not be traced), so the
 * joins in the SQL itself were not checked. None when every statement parsed.
 */
export function joinCheckCaveats(joinPlan: Pick<JoinPlanArtifact, 'steps'> | null | undefined): string[] {
  return (joinPlan?.steps ?? [])
    .filter((s) => s.joinCheckSource === 'declared')
    .map(
      (s) =>
        `Step ${s.stepId}: the joins were checked against the relationships the query declared, not against the SQL itself: ${sqlAnalysisReasonText(s.joinCheckReason)}.`,
    );
}

const SOURCE_CHECK_NOT_RUN: Record<NonNullable<SourceChangesOutcome['reason']>, string> = {
  no_diagnosis: 'the Ontology Doctor has not checked this ontology yet',
  diagnosis_too_old: 'the last check-up of the Ontology Doctor is too old',
  diagnosis_unavailable: 'the last check-up of the Ontology Doctor could not be read',
};
/** Broken elements a caveat names; the rest are counted. */
const MAX_CHANGED_NAMES = 5;

/**
 * Caveats of the source changes guard (OD.17): the broken elements that
 * stopped the answer or a part of it, or that the check did not run. Never
 * part of a prompt. None when the guard is off or found nothing.
 */
export function sourceChangesCaveats(outcome: SourceChangesOutcome | null | undefined): string[] {
  if (!outcome) return [];
  if (!outcome.checked) {
    return [
      `It was not checked whether the data this question needs changed in the source: ${SOURCE_CHECK_NOT_RUN[outcome.reason ?? 'diagnosis_unavailable']}.`,
    ];
  }
  if (outcome.matched.length === 0) return [];
  const more = outcome.matched.length - MAX_CHANGED_NAMES;
  const names = `${outcome.matched.slice(0, MAX_CHANGED_NAMES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return [`The Ontology Doctor reports a breaking problem on data this question needs, so it was not used: ${names} (${outcome.findingCodes.join(', ')}).`];
}

const WEB_SEARCH_CAVEATS: Record<WebSearchCode, string> = {
  web_search_unsupported: 'Web search is on, but the provider of this model has no web search, so the web was not searched for this answer.',
  web_search_refused: 'Web search is on, but the provider of this model refused it, so the web was not searched for this answer.',
};

/**
 * Why an answer that wanted web search had none, or null: web search was not
 * wanted, or nothing stood in its way (the model may still choose not to search).
 */
export function webSearchNotUsed(wanted: boolean, tool: object | null, refused: boolean): WebSearchCode | null {
  if (!wanted) return null;
  if (!tool) return 'web_search_unsupported';
  return refused ? 'web_search_refused' : null;
}

/** The caveat of `webSearchNotUsed`. */
export function webSearchCaveats(code: WebSearchCode | null): string[] {
  return code ? [WEB_SEARCH_CAVEATS[code]] : [];
}

/** The caveat of an answer that did not use all of the conversation (#1107). */
export const CONVERSATION_NOT_USED_CAVEAT = 'Earlier parts of this conversation were not used for this answer.';

/** One caveat when part of the conversation was not used (`metadata.conversation`), else none. */
export function conversationCaveats(info: ConversationUse | null | undefined): string[] {
  return info ? [CONVERSATION_NOT_USED_CAVEAT] : [];
}

/**
 * Caveats of the datasets-only guard (#736): what a query wanted to read that
 * is no dataset, and that a query could be checked in one way only. None when
 * the guard is off or every statement passed.
 */
export function datasetsOnlyCaveats(outcome: DatasetsOnlyOutcome | null | undefined): string[] {
  if (!outcome) return [];
  const out: string[] = [];
  if (outcome.refusedStatements > 0) {
    const more = outcome.refused.length - MAX_CHANGED_NAMES;
    const names = `${outcome.refused.slice(0, MAX_CHANGED_NAMES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    out.push(
      outcome.refused.length > 0
        ? `A query was not run because it read something that is not a dataset of this ontology: ${names}.`
        : 'A query was not run because the tables it reads could not be told for certain.',
    );
  }
  if (outcome.inconclusive > 0) {
    out.push('The SQL parser could not read a query, so its tables were checked by name only: each is a dataset of this ontology.');
  }
  return out;
}

/** "<metric> was not applied as defined" (DA4.4, metric conformance guard). */
export function metricNotAppliedCaveat(metric: string): string {
  return `${metric} was not applied as defined: the query computes it differently from the ontology's definition.`;
}

/**
 * Caveats of the metric conformance guard (DA4.4): one per metric the query
 * names but computes differently, and one per step whose query was sent back
 * to apply a definition (`guards.metricConformance.repair`). None when the
 * guard did not run or found nothing.
 */
export function metricConformanceCaveats(
  outcome: Pick<MetricConformanceOutcome, 'checked' | 'adapted'> | null | undefined,
  stepResults?: Array<Pick<StepResult, 'stepId' | 'metricRepair'>> | null,
): string[] {
  const caveats: string[] = [];
  for (const r of stepResults ?? []) {
    if (!r.metricRepair) continue;
    const names = r.metricRepair.metrics.join(', ');
    caveats.push(
      r.metricRepair.outcome === 'repaired'
        ? `Step ${r.stepId}: the query was sent back once to apply the definition of ${names}; the repaired query ran.`
        : `Step ${r.stepId}: the query was sent back once to apply the definition of ${names}, but the repair could not be used, so the original query ran.`,
    );
  }
  if (outcome?.checked) for (const name of outcome.adapted) caveats.push(metricNotAppliedCaveat(name));
  return caveats;
}
