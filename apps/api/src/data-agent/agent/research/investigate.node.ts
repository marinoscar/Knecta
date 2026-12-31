import { Logger } from '@nestjs/common';
import type { TodayKind } from '../prompts/output-rules.prompt';
import { llmTimeoutMessage } from '../utils/activity';
import type { DataAgentGraphDeps } from '../graph';
import { resolveGraphModels } from '../phase-models';
import { FULL_QUERY_ROW_CAP } from '../utils/result-caveats';
import { SOURCE_CHANGED } from '../utils/source-changes';
import { answeringSteps } from '../utils/step-engine';
import { columnFormatsOf, formatOfInputColumns } from '../utils/column-formats';
import { describeResultColumns } from '../utils/result-columns';
import { isSourceRefusal, refusal, SEVERAL_CONNECTIONS, routeSteps, unknownConnection, type AnswerRoute } from '../utils/source-routing';
import { orAborted } from '../../../semantic-models/catalog/catalog-listing';
import { ResearchBudget, ResearchBudgetStopError, emitResearchActivity, runInSubQuestion, type BudgetCounter } from './budget';
import {
  buildDependencyContext,
  buildDependencyTopics,
  combineFindings,
  combineInputOf,
  dependencyOf,
  pushDownFailedValidation,
  type CombineDependency,
  type CombineOutcome,
  type CombineSession,
} from './combine';
import type { LocateResult, LocateSubQuestionInput } from './locate';
import { createResearchReflectNode } from './reflect.node';
import { runSubQuestion, type SubRunDeps, type SubRunResult } from './sub-run';
import { pipelineInvestigation, runSubQuestionWithTools, type ToolModelState, type ToolSubRunDeps } from './tool-sub-run';
import type { InvestigationConnection } from './tools';
import type { CannotAnswerArtifact, StepResult } from '../types';
import { NEAREST_MEASURE_MAX_CHARS } from './types';
import type {
  FindingStatus,
  LocatedSubQuestion,
  ResearchBrief,
  ResearchBriefConcept,
  ResearchFindingRaw,
  ResearchReflection,
  ResearchStop,
  ResearchSubQuestion,
  SubstitutedMeasure,
} from './types';
import type { ReflectFindingLine, ReflectLatestResult } from './prompts/reflect.prompt';
import { briefPeriodNote } from './prompts/investigate.prompt';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * Research investigate stage (DA4.11, #344; docs/specs/DATA_AGENT_RESEARCH.md
 * sections 2, 5, 6 and 7). Stage 3 of a Deep research run: a bounded loop
 * that runs sub-questions and decides, after each batch, what to do next.
 *
 * 1. The ready sub-questions (every `dependsOn` ended) run together, up to
 *    `maxParallel`, in brief order. Each is located just before it runs
 *    (Locate, #343), carrying the datasets its dependencies' queries used.
 *    Locate's refusal (`no_data_yet`, `no_join_path`) and a dependency cut at
 *    its row cap (`input_truncated`) make it `not_answerable` without a run.
 * 2. A sub-run (`runSubQuestion`) is the Standard data path; a result that
 *    another sub-question depends on keeps up to `intermediateRowCap` rows.
 *    A dependent sub-question is pushed down first (#345): its prompts get
 *    the dependencies' SQL to reuse as CTEs, one warehouse statement. It is
 *    combined in DuckDB (`combine.ts`) over the dependencies' complete rows
 *    when a dependency was itself produced by DuckDB (no sub-run), or when
 *    the push-down statement failed validation twice.
 *    In mode `tools` (#859) the sub-run is the retrieve, probe and submit
 *    loop (`runSubQuestionWithTools`), without the second reason to combine;
 *    a sub-question over several connections still runs the pipeline.
 * 3. After the batch, one reflection call decides `continue`, `add`, `drop`
 *    or `stop`. An added sub-question names concepts of the brief, or a
 *    concept one more scope tool call fetches within `maxConceptToolCalls`.
 * 4. The budget is asked before each sub-run and (through its wrappers)
 *    before each statement and model call. A cap or the abort signal stops
 *    the loop: `research_stopped` once, planned sub-questions become
 *    `not_run` with the cap's name, and the run goes on to corroborate and
 *    report (#346, #347) with what it has.
 *
 * A failed sub-run never stops the loop: its raw finding is `failed` with the
 * reason. Logs hold ids, counts, outcomes and timings, never a question,
 * sub-question text, SQL or a value.
 */

const logger = new Logger('ResearchInvestigate');

export interface ResearchInvestigateDeps {
  /**
   * The run's graph deps (models per phase, services, ontology and
   * connection, guards). `emit` is the run's emit; `tracer` the run's tracer,
   * ideally built with `tagSubQuestionEvents(emit)` so its `llm_call_*`
   * events carry `subQuestionId`. Not wrapped by the caller: the node wraps
   * the tracer and the discovery service with the budget.
   */
  graph: DataAgentGraphDeps;
  /** The run's budget, created at the start of the run (scope counts against it too). */
  budget: ResearchBudget;
  /**
   * Locate one sub-question (#343). The research graph (#348) passes
   * `(input) => locateSubQuestion(locateDeps, { ...input, catalog, mappingFields })`
   * with the catalog and mapping fields read once.
   */
  locate: (input: LocateSubQuestionInput) => Promise<LocateResult>;
  /**
   * One more scope tool call for a concept a reflection `add` names that the
   * brief lacks (`get_concept` through the concept tools, which count against
   * `maxConceptToolCalls`). Returns the brief concept (status from the read
   * service) or null when not found or over the cap. Absent: such a concept
   * is refused.
   */
  fetchConcept?: (name: string) => Promise<ResearchBriefConcept | null>;
  /** The grounding service, for the `retrieve` tool of mode `tools` (#859). Absent: the pipeline runs. */
  grounding?: ToolSubRunDeps['grounding'];
  groundingSettings?: ToolSubRunDeps['groundingSettings'];
  /** Opens the in-memory DuckDB session of a combine (#345); default `DuckDBSession.createInMemory`. Tests may stub it. */
  openCombineSession?: () => Promise<CombineSession>;
}

export interface ResearchInvestigateInput {
  brief: ResearchBrief;
  chatId: string;
  messageId: string;
  userId: string;
  userPreferences: Array<{ key: string; value: string; source: string }>;
  ontologyDatasetNames: string[];
  /** Context for every sub-run's prompts; default empty (a dependent sub-run also gets its dependencies' SQL, #345). */
  conversationContext?: string;
  /** The date of the run (#855), in the asker's zone (#1160). */
  today?: string;
  todayKind?: TodayKind;
  todayZone?: string;
}

/** What the stage hands to corroborate (#346) and report (#347); `research` goes into graph state. */
export interface ResearchInvestigateResult {
  research: {
    /** One per sub-question of the final plan (planned and added, dropped ones excluded), in the order they ended. */
    findingsRaw: ResearchFindingRaw[];
    /** Every Locate record, in the order located; store at `metadata.research.located[]`. */
    located: LocatedSubQuestion[];
    reflections: ResearchReflection[];
    /** The brief with added sub-questions (and concepts fetched for them) and without dropped ones. */
    brief: ResearchBrief;
    /** Dropped sub-questions with the reflection's reason. */
    droppedSubQuestions: Array<{ subQuestionId: string; reason: string }>;
    /** The cap or `user` that stopped the loop; null when it ended on its own. */
    stoppedBy: ResearchStop | null;
    /** Measures used in place of the one asked for (#1140), in the order recorded; empty when none. */
    substitutedMeasure?: SubstitutedMeasure[];
    /** Planned sub-questions restated to be asked without a result that was not found (#1140). */
    restatedSubQuestions?: Array<{ subQuestionId: string; without: string[] }>;
  };
  /** Caveats of the stage (a reflection fallback, a refused addition): the report lists them. */
  caveats: string[];
  durationMs: number;
}

/** The provisional `FindingStatus` of a raw finding (the `sub_question_complete` event; #346 decides the final one). */
export function provisionalStatus(raw: Pick<ResearchFindingRaw, 'outcome' | 'verificationReport'>): FindingStatus {
  if (raw.outcome !== 'answered') return 'not_answerable';
  return raw.verificationReport?.status === 'passed' ? 'confirmed' : 'inconclusive';
}

function findingIdOf(subQuestionId: string): string {
  const n = /^sq(\d+)$/.exec(subQuestionId)?.[1];
  return n ? `f${n}` : `f_${subQuestionId}`;
}

function nextSubQuestionId(ids: string[]): string {
  const max = ids.reduce((m, id) => Math.max(m, Number(/^sq(\d+)$/.exec(id)?.[1] ?? 0)), 0);
  return `sq${max + 1}`;
}

/** One line of at most `max` characters (a measure's name, what was asked). */
const cut = (text: string | null | undefined, max = NEAREST_MEASURE_MAX_CHARS) => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();

/** What a sub-question that was not answered asked for: what its investigation reported missing, else its text. */
function askedOf(raw: ResearchFindingRaw): string {
  const missing = (raw.cannotAnswer?.missingConcepts ?? []).map((m) => cut(m)).filter(Boolean);
  return cut(missing.length ? missing.join(', ') : raw.subQuestion.text, 300);
}

function rowCountOf(r: Pick<ResearchFindingRaw, 'stepResults'>): number | null {
  const counts = answeringSteps(r.stepResults).map((s) => s.sqlResult?.rowCount).filter((n): n is number => typeof n === 'number');
  return counts.length ? counts[counts.length - 1] : null;
}

export function createResearchInvestigateNode(deps: ResearchInvestigateDeps) {
  const { budget } = deps;
  const emit = deps.graph.emit;
  const reflect = createResearchReflectNode({
    llm: resolveGraphModels(deps.graph).researchReflect,
    emit,
    tracer: budget.wrapTracer(deps.graph.tracer),
  });

  return async (input: ResearchInvestigateInput): Promise<ResearchInvestigateResult> => {
    const started = Date.now();
    const limits = budget.limits;
    const brief: ResearchBrief = {
      ...input.brief,
      concepts: [...input.brief.concepts],
      subQuestions: [...input.brief.subQuestions],
    };
    const findings = new Map<string, ResearchFindingRaw>();
    const order: string[] = [];
    const located: LocatedSubQuestion[] = [];
    const reflections: ResearchReflection[] = [];
    const dropped: Array<{ subQuestionId: string; reason: string }> = [];
    /** #1140: measures used in place of the one asked for, and sub-questions restated around a result that was not found. */
    const substituted: SubstitutedMeasure[] = [];
    const restated: Array<{ subQuestionId: string; without: string[] }> = [];
    const caveats: string[] = [];
    let stoppedBy: ResearchStop | null = null;
    let reflectStop = false;
    /** Sub-questions a reflection wrote: it reads result rows. */
    const addedByReflection = new Set<string>();
    /** What the run's sub-questions learned about its tool-calling model (#859). */
    const toolModel: ToolModelState = {};

    const record = (raw: ResearchFindingRaw) => {
      findings.set(raw.subQuestionId, raw);
      order.push(raw.subQuestionId);
    };
    const pending = () => brief.subQuestions.filter((sq) => !findings.has(sq.id));
    const needed = (id: string) => pending().some((sq) => sq.dependsOn.includes(id));
    const complete = (raw: ResearchFindingRaw) =>
      emit({
        type: 'sub_question_complete',
        subQuestionId: raw.subQuestionId,
        findingId: raw.outcome === 'not_run' ? null : raw.findingId,
        status: provisionalStatus(raw),
        durationMs: raw.durationMs,
        queries: raw.queries,
        budget: budget.snapshot(),
      });
    const stopWith = (stop: ResearchStop) => {
      if (stoppedBy) return;
      stoppedBy = stop;
      emit({ type: 'research_stopped', cap: stop.cap, limit: stop.limit, used: stop.used, message: stop.message });
    };

    const baseRaw = (sq: ResearchSubQuestion, rowCap: number): ResearchFindingRaw => ({
      subQuestionId: sq.id,
      findingId: findingIdOf(sq.id),
      subQuestion: sq,
      outcome: 'not_run',
      located: null,
      querySpecs: [],
      stepResults: [],
      verificationReport: null,
      routing: null,
      caveats: [],
      cannotAnswer: null,
      assumptions: [],
      resultData: {},
      rowCap,
      truncated: false,
      dependencyIssues: [],
      queries: 0,
      llmCalls: 0,
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
      durationMs: 0,
    });

    /** Datasets the dependencies' queries used, else their located mappings (Locate's default). */
    const carryDatasets = (sq: ResearchSubQuestion): string[] => {
      const out: string[] = [];
      for (const dep of sq.dependsOn) {
        const f = findings.get(dep);
        if (!f) continue;
        const used = f.querySpecs.flatMap((q) => q.datasetsUsed ?? []);
        const names = used.length > 0 ? used : (f.located?.mappings ?? []).map((m) => m.dataset);
        for (const n of names) if (!out.includes(n)) out.push(n);
      }
      return out;
    };

    /** The sub-question needs data of several connections that cannot be joined (#649): nothing of it is shown as an answer, and the report names it as a gap. */
    const refuseAcross = (raw: ResearchFindingRaw, cannotAnswer: CannotAnswerArtifact) => {
      raw.outcome = 'not_answerable';
      raw.reason = cannotAnswer.reason;
      raw.cannotAnswer = cannotAnswer;
      raw.resultData = {};
      raw.truncated = false;
      if (cannotAnswer.detail) raw.caveats = [...raw.caveats, cannotAnswer.detail];
    };

    /** Every dataset behind the results of `sq`'s dependencies, theirs included. */
    const datasetsBehind = (sq: ResearchSubQuestion): string[] => {
      const seen = new Set<string>();
      const visit = (q: ResearchSubQuestion): string[] => {
        if (seen.has(q.id)) return [];
        seen.add(q.id);
        const deps_ = q.dependsOn.flatMap((d) => findings.get(d)?.subQuestion ?? []);
        return [...carryDatasets(q), ...deps_.flatMap(visit)];
      };
      return [...new Set(visit(sq))];
    };

    /**
     * The connection that holds the inputs of a combine and what the
     * sub-question itself reads (#649); null when the model has one.
     * `several`: no statement and no result is passed on (`buildDependencyTopics`).
     */
    const combineRoute = (sq: ResearchSubQuestion, loc: LocatedSubQuestion): AnswerRoute | null => {
      const sources = deps.graph.sources;
      if (!sources) return null;
      return routeSteps(sources, [{ datasets: [...new Set([...datasetsBehind(sq), ...loc.mappings.map((m) => m.dataset)])] }]);
    };

    /**
     * The one connection an investigation runs on (#859): that of the located
     * datasets and of those behind its dependencies; of the whole pack when
     * nothing was mapped. Null: several, or it cannot be told.
     */
    const investigationConnection = (sq: ResearchSubQuestion, loc: LocateResult): InvestigationConnection | null => {
      const { sources, connectionId, databaseName, databaseType } = deps.graph;
      if (!sources) return { connectionId, databaseName, databaseType };
      const route = combineRoute(sq, loc.located);
      const place = route?.status === 'none' ? sources.forDatasets((loc.pack?.datasets ?? []).map((d) => d.name)) : route;
      return place?.status === 'source' ? place.source : null;
    };

    /**
     * Whether a sub-question a reflection wrote names a value read from
     * another connection than those it reads (#649): it would become a filter
     * there. A value the person wrote in the question may go anywhere.
     */
    const namesForeignValue = (sq: ResearchSubQuestion, loc: LocatedSubQuestion): boolean => {
      const sources = deps.graph.sources;
      if (!sources || !addedByReflection.has(sq.id)) return false;
      const keysOf = (datasets: string[]) => datasets.map((d) => sources.sourceKeyOf(d));
      const reads = keysOf([...loc.mappings.map((m) => m.dataset), ...datasetsBehind(sq)]);
      const asked = [input.brief.interpretation, ...input.brief.subQuestions.map((s) => s.text)].join('\n').toLowerCase();
      const text = `${sq.text}\n${sq.purpose}`.toLowerCase();
      for (const f of findings.values()) {
        const from = keysOf(datasetsBehind({ ...sq, dependsOn: [f.subQuestionId] }));
        if (new Set([...reads, ...from]).size < 2) continue;
        for (const data of Object.values(f.resultData)) {
          for (const row of data.rows) {
            for (const cell of row) {
              const value = typeof cell === 'string' ? cell.trim().toLowerCase() : '';
              if (value.length >= 3 && text.includes(value) && !asked.includes(value)) return true;
            }
          }
        }
      }
      return false;
    };

    /**
     * DuckDB combine (#345, rule 2) of a dependent sub-question; the outcome
     * goes on `raw`. Returns true when the combine produced a result.
     */
    const runCombine = async (
      sq: ResearchSubQuestion,
      raw: ResearchFindingRaw,
      inputs: CombineDependency[],
      reason: 'dependency_from_duckdb' | 'push_down_failed_validation',
      loc: LocatedSubQuestion,
    ): Promise<CombineOutcome | null> => {
      const route = combineRoute(sq, loc);
      if (route && route.status !== 'source') {
        refuseAcross(raw, route.status === 'refused' ? route.cannotAnswer : unknownConnection());
        return null;
      }
      const at = route?.source ?? deps.graph;
      const counter: BudgetCounter = { queries: 0, llmCalls: 0 };
      emitResearchActivity(deps.graph.tracer, sq.id, 'research_investigate', 'combine_started', { inputs: inputs.length, engine: 'duckdb' });
      const models = resolveGraphModels(deps.graph);
      const outcome = await runInSubQuestion(sq.id, () =>
        combineFindings(
          { subQuestion: sq, dependencies: inputs, rowCap: raw.rowCap, reason },
          {
            writeLlm: models.executorCode,
            repairLlm: models.repair,
            tracer: budget.wrapTracer(deps.graph.tracer, counter),
            emit: (event) => emit(event.subQuestionId === undefined ? { ...event, subQuestionId: sq.id } : event),
            budget,
            counter,
            sqlErrors: deps.graph.sqlErrors ?? null,
            ...(deps.openCombineSession ? { openSession: deps.openCombineSession } : {}),
            warehouse: {
              discoveryService: budget.wrapDiscovery(deps.graph.discoveryService, counter),
              connectionId: at.connectionId,
              databaseName: at.databaseName,
            },
          },
        ),
      );
      raw.combine = outcome.combine;
      raw.queries += counter.queries;
      raw.llmCalls += counter.llmCalls;
      raw.tokensUsed = {
        prompt: raw.tokensUsed.prompt + outcome.tokensUsed.prompt,
        completion: raw.tokensUsed.completion + outcome.tokensUsed.completion,
        total: raw.tokensUsed.total + outcome.tokensUsed.total,
      };
      const names = inputs.map((d) => d.subQuestionId).join(', ');
      if (outcome.data) {
        const data = outcome.data;
        const header = data.columns.join(' | ');
        const lines = data.rows.slice(0, 100).map((r) => r.map((v) => (v === null || v === undefined ? 'NULL' : String(v))).join(' | '));
        const step: StepResult = {
          stepId: 1,
          description: sq.text,
          strategy: 'sql',
          sqlResult: {
            rowCount: data.rowCount,
            columns: data.columns,
            data: [header, data.columns.map(() => '---').join(' | '), ...lines].join('\n'),
            rowCap: raw.rowCap,
            truncated: data.truncated,
          },
          executedAt: outcome.combine.query?.executedAt,
          // NF.1: the formats of the combined columns, from those of the results it joins
          columns: describeResultColumns(
            data.columns,
            data.rows,
            new Map(),
            columnFormatsOf({
              columns: data.columns,
              rows: data.rows,
              sql: outcome.combine.query?.sql ?? '',
              databaseType: 'duckdb',
              formatOfColumn: formatOfInputColumns(inputs.map((d) => d.columns)),
              ...(deps.graph.modelFormats ? { formatOfMetric: deps.graph.modelFormats.formatOfMetric } : {}),
              onError: (errorKind) => logger.warn(`column_formats_failed subQuestion=${sq.id} errorKind=${errorKind}`),
            }),
          ),
          // DA4.15: the evidence links the step to its entry in metadata.executedQueries
          ...(outcome.combine.query?.queryId ? { queryId: outcome.combine.query.queryId } : {}),
        };
        // The combine statement is the finding's only statement (`combine.query`); the failed push-down is a caveat
        raw.querySpecs = [];
        raw.stepResults = [step];
        raw.resultData = { 1: data };
        raw.truncated = data.truncated;
        raw.engine = 'duckdb';
        raw.outcome = 'answered';
        delete raw.reason;
        raw.caveats = [
          ...raw.caveats,
          `This result was computed from the complete results of ${names} in a separate combine step (DuckDB), not by one database query.`,
          ...(data.truncated ? [`The combined result was cut at ${raw.rowCap} rows.`] : []),
        ];
      } else if (outcome.refused) {
        raw.outcome = 'not_answerable';
        raw.reason = outcome.refused.reason;
        raw.caveats = [...raw.caveats, outcome.refused.detail];
      } else if (deps.graph.tracer.timeoutFailure?.(sq.id)) {
        // DA5.1: the combine's model call passed its time limit; the run goes on
        const timedOut = deps.graph.tracer.timeoutFailure(sq.id)!;
        raw.outcome = 'not_answerable';
        raw.reason = 'llm_timeout';
        raw.caveats = [...raw.caveats, `${llmTimeoutMessage(timedOut.phase, timedOut.limitMs, timedOut.kind)} This sub-question was not answered.`];
      } else if (outcome.stoppedBy) {
        raw.outcome = 'abandoned';
        raw.reason = outcome.stoppedBy.cap;
      } else if (outcome.cannotCombine !== undefined) {
        raw.outcome = 'not_answerable';
        raw.reason = 'cannot_combine';
        raw.caveats = [...raw.caveats, `The results of ${names} could not be combined to answer this sub-question: ${outcome.cannotCombine}`];
      } else {
        raw.outcome = 'failed';
        raw.reason = outcome.error ?? 'the combine step failed';
        raw.caveats = [...raw.caveats, `Combining the results of ${names} failed.`];
      }
      return outcome;
    };

    const runOne = async (sq: ResearchSubQuestion, index: number): Promise<ResearchFindingRaw> => {
      const sqStarted = Date.now();
      const rowCap = needed(sq.id) ? limits.intermediateRowCap : FULL_QUERY_ROW_CAP;
      const raw = baseRaw(sq, rowCap);
      const deps_ = sq.dependsOn.map((d) => findings.get(d)).filter((f): f is ResearchFindingRaw => !!f);
      raw.dependencyIssues = deps_.filter((f) => f.outcome !== 'answered').map((f) => f.subQuestionId);

      // A dependency cut at its row cap cannot feed this one (section 2, 3a)
      const truncatedDeps = deps_.filter((f) => f.truncated).map((f) => f.subQuestionId);
      let loc: LocateResult;
      try {
        loc = await orAborted(deps.locate({ brief, subQuestion: sq, carryDatasets: carryDatasets(sq) }), budget.deadlineSignal());
      } catch (err) {
        if (err instanceof ResearchBudgetStopError) {
          raw.outcome = 'abandoned';
          raw.reason = err.stop.cap;
          raw.durationMs = Date.now() - sqStarted;
          return raw;
        }
        raw.outcome = 'failed';
        raw.reason = `locate failed: ${traceErrorText(err)}`;
        raw.durationMs = Date.now() - sqStarted;
        return raw;
      }
      located.push(loc.located);
      raw.located = loc.located;
      // #649: built on data of several connections: it reads them itself, so nothing is passed on
      const behind = deps_.length > 0 && !loc.located.notAnswerable ? combineRoute(sq, loc.located) : null;
      if (behind?.status === 'refused') {
        refuseAcross(raw, behind.cannotAnswer);
        raw.durationMs = Date.now() - sqStarted;
        return raw;
      }
      if (namesForeignValue(sq, loc.located)) {
        refuseAcross(
          raw,
          refusal(SEVERAL_CONNECTIONS, 'This step named a value read from another connection. Values of one connection are not sent to another, so it was not run.'),
        );
        raw.durationMs = Date.now() - sqStarted;
        return raw;
      }
      const readsAgain = behind?.status === 'several';
      if (loc.located.notAnswerable || (truncatedDeps.length > 0 && !readsAgain)) {
        raw.outcome = 'not_answerable';
        raw.reason = loc.located.notAnswerable?.reason ?? 'input_truncated';
        if (isSourceRefusal(loc.located.notAnswerable)) raw.cannotAnswer = loc.located.notAnswerable;
        raw.caveats = [
          loc.located.notAnswerable?.detail ??
            `The result of ${truncatedDeps.join(', ')} was cut at its row cap, so it cannot feed this sub-question.`,
        ];
        raw.durationMs = Date.now() - sqStarted;
        return raw;
      }

      emit({
        type: 'sub_question_start',
        subQuestionId: sq.id,
        text: sq.text,
        purpose: sq.purpose,
        dependsOn: sq.dependsOn,
        index,
        total: brief.subQuestions.length,
      });
      // DA5.1: what Locate found for this sub-question (counts only)
      emitResearchActivity(deps.graph.tracer, sq.id, 'research_investigate', 'data_located', {
        datasets: loc.located.datasets.length,
        concepts: loc.located.concepts.length,
        unmapped: loc.located.concepts.filter((c) => !loc.located.mappings.some((m) => m.concept === c)).length,
      });

      // Results this one builds on (#345): pushed down as CTEs, or combined in DuckDB
      const inputs = (readsAgain ? [] : deps_).map(dependencyOf).filter((d): d is CombineDependency => d !== null);
      const allInputs = inputs.length > 0 && inputs.length === sq.dependsOn.length && raw.dependencyIssues.length === 0;
      if (allInputs && inputs.some((d) => d.engine === 'duckdb')) {
        // Rule 2: a result produced by DuckDB cannot be pushed down to the warehouse
        await runCombine(sq, raw, inputs, 'dependency_from_duckdb', loc.located);
        raw.durationMs = Date.now() - sqStarted;
        return raw;
      }
      const pushDown = inputs.filter((d) => d.engine === 'warehouse');
      if (pushDown.length > 0) {
        raw.combine = { mode: 'push_down', inputs: pushDown.map(combineInputOf) };
        emitResearchActivity(deps.graph.tracer, sq.id, 'research_investigate', 'combine_started', { inputs: pushDown.length, engine: 'warehouse' });
      }

      const subRunDeps: SubRunDeps = {
        graph: deps.graph,
        budget,
        rowCap,
        signal: budget.deadlineSignal(),
        run: {
          chatId: input.chatId,
          messageId: input.messageId,
          userId: input.userId,
          userPreferences: input.userPreferences,
          ontologyDatasetNames: input.ontologyDatasetNames,
          ...(input.today ? { today: input.today } : {}),
          ...(input.todayKind ? { todayKind: input.todayKind } : {}),
          ...(input.todayZone ? { todayZone: input.todayZone } : {}),
        },
        conversationContext: input.conversationContext,
        // #962: a period the question did not state is the agent's own
        ...(brief.periodSource ? { periodFromQuestion: false } : {}),
        ...(pushDown.length > 0 ? { dependencyContext: buildDependencyContext(pushDown) } : {}),
        ...(readsAgain ? { dependencyContext: buildDependencyTopics(deps_.map((f) => ({ subQuestionId: f.subQuestionId, text: f.subQuestion.text }))) } : {}),
        ...(deps.graph.sources ? { carriedDatasets: datasetsBehind(sq) } : {}),
      };
      // #859: the loop on one connection; several are split in code, by the pipeline
      const withTools = limits.investigation?.mode === 'tools' && !!deps.grounding;
      const connection = withTools && !readsAgain ? investigationConnection(sq, loc) : null;
      let result: SubRunResult;
      if (connection) {
        result = await runSubQuestionWithTools(sq, loc, {
          ...subRunDeps,
          grounding: deps.grounding!,
          ...(deps.groundingSettings ? { groundingSettings: deps.groundingSettings } : {}),
          brief,
          connection,
          modelState: toolModel,
        });
      } else {
        // The pipeline sees the sub-question only: what code decided about the period goes into its context
        const periodNote = briefPeriodNote(brief);
        result = await runSubQuestion(
          sq,
          loc,
          periodNote ? { ...subRunDeps, conversationContext: [subRunDeps.conversationContext ?? '', periodNote].filter((t) => t.trim()).join('\n\n') } : subRunDeps,
        );
        if (withTools) result = { ...result, investigation: pipelineInvestigation({ crossSource: 'pipeline' }) };
      }
      const investigated = result.investigation?.mode === 'tools';
      Object.assign(raw, {
        querySpecs: result.querySpecs,
        stepResults: result.stepResults,
        verificationReport: result.verificationReport,
        routing: result.routing,
        caveats: result.caveats,
        cannotAnswer: result.cannotAnswer,
        assumptions: result.assumptions,
        resultData: result.resultData,
        queries: result.queries,
        llmCalls: result.llmCalls,
        tokensUsed: result.tokensUsed,
        truncated: answeringSteps(result.stepResults).some((s) => s.sqlResult?.truncated === true),
        // Graph state for corroboration (#346): the evidence and the checks read them
        pack: result.pack ?? loc.pack,
        plan: result.plan,
        joinPlan: result.joinPlan,
        requirementsReport: result.requirementsReport,
        // DA4.15: the statements that ran, for metadata.executedQueries
        executedQueries: result.executedQueries ?? [],
        ...(result.investigation ? { investigation: result.investigation } : {}),
        ...(result.exploration ? { exploration: result.exploration } : {}),
        // #1140: the nearest measure of a not-found outcome, as the investigation named it
        ...(result.cannotAnswer?.nearest ? { nearest: result.cannotAnswer.nearest } : {}),
      });
      if (result.cannotAnswer?.reason === SOURCE_CHANGED) {
        // OD.17: it needs an element that changed in the source. An earlier step's rows are no answer, and nothing is combined instead
        raw.outcome = 'not_answerable';
        raw.reason = SOURCE_CHANGED;
        raw.resultData = {};
        raw.truncated = false;
        raw.durationMs = Date.now() - sqStarted;
        return raw;
      }
      if (isSourceRefusal(result.cannotAnswer)) {
        // It needs data of several connections: a step that ran on one of them is no answer
        refuseAcross(raw, result.cannotAnswer);
        raw.durationMs = Date.now() - sqStarted;
        return raw;
      }
      const hasResult = answeringSteps(result.stepResults).some((s) => !!s.sqlResult);
      if (hasResult) raw.engine = 'warehouse';
      // #1140: the investigation said its statement measures something else than was asked
      if (hasResult && result.substitution) raw.substitution = result.substitution;
      const stepError = result.stepResults.find((s) => s.error)?.error;
      if (hasResult) {
        raw.outcome = 'answered';
      } else if (result.timedOut) {
        // DA5.1: a model call of this sub-question passed its time limit; the run goes on
        raw.outcome = 'not_answerable';
        raw.reason = 'llm_timeout';
        raw.caveats = [...raw.caveats, `${llmTimeoutMessage(result.timedOut.phase, result.timedOut.limitMs, result.timedOut.kind)} This sub-question was not answered.`];
      } else if (result.stoppedBy) {
        // A cap or "Answer now" refused or stopped a statement or a model call before a result existed
        raw.outcome = 'abandoned';
        raw.reason = result.stoppedBy.cap;
      } else if (stepError || result.error) {
        raw.outcome = 'failed';
        raw.reason = stepError ?? result.error!;
      } else if (result.cannotAnswer) {
        raw.outcome = 'not_answerable';
        raw.reason = result.cannotAnswer.reason;
      } else {
        raw.outcome = 'failed';
        raw.reason = result.clarificationAsAssumption ? 'clarification_not_available' : 'no result';
      }
      // Rule 2: the push-down statement failed validation twice; combine the complete results in DuckDB
      if (!investigated && !hasResult && allInputs && pushDownFailedValidation(result)) {
        raw.caveats = [...raw.caveats, `One database statement over the results of ${inputs.map((d) => d.subQuestionId).join(', ')} failed validation twice.`];
        await runCombine(sq, raw, inputs, 'push_down_failed_validation', loc.located);
      }
      raw.durationMs = Date.now() - sqStarted;
      return raw;
    };

    // ── The loop ──
    while (!stoppedBy && !reflectStop) {
      const ready = pending().filter((sq) => sq.dependsOn.every((d) => findings.has(d) || !brief.subQuestions.some((s) => s.id === d)));
      if (ready.length === 0) break;
      const batch: Array<Promise<ResearchFindingRaw>> = [];
      for (const sq of ready.slice(0, limits.maxParallel)) {
        const stop = budget.check('sub_question');
        if (stop) {
          stopWith(stop);
          break;
        }
        budget.recordSubQuestion();
        batch.push(
          runOne(sq, brief.subQuestions.indexOf(sq) + 1).then((raw) => {
            record(raw);
            complete(raw);
            return raw;
          }),
        );
      }
      if (batch.length === 0) break;
      const ended = await Promise.all(batch);
      logger.log(
        `Batch ${ended.map((r) => `${r.subQuestionId}=${r.outcome}`).join(',')}; ` +
          `queries=${budget.queries} llmCalls=${budget.llmCalls}`,
      );
      if (budget.stopped) {
        stopWith(budget.stopped);
        break;
      }

      // ── Reflect ──
      const left = pending();
      const remaining = Math.max(0, limits.maxSubQuestions - budget.subQuestions - left.length);
      const lines: ReflectFindingLine[] = order.map((id) => {
        const f = findings.get(id)!;
        return {
          subQuestionId: id,
          text: f.subQuestion.text,
          outcome: f.outcome,
          rowCount: rowCountOf(f),
          ...(f.reason ? { reason: f.reason } : {}),
          // #1140: what was missing and the nearest measure, for a result that was not found
          ...(f.outcome === 'not_answerable' && f.cannotAnswer?.missingConcepts?.length ? { missing: f.cannotAnswer.missingConcepts } : {}),
          ...(f.outcome === 'not_answerable' && f.nearest ? { nearest: f.nearest } : {}),
        };
      });
      const latest: ReflectLatestResult[] = ended.flatMap((r) => {
        const last = r.stepResults.filter((s) => r.resultData[s.stepId]).pop();
        const data = last ? r.resultData[last.stepId] : undefined;
        return data ? [{ subQuestionId: r.subQuestionId, columns: data.columns, rows: data.rows, rowCount: data.rowCount }] : [];
      });
      const decision = await reflect({
        brief,
        findings: lines,
        pending: left.map((sq) => ({ id: sq.id, text: sq.text, dependsOn: sq.dependsOn })),
        latest,
        remainingSubQuestions: remaining,
        afterSubQuestionIds: ended.map((r) => r.subQuestionId),
      });
      const reflection: ResearchReflection = {
        afterSubQuestionIds: ended.map((r) => r.subQuestionId),
        decision: decision.decision,
        reason: decision.reason,
      };
      reflections.push(reflection);
      if (decision.stopped) {
        stopWith(decision.stopped);
        break;
      }
      if (decision.fallback) {
        reflection.fallback = true;
        caveats.push('A review step between sub-questions failed; the research continued with its plan.');
      }
      const refused: string[] = [];
      // #1140: a planned sub-question asked without a result that was not found. A dropped one is not restated
      const restatedNow: string[] = [];
      for (const r of decision.restate ?? []) {
        const sq = left.find((s) => s.id === r.id);
        const text = (r.text ?? '').trim();
        if (!sq || !text) {
          refused.push(`restate:${r.id}:unknown`);
          continue;
        }
        if (decision.decision === 'drop' && decision.drop.includes(sq.id)) continue;
        const without = sq.dependsOn.filter((d) => findings.has(d) && findings.get(d)!.outcome !== 'answered');
        if (without.length === 0) {
          refused.push(`restate:${sq.id}:not_blocked`);
          continue;
        }
        const next: ResearchSubQuestion = { ...sq, text, dependsOn: sq.dependsOn.filter((d) => !without.includes(d)) };
        brief.subQuestions = brief.subQuestions.map((s) => (s.id === sq.id ? next : s));
        // Its text is now a reflection's, which reads result rows (#649)
        addedByReflection.add(sq.id);
        restated.push({ subQuestionId: sq.id, without });
        restatedNow.push(sq.id);
      }
      if (restatedNow.length) reflection.restated = restatedNow;
      if (decision.decision === 'stop') {
        reflectStop = true;
      } else if (decision.decision === 'drop') {
        const ids = new Set(left.map((s) => s.id));
        const out: string[] = [];
        for (const id of decision.drop) {
          if (!ids.has(id)) {
            refused.push(`drop:${id}:unknown`);
            continue;
          }
          out.push(id);
        }
        // A sub-question that needs a dropped one is dropped with it
        let changed = true;
        while (changed) {
          changed = false;
          for (const sq of pending()) {
            if (!out.includes(sq.id) && sq.dependsOn.some((d) => out.includes(d))) {
              out.push(sq.id);
              changed = true;
            }
          }
        }
        brief.subQuestions = brief.subQuestions.filter((s) => !out.includes(s.id));
        for (const id of out) dropped.push({ subQuestionId: id, reason: decision.reason });
        if (out.length) reflection.dropped = out;
      } else if (decision.decision === 'add') {
        const added: string[] = [];
        const substitutions: Array<{ subQuestionId: string; substitutesFor: string }> = [];
        for (const a of decision.add) {
          if (added.length >= remaining) {
            refused.push('add:maxSubQuestions');
            break;
          }
          // #1140: a replacement on another measure is recorded, or it is not made
          const targetId = (a.substitutesFor ?? '').trim();
          const target = targetId ? findings.get(targetId) : undefined;
          let substitution: Omit<SubstitutedMeasure, 'subQuestionId'> | null = null;
          if (targetId) {
            if (!target || target.outcome !== 'not_answerable') {
              refused.push(`add:substitute:${targetId}:unknown`);
              continue;
            }
            if (substituted.some((s) => s.substitutesFor === targetId && s.subQuestionId !== targetId)) {
              refused.push(`add:substitute:${targetId}:repeated`);
              continue;
            }
            const used = target.nearest ? target.nearest.what : cut(a.measure);
            if (!used) {
              refused.push(`add:substitute:${targetId}:no_measure`);
              continue;
            }
            substitution = {
              substitutesFor: targetId,
              asked: askedOf(target),
              used,
              ...(target.nearest ? { basis: target.nearest.basis } : {}),
              source: target.nearest ? 'nearest' : 'agent',
            };
          }
          const concepts: string[] = [];
          for (const name of [...new Set(a.concepts)]) {
            if (brief.concepts.some((c) => c.name === name)) {
              concepts.push(name);
              continue;
            }
            const fetched = deps.fetchConcept ? await deps.fetchConcept(name).catch(() => null) : null;
            if (fetched && fetched.name === name) {
              brief.concepts.push(fetched);
              if (fetched.status === 'none' && !brief.noData.includes(name)) brief.noData.push(name);
              concepts.push(name);
            } else {
              refused.push(`concept:${name}`);
            }
          }
          if (concepts.length === 0) {
            refused.push('add:no_known_concept');
            continue;
          }
          const ids = brief.subQuestions.map((s) => s.id);
          const id = nextSubQuestionId([...ids, ...findings.keys()]);
          // A replacement cannot wait for what will wait for it: neither would ever run
          const waiting = new Set(substitution ? [substitution.substitutesFor] : []);
          for (let grew = waiting.size > 0; grew; ) {
            grew = false;
            for (const s of pending()) {
              if (!waiting.has(s.id) && s.dependsOn.some((d) => waiting.has(d))) {
                waiting.add(s.id);
                grew = true;
              }
            }
          }
          const sq: ResearchSubQuestion = {
            id,
            text: a.text,
            purpose: a.purpose,
            dependsOn: a.dependsOn.filter((d) => ids.includes(d) && !dropped.some((x) => x.subQuestionId === d) && !waiting.has(d)),
            concepts,
          };
          if (substitution) {
            // The planned sub-questions that needed the result that was not found now need the replacement
            const from = substitution.substitutesFor;
            brief.subQuestions = brief.subQuestions.map((s) =>
              !findings.has(s.id) && s.dependsOn.includes(from) ? { ...s, dependsOn: [...new Set(s.dependsOn.map((d) => (d === from ? id : d)))] } : s,
            );
            substituted.push({ subQuestionId: id, ...substitution });
            substitutions.push({ subQuestionId: id, substitutesFor: from });
          }
          brief.subQuestions.push(sq);
          addedByReflection.add(id);
          added.push(id);
        }
        if (added.length) reflection.added = added;
        if (substitutions.length) reflection.substitutions = substitutions;
      }
      if (refused.length) {
        reflection.refused = refused;
        caveats.push(`Some changes a review step proposed were not made (${refused.length}).`);
      }
      if (budget.stopped) {
        stopWith(budget.stopped);
        break;
      }
    }

    // ── What is still planned when the loop stops ──
    for (const sq of pending()) {
      const raw = baseRaw(sq, FULL_QUERY_ROW_CAP);
      raw.reason = stoppedBy ? (stoppedBy as ResearchStop).cap : reflectStop ? 'enough_evidence' : 'dependency_not_run';
      record(raw);
      complete(raw);
    }

    const durationMs = Date.now() - started;
    const counts = [...findings.values()].reduce<Record<string, number>>((acc, f) => {
      acc[f.outcome] = (acc[f.outcome] ?? 0) + 1;
      return acc;
    }, {});
    logger.log(
      `Investigate ended: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')}, ` +
        `reflections=${reflections.length}, stopped=${stoppedBy ? (stoppedBy as ResearchStop).cap : 'no'}, ` +
        `queries=${budget.queries} llmCalls=${budget.llmCalls} in ${durationMs} ms`,
    );
    // #1140: a measure an investigation itself used in place of the one asked for, declared at `submit`
    for (const id of order) {
      const f = findings.get(id)!;
      if (f.outcome === 'answered' && f.substitution) {
        substituted.push({ subQuestionId: id, substitutesFor: id, asked: f.substitution.asked, used: f.substitution.used, ...(f.substitution.basis ? { basis: f.substitution.basis } : {}), source: 'agent' });
      }
    }
    return {
      research: {
        findingsRaw: order.map((id) => findings.get(id)!),
        located,
        reflections,
        brief,
        droppedSubQuestions: dropped,
        stoppedBy,
        substitutedMeasure: substituted,
        restatedSubQuestions: restated.filter((r) => brief.subQuestions.some((s) => s.id === r.subQuestionId)),
      },
      caveats: [...new Set(caveats)],
      durationMs,
    };
  };
}
