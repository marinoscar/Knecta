import { Logger } from '@nestjs/common';
import type { TodayKind } from '../prompts/output-rules.prompt';
import { isSourceRefusal } from '../utils/source-routing';
import type { DataAgentGraphDeps } from '../graph';
import { resolveGraphModels } from '../phase-models';
import type { CannotAnswerArtifact, PeriodCoverage } from '../types';
import type { GroundingService } from '../../../ontologies/grounding/grounding.service';
import { combineCoverage, coverageOfSteps, noDataStatement } from '../utils/period-coverage';
import type { ExecutedQuery } from '../executed-queries/types';
import type { PriceOverride } from '../../../llm/pricing';
import type { GroundingOptions } from '../../../ontologies/grounding/grounding.types';
import type { BusinessOntologyReadService } from '../../../ontologies/business/business-ontology-read.service';
import type { BusinessSlicesService } from '../../../ontologies/business/business-slices.service';
import type { BusinessSearchService } from '../../../ontologies/business/business-search.service';
import { ResearchBudget, emitResearchActivity } from './budget';
import { createConceptFactsReader } from './concept-facts';
import { corroborateFindings, type ResearchCorroborateResult } from './corroborate';
import {
  createResearchInvestigateNode,
  type ResearchInvestigateInput,
  type ResearchInvestigateResult,
} from './investigate.node';
import { briefContextConcepts, locateSubQuestion, type LocateDeps, type LocateResult, type LocateSubQuestionInput } from './locate';
import { RESEARCH_REPORT_LIMIT_MS, createResearchReportNode, type ResearchReportInput, type ResearchReportResult } from './report.node';
import {
  createResearchScopeNode,
  type ResearchClarificationQuestion,
  type ResearchScopeDeps,
  type ResearchScopeInput,
  type ResearchScopeResult,
} from './scope.node';
import type {
  CorroborationQuery,
  Finding,
  FindingCorroboration,
  LocatedSubQuestion,
  ResearchBrief,
  ResearchBriefConcept,
  ResearchFindingRaw,
  ResearchLimits,
  ResearchReflection,
  ResearchStop,
  SubstitutedMeasure,
} from './types';

/**
 * The research graph (DA4.15, #348; docs/specs/DATA_AGENT_RESEARCH.md
 * section 2): scope → locate → investigate ⇄ reflect (combine inside
 * investigate) → corroborate → report. Built once per Deep research run by
 * `DataAgentAgentService.executeAgent` when the message's mode is
 * `deep_research`; Standard mode never builds it.
 *
 * The stages are the ones of #342 to #347, wired here:
 * - one `ResearchBudget` per run, created first (scope counts against it
 *   through `budget.wrapTracer`); its deadline signal ("Answer now" or
 *   `maxDurationSeconds`) stops scope and investigate in flight (#847);
 * - scope ends the run on `clarification`, `cannot_answer` and `failed`;
 * - Locate reads the business catalog once and the mapping fields of the
 *   brief's concepts once;
 * - investigate runs the loop (sub-runs share one executed-query id counter);
 * - corroborate gets the UNWRAPPED discovery service (it counts its own
 *   statements, section 7) and runs even after a cap or "Answer now";
 * - report uses the run's plain tracer and a time limit of its own (reserved
 *   outside the caps).
 *
 * The graph sends the stages' events; the caller sends `message_start`,
 * `discovery_*` and `message_complete`. Logs hold ids, counts, outcomes and
 * timings only.
 */

const logger = new Logger('ResearchGraph');

/** The business read services the scope stage (and `fetchConcept`) read through. Never the write service. */
export interface ResearchBusinessServices {
  readService: ResearchScopeDeps['readService'];
  slices: Pick<BusinessSlicesService, 'neighbourhood' | 'hierarchy' | 'overview' | 'summary'>;
  search: Pick<BusinessSearchService, 'search' | 'embedQuery'>;
}

