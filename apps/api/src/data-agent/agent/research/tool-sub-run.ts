import { Logger } from '@nestjs/common';
import { HumanMessage, SystemMessage, ToolMessage, type AIMessage, type BaseMessage } from '@langchain/core/messages';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import { isToolCallShapeError } from '../../../llm/tool-calling-errors';
import type { GroundingOptions } from '../../../ontologies/grounding/grounding.types';
import type { GroundingService } from '../../../ontologies/grounding/grounding.service';
import { ExecutedQueryRecorder, dialectOf } from '../executed-queries/recorder';
import type { ExecutedQuery } from '../executed-queries/types';
import { resolveGraphGuards, type DataAgentGraphDeps } from '../graph';
import { QUERY_ASSUMPTION } from '../nodes/router.node';
import { createVerifierNode } from '../nodes/verifier.node';
import { resolveGraphModels } from '../phase-models';
import type { DataAgentStateType } from '../state';
import type { CannotAnswerArtifact, GroundedStep, JoinPlanArtifact, PlanArtifact, QuerySpec, StepResult, VerificationReport } from '../types';
import { queryDatasetFields } from '../utils/dataset-queries';
import { applyUsedJoins } from '../utils/join-check';
import { buildRequirementsReport, checkRequirements, requirementsInText } from '../utils/question-requirements';
import { STATE_ROW_LIMIT } from '../utils/result-caveats';
import { buildColumnLabelIndex, describeResultColumns, storedRows } from '../utils/result-columns';
import { neededByStatements } from '../utils/source-changes';
import { buildStepResultEvent } from '../utils/step-result-event';
import { columnFormatsOf } from '../utils/column-formats';
import { extractTextContent } from '../utils/content-extractor';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { utcDay } from '../prompts/output-rules.prompt';
import { ResearchBudgetStopError, emitResearchActivity, runInSubQuestion, type BudgetCounter } from './budget';
import type { LocateResult } from './locate';
import { buildInvestigatePrompt, CALL_A_TOOL } from './prompts/investigate.prompt';
import { assemble, runSubQuestion, withTimeout, type SubRunDeps, type SubRunResult } from './sub-run';
import {
  createInvestigationBudget,
  createInvestigationTools,
  createWorkingPack,
  type AcceptedSubmit,
  type InvestigationConnection,
  type ToolCallRecord,
} from './tools';
import type { ResearchBrief, ResearchSubQuestion, SubQuestionInvestigation } from './types';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * One research sub-run in mode `tools` (#859; docs/specs/DATA_AGENT_RESEARCH.md
 * section 11): a bounded loop of model turns in which the model searches the
 * ontology again (`retrieve`), looks at small results (`probe_sql`) and ends
 * with `submit`. It gives the result shape of the pipeline (`runSubQuestion`),
 * so reflection, corroboration and the report read both alike.
 *
 * - Every call is counted for the sub-question, and every model call and
 *   statement for the run (`ResearchBudget`): the loop always ends.
 * - Only the statement of the accepted `submit` feeds the finding. Its result
 *   goes through the code checks of the Standard verifier; no model checks it.
 * - A model that cannot call tools: the sub-question runs the pipeline, and
 *   the result says so.
 *
 * Tool results are in prompts (and the LLM traces) only. Events, logs and the
 * record hold names, codes, counts and timings; a statement is in the executed
 * queries, as for every sub-run.
 */

const logger = new Logger('ResearchToolSubRun');

export const PIPELINE_FALLBACK_CAVEAT = 'The agent could not search again on this model; each sub-question was answered in one pass.';
export const NO_REASONING_CAVEAT = 'The model does not accept tools together with reasoning; this sub-question was investigated without reasoning.';
/** The accepted statement ran, and the check of its empty result did not finish. */
export const RESULT_NOT_CHECKED_CAVEAT = 'The filters of this empty result could not be checked.';

