// Deep research in the chat (DA4.16, #349): the live state of a research run,
// read from its stream events, and the report view, read from the stored
// `metadata.research` (the owner's or the share view's). Pure functions only,
// so the live run, a reloaded message and the shared page show the same thing.
import type {
  AgentMode,
  ChartSpec,
  DataAgentStreamEvent,
  DataChatMessage,
  ExecutedQuery,
  FindingStatus,
  MessageResearchMetadata,
  ResearchBrief,
  ResearchBriefConcept,
  ResearchConceptStatus,
  ResearchFinding,
  ResearchStopReason,
  ResearchUnanswered,
  SharedMessageResearch,
} from '../../types';
import type { KnownStatus } from '../../ui';
import type { ReceiptEvidence } from './EvidenceReceipt';
import { SOURCE_REFUSAL_TEXT } from './answerSources';
import { askedQuestion } from './clarificationReply';
import { entriesFromExecutedQueries, type SqlQueryEntry } from './executedQueries';
import { INVESTIGATION_CODE_TEXT, investigationStep } from './investigation';

// ─── Words and chips ───

export const MODE_LABELS: Record<AgentMode, string> = {
  standard: 'Standard',
  deep_research: 'Deep research',
};

export const DEEP_RESEARCH_HINT = 'Investigates step by step. Usually 1 to 4 minutes.';

/** A status chip (`StatusChip`) per finding status: colour, icon and words. */
export const FINDING_STATUS_CHIP: Record<FindingStatus, { status: KnownStatus; label: string }> = {
  confirmed: { status: 'succeeded', label: 'Confirmed' },
  inconclusive: { status: 'partial', label: 'Inconclusive' },
  not_answerable: { status: 'failed', label: 'Not answerable' },
};

/** A status chip per brief concept: how much of it has data mapped. */
export const CONCEPT_STATUS_CHIP: Record<ResearchConceptStatus, { status: KnownStatus; label: string }> = {
  full: { status: 'succeeded', label: 'Data mapped' },
  partial: { status: 'partial', label: 'Partly mapped' },
  none: { status: 'pending', label: 'No data yet' },
};

export type SubQuestionState = 'waiting' | 'running' | 'done';

export const SUB_QUESTION_STATE_CHIP: Record<SubQuestionState, { status: KnownStatus; label: string }> = {
  waiting: { status: 'pending', label: 'Waiting' },
  running: { status: 'running', label: 'Running' },
  done: { status: 'complete', label: 'Done' },
};

/** Why a run stopped before it ended on its own, in words; null when it did end on its own. */
export function stoppedByText(stop: ResearchStopReason | null | undefined): string | null {
  switch (stop) {
    case null:
    case undefined:
    case 'enough_evidence':
      return null;
    case 'user':
      return 'Stopped at your request. The report covers what was found until then.';
    case 'maxQueries':
      return 'Stopped at the query limit. The report covers what was found until then.';
    case 'maxLlmCalls':
      return 'Stopped at the model call limit. The report covers what was found until then.';
    case 'maxDurationSeconds':
      return 'Stopped at the time limit. The report covers what was found until then.';
    case 'budgetUsd':
      return 'Stopped at the spending limit. The report covers what was found until then.';
    case 'maxSubQuestions':
      return 'Stopped at the limit of sub-questions. The report covers what was found until then.';
    case 'maxConceptToolCalls':
      return 'Stopped at the limit of concept lookups. The report covers what was found until then.';
    case 'refused':
      return 'The research ended early. The report covers what was found until then.';
    default:
      return 'The research stopped early. The report covers what was found until then.';
  }
}

/**
 * Why something was not answered, in words (#508). The report stores reason
 * codes (`no_data_yet`, a cap name, ...): every code the API's research nodes
 * emit (`REASON_WORDS` of the report node, and the reasons the investigate
 * node sets), worded for the screen.
 */