/** Stage functions, replaceable in tests. Absent: the stages of #342 to #347. */
export interface ResearchStageOverrides {
  scope?: (input: ResearchScopeInput) => Promise<ResearchScopeResult>;
  locate?: (input: LocateSubQuestionInput) => Promise<LocateResult>;
  investigate?: (input: ResearchInvestigateInput) => Promise<ResearchInvestigateResult>;
  corroborate?: typeof corroborateFindings;
  report?: (input: ResearchReportInput) => Promise<ResearchReportResult>;
}

export interface ResearchGraphDeps {
  /**
   * The run's graph deps: phase models, services, ontology and connection,
   * guards, web search tool. `emit` is the run's emit; `tracer` the run's
   * tracer built with `tagSubQuestionEvents(emit)`.
   */
  graph: DataAgentGraphDeps;
  /** `dataAgent.research`, read once at the start of the run. */
  limits: ResearchLimits;
  business: ResearchBusinessServices;
  /** The grounding service (Locate). */
  grounding: LocateDeps['grounding'] & Partial<Pick<GroundingService, 'loadConceptTimeRanges'>>;
  groundingSettings?: GroundingOptions;
  /** "Answer now": aborting it stops the loop and what is in flight; the report is written from what exists. */
  signal?: AbortSignal;
  /** Start of the run (ms): the wall time cap counts from it. */
  startedAt?: number;
  /** `dataAgent.llm.callMaxSeconds` in ms: also bounds the report when it is under `RESEARCH_REPORT_LIMIT_MS` (#847). 0 or absent: that limit. */
  callMaxMs?: number;
  priceOverrides?: readonly PriceOverride[];
  stages?: ResearchStageOverrides;
}

export interface ResearchGraphInput {
  question: string;
  /** What the starting concepts are searched with: the original question of a clarification reply (#850). Default: `question`. */
  searchText?: string;
  /** What the user replied, when the message answers a clarification (#850). */
  clarificationReply?: string;
  /** The reading the reply picked among the pending clarification's options, and how code matched it (#961). */
  chosenReading?: { label: string; interpretation: string };
  chosenHow?: 'option' | 'ordinal' | 'proceed';
  /** The options the clarifications of this chain already showed (#961). */
  shownOptions?: Array<{ label: string; interpretation: string }>;
  chatId: string;
  messageId: string;
  userId: string;
  userPreferences: Array<{ key: string; value: string; source: string }>;
  ontologyDatasetNames: string[];
  conversationContext?: string;
  clarificationRound?: number;
  /** The date of the run (#855), in the asker's zone (#1160), the same for every sub-question. */
  today?: string;
  todayKind?: TodayKind;
  todayZone?: string;
}

export type ResearchRunOutcome = 'report' | 'clarification' | 'cannot_answer' | 'failed';

export interface ResearchRunResult {
  outcome: ResearchRunOutcome;
  scope: ResearchScopeResult;
  brief: ResearchBrief | null;
  located: LocatedSubQuestion[];
  reflections: ResearchReflection[];
  droppedSubQuestions: Array<{ subQuestionId: string; reason: string }>;
  /** Measures used in place of the one asked for (#1140); absent or empty when none. */
  substitutedMeasure?: SubstitutedMeasure[];
  /** Planned sub-questions restated around a result that was not found (#1140). */
  restatedSubQuestions?: Array<{ subQuestionId: string; without: string[] }>;
  /** Graph state: rows stay here, never in metadata. */
  findingsRaw: ResearchFindingRaw[];
  findings: Finding[];
  corroboration: FindingCorroboration[];
  /** The report (outcomes `report` and `cannot_answer` with a brief); null otherwise. */
  report: ResearchReportResult | null;
  /** The cap or "Answer now" that stopped the loop; null when it ended on its own. */
  stoppedBy: ResearchStop | null;
  /** Every statement that ran (sub-runs, combine, corroboration), in run order. */
  executedQueries: ExecutedQuery[];
  clarificationQuestions?: ResearchClarificationQuestion[];
  cannotAnswer?: CannotAnswerArtifact;
  /** Period coverage of the answered findings (#855); null when no query asked for a period. */
  periodCoverage?: PeriodCoverage | null;
  /** The answer text when no report was written (`cannot_answer` without a brief). */
  answer?: string;
  error?: string;
  budget: ResearchBudget;
  tokensUsed: { prompt: number; completion: number; total: number };
  durationMs: number;
}