/** What a run learns about its tool-calling model, shared by its sub-questions. */
export interface ToolModelState {
  unavailable?: boolean;
  withoutReasoning?: boolean;
}

export interface ToolSubRunDeps extends SubRunDeps {
  grounding: Pick<GroundingService, 'buildContextPackForSubQuestion'>;
  groundingSettings?: GroundingOptions;
  brief: Pick<ResearchBrief, 'interpretation' | 'population' | 'timeScope' | 'periodSource'>;
  /** The connection of the sub-question's located datasets. */
  connection: InvestigationConnection;
  modelState?: ToolModelState;
}

type Bound = { invoke: (messages: BaseMessage[], options?: any) => Promise<unknown> };

/** A trace's tool calls without their arguments. */
const namesOnly = (response: any) => ({
  content: extractTextContent(response?.content),
  toolCalls: (response?.tool_calls ?? []).map((tc: any) => ({ name: tc.name, args: {} })),
  raw: response,
});

/** How the loop ended without an accepted submit. */
type Ending = { kind: 'stopped' } | { kind: 'tools_unavailable' } | { kind: 'budget' } | { kind: 'failed'; error: string };

/** Counts and codes of the calls of one sub-question. */
export function investigationOf(records: readonly ToolCallRecord[], toolCalls: number): SubQuestionInvestigation {
  const count = (tool: ToolCallRecord['tool']) => records.filter((r) => r.tool === tool).length;
  return {
    mode: 'tools',
    toolCalls,
    retrieves: count('retrieve'),
    probes: count('probe_sql'),
    submits: count('submit'),
    rejected: records.flatMap((r) => (r.tool === 'submit' && r.outcome !== 'accepted' ? [{ code: r.outcome }] : [])),
  };
}

/** The pipeline sub-run, recorded as what ran in place of the loop. */
export const pipelineInvestigation = (why: { fallback: 'pipeline' } | { crossSource: 'pipeline' }): SubQuestionInvestigation => ({
  mode: 'pipeline',
  toolCalls: 0,
  retrieves: 0,
  probes: 0,
  submits: 0,
  rejected: [],
  ...why,
});

/**
 * Investigates one located sub-question with the tool loop. Never throws: a
 * failure is returned in `error`.
 */