export const UNANSWERED_REASON_TEXT: Record<string, string> = {
  no_data_yet: 'not mapped to data yet',
  no_matching_data: 'nothing in the ontology matches it',
  source_changed: 'a data element it needs changed in the source or no longer works',
  read_only: 'it asks to change data, and data can only be read',
  no_join_path: 'no declared relationship connects the data it needs',
  no_data_for_period: 'there is no data for the period it asks about',
  // Data of several connections (#649), `input_truncated` among them
  ...Object.fromEntries(Object.entries(SOURCE_REFUSAL_TEXT).map(([code, text]) => [code, text.words])),
  cannot_combine: 'the earlier results could not be combined',
  dependency_failed: 'a sub-question it depends on was not answered',
  dependency_not_run: 'a sub-question it depends on was not run',
  no_result: 'the query returned no result',
  not_run: 'it was not run',
  // The investigation loop ended without an accepted statement (#859)
  tool_budget_exhausted: INVESTIGATION_CODE_TEXT.tool_budget_exhausted,
  no_tool_call: INVESTIGATION_CODE_TEXT.no_tool_call,
  llm_timeout: 'the model took too long to answer',
  clarification_not_available: 'it needs a clarification, which Deep research cannot ask for',
  enough_evidence: 'the research had enough evidence without it',
  refused: 'the research ended early',
  budget: 'no query was left in the run budget',
  user: 'the research was stopped at your request',
  maxSubQuestions: 'the limit of sub-questions was reached',
  maxQueries: 'the query limit was reached',
  maxLlmCalls: 'the model call limit was reached',
  maxDurationSeconds: 'the time limit was reached',
  budgetUsd: 'the spending limit was reached',
  maxConceptToolCalls: 'the limit of concept lookups was reached',
};

const isReasonCode = (code: string) => Object.prototype.hasOwnProperty.call(UNANSWERED_REASON_TEXT, code);

/** A reason split into its known code and detail; null when it is free text. */
function parseReason(reason: string | null | undefined): { code: string; detail: string } | null {
  const text = (reason ?? '').trim();
  if (isReasonCode(text)) return { code: text, detail: '' };
  // Only the exact form `<known_code>: <detail>`: the code, then at once a colon.
  const colon = text.indexOf(':');
  if (colon <= 0) return null;
  const code = text.slice(0, colon);
  return isReasonCode(code) ? { code, detail: text.slice(colon + 1).trim() } : null;
}

/**
 * The known reason code of a reason: the whole reason ("no_data_yet") or the
 * part before the colon of "no_data_yet: detail". Null for anything else, such
 * as an error text that only starts with a word that is also a code.
 */
export function unansweredReasonCode(reason: string | null | undefined): string | null {
  return parseReason(reason)?.code ?? null;
}

/**
 * A reason in words: a known code becomes its text and "code: detail" becomes
 * "words: detail". Any other reason (words, an error text, an unknown code)
 * is returned unchanged.
 */
export function unansweredReasonText(reason: string | null | undefined): string {
  const parsed = parseReason(reason);
  if (!parsed) return reason ?? '';
  const words = UNANSWERED_REASON_TEXT[parsed.code];
  return parsed.detail ? `${words}: ${parsed.detail}` : words;
}

/** Shown under "What we could not answer" when an item is `no_data_yet` (#508). */
export const NO_DATA_YET_HELP =
  'These concepts have no dataset mapped. That is about the mapping, not about whether the tables hold data.';

/** An unanswered item is there because a concept has no mapping. */
export function hasUnmappedRefusal(unanswered: ReadonlyArray<Pick<ResearchUnanswered, 'reason'>>): boolean {
  return unanswered.some((u) => unansweredReasonCode(u.reason) === 'no_data_yet');
}

/** An unanswered item is there because a relationship between connections is not confirmed (#649). */
export function hasUncheckedLinkRefusal(unanswered: ReadonlyArray<Pick<ResearchUnanswered, 'reason'>>): boolean {
  return unanswered.some((u) => unansweredReasonCode(u.reason) === 'connection_link_not_checked');
}

/** The business view of an ontology, where a concept is mapped to data. */
export function ontologyBusinessViewPath(ontologyId: string): string {
  return `/ontologies/${encodeURIComponent(ontologyId)}?view=business`;
}

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? word : many}`;
}

/** "2 min 10 s", "48 s". */
export function formatResearchDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m} min ${s} s` : `${s} s`;
}

// ─── Mode of a message ───

/** A Deep research message: by its stored mode or its research block. */
export function isResearchMessage(message: Pick<DataChatMessage, 'metadata'> | null | undefined): boolean {
  return message?.metadata?.mode === 'deep_research' || Boolean(message?.metadata?.research);
}