const zeroTokens = () => ({ prompt: 0, completion: 0, total: 0 });

function addTokens(a: { prompt: number; completion: number; total: number }, b?: { prompt: number; completion: number; total: number } | null) {
  if (!b) return;
  a.prompt += b.prompt;
  a.completion += b.completion;
  a.total += b.total;
}

/** A corroboration statement as a `metadata.executedQueries` entry (#353). */
export function corroborationEntry(q: CorroborationQuery, id: string): ExecutedQuery {
  return {
    id,
    stepId: null,
    subQuestionId: q.subQuestionId,
    findingId: q.findingId,
    kind: 'corroboration',
    origin: 'code',
    engine: 'warehouse',
    dialect: q.dialect,
    sql: q.sql,
    ...(q.queryDatasets?.length ? { queryDatasets: [...q.queryDatasets] } : {}),
    runnableOnSource: q.runnableOnSource !== false && !q.queryDatasets?.length,
    rowCount: q.rowCount,
    truncated: q.truncated,
    durationMs: q.durationMs,
    executedAt: q.executedAt,
    ...(q.error !== undefined ? { error: q.error } : {}),
  };
}

/** The DuckDB combine statement of a raw finding as a `metadata.executedQueries` entry (#345, #353); null when none ran. */
export function combineEntry(raw: ResearchFindingRaw): ExecutedQuery | null {
  const q = raw.combine?.mode === 'duckdb' ? raw.combine.query : undefined;
  if (!q) return null;
  return {
    id: q.queryId,
    stepId: 1,
    subQuestionId: raw.subQuestionId,
    findingId: raw.findingId,
    kind: 'combine',
    origin: q.origin,
    engine: 'duckdb',
    dialect: 'duckdb',
    sql: q.sql,
    runnableOnSource: false,
    ...(q.standaloneSql ? { standaloneSql: q.standaloneSql } : {}),
    rowCount: q.rowCount,
    truncated: q.truncated,
    durationMs: q.durationMs,
    executedAt: q.executedAt,
    ...(q.error !== undefined ? { error: q.error } : {}),
  };
}

/** Every statement of the run in run order (by `executedAt`, ties in the order found). */
export function collectExecutedQueries(findingsRaw: ResearchFindingRaw[], corroboration: ExecutedQuery[]): ExecutedQuery[] {
  const all: ExecutedQuery[] = [];
  for (const raw of findingsRaw) {
    all.push(...(raw.executedQueries ?? []));
    const combine = combineEntry(raw);
    if (combine) all.push(combine);
  }
  all.push(...corroboration);
  return all
    .map((q, i) => ({ q, i }))
    .sort((a, b) => (a.q.executedAt < b.q.executedAt ? -1 : a.q.executedAt > b.q.executedAt ? 1 : a.i - b.i))
    .map(({ q }) => q);
}

/**
 * The period coverage of a run (#855): that of the queries behind its answered
 * findings, each filter with its sub-question. A result joined from earlier
 * findings (DuckDB) has no period of its own: theirs count.
 */
export function coverageOfFindings(findingsRaw: ResearchFindingRaw[]): PeriodCoverage | null {
  return combineCoverage(
    findingsRaw
      .filter((raw) => raw.outcome === 'answered' && raw.combine?.mode !== 'duckdb')
      .map((raw) => {
        const coverage = coverageOfSteps(raw.stepResults);
        return coverage && { ...coverage, filters: coverage.filters.map((f) => ({ ...f, subQuestionId: raw.subQuestionId })) };
      }),
  );
}

/** The text of a refusal at scope when there is no brief to report on (an empty business layer). */
function refusalText(cannotAnswer: CannotAnswerArtifact | undefined): string {
  const detail = cannotAnswer?.detail?.trim();
  return detail
    ? `The research could not start: ${detail}`
    : 'The research could not start: the ontology has no data for this question.';
}

