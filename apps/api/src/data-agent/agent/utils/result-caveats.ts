import { AnswerCheckMetadata, RequirementsReport, RoutingInfo, StepResult, VerificationReport, VerificationStatus } from '../types';
import { requirementCaveats } from './question-requirements';
import { emptyResultProbeCaveat } from './empty-result-caveat';
import { ambiguousDateCaveats } from './ambiguous-date';

/** Maximum rows fetched by a step's full query */
export const FULL_QUERY_ROW_CAP = 500;
/** Rows of a result kept in state (and shown to later phases, including the Explainer) */
export const STATE_ROW_LIMIT = 100;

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
  if (routing?.escalated) {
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
    if (r.sqlResult && r.sqlResult.rowCount > STATE_ROW_LIMIT) {
      caveats.push(
        `Step ${r.stepId}: only the first ${STATE_ROW_LIMIT} of ${r.sqlResult.rowCount} rows were used to write this answer.`,
      );
    }
  }

  // Empty-result probe (DA3.2): a repair, a genuine empty intersection, a filter that matched nothing,
  // or filters that could not be checked. The matching check finding has the same text (deduplicated below).
  for (const r of stepResults || []) {
    if (r.emptyResultProbe) caveats.push(emptyResultProbeCaveat(r.stepId, r.emptyResultProbe));
  }

  // Code check findings (DA2.8): zero rows, many null keys, an undeclared grain.
  // Truncation is already stated above from the step result.
  for (const c of verificationReport?.checks ?? []) {
    if (c.outcome === 'finding' && c.name !== 'truncated' && !caveats.includes(c.message)) {
      caveats.push(c.message);
    }
  }

  const status = verificationStatusOf(verificationReport);
  if (status === 'failed') {
    caveats.push(`Verification found issues: ${verificationReport!.diagnosis || 'see the verification checks'}`);
  } else if (status === 'skipped') {
    caveats.push('The results were not verified: verification is skipped for simple queries.');
  } else if (status === 'inconclusive') {
    caveats.push(
      `The results were not verified: verification could not be completed${verificationReport!.diagnosis ? ` (${verificationReport!.diagnosis})` : ''}.`,
    );
  }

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

/**
 * Caveats from the answer numbers check (DA3.4): a rewritten or a fallback
 * answer is always stated; `ok` and `not_applicable` add nothing.
 */
export function buildAnswerCheckCaveats(answerCheck: Pick<AnswerCheckMetadata, 'outcome'> | null | undefined): string[] {
  if (answerCheck?.outcome === 'rewritten') return [ANSWER_REWRITTEN_CAVEAT];
  if (answerCheck?.outcome === 'fallback') return [ANSWER_FALLBACK_CAVEAT];
  return [];
}