// ─── Live run ───

export interface LiveSubQuestion {
  id: string;
  text: string;
  state: SubQuestionState;
  /** Provisional status from `sub_question_complete`, until `finding` brings the checked one. */
  status: FindingStatus | null;
  finding: ResearchFinding | null;
  queries: number | null;
  /** The latest step of its investigation loop, in words (#860). */
  step: string | null;
}

export interface ResearchRunState {
  /** A research event has arrived. */
  isResearch: boolean;
  brief: ResearchBrief | null;
  subQuestions: LiveSubQuestion[];
  /** Statements run so far. */
  queries: number;
  /** The query cap, once the stream has said it. */
  maxQueries: number | null;
  /** `research_stopped`: a cap or "Answer now". */
  stopped: { cap: string; message: string } | null;
  /** First event's arrival, for the elapsed time. */
  startedAt: number | null;
  /** The report is being written (Corroborate or Report has started). */
  writingReport: boolean;
  finished: boolean;
}

/** The live state of a research run from its stream events, in arrival order. */
export function buildResearchRun(events: DataAgentStreamEvent[]): ResearchRunState {
  const state: ResearchRunState = {
    isResearch: false,
    brief: null,
    subQuestions: [],
    queries: 0,
    maxQueries: null,
    stopped: null,
    startedAt: null,
    writingReport: false,
    finished: false,
  };
  const byId = new Map<string, LiveSubQuestion>();
  const sq = (id: string, text?: string): LiveSubQuestion => {
    let item = byId.get(id);
    if (!item) {
      item = { id, text: text?.trim() || 'Sub-question', state: 'waiting', status: null, finding: null, queries: null, step: null };
      byId.set(id, item);
      state.subQuestions.push(item);
    } else if (text?.trim()) {
      item.text = text.trim();
    }
    return item;
  };
  let toolQueries = 0;
  let budgetQueries = 0;

  for (const e of events) {
    if (state.startedAt === null && typeof e.receivedAt === 'number') state.startedAt = e.receivedAt;
    switch (e.type) {
      case 'research_brief':
        state.isResearch = true;
        if (e.brief) {
          state.brief = e.brief;
          for (const s of e.brief.subQuestions ?? []) sq(s.id, s.text);
        }
        break;
      case 'sub_question_start':
        state.isResearch = true;
        if (e.subQuestionId) sq(e.subQuestionId, e.text).state = 'running';
        break;
      case 'sub_question_complete':
        state.isResearch = true;
        if (e.subQuestionId) {
          const item = sq(e.subQuestionId);
          item.state = 'done';
          if (e.status === 'confirmed' || e.status === 'inconclusive' || e.status === 'not_answerable') {
            item.status = item.finding ? item.finding.status : e.status;
          }
          if (typeof e.queries === 'number') item.queries = e.queries;
        }
        if (e.budget) {
          budgetQueries = Math.max(budgetQueries, e.budget.queries ?? 0);
          if (typeof e.budget.maxQueries === 'number') state.maxQueries = e.budget.maxQueries;
        }
        break;
      case 'finding':
        state.isResearch = true;
        if (e.finding) {
          const item = sq(e.subQuestionId || e.finding.subQuestionId);
          item.finding = e.finding;
          item.status = e.finding.status;
          item.state = 'done';
        }
        break;
      case 'research_stopped':
        state.isResearch = true;
        state.stopped = { cap: String(e.cap ?? ''), message: e.message || 'The research stopped early.' };
        break;
      case 'phase_start':
        if (e.phase === 'research_corroborate' || e.phase === 'research_report') state.writingReport = true;
        if (typeof e.phase === 'string' && e.phase.startsWith('research_')) state.isResearch = true;
        break;
      case 'activity': {
        const item = e.subQuestionId ? byId.get(e.subQuestionId) : undefined;
        const step = item ? investigationStep(e.kind, e.detail) : null;
        if (item && step) item.step = step.detail ? `${step.main}: ${step.detail}` : step.main;
        break;
      }
      case 'tool_end':
        if (e.queryId || e.executedQuery) toolQueries += 1;
        break;
      case 'report':
        state.isResearch = true;
        state.writingReport = true;
        break;
      case 'message_complete':
      case 'message_error':
        state.finished = true;
        break;
      default:
        break;
    }
  }
  state.queries = Math.max(toolQueries, budgetQueries);
  return state;
}