export async function runSubQuestionWithTools(subQuestion: ResearchSubQuestion, located: LocateResult, deps: ToolSubRunDeps): Promise<SubRunResult> {
  const started = Date.now();
  const counter: BudgetCounter = { queries: 0, llmCalls: 0 };
  const id = subQuestion.id;
  const base = deps.graph;
  const settings = deps.budget.limits.investigation;
  const modelState = deps.modelState ?? {};
  const { connection } = deps;
  // A call the signal gave up may still report after the sub-run ended: it belongs to nothing
  let ended = false;
  const emit: DataAgentGraphDeps['emit'] = (event) => {
    if (!ended) base.emit(event.subQuestionId === undefined ? { ...event, subQuestionId: id } : event);
  };
  const failed = (error: string) => assemble({}, error, null, false, counter, started, id);
  if (!located.pack) return failed('the sub-question has no context pack');
  if (!settings) return failed('the investigation has no settings');

  const asPipeline = async (): Promise<SubRunResult> => {
    modelState.unavailable = true;
    const result = await runSubQuestion(subQuestion, located, deps);
    return {
      ...result,
      llmCalls: result.llmCalls + counter.llmCalls,
      caveats: [...new Set([...result.caveats, PIPELINE_FALLBACK_CAVEAT])],
      investigation: pipelineInvestigation({ fallback: 'pipeline' }),
    };
  };
  const { model, withoutReasoning } = resolveGraphModels(base).researchInvestigateTools;
  if (modelState.unavailable || typeof model?.bindTools !== 'function') return asPipeline();

  const guards = resolveGraphGuards(base);
  const today = deps.run.today || utcDay();
  const tracer = deps.budget.wrapTracer(base.tracer, counter);
  const discoveryService = deps.budget.wrapDiscovery(base.discoveryService, counter);
  const denyPatterns = base.valueIndexDenyPatterns ?? DEFAULT_VALUE_INDEX_DENY_PATTERNS;
  const workingPack = createWorkingPack(located.pack);
  const budget = createInvestigationBudget(settings);
  const recorder = new ExecutedQueryRecorder(dialectOf(connection.databaseType), base.research?.queryIds);
  const at = connection.sourceKey ? { sourceKey: connection.sourceKey } : {};
  const records: ToolCallRecord[] = [];
  let accepted: AcceptedSubmit | null = null;
  /** The call that just ran, and the statement it sent. */
  let lastRecord: ToolCallRecord | null = null;
  let lastQuery: ExecutedQuery | null = null;
  let answerQuery: ExecutedQuery | null = null;

  const onFailure = (kind: 'answer' | 'exploration') => (failure: Parameters<NonNullable<Parameters<typeof createInvestigationTools>[0]['onFailure']>>[0]) =>
    base.sqlErrors?.record({ kind, engine: connection.databaseType, stepId: 1, subQuestionId: id, datasets: workingPack.pack.datasets }, [failure]);

  const tools = createInvestigationTools({
    ontologyId: base.ontologyId,
    grounding: deps.grounding,
    joinPathResolver: base.joinPathResolver,
    discoveryService,
    connection,
    groundingSettings: { ...(deps.groundingSettings ?? {}), databaseType: connection.databaseType, ...(base.sources ? { sources: base.sources } : {}) },
    workingPack,
    budget,
    researchBudget: deps.budget,
    probeRowCap: settings.probeRowCap,
    denyPatterns,
    ...(deps.signal ? { signal: deps.signal } : {}),
    onToolCall: (record) => {
      if (ended) return;
      records.push(record);
      lastRecord = record;
      reportStep(record);
    },
    onExecuted: (run, { purpose }) => {
      lastQuery = recorder.record({ kind: 'exploration', origin: 'model', purpose, ...at }, run);
    },
    onFailure: onFailure('exploration'),
    submit: {
      rowCap: deps.rowCap,
      guards,
      today,
      todayZone: deps.run.todayZone,
      // #962: a window the question did not state is never refused as `no_data_for_period`
      periodFromQuestion: deps.periodFromQuestion !== false && !deps.brief.periodSource,
      ...(base.sourceChanges
        ? {
            sourceChanges: ({ sql, datasets, relationships }, error) =>
              base.sourceChanges!.check({
                ...neededByStatements(
                  { contextPack: workingPack.pack, databaseType: connection.databaseType, ...(base.sources ? { sources: base.sources } : {}) },
                  [{ sql, datasetsUsed: datasets, relationshipsUsed: relationships }],
                ),
                ...(error ? { error } : {}),
              }),
          }
        : {}),
      onExecuted: (run) => {
        lastQuery = recorder.record({ kind: 'answer', origin: 'model', stepId: 1, ...at }, run);
      },
      onProbeExecuted: (run) => void recorder.record({ kind: 'probe', origin: 'code', stepId: 1, ...at }, run),
      onFailure: onFailure('answer'),
      onAccepted: (submit) => {
        accepted = submit;
      },
    },
  });
  const toolsByName = new Map(tools.map((t) => [t.name, t]));

  /** One line per step for the reader: codes and counts. */
  function reportStep(record: ToolCallRecord): void {
    const say = (kind: Parameters<typeof emitResearchActivity>[3], detail: Record<string, unknown>) =>
      emitResearchActivity(base.tracer, id, 'research_investigate', kind, detail);
    if (record.tool === 'retrieve') say('retrieve_done', { datasetsAdded: record.datasetsAdded.length });
    else if (record.tool === 'probe_sql') say('probe_done', { rowCount: record.rowCount });
    else say('submit_checked', { accepted: record.outcome === 'accepted', ...(record.outcome === 'accepted' ? {} : { code: record.outcome }) });
  }

  /** Runs one tool call: the text for the model, and the trace entry (codes, never arguments). */
  async function runCall(call: { name: string; args?: unknown }): Promise<{ text: string; entry: { name: string; args: Record<string, unknown> } }> {
    lastRecord = null;
    lastQuery = null;
    const tool = toolsByName.get(call.name);
    const name = tool ? call.name : 'unknown';
    const before = budget.toolCalls;
    emit({ type: 'tool_start', phase: 'research_investigate', name, args: {} });
    let text: string;
    let outcome = 'invalid_input';
    if (!tool) {
      outcome = 'unknown_tool';
      text = 'unknown tool; use retrieve, probe_sql or submit';
    } else {
      try {
        text = String(await tool.invoke((call.args ?? {}) as never));
      } catch {
        // Refused by the tool's schema. The error text could echo input, so it is not passed on
        text = `invalid input for ${call.name}; check the argument limits in the tool description`;
      }
    }
    const record = lastRecord as ToolCallRecord | null;
    if (record) outcome = record.outcome;
    // Every call counts, one that did nothing too: a loop of refused calls ends
    if (budget.toolCalls === before) budget.tryUse('submit');

    const query = lastQuery as ExecutedQuery | null;
    if (query) {
      if (record?.tool === 'submit' && record.outcome === 'accepted') answerQuery = query;
      else if (query.kind === 'answer') recorder.relabel(query.id, 'exploration');
      // The statement that ran, so the Insights panel fills live
      const executedQuery: ExecutedQuery = { ...query, subQuestionId: id };
      emit({ type: 'tool_end', phase: 'research_investigate', name: 'query_database', result: `${query.rowCount ?? 0} rows returned`, queryId: query.id, executedQuery });
    }
    emit({ type: 'tool_end', phase: 'research_investigate', name, outcome, result: outcome });
    return {
      text,
      entry: { name, args: { outcome, used: budget.toolCalls, max: budget.maxToolCalls, ...(record ? { durationMs: record.durationMs } : {}) } },
    };
  }

  let tokensUsed = { prompt: 0, completion: 0, total: 0 };
  const caveats: string[] = [];

  /** The loop; null once a submit was accepted. */
  async function investigate(): Promise<Ending | null> {
    let noReasoning = !!modelState.withoutReasoning && !!withoutReasoning?.bindTools;
    let bound = (noReasoning ? withoutReasoning!.bindTools!(tools) : model.bindTools!(tools)) as Bound;
    const messages: BaseMessage[] = [
      new SystemMessage(
        buildInvestigatePrompt({
          subQuestion,
          brief: deps.brief,
          pack: workingPack.pack,
          databaseType: connection.databaseType,
          limits: { toolCalls: budget.maxToolCalls, probes: budget.maxProbes },
          today,
          todayKind: deps.run.todayKind,
          ...(deps.conversationContext ? { conversationContext: deps.conversationContext } : {}),
          ...(deps.dependencyContext ? { dependencyContext: deps.dependencyContext } : {}),
          preferences: deps.run.userPreferences,
        }),
      ),
      new HumanMessage(subQuestion.text),
    ];
    let turns = 0;
    let reminded = false;
    while (budget.toolCalls < budget.maxToolCalls) {
      if (deps.budget.stopped || deps.signal?.aborted) return { kind: 'stopped' };
      let response: AIMessage;
      let turnTrace: { toolCalls?: Array<{ name: string; args: Record<string, unknown> }> };
      try {
        const traced = await tracer.trace<AIMessage>(
          { phase: 'research_investigate', purpose: 'research_investigate', structuredOutput: false, ...(noReasoning ? { reasoningEffort: 'none' } : {}) },
          messages,
          (options) => bound.invoke(messages, options) as Promise<AIMessage>,
          namesOnly,
        );
        response = traced.response;
        turnTrace = traced.trace;
      } catch (error) {
        if (error instanceof ResearchBudgetStopError || deps.budget.stopped) return { kind: 'stopped' };
        if (turns === 0 && isToolCallShapeError(error)) {
          // Tools refused together with the reasoning effort (#848): once more without one
          if (!noReasoning && withoutReasoning?.bindTools) {
            noReasoning = true;
            bound = withoutReasoning.bindTools(tools) as Bound;
            continue;
          }
          return { kind: 'tools_unavailable' };
        }
        logger.warn(`Investigation of ${id} ended for ontology ${base.ontologyId}: a model call failed (${error instanceof Error ? error.constructor.name : 'error'})`);
        return { kind: 'failed', error: traceErrorText(error) };
      }
      turns += 1;
      if (turns === 1 && noReasoning) {
        modelState.withoutReasoning = true;
        caveats.push(NO_REASONING_CAVEAT);
      }
      tokensUsed = mergeTokenUsage(tokensUsed, extractTokenUsage(response));
      messages.push(response);

      const calls = response.tool_calls ?? [];
      if (calls.length === 0) {
        if (reminded) return { kind: 'failed', error: 'no_tool_call' };
        reminded = true;
        messages.push(new HumanMessage(CALL_A_TOOL));
        continue;
      }
      const entries: Array<{ name: string; args: Record<string, unknown> }> = [];
      turnTrace.toolCalls = entries;
      for (const [i, call] of calls.entries()) {
        const { text, entry } = await runCall(call);
        entries.push(entry);
        // The answer is there: the other calls of the turn are not run
        if (accepted) return null;
        messages.push(new ToolMessage({ content: text, tool_call_id: call.id ?? `investigate_call_${turns}_${i}`, name: call.name }));
      }
    }
    return { kind: 'budget' };
  }

  let ending: Ending | null;
  try {
    ending = await runInSubQuestion(id, investigate);
  } catch (error) {
    ending = { kind: 'failed', error: traceErrorText(error) };
  }
  if (ending?.kind === 'tools_unavailable') {
    ended = true;
    return asPipeline();
  }

  const investigation = investigationOf(records, budget.toolCalls);
  const state: Partial<DataAgentStateType> = {
    tokensUsed,
    executedQueries: recorder.list(),
    contextPack: workingPack.pack,
    databaseType: connection.databaseType,
    ...(base.sources ? { sources: base.sources } : {}),
  };
  let error: string | null = null;
  const submit = accepted as AcceptedSubmit | null;
  if (submit?.kind === 'statement') {
    try {
      await runInSubQuestion(id, async () => {
        Object.assign(state, stateOfStatement(subQuestion, submit, deps, state.contextPack!, answerQuery));
        const formats = state.stepResults![0].columns?.map((c) => c.format ?? null);
        emit(buildStepResultEvent(1, state.resultData![1], formats));
        // The code checks of the Standard verifier: a simple plan calls no model and no sandbox
        const verify = createVerifierNode(null, null as never, emit, tracer, null, guards.metricConformance?.enabled === true);
        Object.assign(state, await verify(state as DataAgentStateType));
        state.tokensUsed = tokensUsed;
        state.verificationReport = withLoopChecks(state.verificationReport!, submit);
      });
    } catch (err) {
      // Rows without their checks are no finding
      Object.assign(state, { stepResults: [], resultData: {}, querySpecs: [] });
      error = `the checks of the result failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (submit.checks.emptyResult === 'inconclusive' && !submit.emptyResultProbe) caveats.push(RESULT_NOT_CHECKED_CAVEAT);
  } else if (submit?.kind === 'refused') {
    state.cannotAnswer = submit.cannotAnswer;
  } else if (submit) {
    state.cannotAnswer = refusalOf(submit);
    state.plan = planOf(subQuestion, [], [], submit.assumptions);
  } else if (ending?.kind === 'budget') {
    state.cannotAnswer = {
      reason: 'tool_budget_exhausted',
      detail: `The agent used its ${budget.maxToolCalls} tool calls for this sub-question without a statement that passed its checks.`,
    };
  } else if (ending?.kind === 'failed') {
    error = ending.error;
  }
  ended = true;

  const stoppedBy = ending?.kind === 'stopped' ? (deps.budget.stopped ?? deps.budget.check('llm_call')) : null;
  const result = assemble(state, error, stoppedBy, false, counter, started, id);
  if (state.cannotAnswer?.detail) caveats.push(state.cannotAnswer.detail);
  // #1140: a measure used in place of the one asked for, only with a result
  const substitution = submit?.kind === 'statement' && !error ? submit.substitution : undefined;
  return withTimeout(
    { ...result, caveats: [...new Set([...result.caveats, ...caveats])], investigation, pack: workingPack.pack, exploration: records, ...(substitution ? { substitution } : {}) },
    base.tracer,
    id,
  );
}

// ─── The state of an accepted submit ───

function refusalOf(submit: Extract<AcceptedSubmit, { kind: 'cannot_answer' }>): CannotAnswerArtifact {
  const missing = submit.missing;
  return {
    reason: submit.reason,
    ...(missing.length > 0 ? { missingConcepts: missing, detail: `Not found for this sub-question: ${missing.join(', ')}.` } : {}),
    // #1140: what the data has in its place, as the investigation named it
    ...(submit.nearest ? { nearest: submit.nearest } : {}),
  };
}

function planOf(subQuestion: ResearchSubQuestion, datasets: string[], groupBy: string[], assumptions: string[]): PlanArtifact {
  return {
    complexity: 'simple',
    intent: subQuestion.text,
    metrics: [],
    dimensions: groupBy,
    timeWindow: null,
    filters: [],
    grain: groupBy.length > 0 ? `per ${groupBy.join(', ')}` : 'total',
    ambiguities: assumptions.map((assumption) => ({ question: QUERY_ASSUMPTION, assumption })),
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: 'medium',
    steps: [{ id: 1, description: subQuestion.text, strategy: 'sql', dependsOn: [], datasets, expectedOutput: '', chartType: null }],
  } as PlanArtifact;
}

/** The artifacts a pipeline sub-run leaves for its one statement: plan, join plan, query, result, requirements. */
function stateOfStatement(
  subQuestion: ResearchSubQuestion,
  submit: Extract<AcceptedSubmit, { kind: 'statement' }>,
  deps: ToolSubRunDeps,
  pack: NonNullable<LocateResult['pack']>,
  query: ExecutedQuery | null,
): Partial<DataAgentStateType> {
  const { connection } = deps;
  const { sql, datasets, relationships, answer, result } = submit;
  const { fanOut, groupByColumns } = answer;
  const at = connection.sourceKey ? { sourceKey: connection.sourceKey } : {};
  const step: GroundedStep = {
    stepId: 1,
    strategy: 'sql',
    datasets,
    bridgeDatasets: [],
    status: datasets.length > 1 ? 'ok' : 'single',
    tree: { datasets, bridgeDatasets: [], edges: pack.relationships.filter((e) => relationships.includes(e.relationshipName)) } as GroundedStep['tree'],
    alternatives: [],
    droppedDatasets: [],
    warnings: [],
    relationshipsUsed: relationships,
    joinCheckSource: 'parsed_sql',
    ...at,
    fanOut: { classification: fanOut.classification, measureDatasets: fanOut.measureDatasets, reasons: fanOut.reasons },
  };
  const spec: QuerySpec = {
    stepId: 1,
    description: subQuestion.text,
    fullSql: sql,
    expectedColumns: result.columns,
    notes: submit.assumptions.join('; '),
    relationshipsUsed: relationships,
    datasetsUsed: datasets,
    measureDatasets: fanOut.measureDatasets,
    groupByColumns,
    dryRunPassed: true,
  };
  const joinPlan: JoinPlanArtifact = {
    version: 2,
    relevantDatasets: pack.datasets
      .filter((d) => datasets.includes(d.name))
      .map((d) => ({ name: d.name, description: d.description ?? '', source: d.source, yaml: d.yaml, ...queryDatasetFields(d), ...at })),
    joinPaths: [],
    notes: '',
    steps: [step],
    warnings: [],
  };
  const rows = result.rows.slice(0, STATE_ROW_LIMIT);
  const stepResult: StepResult = {
    stepId: 1,
    description: subQuestion.text,
    strategy: 'sql',
    executedAt: query?.executedAt ?? new Date().toISOString(),
    ...(query ? { queryId: query.id } : {}),
    ...at,
    sqlResult: {
      rowCount: result.rowCount,
      columns: result.columns,
      data: [
        result.columns.join(' | '),
        result.columns.map(() => '---').join(' | '),
        ...rows.map((row) => row.map((v) => (v === null || v === undefined ? 'NULL' : String(v))).join(' | ')),
      ].join('\n'),
      rowCap: deps.rowCap,
      truncated: result.truncated,
      rows: storedRows(result.rows, STATE_ROW_LIMIT),
    },
    columns: describeResultColumns(
      result.columns,
      result.rows,
      buildColumnLabelIndex(pack.datasets),
      columnFormatsOf({
        columns: result.columns,
        rows: result.rows,
        sql,
        databaseType: connection.databaseType,
        ...(deps.graph.modelFormats
          ? { formatOfColumn: deps.graph.modelFormats.formatOfColumn(connection.sourceKey), formatOfMetric: deps.graph.modelFormats.formatOfMetric }
          : {}),
        onError: (errorKind) => logger.warn(`column_formats_failed subQuestion=${subQuestion.id} errorKind=${errorKind}`),
      }),
    ),
    ...(submit.emptyResultProbe ? { emptyResultProbe: submit.emptyResultProbe } : {}),
    ...(submit.periodCoverage ? { periodCoverage: submit.periodCoverage } : {}),
  };
  const requirements = requirementsInText(subQuestion.text);
  return {
    plan: planOf(subQuestion, datasets, groupByColumns, submit.assumptions),
    querySpecs: [spec],
    joinPlan: applyUsedJoins(joinPlan, [spec]),
    stepResults: [stepResult],
    resultData: { 1: { columns: result.columns, rows: result.rows, rowCount: result.rowCount, truncated: result.truncated === true } },
    requirementsReport: buildRequirementsReport(requirements, checkRequirements(requirements.requirements, [sql], pack), false),
    revisionCount: 0,
  };
}

/** Adds what could not be checked before the statement ran: such a result is never `passed`. */
function withLoopChecks(report: VerificationReport, submit: Extract<AcceptedSubmit, { kind: 'statement' }>): VerificationReport {
  const unchecked: VerificationReport['checks'] = [];
  const add = (name: string, message: string) => unchecked.push({ name, passed: false, outcome: 'not_checked', source: 'code', stepId: 1, message: `Step 1: ${message}` });
  if (submit.checks.joins === 'inconclusive') add('declared_joins', 'The joins of the statement could not be read from it.');
  if (submit.checks.fanOut === 'inconclusive') add('fan_out', 'Whether a join repeats the rows of a measure could not be read from the statement.');
  if (submit.checks.emptyResult === 'inconclusive' && !submit.emptyResultProbe) add('empty_result_probe', RESULT_NOT_CHECKED_CAVEAT);
  if (unchecked.length === 0) return report;
  const checks = [...report.checks, ...unchecked];
  return report.status === 'passed' ? { ...report, status: 'inconclusive', passed: false, checks } : { ...report, checks };
}