export function buildResearchGraph(deps: ResearchGraphDeps) {
  const g = deps.graph;
  const emit = g.emit;
  const ontologyId = g.ontologyId;
  const models = resolveGraphModels(g);
  const stages = deps.stages ?? {};

  /** The stages of one run, with the budget `invoke` creates and ends. */
  const runStages = async (input: ResearchGraphInput, budget: ResearchBudget, started: number, startedAt: number): Promise<ResearchRunResult> => {
    const limits = deps.limits;
    const tokensUsed = zeroTokens();
    // One id counter for every executed query of the message (sub-runs and corroboration)
    const queryIds = g.research?.queryIds ?? { next: 1 };
    const graphDeps: DataAgentGraphDeps = { ...g, research: { ...(g.research ?? {}), sqlOnly: true, queryIds } };

    const base = (scope: ResearchScopeResult, outcome: ResearchRunOutcome): ResearchRunResult => ({
      outcome,
      scope,
      brief: scope.brief,
      located: [],
      reflections: [],
      droppedSubQuestions: [],
      findingsRaw: [],
      findings: [],
      corroboration: [],
      report: null,
      stoppedBy: null,
      executedQueries: [],
      budget,
      tokensUsed,
      durationMs: Date.now() - started,
    });

    // ── 1 Scope (concept tools: only here) ──
    const scopeFn =
      stages.scope ??
      createResearchScopeNode({
        llm: models.researchScope,
          toolLlm: models.researchScopeTools,
        emit,
        tracer: budget.wrapTracer(g.tracer),
        ontologyId,
        readService: deps.business.readService,
        slices: deps.business.slices,
        search: deps.business.search,
        limits: { maxConceptToolCalls: limits.maxConceptToolCalls, maxSubQuestions: limits.maxSubQuestions },
        // #962: what "recent" is, from the stored date ranges; read in code, never in a scope prompt
        ...(deps.grounding.loadConceptTimeRanges
          ? { timeRanges: (names: string[]) => deps.grounding.loadConceptTimeRanges!(ontologyId, names) }
          : {}),
      });
    const scope = await scopeFn({
      question: input.question,
      ...(input.searchText ? { searchText: input.searchText } : {}),
      ...(input.clarificationReply ? { clarificationReply: input.clarificationReply } : {}),
      ...(input.chosenReading && input.chosenHow ? { chosenReading: input.chosenReading, chosenHow: input.chosenHow } : {}),
      ...(input.shownOptions?.length ? { shownOptions: input.shownOptions } : {}),
      ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
      userPreferences: input.userPreferences,
      clarificationRound: input.clarificationRound ?? 0,
      ...(input.today ? { today: input.today } : {}),
      ...(input.todayKind ? { todayKind: input.todayKind } : {}),
      signal: budget.deadlineSignal(),
    });
    addTokens(tokensUsed, scope.tokensUsed);

    if (scope.outcome === 'failed' || (!scope.brief && scope.outcome !== 'cannot_answer')) {
      logger.log(`Research run messageId=${input.messageId} ended at scope: failed (${scope.error ?? 'no brief'})`);
      return { ...base(scope, 'failed'), error: scope.error ?? 'no_brief' };
    }
    if (scope.outcome === 'clarification') {
      logger.log(`Research run messageId=${input.messageId} paused for clarification`);
      return { ...base(scope, 'clarification'), clarificationQuestions: scope.clarificationQuestions ?? [] };
    }

    const reportFn =
      stages.report ??
      createResearchReportNode({
        llm: models.explainer,
        emit,
        // The plain tracer: the report is reserved outside the caps (section 7)
        tracer: g.tracer,
        budget,
        webSearchTool: g.webSearchTool,
        limitMs: Math.min(RESEARCH_REPORT_LIMIT_MS, deps.callMaxMs || RESEARCH_REPORT_LIMIT_MS),
      });

    if (scope.outcome === 'cannot_answer') {
      const cannotAnswer = scope.cannotAnswer;
      if (!scope.brief) {
        logger.log(`Research run messageId=${input.messageId} refused at scope (no brief)`);
        return { ...base(scope, 'cannot_answer'), cannotAnswer, answer: refusalText(cannotAnswer), durationMs: Date.now() - started };
      }
      // A brief exists (concepts with no data): the report writes the refusal in code, no model call
      const report = await reportFn({
        question: input.question,
        brief: scope.brief,
        findings: [],
        findingsRaw: [],
        stop: null,
        caveats: scope.caveats,
        startedAt,
      });
      addTokens(tokensUsed, report.tokensUsed);
      logger.log(`Research run messageId=${input.messageId} refused at scope`);
      return {
        ...base(scope, 'cannot_answer'),
        report,
        cannotAnswer: cannotAnswer ?? report.cannotAnswer ?? undefined,
        durationMs: Date.now() - started,
      };
    }

    const brief = scope.brief!;

    // ── 2 Locate: the business catalog and the brief's mapping fields read once ──
    const locateDeps: LocateDeps = {
      grounding: deps.grounding,
      ontologyId,
      ...(deps.groundingSettings ? { settings: deps.groundingSettings } : {}),
    };
    const briefNames = new Set([...brief.concepts.map((c) => c.name), ...brief.subQuestions.flatMap((sq) => sq.concepts)]);
    let catalog: ReturnType<LocateDeps['grounding']['loadBusinessCatalog']> | null = null;
    let mappingFields: ReturnType<LocateDeps['grounding']['loadConceptMappingFields']> | null = null;
    const locate =
      stages.locate ??
      (async (li: LocateSubQuestionInput): Promise<LocateResult> => {
        catalog ??= deps.grounding.loadBusinessCatalog(ontologyId);
        const names = [...li.subQuestion.concepts, ...briefContextConcepts(li.brief)];
        // A concept a reflection added is not in the brief's read: Locate reads its fields itself
        const known = names.every((n) => briefNames.has(n));
        if (known) mappingFields ??= deps.grounding.loadConceptMappingFields(ontologyId, [...briefNames]);
        return locateSubQuestion(locateDeps, {
          ...li,
          catalog: await catalog,
          ...(known && mappingFields ? { mappingFields: await mappingFields } : {}),
        });
      });

    // A concept a reflection adds: one read through the business read service, counted against maxConceptToolCalls
    let conceptCalls = brief.toolCalls ?? scope.toolCalls.length;
    const facts = createConceptFactsReader(deps.business.readService, ontologyId);
    const fetchConcept = async (name: string): Promise<ResearchBriefConcept | null> => {
      if (conceptCalls >= limits.maxConceptToolCalls) return null;
      conceptCalls += 1;
      await facts.load([name]);
      const f = facts.get(name);
      if (!f) return null;
      return {
        name: f.name,
        displayName: f.displayName,
        role: f.type === 'value' ? 'attribute' : 'entity',
        status: f.status,
        definition: f.definition,
        source: f.source,
      };
    };

    // ── 3 Investigate ⇄ reflect (combine inside) ──
    const investigate =
      stages.investigate ?? createResearchInvestigateNode({
        graph: graphDeps,
        budget,
        locate,
        fetchConcept,
        grounding: deps.grounding,
        ...(deps.groundingSettings ? { groundingSettings: deps.groundingSettings } : {}),
      });
    const investigated = await investigate({
      brief,
      chatId: input.chatId,
      messageId: input.messageId,
      userId: input.userId,
      userPreferences: input.userPreferences,
      ontologyDatasetNames: input.ontologyDatasetNames,
      ...(input.conversationContext ? { conversationContext: input.conversationContext } : {}),
      ...(input.today ? { today: input.today } : {}),
      ...(input.todayKind ? { todayKind: input.todayKind } : {}),
      ...(input.todayZone ? { todayZone: input.todayZone } : {}),
    });
    const research = investigated.research;
    for (const raw of research.findingsRaw) addTokens(tokensUsed, raw.tokensUsed);
    const stoppedBy = research.stoppedBy ?? budget.stopped;

    // ── 4 Corroborate: code only, the unwrapped discovery service, its own query counting ──
    const corroborationQueries: ExecutedQuery[] = [];
    const corroborate = stages.corroborate ?? corroborateFindings;
    const corroborated: ResearchCorroborateResult = await corroborate(research.findingsRaw, {
      discoveryService: g.discoveryService,
      connectionId: g.connectionId,
      databaseName: g.databaseName,
      databaseType: g.databaseType,
      ...(g.sources ? { sources: g.sources } : {}),
      budget,
      emit,
      sqlErrors: g.sqlErrors ?? null,
      onQuery: (q) => corroborationQueries.push(corroborationEntry(q, `q${queryIds.next++}`)),
    });
    // DA5.1: one activity event per finding, with its status decided in code
    for (const f of corroborated.findings) {
      emitResearchActivity(g.tracer, f.subQuestionId, 'research_corroborate', 'corroboration_checked', { findingId: f.id, status: f.status });
    }

    // ── 5 Report: always written (one attempt, outside the caps) ──
    const periodCoverage = coverageOfFindings(research.findingsRaw);
    const noDataText = noDataStatement(periodCoverage);
    const report = await reportFn({
      question: input.question,
      brief: research.brief,
      ...(noDataText ? { noDataText } : {}),
      findings: corroborated.findings,
      findingsRaw: research.findingsRaw,
      stop: stoppedBy,
      caveats: [...scope.caveats, ...investigated.caveats],
      startedAt,
      ...(research.substitutedMeasure?.length ? { substitutedMeasure: research.substitutedMeasure } : {}),
      ...(research.restatedSubQuestions?.length ? { restatedSubQuestions: research.restatedSubQuestions } : {}),
    });
    addTokens(tokensUsed, report.tokensUsed);

    // #649: nothing was answered, and a connection is the reason: its own words, as in Standard mode
    const across = research.findingsRaw.map((r) => r.cannotAnswer).find((c) => isSourceRefusal(c) && c.reason === report.cannotAnswer?.reason);
    const cannotAnswer = report.cannotAnswer && (across ?? report.cannotAnswer);

    const executedQueries = collectExecutedQueries(research.findingsRaw, corroborationQueries);
    const durationMs = Date.now() - started;
    logger.log(
      `Research run messageId=${input.messageId} findings=${report.report.findings.length} ` +
        `unanswered=${report.report.unanswered.length} stoppedBy=${stoppedBy?.cap ?? 'none'} ` +
        `queries=${executedQueries.length} llmCalls=${budget.llmCalls} in ${durationMs} ms`,
    );
    return {
      outcome: 'report',
      scope,
      brief: research.brief,
      located: research.located,
      reflections: research.reflections,
      droppedSubQuestions: research.droppedSubQuestions,
      ...(research.substitutedMeasure?.length ? { substitutedMeasure: research.substitutedMeasure } : {}),
      ...(research.restatedSubQuestions?.length ? { restatedSubQuestions: research.restatedSubQuestions } : {}),
      findingsRaw: research.findingsRaw,
      findings: report.report.findings,
      corroboration: corroborated.corroboration,
      report,
      stoppedBy,
      executedQueries,
      ...(cannotAnswer ? { cannotAnswer } : {}),
      periodCoverage,
      budget,
      tokensUsed,
      durationMs,
    };
  };

  return {
    async invoke(input: ResearchGraphInput): Promise<ResearchRunResult> {
      const started = Date.now();
      const startedAt = deps.startedAt ?? started;
      const budget = new ResearchBudget(deps.limits, {
        startedAt,
        ...(deps.signal ? { signal: deps.signal } : {}),
        ...(deps.priceOverrides ? { priceOverrides: deps.priceOverrides } : {}),
      });
      try {
        return await runStages(input, budget, started, startedAt);
      } finally {
        budget.dispose();
      }
    },
  };
}