// ─── Report view ───

/** A brief as the report shows it: the owner's or the share view's. */
export interface BriefView {
  interpretation: string;
  concepts: Array<Pick<ResearchBriefConcept, 'name' | 'displayName' | 'status'>>;
  subQuestions: Array<{ text: string; purpose: string }>;
  noData: string[];
  population?: string | null;
  timeScope?: string | null;
}

export interface ReportFindingView {
  key: string;
  /** Null on the shared page (no ids there). */
  id: string | null;
  number: number;
  subQuestionText: string | null;
  statement: string;
  status: FindingStatus;
  reason?: string;
  primary: boolean;
  columns: string[];
  rowCount: number | null;
  truncated: boolean;
  chart?: ChartSpec;
  evidence?: ReceiptEvidence;
  /** Statements of this finding in `metadata.executedQueries`; 0 when unknown. */
  queryCount: number;
  /** Statements that looked at the data and are not part of the answer (#860). */
  exploration: SqlQueryEntry[];
}

/** Exploration of a sub-question that has no finding in the report. */
export interface ExplorationGroup {
  key: string;
  /** The sub-question; null on the shared page, whose queries carry no ids. */
  subQuestionText: string | null;
  entries: SqlQueryEntry[];
}

export interface ResearchReportView {
  /** The direct answer: the report text before its first section heading, without the stopped-by line. */
  lead: string;
  /** The "Outside context" section, when web search was on. */
  outsideContext: string | null;
  findings: ReportFindingView[];
  /** Exploration that belongs to no finding shown (all of it on the shared page). */
  otherExploration: ExplorationGroup[];
  unanswered: ResearchUnanswered[];
  assumptions: string[];
  stoppedBy: ResearchStopReason | null;
  totals: { queries: number; llmCalls: number; durationMs: number } | null;
  brief: BriefView | null;
}

const REPORT_SECTIONS = ['What we found', 'What we could not answer', 'Assumptions', 'Outside context'];
const SECTION_RE = new RegExp(`^#{1,6}\\s*(${REPORT_SECTIONS.join('|')})\\s*$`, 'im');

