import { Logger } from '@nestjs/common';
import { HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages';
import type { Evidence } from '../evidence/types';
import type { EmitFn } from '../graph';
import type { AnswerCheckMetadata, CannotAnswerArtifact, CollectedTrace, StepResultData } from '../types';
import type { NumberFormat } from '../../../common/format/number-format';
import { buildRowFallbackAnswer, extractNumbers, isSupported, supportedValues } from '../utils/answer-numbers';
import { executedSqlByStep } from '../sql/sql-lineage';
import { sqlDialectOf } from '../../../common/sql/sql-analysis';
import { extractTextContent } from '../utils/content-extractor';
import { bindWebSearch, offersWebSearch, webSearchRefused } from '../tools';
import type { DataAgentTracer } from '../utils/data-agent-tracer';
import { ANSWER_FALLBACK_CAVEAT, ANSWER_REWRITTEN_CAVEAT, outputLimitCaveats } from '../utils/result-caveats';
import { extractTokenUsage } from '../utils/token-tracker';
import type { ResearchBudget } from './budget';
import { pickPrimaryFinding } from './corroborate';
import {
  buildOutsideContextPrompt,
  buildReportPrompt,
  REPORT_HEADINGS,
  type ReportDefinition,
  type ReportPromptFinding,
  type ReportPromptInput,
} from './prompts/report.prompt';
import { SentenceBuffer } from './report/sentence-buffer';
import { statementIsOrdered } from './report/statement-order';
import {
  buildValueSlots,
  placeSlots,
  slotIndex,
  withoutSlots,
  type FindingSlotTable,
  type ValueSlot,
} from './report/value-slots';
import type {
  Finding,
  ResearchBrief,
  ResearchFindingRaw,
  ResearchReport,
  ResearchStop,
  ResearchStopReason,
  ResearchUnanswered,
  SubstitutedMeasure,
} from './types';

/**
 * Report (DA4.14, #347; docs/specs/DATA_AGENT_RESEARCH.md sections 2, 3 and
 * 7, "Report as built"). Stage 5 of a Deep research run.
 *
 * 1. Code builds the value slots of each finding (`report/value-slots.ts`),
 *    the unanswered list, the assumptions, the caveats and the definitions
 *    (from `evidence.metrics` and `evidence.concepts` only).
 * 2. No `confirmed` and no `inconclusive` finding: a `cannotAnswer` written
 *    in code, no model call.
 * 3. One streamed call (phase and purpose `research_report`, the explainer
 *    phase model, no tools) writes Markdown with slot ids. The stream is
 *    buffered by sentence and placed, so a slot id never reaches the client.
 * 4. Code places the values; an unknown slot id is removed, flagged and
 *    counted. Every figure the model typed outside a slot is checked against
 *    all findings' rows (the answer numbers check's extraction and support
 *    rule, per figure). One unsupported figure triggers one rewrite
 *    (`research_report_rewrite`, not streamed); a second failure, or a failed
 *    call, gives the row fallback.
 * 5. With web search on for the chat, a separate call
 *    (`research_outside_context`, web search bound) writes a labelled
 *    "Outside context" section that sees no finding and no value.
 *
 * The report call is always made, whatever the caps say: it uses the run's
 * plain tracer (not the budget wrapper) and is counted in the budget after it
 * ends, for the totals (section 7). Logs hold ids, counts and outcomes: never
 * the text, a value or the question.
 */

const logger = new Logger('ResearchReport');

/** The report is written after the run's time is up, so it has a limit of its own (#847). */
export const RESEARCH_REPORT_LIMIT_MS = 120_000;

export interface ResearchReportDeps {
  /** The explainer phase model (`resolveGraphModels(deps).explainer`). */
  llm: any;
  emit: EmitFn;
  /** The run's tracer, NOT wrapped by the budget: the report is reserved outside the caps. */
  tracer: DataAgentTracer;
  /** The run's budget: the report's calls are recorded for the totals; it never refuses them. */
  budget?: ResearchBudget;
  /** The chat's web search tool, or null: only the separate outside-context call binds it. */
  webSearchTool?: Record<string, unknown> | null;
  /** Longest time of the stage's model calls together (#847); past it the results are shown as rows. Default `RESEARCH_REPORT_LIMIT_MS`. */
  limitMs?: number;
  /** Clock (tests). */
  now?: () => number;
}

export interface ResearchReportInput {
  question: string;
  brief: ResearchBrief;
  /** From corroboration (#346), in its order; `statement` is written here. */
  findings: Finding[];
  /** The raw findings: result rows (graph state), `not_run` sub-questions, sub-run assumptions. */
  findingsRaw: ResearchFindingRaw[];
  /** The cap or "Answer now" that stopped the loop, or null. */
  stop?: ResearchStop | null;
  /** Run-level caveats (the scope stage's, reflection fallbacks). */
  caveats?: string[];
  /** Start of the run (ms), for `totals.durationMs`. */
  startedAt?: number;
  /** The sentence that says the data has nothing for the period (#855): code writes it first. */
  noDataText?: string;
  /**
   * Measures used in place of the one asked for (#1140). Code states each one
   * whose sub-question has a result: first under "Assumptions" and in the
   * first sentence of the report.
   */
  substitutedMeasure?: SubstitutedMeasure[];
  /** Planned sub-questions asked without a result that was not found (#1140): code states each one that has a result as an assumption. */
  restatedSubQuestions?: Array<{ subQuestionId: string; without: string[] }>;
}

export interface ResearchReportResult {
  /** Store at `metadata.research.report`; also sent as the `report` event. */
  report: ResearchReport;
  /** The union of all findings' evidence, for `metadata.evidence`; null when no finding has any. */
  evidence: Evidence | null;
  /** The Standard caveat list of the message: every finding's caveats, the run's, the report's own. */
  caveats: string[];
  /** Set when nothing was answered: store as `metadata.cannotAnswer`, `stoppedBy` is the cap or `refused`. */
  cannotAnswer: CannotAnswerArtifact | null;
  tokensUsed: { prompt: number; completion: number; total: number };
  llmCalls: number;
  durationMs: number;
}

// ─── Words ───

const REASON_WORDS: Record<string, string> = {
  budget: 'no query was left in the run budget',
  user: 'the research was stopped at your request',
  no_data_yet: 'the business model defines it, but no data is mapped to it yet',
  no_matching_data: 'the ontology has nothing that matches it',
  source_changed: 'a data element it needs changed in the source or no longer works',
  read_only: 'it asks to change data, and data can only be read',
  no_data_for_period: 'the data has nothing for the period it asks for',
  tool_budget_exhausted: 'the agent used up its steps for it without an accepted query',
  no_tool_call: 'the model did not finish its investigation',
  no_join_path: 'no declared relationship connects the data it needs',
  several_connections: 'it needs data of several connections, and their results cannot be joined with certainty',
  connections_not_related: 'it needs data of several connections, and no relationship connects them',
  connection_link_not_checked: 'it needs a relationship between connections that no check or person has confirmed',
  connection_unknown: 'it cannot be told which connection holds the data',
  cross_source_metric: 'its metric reads data of several connections',
  input_truncated: 'a result it needs was cut at the row cap, so the answer would be incomplete',
  combine_failed: 'the results of several connections could not be joined in a valid way',
  dataset_query_refused: 'a dataset it needs is built from a query that cannot be read, or that the database refuses',
  cannot_combine: 'the earlier results could not be combined',
  dependency_failed: 'a sub-question it depends on was not answered',
  no_result: 'the query returned no result',
  not_run: 'it was not run',
  maxSubQuestions: 'the sub-question cap (maxSubQuestions) was reached',
  maxQueries: 'the query cap (maxQueries) was reached',
  maxLlmCalls: 'the model call cap (maxLlmCalls) was reached',
  maxDurationSeconds: 'the time cap (maxDurationSeconds) was reached',
  budgetUsd: 'the spend cap (budgetUsd) was reached',
  maxConceptToolCalls: 'the concept exploration cap (maxConceptToolCalls) was reached',
};

/** A reason code in plain words; a reason that already is words is kept. */
export function reasonWords(reason: string): string {
  const code = reason.split(/[:\s]/)[0];
  const words = REASON_WORDS[code];
  if (!words) return reason;
  return code === reason ? words : `${words} (${reason})`;
}

const STATUS_WORDS: Record<Finding['status'], string> = {
  confirmed: 'confirmed',
  inconclusive: 'inconclusive',
  not_answerable: 'not answerable',
};

// ─── Inputs built in code ───

/** The step a finding's rows are read from (the last one with rows) and those rows, or null. */
function findingResult(raw: ResearchFindingRaw | undefined): { stepId: number; data: StepResultData } | null {
  if (!raw?.resultData) return null;
  const withRows = (raw.stepResults ?? []).filter((s) => raw.resultData[s.stepId]);
  const last = withRows[withRows.length - 1];
  if (last) return { stepId: last.stepId, data: raw.resultData[last.stepId] };
  const keys = Object.keys(raw.resultData)
    .map(Number)
    .filter((k) => Number.isFinite(k))
    .sort((a, b) => a - b);
  const key = keys[keys.length - 1];
  return keys.length && raw.resultData[key] ? { stepId: key, data: raw.resultData[key] } : null;
}

/** The rows of a finding's result (the last step with rows), or null. Reads a combined finding (#345) the same way. */
export function findingData(raw: ResearchFindingRaw | undefined): StepResultData | null {
  return findingResult(raw)?.data ?? null;
}

/**
 * The number formats of the columns of `findingData`, by position (NF.1,
 * NF.8): those of the same step, or of the combine. Null when that step has
 * no column list.
 */
export function findingFormats(raw: ResearchFindingRaw | undefined): Array<NumberFormat | null> | null {
  const found = findingResult(raw);
  if (!found) return null;
  const step = (raw!.stepResults ?? []).filter((s) => s.stepId === found.stepId).pop();
  return step?.columns?.map((c) => c.format ?? null) ?? null;
}

/**
 * Whether the statement that returned a finding's rows sorts them (#960): its
 * outermost statement has an ORDER BY. The statement is the DuckDB combine
 * of a combined finding, else the one of the last step with rows (repaired
 * when repaired). Read from the parsed SQL; false when there is no statement
 * or no grammar reads it. The SQL is never logged and never reaches a prompt.
 */
export function findingIsOrdered(raw: ResearchFindingRaw | undefined): boolean {
  if (!raw) return false;
  try {
    if (raw.engine === 'duckdb') return statementIsOrdered(raw.combine?.query?.sql, 'duckdb');
    const last = (raw.stepResults ?? []).filter((s) => raw.resultData?.[s.stepId]).pop();
    if (!last) return false;
    const sql = executedSqlByStep([last], raw.querySpecs).find((s) => s.stepId === last.stepId)?.sql ?? '';
    if (!sql.trim()) return false;
    // The connection type of the statement, from its executed-queries entry; unknown: every grammar is tried
    const ran = (raw.executedQueries ?? []).filter((q) => q.sql === sql).pop();
    return statementIsOrdered(sql, ran ? sqlDialectOf(ran.dialect) : null);
  } catch {
    return false;
  }
}

/** The SQL of a raw finding (numbers in it are not figures the report cites). A combine's statement and inputs are read if present. */
function sqlOf(raw: ResearchFindingRaw | undefined): string[] {
  if (!raw) return [];
  const combine = (raw as { combine?: { query?: { sql?: string }; inputs?: Array<{ sql?: string }> } }).combine;
  return [
    ...(raw.querySpecs ?? []).map((q) => q.fullSql ?? ''),
    ...(raw.stepResults ?? []).map((s) => s.repairedSql ?? ''),
    combine?.query?.sql ?? '',
    ...(combine?.inputs ?? []).map((i) => i?.sql ?? ''),
  ].filter(Boolean);
}

/** What the report could not answer, in code: not-answerable findings, sub-questions not run, `noData` concepts, the cap. */
export function buildUnanswered(input: Pick<ResearchReportInput, 'brief' | 'findings' | 'findingsRaw' | 'stop'>): ResearchUnanswered[] {
  const out: ResearchUnanswered[] = [];
  const withFinding = new Set(input.findings.map((f) => f.subQuestionId));
  const textOf = (id: string) =>
    input.brief.subQuestions.find((s) => s.id === id)?.text ?? input.findingsRaw.find((r) => r.subQuestionId === id)?.subQuestion.text ?? id;
  for (const f of input.findings) {
    if (f.status !== 'not_answerable') continue;
    // #1140: what its investigation reported missing, and the nearest measure the data has
    const raw = input.findingsRaw.find((r) => r.subQuestionId === f.subQuestionId);
    const nearest = raw?.nearest ?? raw?.cannotAnswer?.nearest;
    const missing = raw?.cannotAnswer?.missingConcepts ?? [];
    out.push({
      what: textOf(f.subQuestionId),
      reason: f.reason ?? 'no_result',
      ...(nearest && missing.length ? { missing } : {}),
      ...(nearest ? { nearest } : {}),
    });
  }
  for (const raw of input.findingsRaw) {
    if (withFinding.has(raw.subQuestionId)) continue;
    if (raw.outcome === 'not_run' || raw.outcome === 'abandoned') {
      out.push({ what: raw.subQuestion.text, reason: raw.reason ?? input.stop?.cap ?? 'not_run' });
    }
  }
  const seenRaw = new Set(input.findingsRaw.map((r) => r.subQuestionId));
  if (input.stop) {
    // Planned sub-questions the loop never reached
    for (const sq of input.brief.subQuestions) {
      if (!withFinding.has(sq.id) && !seenRaw.has(sq.id)) out.push({ what: sq.text, reason: input.stop.cap });
    }
  }
  for (const name of input.brief.noData) {
    const c = input.brief.concepts.find((x) => x.name === name);
    out.push({ what: c?.displayName || name, reason: 'no_data_yet' });
  }
  if (input.stop) out.push({ what: 'The rest of the research', reason: input.stop.cap });
  return out;
}

const dedupe = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

/** Definitions from the evidence only: metric expressions (semantic model), concept definitions (business model, or semantic model for a seeded concept). */
export function buildDefinitions(findings: Finding[], brief: ResearchBrief): ReportDefinition[] {
  const out: ReportDefinition[] = [];
  const seen = new Set<string>();
  for (const f of findings) {
    for (const c of f.evidence?.concepts ?? []) {
      if (!c.definition || seen.has(`c:${c.name}`)) continue;
      seen.add(`c:${c.name}`);
      const source = brief.concepts.find((b) => b.name === c.name)?.source === 'semantic_model' ? 'semantic model' : 'business model';
      out.push({ name: c.name, text: c.definition, source, kind: 'concept' });
    }
    for (const m of f.evidence?.metrics ?? []) {
      if (seen.has(`m:${m.name}`)) continue;
      seen.add(`m:${m.name}`);
      out.push({ name: m.name, text: m.expression, source: 'semantic model', kind: 'metric' });
    }
  }
  return out;
}

/** The union of all findings' evidence (`metadata.evidence`); a check's detail names its finding. */
export function unionEvidence(findings: Finding[]): Evidence | null {
  const list = findings.filter((f) => f.evidence);
  if (list.length === 0) return null;
  const byKey = <T>(items: T[], key: (t: T) => string) => {
    const m = new Map<string, T>();
    for (const i of items) if (!m.has(key(i))) m.set(key(i), i);
    return [...m.values()];
  };
  const all = <K extends keyof Evidence>(k: K) => list.flatMap((f) => (f.evidence[k] ?? []) as unknown as Array<any>);
  const firstOf = (k: 'timeWindow' | 'grain') => list.map((f) => f.evidence[k]).find((v) => !!v) ?? null;
  const verified = list.map((f) => f.evidence.verifiedQuery).find(Boolean);
  return {
    concepts: byKey(all('concepts'), (c) => c.name),
    path: dedupe(all('path')),
    mappings: byKey(all('mappings'), (m) => `${m.concept}|${m.dataset}`),
    metrics: byKey(all('metrics'), (m) => `${m.name}|${m.usage}`),
    datasets: dedupe(all('datasets')),
    columns: dedupe(all('columns')),
    joins: byKey(all('joins'), (j) => `${j.relationship}|${j.from}|${j.to}`),
    filters: byKey(all('filters'), (f) => JSON.stringify(f)),
    timeWindow: firstOf('timeWindow'),
    grain: firstOf('grain'),
    queries: byKey(all('queries'), (q) => q.queryId),
    ...(verified ? { verifiedQuery: verified } : {}),
    checks: list.flatMap((f) => f.evidence.checks.map((c) => ({ ...c, detail: `${f.id}: ${c.detail ?? c.outcome}` }))),
    caveats: dedupe(all('caveats')),
    source: list.some((f) => f.evidence.source === 'declared') ? 'declared' : 'parsed_sql',
  };
}

// ─── Text built in code ───

/** The measure with how it is measured: `"name" (basis)`. */
const measureWords = (m: { what: string; basis?: string }) => `"${m.what}"${m.basis ? ` (${m.basis})` : ''}`;

/** What was missing and the nearest measure the data has, for a result that was not found (#1140); empty without a nearest. */
export function nearestSentence(u: Pick<ResearchUnanswered, 'missing' | 'nearest'>): string {
  if (!u.nearest) return '';
  const missing = u.missing?.length ? `The data does not have ${u.missing.join(', ')}. ` : '';
  return `${missing}The nearest measure it has is ${measureWords(u.nearest)}.`;
}

/** The reason of an unanswered part in plain words, with the missing measure and the nearest one when known. */
export function unansweredReason(u: ResearchUnanswered): string {
  const nearest = nearestSentence(u);
  return nearest ? `${reasonWords(u.reason)}. ${nearest.replace(/\.$/, '')}` : reasonWords(u.reason);
}

function unansweredSection(unanswered: ResearchUnanswered[]): string {
  const lines = unanswered.length ? unanswered.map((u) => `- ${u.what}: ${unansweredReason(u)}.`) : ['Nothing.'];
  return `## ${REPORT_HEADINGS.unanswered}\n\n${lines.join('\n')}`;
}

/** The assumption code writes for a measure used in place of the one asked for (#1140). */
export function substitutionAssumption(s: SubstitutedMeasure): string {
  const how = s.source === 'nearest' ? 'the nearest measure the data has' : 'a measure the agent chose itself';
  return `The measure asked for ("${s.asked}") was not found in the data. ${measureWords({ what: s.used, basis: s.basis })}, ${how}, was used in its place.`;
}

/** The first sentence of a report that rests on another measure than the one asked for (#1140); null without one. */
export function substitutionLead(substitutions: SubstitutedMeasure[]): string | null {
  if (substitutions.length === 0) return null;
  const parts = substitutions.map((s) => `${measureWords({ what: s.used, basis: s.basis })} in place of "${s.asked}"`);
  return `This answer uses ${parts.join(', and ')}, which the data does not have.`;
}

/**
 * The assumptions code must state are in "Assumptions", first and in order,
 * whatever the model wrote (#1140): a line the model left out is added, one
 * it wrote lower down is moved up.
 */
export function ensureAssumptionsFirst(text: string, required: string[], assumptions: string[]): string {
  if (required.length === 0) return text;
  const m = headingRe(REPORT_HEADINGS.assumptions).exec(text);
  if (!m) return `${text.trimEnd()}\n\n${assumptionsSection(assumptions)}`;
  const start = m.index + m[0].length;
  const next = text.slice(start).search(/^#{1,6}\s/m);
  const end = next < 0 ? text.length : start + next;
  const norm = (s: string) => s.replace(/^\s*[-*]\s*/, '').replace(/\s+/g, ' ').trim();
  const wanted = new Set(required.map(norm));
  const rest = text
    .slice(start, end)
    .split('\n')
    .filter((line) => !wanted.has(norm(line)) && !/^\s*none\.?\s*$/i.test(line))
    .join('\n')
    .trim();
  const body = [...required.map((r) => `- ${r}`), ...(rest ? [rest] : [])].join('\n');
  return `${text.slice(0, start)}\n\n${body}${end < text.length ? `\n\n${text.slice(end)}` : ''}`;
}

function assumptionsSection(assumptions: string[]): string {
  return `## ${REPORT_HEADINGS.assumptions}\n\n${assumptions.length ? assumptions.map((a) => `- ${a}`).join('\n') : 'None.'}`;
}

/** The stopped-by line, first in a partial report (section 7). */
export function stoppedLine(stop: ResearchStop | null | undefined): string | null {
  if (!stop) return null;
  return stop.cap === 'user' ? 'Stopped at your request.' : stop.message;
}

const headingRe = (h: string) => new RegExp(`^#{1,6}\\s*${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'im');

/**
 * "What we could not answer" is complete whatever the model wrote: the
 * section is added from the list when missing, and a cap or "Answer now" is
 * named in it when the model left it out.
 */
export function ensureUnansweredSection(text: string, unanswered: ResearchUnanswered[], stop: ResearchStop | null | undefined): string {
  const re = headingRe(REPORT_HEADINGS.unanswered);
  const m = re.exec(text);
  if (!m) {
    if (unanswered.length === 0) return text;
    // Before "Assumptions" when the model wrote it, else at the end
    const a = headingRe(REPORT_HEADINGS.assumptions).exec(text);
    const section = unansweredSection(unanswered);
    return a ? `${text.slice(0, a.index)}${section}\n\n${text.slice(a.index)}` : `${text.trimEnd()}\n\n${section}`;
  }
  const start = m.index + m[0].length;
  const next = text.slice(start).search(/^#{1,6}\s/m);
  const end = next < 0 ? text.length : start + next;
  const body = text.slice(start, end);
  const lines: string[] = [];
  if (stop) {
    const words = reasonWords(stop.cap);
    if (!(body.includes(stop.cap) || body.includes(stop.message) || body.toLowerCase().includes(words.toLowerCase()))) lines.push(`- ${stoppedLine(stop)}`);
  }
  // #1140: the nearest measure of a result that was not found is named, whatever the model wrote
  for (const u of unanswered) {
    if (u.nearest && !body.toLowerCase().includes(u.nearest.what.toLowerCase())) lines.push(`- ${u.what}: ${nearestSentence(u)}`);
  }
  if (lines.length === 0) return text;
  return `${text.slice(0, start)}\n${lines.join('\n')}${text.slice(start)}`;
}

/** The paragraph of each finding in "What we found", by its `[fN]` tag (placed text, tag removed). */
export function findingParagraphs(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const para of text.split(/\n\s*\n/)) {
    const m = /^\s*(?:[-*]\s*)?\**\[(f\d+)\]\**\s*/.exec(para);
    if (m && !out.has(m[1])) out.set(m[1], para.slice(m[0].length).trim());
  }
  return out;
}

// ─── The figures check ───

export interface TypedFiguresCheck {
  outcome: 'ok' | 'fail';
  /** Figures the model typed outside a slot (after the ignore rules). */
  cited: number;
  /** Of those, how many the rows support. */
  supported: number;
}

/**
 * Every figure the model typed outside a slot must be supported by some
 * finding's rows (`supportedValues` and `isSupported` of the answer numbers
 * check, DA3.4). Stricter than the Standard rule ("none supported"): one
 * unsupported figure fails, because the report has slots for every figure.
 */
export function checkTypedFigures(text: string, steps: StepResultData[], ignoreText: string[], slots: ValueSlot[]): TypedFiguresCheck {
  const cited = extractNumbers(withoutSlots(text), ignoreText);
  if (cited.length === 0) return { outcome: 'ok', cited: 0, supported: 0 };
  const values = supportedValues(steps.filter((s) => !s.truncated));
  for (const s of slots) if (s.value !== null) values.push(s.value);
  const supported = cited.filter((c) => isSupported(c, values)).length;
  return { outcome: supported === cited.length ? 'ok' : 'fail', cited: cited.length, supported };
}

// ─── The node ───

export function createResearchReportNode(deps: ResearchReportDeps) {
  const now = deps.now ?? Date.now;

  const write = async (input: ResearchReportInput, signal: AbortSignal): Promise<ResearchReportResult> => {
    const started = now();
    const emit = deps.emit;
    const tokens = { prompt: 0, completion: 0, total: 0 };
    let llmCalls = 0;
    const addTokens = (response: any) => {
      const u = extractTokenUsage(response);
      tokens.prompt += u.prompt;
      tokens.completion += u.completion;
      tokens.total += u.total;
    };
    // The trace of the last call that failed (DA6.2): what it spent counts too
    let failed: CollectedTrace | null = null;
    const onFailure = (trace: CollectedTrace) => {
      failed = trace;
    };
    const recordCall = (trace: CollectedTrace | null) => {
      // The stage's time was up before the call: it was never sent
      if (!trace && signal.aborted) return;
      llmCalls += 1;
      failed = null;
      if (!deps.budget) return;
      if (trace) deps.budget.recordTraces([trace]);
      else deps.budget.recordLlmCall(null);
    };

    emit({ type: 'phase_start', phase: 'research_report', description: 'Writing the report' });

    const stop = input.stop ?? null;
    const rawById = new Map(input.findingsRaw.map((r) => [r.findingId, r]));
    const findings: Finding[] = input.findings.map((f) => ({ ...f, evidence: { ...f.evidence, checks: [...(f.evidence?.checks ?? [])] } }));
    const answered = findings.filter((f) => f.status !== 'not_answerable');

    // Value slots, per finding with a result
    const tables: FindingSlotTable[] = [];
    const dataOf = new Map<string, StepResultData>();
    for (const f of answered) {
      const data = findingData(rawById.get(f.id));
      if (!data) continue;
      dataOf.set(f.id, data);
      tables.push(buildValueSlots({ findingId: f.id, data, formats: findingFormats(rawById.get(f.id)) }));
    }
    const index = slotIndex(tables);
    const allSlots = tables.flatMap((t) => t.slots);

    const unanswered = buildUnanswered({ ...input, findings });
    // #1140: stated by code, first. Only what an answered sub-question rests on: a replacement with no result changed nothing
    const hasResult = new Set(answered.map((f) => f.subQuestionId));
    const substitutions = (input.substitutedMeasure ?? []).filter((s) => hasResult.has(s.subQuestionId));
    const restatedAssumptions = (input.restatedSubQuestions ?? [])
      .filter((r) => hasResult.has(r.subQuestionId))
      .map((r) => {
        const text = input.findingsRaw.find((f) => f.subQuestionId === r.subQuestionId)?.subQuestion.text ?? r.subQuestionId;
        return `"${text}" was asked without the result of an earlier step (${r.without.join(', ')}) that was not found, so it covers the whole population.`;
      });
    const statedFirst = dedupe([...substitutions.map(substitutionAssumption), ...restatedAssumptions]);
    const lead = substitutionLead(substitutions);
    const assumptions = dedupe([...statedFirst, ...(input.brief.assumptions ?? []), ...input.findingsRaw.flatMap((r) => r.assumptions ?? [])]);
    const findingCaveats = dedupe(findings.flatMap((f) => f.evidence?.caveats ?? []));
    const caveats = dedupe([...(input.caveats ?? []), ...findingCaveats]);
    const definitions = buildDefinitions(findings, input.brief);
    const stopLine = stoppedLine(stop);
    const stoppedBy: ResearchStopReason | null = stop ? stop.cap : null;

    const totals = (planned: number) => {
      const snap = deps.budget?.snapshot();
      return {
        subQuestions: snap?.subQuestions ?? input.findingsRaw.filter((r) => r.outcome !== 'not_run').length,
        plannedSubQuestions: planned,
        queries: snap?.queries ?? input.findingsRaw.reduce((s, r) => s + (r.queries ?? 0), 0),
        llmCalls: snap?.llmCalls ?? input.findingsRaw.reduce((s, r) => s + (r.llmCalls ?? 0), 0) + llmCalls,
        durationMs: Math.max(0, now() - (input.startedAt ?? started)),
        costUsd: snap ? snap.costUsd : null,
        costKnown: snap ? snap.costKnown : false,
      };
    };
    const planned = new Set([...input.brief.subQuestions.map((s) => s.id), ...input.findingsRaw.map((r) => r.subQuestionId)]).size;

    const finish = (
      answer: string,
      writer: ResearchReport['writer'],
      extra: { answerCheck?: AnswerCheckMetadata; slots: { placed: number; unknown: number }; outsideContext: string | null; caveats: string[]; cannotAnswer: CannotAnswerArtifact | null; stoppedBy: ResearchStopReason | null },
    ): ResearchReportResult => {
      const report: ResearchReport = {
        answer,
        findings,
        unanswered,
        assumptions,
        stoppedBy: extra.stoppedBy,
        totals: totals(planned),
        writer,
        ...(extra.answerCheck ? { answerCheck: extra.answerCheck } : {}),
        slots: extra.slots,
        outsideContext: extra.outsideContext,
        ...(substitutions.length ? { substitutedMeasure: substitutions } : {}),
      };
      emit({ type: 'report', report });
      emit({ type: 'text', content: answer });
      emit({ type: 'token_update', phase: 'research_report', tokensUsed: tokens });
      emit({ type: 'phase_complete', phase: 'research_report' });
      const durationMs = now() - started;
      logger.log(
        `Report: writer=${writer} findings=${findings.length} answered=${answered.length} unanswered=${unanswered.length} ` +
          `slots placed=${extra.slots.placed} unknown=${extra.slots.unknown}` +
          `${extra.answerCheck ? ` answer_check=${extra.answerCheck.outcome} cited=${extra.answerCheck.cited} supported=${extra.answerCheck.supported}` : ''}` +
          ` stoppedBy=${extra.stoppedBy ?? 'none'} llmCalls=${llmCalls} in ${durationMs} ms`,
      );
      return {
        report,
        evidence: unionEvidence(findings),
        caveats: extra.caveats,
        cannotAnswer: extra.cannotAnswer,
        tokensUsed: tokens,
        llmCalls,
        durationMs,
      };
    };

    // ─── Nothing answered: a cannotAnswer written in code ───
    if (answered.length === 0) {
      const first = unanswered.find((u) => u.reason !== stop?.cap) ?? unanswered[0];
      const cannotAnswer: CannotAnswerArtifact = {
        reason: first?.reason.split(/[:\s]/)[0] || 'no_result',
        detail: `No part of the question could be answered: ${unanswered.length} item(s) are listed under "${REPORT_HEADINGS.unanswered}".`,
      };
      const answer = [
        ...(input.noDataText ? [input.noDataText] : []),
        ...(stopLine ? [`> ${stopLine}`] : []),
        'The evidence so far does not answer the question.',
        unansweredSection(unanswered),
        assumptionsSection(assumptions),
      ].join('\n\n');
      return finish(answer, 'code', {
        slots: { placed: 0, unknown: 0 },
        outsideContext: null,
        caveats,
        cannotAnswer,
        stoppedBy: stoppedBy ?? 'refused',
      });
    }

    // ─── The report call ───
    const promptFindings: ReportPromptFinding[] = findings.map((f) => {
      const raw = rawById.get(f.id);
      const slots = tables.find((t) => t.findingId === f.id) ?? null;
      return {
        id: f.id,
        subQuestionId: f.subQuestionId,
        text: raw?.subQuestion.text ?? f.statement,
        purpose: raw?.subQuestion.purpose ?? '',
        status: f.status,
        ...(f.reason ? { reason: f.reason } : {}),
        columns: f.columns,
        rowCount: f.rowCount,
        slots,
        caveats: f.evidence?.caveats ?? [],
        // Only a result shown in part needs it (#960)
        ...(slots?.head ? { ordered: findingIsOrdered(raw) } : {}),
      };
    });
    const promptInput: ReportPromptInput = {
      question: input.question,
      brief: input.brief,
      findings: promptFindings,
      unanswered: unanswered.map((u) => ({ what: u.what, reason: unansweredReason(u) })),
      assumptions,
      caveats,
      definitions,
      stoppedLine: stopLine,
      ...(input.noDataText ? { noDataText: input.noDataText } : {}),
      ...(lead ? { substitutionText: lead } : {}),
    };
    const ignoreText = [
      input.question,
      input.brief.interpretation,
      input.brief.population ?? '',
      input.brief.timeScope ?? '',
      ...input.brief.subQuestions.map((s) => s.text),
      ...assumptions,
      ...caveats,
      ...unanswered.map((u) => `${u.what} ${u.reason} ${nearestSentence(u)}`),
      lead ?? '',
      ...findings.map((f) => f.reason ?? ''),
      ...definitions.map((d) => d.text),
      stopLine ?? '',
      ...input.findingsRaw.flatMap(sqlOf),
    ];
    const steps = [...dataOf.values()];
    const place = (text: string) => placeSlots(text, index);
    const reportCaveats: string[] = [];

    const messagesFor = (rewrite: boolean): BaseMessage[] => [
      new SystemMessage(buildReportPrompt(promptInput, rewrite)),
      new HumanMessage('Write the report.'),
    ];

    // Written by code, first: that there is no data for the period (#855), then the stopped-by line
    // #1140: then, first of the answer itself, which measure was used in place of the one asked
    const head = `${input.noDataText ? `${input.noDataText}\n\n` : ''}${stopLine ? `> ${stopLine}\n\n` : ''}${lead ? `${lead}\n\n` : ''}`;
    if (head) emit({ type: 'message_chunk', content: head });

    let modelText: string | null = null;
    // Of the call whose text is shown (DA6.1): the rows are never cut
    let cutCaveats: string[] = [];
    try {
      const buffer = new SentenceBuffer((t) => place(t).text);
      const messages = messagesFor(false);
      if (typeof deps.llm.stream === 'function') {
        const { response, text, trace } = await deps.tracer.traceStream(
          { phase: 'research_report', purpose: 'research_report', structuredOutput: false },
          messages,
          (options) => deps.llm.stream(messages, options),
          (delta) => {
            const ready = buffer.push(delta);
            if (ready) emit({ type: 'message_chunk', content: ready });
          },
          { onFailure, signal },
        );
        recordCall(trace);
        addTokens(response);
        modelText = text;
        cutCaveats = outputLimitCaveats(trace);
      } else {
        const { response, trace } = await deps.tracer.trace<any>(
          { phase: 'research_report', purpose: 'research_report', structuredOutput: false },
          messages,
          (options) => deps.llm.invoke(messages, options),
          undefined,
          { onFailure, signal },
        );
        recordCall(trace);
        addTokens(response);
        modelText = extractTextContent(response?.content);
        cutCaveats = outputLimitCaveats(trace);
      }
      const rest = buffer.flush();
      if (rest) emit({ type: 'message_chunk', content: rest });
    } catch {
      // Recorded as an error trace by the tracer; one attempt only (section 7): the rows are the report
      recordCall(failed);
      modelText = null;
    }

    let writer: ResearchReport['writer'] = 'model';
    let answerCheck: AnswerCheckMetadata | undefined;
    let body: string | null = null;
    let slotsUsed = { placed: 0, unknown: 0 };

    if (modelText !== null && modelText.trim()) {
      const first = checkTypedFigures(modelText, steps, ignoreText, allSlots);
      if (first.outcome === 'ok') {
        const placed = place(modelText);
        body = placed.text;
        slotsUsed = { placed: placed.placed, unknown: placed.unknown };
        answerCheck = { outcome: 'ok', cited: first.cited, supported: first.supported };
      } else {
        // One rewrite, not streamed; the final `text` event replaces the streamed text
        let rewritten: string | null = null;
        try {
          const messages = messagesFor(true);
          const { response, trace } = await deps.tracer.trace<any>(
            { phase: 'research_report', purpose: 'research_report_rewrite', structuredOutput: false },
            messages,
            (options) => deps.llm.invoke(messages, options),
            undefined,
            { onFailure, signal },
          );
          recordCall(trace);
          addTokens(response);
          rewritten = extractTextContent(response?.content);
          cutCaveats = outputLimitCaveats(trace);
        } catch {
          recordCall(failed);
          rewritten = null;
        }
        const second = rewritten ? checkTypedFigures(rewritten, steps, ignoreText, allSlots) : null;
        if (rewritten && second?.outcome === 'ok') {
          const placed = place(rewritten);
          body = placed.text;
          slotsUsed = { placed: placed.placed, unknown: placed.unknown };
          writer = 'rewritten';
          answerCheck = { outcome: 'rewritten', cited: second.cited, supported: second.supported };
          reportCaveats.push(ANSWER_REWRITTEN_CAVEAT);
        } else {
          writer = 'rows';
          answerCheck = { outcome: 'fallback', cited: second?.cited ?? first.cited, supported: second?.supported ?? first.supported };
          reportCaveats.push(ANSWER_FALLBACK_CAVEAT);
        }
      }
    } else {
      writer = 'rows';
      reportCaveats.push('The report text could not be written, so the results are shown as rows.');
    }

    if (slotsUsed.unknown > 0) {
      reportCaveats.push(`${slotsUsed.unknown} figure(s) the report referred to do not exist in the results and were left out (marked "figure not available").`);
    }

    // Row fallback: the rows of each finding, then the code-built sections
    if (writer === 'rows' || body === null) {
      const parts: string[] = ['The report text could not be checked against the results, so each finding is shown as its rows.', `## ${REPORT_HEADINGS.found}`];
      for (const f of answered) {
        const data = dataOf.get(f.id);
        const raw = rawById.get(f.id);
        parts.push(`### [${f.id}] ${raw?.subQuestion.text ?? f.statement} (${STATUS_WORDS[f.status]}${f.reason ? `: ${f.reason}` : ''})`);
        parts.push(data ? buildRowFallbackAnswer([{ stepId: 1, data }], []) : 'No rows.');
      }
      parts.push(unansweredSection(unanswered), assumptionsSection(assumptions));
      body = parts.join('\n\n');
      writer = 'rows';
      cutCaveats = [];
    } else {
      body = ensureUnansweredSection(body, unanswered, stop);
      body = ensureAssumptionsFirst(body, statedFirst, assumptions);
      // Each finding's statement: its paragraph in "What we found", numbers already placed
      const paragraphs = findingParagraphs(body);
      for (const f of findings) {
        const p = paragraphs.get(f.id);
        if (p) f.statement = p;
      }
      // Nothing is cut silently (#960): the writer saw only the first rows of a larger result
      for (const t of tables) {
        if (!t.head) continue;
        reportCaveats.push(
          `Finding ${t.findingId}: the report could name only the first ${t.head.shown} of the ${t.head.total} rows ${t.head.truncated ? 'returned' : 'of its result'}; ` +
            `the other ${t.head.notShown} are not named.`,
        );
      }
    }

    // The answer numbers check of the report text, on every finding with a result (it ran on the text, not per finding)
    if (answerCheck) {
      for (const f of answered) {
        f.evidence.checks.push({
          name: 'answer_numbers',
          outcome: answerCheck.outcome === 'fallback' ? 'failed' : 'ok',
          detail: `${answerCheck.outcome}: ${answerCheck.supported} of ${answerCheck.cited} typed figures supported (report text)`,
        });
        // A fallback makes a confirmed finding inconclusive (section 2, rules of every stage)
        if (answerCheck.outcome === 'fallback' && f.status === 'confirmed') {
          f.status = 'inconclusive';
          f.reason = 'answer_numbers: the text cited numbers the rows do not support';
        }
      }
      if (answerCheck.outcome === 'fallback') {
        const primary = pickPrimaryFinding(findings);
        for (const f of findings) f.primary = f.id === primary;
      }
    }

    // ─── Outside context: a separate call, only with web search on ───
    let outsideContext: string | null = null;
    if (offersWebSearch(deps.webSearchTool)) {
      try {
        const messages = [
          new SystemMessage(buildOutsideContextPrompt(input.question, input.brief.interpretation)),
          new HumanMessage('Give the outside context.'),
        ];
        // Without search there is no outside context, so a refusal is not tried again
        const model = bindWebSearch(deps.llm, deps.webSearchTool, { retryWithoutTool: false });
        const { response, trace } = await deps.tracer.trace<any>(
          { phase: 'research_outside_context', purpose: 'research_outside_context', structuredOutput: false },
          messages,
          (options) => model.invoke(messages, options),
          undefined,
          { onFailure, signal },
        );
        recordCall(trace);
        addTokens(response);
        // Braces removed: nothing in this section can look like a slot id
        outsideContext = extractTextContent(response?.content).replace(/[{}]/g, '').trim() || null;
        if (outsideContext) cutCaveats = [...cutCaveats, ...outputLimitCaveats(trace)];
      } catch {
        recordCall(failed);
        // A refusal has its own caveat on the answer (`webSearchCaveats`)
        if (!webSearchRefused(deps.webSearchTool)) reportCaveats.push('Outside context could not be fetched.');
      }
    }
    const outside = outsideContext
      ? `\n\n## ${REPORT_HEADINGS.outside}\n\n_From a web search, not from your data. These points were not checked against your results._\n\n${outsideContext}`
      : '';
    if (outside) emit({ type: 'message_chunk', content: outside });

    const answer = `${head}${body}${outside}`;
    return finish(answer, writer, {
      ...(answerCheck ? { answerCheck } : {}),
      slots: slotsUsed,
      outsideContext,
      caveats: dedupe([...caveats, ...reportCaveats, ...cutCaveats]),
      cannotAnswer: null,
      stoppedBy,
    });
  };

  return async (input: ResearchReportInput): Promise<ResearchReportResult> => {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(new Error('The report passed its time limit')), deps.limitMs ?? RESEARCH_REPORT_LIMIT_MS);
    try {
      return await write(input, limit.signal);
    } finally {
      clearTimeout(timer);
    }
  };
}