/** Splits the report Markdown: the direct answer and the outside context; the other sections are shown from data. */
export function splitReportText(answer: string): { lead: string; outsideContext: string | null } {
  const text = (answer ?? '').replace(/\r\n/g, '\n');
  const first = SECTION_RE.exec(text);
  let lead = first ? text.slice(0, first.index) : text;
  // The stopped-by line is a quote at the top; the report shows it as a notice instead
  lead = lead.replace(/^(\s*>[^\n]*\n?)+/, '').trim();

  let outsideContext: string | null = null;
  const outside = /^#{1,6}\s*Outside context\s*$/im.exec(text);
  if (outside) {
    const after = text.slice(outside.index + outside[0].length);
    const next = after.search(/^#{1,2}\s/m);
    outsideContext = (next < 0 ? after : after.slice(0, next)).trim() || null;
  }
  return { lead, outsideContext };
}

type AnyResearch = MessageResearchMetadata | SharedMessageResearch;

function briefOf(research: AnyResearch): BriefView | null {
  const brief = research.brief;
  if (!brief) return null;
  return {
    interpretation: brief.interpretation,
    concepts: (brief.concepts ?? []).map((c) => ({ name: c.name, displayName: c.displayName || c.name, status: c.status })),
    subQuestions: (brief.subQuestions ?? []).map((s) => ({ text: s.text, purpose: s.purpose })),
    noData: brief.noData ?? [],
    population: 'population' in brief ? brief.population : undefined,
    timeScope: 'timeScope' in brief ? brief.timeScope : undefined,
  };
}

/**
 * The report of a research message, from `metadata.research` (the owner's
 * shape or the share view's). Null when the message has no report.
 */
export function researchReportOf(
  metadata: { research?: AnyResearch | null; executedQueries?: Array<Partial<ExecutedQuery>> | null } | null | undefined,
): ResearchReportView | null {
  const research = metadata?.research;
  const report = research?.report;
  // A report always has its text; a block without it is not a finished report
  if (!research || !report || typeof report.answer !== 'string') return null;
  const subQuestions =
    research.brief && 'subQuestions' in research.brief
      ? (research.brief.subQuestions as Array<{ id?: string; text: string }>)
      : [];
  const queries = metadata?.executedQueries ?? [];
  const exploration = entriesFromExecutedQueries(
    queries.filter((q) => q?.kind === 'exploration' && typeof q.sql === 'string') as ExecutedQuery[],
  );
  const shown = new Set<SqlQueryEntry>();

  const findings: ReportFindingView[] = (report.findings ?? []).filter((f) => typeof f?.statement === 'string').map((f, i) => {
    const id = 'id' in f && typeof f.id === 'string' ? f.id : null;
    const subQuestionId = 'subQuestionId' in f && typeof f.subQuestionId === 'string' ? f.subQuestionId : null;
    const subQuestionText = subQuestionId ? subQuestions.find((s) => s.id === subQuestionId)?.text ?? null : null;
    const isOfFinding = (q: { findingId?: string | null; subQuestionId?: string | null }) =>
      id !== null && (q.findingId === id || (!q.findingId && subQuestionId !== null && q.subQuestionId === subQuestionId));
    const queryCount = queries.filter(isOfFinding).length;
    const ownExploration = exploration.filter(isOfFinding);
    ownExploration.forEach((q) => shown.add(q));
    return {
      key: id ?? `finding-${i}`,
      id,
      number: i + 1,
      subQuestionText,
      statement: f.statement,
      status: f.status,
      reason: f.reason,
      primary: Boolean(f.primary),
      columns: f.columns ?? [],
      rowCount: f.rowCount ?? null,
      truncated: Boolean(f.truncated),
      chart: f.chart,
      evidence: f.evidence as ReceiptEvidence | undefined,
      queryCount,
      exploration: ownExploration,
    };
  });

  const otherExploration: ExplorationGroup[] = [];
  for (const q of exploration) {
    if (shown.has(q)) continue;
    const key = q.subQuestionId ?? 'other';
    let group = otherExploration.find((g) => g.key === key);
    if (!group) {
      group = { key, subQuestionText: subQuestions.find((s) => s.id && s.id === q.subQuestionId)?.text ?? null, entries: [] };
      otherExploration.push(group);
    }
    group.entries.push(q);
  }

  const totals =
    'totals' in report && report.totals
      ? { queries: report.totals.queries, llmCalls: report.totals.llmCalls, durationMs: report.totals.durationMs }
      : null;
  const { lead, outsideContext } = splitReportText(report.answer ?? '');
  return {
    lead,
    outsideContext: outsideContext ?? (report.outsideContext || null),
    findings,
    otherExploration,
    unanswered: report.unanswered ?? [],
    assumptions: report.assumptions ?? [],
    stoppedBy: report.stoppedBy ?? null,
    totals,
    brief: briefOf(research),
  };
}

/** "Deep research · 2 min 10 s · 14 queries · 22 model calls": what the label shows after the mode. */
export function researchFacts(view: ResearchReportView, durationMs?: number | null): string[] {
  const facts: string[] = [];
  const ms = view.totals?.durationMs ?? durationMs ?? null;
  if (typeof ms === 'number' && ms > 0) facts.push(formatResearchDuration(ms));
  if (view.totals) {
    facts.push(plural(view.totals.queries, 'query', 'queries'));
    facts.push(plural(view.totals.llmCalls, 'model call'));
  }
  return facts;
}

/** The question a Standard answer replied to, for "Investigate further". */
export function questionBefore(messages: DataChatMessage[], index: number): string | null {
  return askedQuestion(messages, index);
}

/** A completed Standard data answer that "Investigate further" can resend in Deep research. */
export function canInvestigateFurther(message: DataChatMessage): boolean {
  if (message.role !== 'assistant' || message.status !== 'complete' || isResearchMessage(message)) return false;
  const m = message.metadata;
  if (!m || m.cannotAnswer) return false;
  const complexity = m.plan?.complexity;
  if (complexity === 'conversational' || complexity === 'information') return false;
  return Boolean(m.evidence || (m.executedQueries && m.executedQueries.length > 0) || (m.stepResults ?? []).some((s) => s.sqlResult));
}
