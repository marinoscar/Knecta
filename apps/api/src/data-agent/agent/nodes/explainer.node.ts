import { SystemMessage, HumanMessage, BaseMessage } from '@langchain/core/messages';
import { Logger } from '@nestjs/common';
import { DataAgentStateType } from '../state';
import { ExplainerOutput, AnswerCheckMetadata } from '../types';
import { EmitFn } from '../graph';
import { buildExplainerPrompt, buildConversationalPrompt, buildNumberFormatsSection } from '../prompts/explainer.prompt';
import { SandboxService } from '../../../sandbox/sandbox.service';
import { extractTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { extractTextContent } from '../utils/content-extractor';
import { bindWebSearch, offersWebSearch } from '../tools';
import { buildResultCaveats, buildAnswerCheckCaveats, businessTermsCaveats, joinCheckCaveats, metricConformanceCaveats, outputLimitCaveats, sourceChangesCaveats, sqlAnalysisReasonText } from '../utils/result-caveats';
import { answeringPlan, answeringSteps, databaseTypeOfStep } from '../utils/step-engine';
import { isSourceRefusal } from '../utils/source-routing';
import { SOURCE_CHANGED, sourceChangedText, type SourceChangeGuard } from '../utils/source-changes';
import { buildDataLineage } from '../sql/sql-lineage';
import { tableRef } from '../../../common/sql/sql-analysis';
import { buildEvidence, conformanceEvidenceCheck, executedStatements, metricConformanceOutcome, metricsInReach, metricUsage } from '../evidence/build-evidence';
import { METRIC_CONFORMANCE_CHECK } from '../verification/metric-conformance-check';
import type { MetricConformanceOutcome } from '../evidence/types';
import { detectVerifiedQueryUsed } from '../utils/verified-query-label';
import { answerHasNoData, coverageOfSteps, noDataSentences, noDataStatement, periodCoverageCaveats } from '../utils/period-coverage';
import { modelUnavailableSentence } from '../../../llm/anthropic-chat';
import { SQL_GENERATION_FAILED } from './sql-builder.node';
import { buildNoMatchingDataAnswer, conceptCoverageCaveats, NO_DATA_YET, NO_MATCHING_DATA } from '../utils/concept-coverage';
import {
  buildInformationPrompt,
  INFORMATION_CAVEAT,
  INFORMATION_NARRATIVE,
  informationLineage,
  informationNoMatchingData,
  informationPackIsEmpty,
} from '../utils/information';
import { READ_ONLY, READ_ONLY_ANSWER } from '../utils/write-request';
import { buildRowFallbackAnswer, checkAnswerNumbers } from '../utils/answer-numbers';
import { leftOutSentences } from '../partial-answer/partial-answer';
import { buildLeftOutAnswerSection } from '../partial-answer/partial-answer.prompt';
import { buildAnswerRewritePrompt } from '../prompts/answer-rewrite.prompt';
import { traceErrorText } from '../../../llm/credential-redaction';

const logger = new Logger('DataAgentExplainer');

/** Explainer options from the answer-time guards (epic #166). */
export interface ExplainerGuardOptions {
  /** `dataAgent.guards.answerNumbers.enabled` (DA3.4): check the answer's numbers against the rows */
  answerNumbers?: boolean;
  /** `dataAgent.guards.metricConformance.enabled` (DA4.4): detection only; caveat and `metadata.guards.metricConformance` */
  metricConformance?: boolean;
  /** `dataAgent.evidence.inPrompt` (DA4.4): the "Definitions used" block in the data-answer prompt */
  evidenceInPrompt?: boolean;
  /** Source changes guard (OD.17), for the refusal's caveat; absent when it is off */
  sourceChanges?: SourceChangeGuard | null;
}

export function createExplainerNode(
  llm: any,
  sandboxService: SandboxService,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
  guardOptions: ExplainerGuardOptions = {},
) {
  // Bind web search (server-side) once at node creation time.
  const invoker = bindWebSearch(llm, webSearchTool);

  // Write the narrative token by token: each text delta is sent as a
  // `message_chunk` event. If the model has no stream interface, or the stream
  // fails mid-way, fall back to one `invoke`; the caller then emits the full
  // `text` event, which replaces any partial text on the client.
  const writeNarrative = async (
    purpose: string,
    messages: BaseMessage[],
    model: any = invoker,
  ): Promise<{ narrative: string; tokens: { prompt: number; completion: number; total: number }; cutCaveats: string[] }> => {
    if (typeof model.stream === 'function') {
      try {
        const { response, text, trace } = await tracer.traceStream(
          { phase: 'explainer', purpose, structuredOutput: false },
          messages,
          // DA5.1: the attempt's abort signal when a call time limit applies
          (o?: { signal?: AbortSignal }) => (o?.signal ? model.stream(messages, { signal: o.signal }) : model.stream(messages)),
          (delta) => emit({ type: 'message_chunk', content: delta }),
        );
        return { narrative: text, tokens: extractTokenUsage(response), cutCaveats: outputLimitCaveats(trace) };
      } catch {
        // Recorded as an error trace by the tracer; fall through to invoke.
      }
    }
    const { response, trace } = await tracer.trace<any>(
      { phase: 'explainer', purpose, structuredOutput: false },
      messages,
      (options) => model.invoke(messages, options),
    );
    return { narrative: extractTextContent(response.content), tokens: extractTokenUsage(response), cutCaveats: outputLimitCaveats(trace) };
  };

  // The data steps with their full structured rows (up to the 500-row cap, not the 100-row state text)
  const dataStepsOf = (state: DataAgentStateType) => {
    const resultData = state.resultData ?? {};
    return (state.stepResults ?? [])
      // #649: a result that only feeds a combine is not the answer
      .filter((r) => resultData[r.stepId] && r.partOf === undefined)
      .map((r) => ({ stepId: r.stepId, description: r.description, data: resultData[r.stepId] }));
  };

  /**
   * Answer numbers check (DA3.4, #171). On `fail`: one non-streamed rewrite
   * (purpose `narrative_rewrite`) from the rows only, checked again; if it
   * fails again or errors, the outcome is `fallback` and the caller replaces
   * the text with the rows. One INFO log line with counts only.
   */
  const checkAndRepairAnswer = async (
    state: DataAgentStateType,
    narrative: string,
    resultCaveats: string[],
  ): Promise<{
    narrative: string;
    answerCheck: AnswerCheckMetadata;
    tokens: { prompt: number; completion: number; total: number };
    /** Set when the text was replaced: whether the rewrite was cut (the rows never are) */
    cutCaveats?: string[];
  }> => {
    const tokens = { prompt: 0, completion: 0, total: 0 };
    const steps = dataStepsOf(state);
    const checkInput = {
      steps: steps.map((s) => s.data),
      question: state.userQuestion,
      sql: [
        ...(state.querySpecs ?? []).map((q) => q.fullSql ?? ''),
        ...(state.stepResults ?? []).map((r) => r.repairedSql ?? ''),
      ],
      caveats: resultCaveats,
      supportedText: (state.stepResults ?? []).map((r) => r.pythonResult?.stdout ?? ''),
    };
    const first = checkAnswerNumbers({ ...checkInput, answer: narrative });
    let answerCheck: AnswerCheckMetadata;
    let accepted = narrative;
    let cutCaveats: string[] | undefined;

    if (first.outcome !== 'fail') {
      answerCheck = { outcome: first.outcome, cited: first.cited, supported: first.supported };
    } else {
      let rewritten: string | null = null;
      try {
        const messages = [
          new SystemMessage(
            buildAnswerRewritePrompt(
              state.userQuestion,
              state.plan!,
              steps,
              resultCaveats,
              // NF.8: the rewrite writes its numbers as the first answer was told to
              buildNumberFormatsSection(answeringSteps(state.stepResults ?? [])),
            ),
          ),
          new HumanMessage('Provide the answer.'),
        ];
        const { response, trace } = await tracer.trace<any>(
          { phase: 'explainer', purpose: 'narrative_rewrite', structuredOutput: false },
          messages,
          (options) => llm.invoke(messages, options),
        );
        const usage = extractTokenUsage(response);
        tokens.prompt += usage.prompt;
        tokens.completion += usage.completion;
        tokens.total += usage.total;
        rewritten = extractTextContent(response.content);
        cutCaveats = outputLimitCaveats(trace);
      } catch {
        // Recorded as an error trace by the tracer; the rows are the answer
        rewritten = null;
      }
      const second = rewritten ? checkAnswerNumbers({ ...checkInput, answer: rewritten }) : null;
      if (rewritten && second && second.outcome !== 'fail') {
        accepted = rewritten;
        answerCheck = { outcome: 'rewritten', cited: second.cited, supported: second.supported };
      } else {
        cutCaveats = [];
        answerCheck = {
          outcome: 'fallback',
          cited: second?.cited ?? first.cited,
          supported: second?.supported ?? first.supported,
        };
      }
    }

    // Counts only: never the answer, the question or a value
    logger.log(
      `answer_check outcome=${answerCheck.outcome} cited=${answerCheck.cited} supported=${answerCheck.supported} messageId=${state.messageId}`,
    );
    return { narrative: accepted, answerCheck, tokens, ...(cutCaveats ? { cutCaveats } : {}) };
  };

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'explainer', description: 'Synthesizing answer' });

    try {
      // Handle "cannot answer" — Navigator determined ontology can't support the query
      if (state.cannotAnswer?.reason === SQL_GENERATION_FAILED) {
        // SQL Builder could not produce a query (after its retry). No query was run.
        const unavailable = modelUnavailableSentence(state.cannotAnswer.detail);
        const narrative =
          'I could not generate a query for this question, so no data was queried and I have no answer to give.\n\n' +
          (unavailable ??
            '**Suggestion**: Try asking again, or rephrase the question with the specific measures, filters and time range you need.');
        const output: ExplainerOutput = {
          narrative,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: ['No query could be generated for this question; no data was queried.'],
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: narrative });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          currentPhase: 'explainer',
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // Write request (DA6.12): one sentence written in code, no LLM call and nothing else
      if (state.cannotAnswer?.reason === READ_ONLY) {
        const output: ExplainerOutput = {
          narrative: READ_ONLY_ANSWER,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: [],
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: output.narrative });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          currentPhase: 'explainer',
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // Source changes guard (OD.17): written in code, no LLM call; the caveat is added with the guard's outcome
      if (state.cannotAnswer?.reason === SOURCE_CHANGED) {
        const narrative = state.cannotAnswer.detail ?? sourceChangedText([]);
        const output: ExplainerOutput = {
          narrative,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: sourceChangesCaveats(guardOptions.sourceChanges?.outcome()),
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: narrative });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          currentPhase: 'explainer',
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // Several connections (#649): the reason is written in code, no LLM call
      if (state.cannotAnswer && isSourceRefusal(state.cannotAnswer)) {
        const why = state.cannotAnswer.detail ?? state.cannotAnswer.reason;
        const narrative = `I cannot answer this question.\n\n${why}`;
        const output: ExplainerOutput = {
          narrative,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: [why],
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: narrative });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          currentPhase: 'explainer',
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // Information (DA3.6) with nothing in the pack to describe: the
      // no_matching_data refusal below (normally decided by the router or Planner).
      const informationRefusal =
        !state.cannotAnswer && state.plan?.complexity === 'information' && informationPackIsEmpty(state.contextPack)
          ? informationNoMatchingData(state.contextPack)
          : null;

      // Concept coverage (DA3.1): the ontology has no term for a measure or an
      // entity of the question, or (BO.13, no_data_yet) the business model
      // defines it but no data is mapped to it yet. Written in code, no LLM call.
      if (state.cannotAnswer?.reason === NO_MATCHING_DATA || state.cannotAnswer?.reason === NO_DATA_YET || informationRefusal) {
        const { narrative, caveats } = buildNoMatchingDataAnswer(state.cannotAnswer ?? informationRefusal!, state.contextPack);
        const output: ExplainerOutput = {
          narrative,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats,
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: narrative });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          ...(informationRefusal ? { cannotAnswer: informationRefusal } : {}),
          currentPhase: 'explainer',
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      if (state.cannotAnswer) {
        const ca = state.cannotAnswer;
        const availableList = ca.availableDatasets?.length
          ? `\n\nAvailable datasets in this ontology:\n${ca.availableDatasets.map((d) => `- ${d}`).join('\n')}`
          : '';
        const narrative = `I cannot answer this question with the current ontology.\n\n**Reason**: ${ca.reason}${availableList}\n\n**Suggestion**: Consider adding more tables to your semantic model that contain the data needed for this analysis.`;
        const output: ExplainerOutput = {
          narrative,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: [ca.reason],
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: narrative });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          currentPhase: 'explainer',
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // Information (DA3.6): one streamed call whose prompt is built in code
      // from the context pack only. No SQL, no Executor, no Verifier, no web
      // search: the answer comes from the ontology's definitions.
      if (state.plan?.complexity === 'information') {
        const prompt = buildInformationPrompt({
          userQuestion: state.userQuestion,
          pack: state.contextPack,
          conversationContext: state.conversationContext,
        });
        const messages = [new SystemMessage(prompt), new HumanMessage('Provide the answer.')];
        const { narrative, tokens: nodeTokens, cutCaveats } = await writeNarrative(INFORMATION_NARRATIVE, messages, llm);
        const output: ExplainerOutput = {
          narrative,
          dataLineage: informationLineage(state.contextPack),
          caveats: [
            ...conceptCoverageCaveats(state.conceptCoverage),
            ...businessTermsCaveats(state.contextPack?.warnings),
            INFORMATION_CAVEAT,
            ...cutCaveats,
          ],
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: narrative });
        emit({ type: 'token_update', phase: 'explainer', tokensUsed: nodeTokens });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          currentPhase: 'explainer',
          tokensUsed: nodeTokens,
        };
      }

      // Handle "conversational" — answer directly without data
      if (state.plan?.complexity === 'conversational') {
        const conversationalPrompt = buildConversationalPrompt(
          state.userQuestion,
          state.plan,
          state.conversationContext,
          state.relevantDatasetDetails,
          state.userPreferences,
          offersWebSearch(webSearchTool),
        );
        const messages = [
          new SystemMessage(conversationalPrompt),
          new HumanMessage('Provide the answer.'),
        ];
        const { narrative, tokens: nodeTokens, cutCaveats } = await writeNarrative('conversational_narrative', messages);
        const output: ExplainerOutput = {
          narrative,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: cutCaveats,
          charts: [],
        };
        emit({ type: 'phase_artifact', phase: 'explainer', artifact: output });
        emit({ type: 'text', content: narrative });
        emit({ type: 'token_update', phase: 'explainer', tokensUsed: nodeTokens });
        emit({ type: 'phase_complete', phase: 'explainer' });
        return {
          explainerOutput: output,
          currentPhase: 'explainer',
          tokensUsed: nodeTokens,
        };
      }

      const plan = state.plan!;
      const stepResults = state.stepResults || [];
      const verificationReport = state.verificationReport;
      const joinPlan = state.joinPlan;

      // Period coverage (#855): that the data has nothing for the period is said in code, first
      const coverage = coverageOfSteps(stepResults);
      const noDataText = noDataStatement(coverage);
      const noData = noDataText ? noDataSentences(coverage) : [];

      // Left out of the answer (BF.6, mode `on` only): said in code, before everything else
      const leftOut = leftOutSentences(state.partialAnswer);
      const saidFirst = [...leftOut, ...(noDataText ? [noDataText] : [])].join('\n\n');

      // What was changed or not checked (repair, verification status, truncation)
      const resultCaveats = [
        ...buildResultCaveats(stepResults, verificationReport, state.routing, state.requirementsReport),
        // Join check on the declaration alone (DA4.3): the statement could not be analysed
        ...joinCheckCaveats(joinPlan),
        ...periodCoverageCaveats(coverage, answerHasNoData(stepResults, state.querySpecs)).filter((c) => !noData.includes(c)),
        ...conceptCoverageCaveats(state.conceptCoverage),
        // Business layer failures (BO.13): the layer could not be read or was trimmed
        ...businessTermsCaveats(state.contextPack?.warnings),
      ];

      // "Definitions used" (DA4.4): only with dataAgent.evidence.inPrompt; off, the prompt is unchanged
      const definitionsUsed = guardOptions.evidenceInPrompt
        ? metricUsage(
            executedStatements(stepResults, state.querySpecs).map((s) => s.sql),
            metricsInReach(state.contextPack?.metrics, state.sources ? state.joinPlan : null).map((m) => ({ name: m.name, expression: m.expression })),
          )
        : [];

      const prompt = buildExplainerPrompt(
        state.userQuestion,
        answeringPlan(plan),
        answeringSteps(stepResults),
        verificationReport,
        state.conversationContext,
        state.userPreferences,
        offersWebSearch(webSearchTool),
        resultCaveats,
        definitionsUsed,
        noDataText ?? undefined,
      ) + buildLeftOutAnswerSection(state.partialAnswer);

      // Get narrative from LLM
      const messages = [
        new SystemMessage(prompt),
        new HumanMessage('Provide the answer.'),
      ];
      if (saidFirst) emit({ type: 'message_chunk', content: `${saidFirst}\n\n` });
      const streamed = await writeNarrative('narrative', messages);
      let narrative = streamed.narrative;
      let nodeTokens = streamed.tokens;
      let cutCaveats = streamed.cutCaveats;

      // Answer numbers check (DA3.4): after the stream, so time to first text is unchanged
      let answerCheck: AnswerCheckMetadata | undefined;
      if (guardOptions.answerNumbers) {
        const checked = await checkAndRepairAnswer(state, narrative, resultCaveats);
        narrative = checked.narrative;
        answerCheck = checked.answerCheck;
        cutCaveats = checked.cutCaveats ?? cutCaveats;
        nodeTokens = {
          prompt: nodeTokens.prompt + checked.tokens.prompt,
          completion: nodeTokens.completion + checked.tokens.completion,
          total: nodeTokens.total + checked.tokens.total,
        };
      }

      // Collect charts from all step results
      const charts: string[] = [];
      for (const result of stepResults) {
        if (result.pythonResult?.charts) {
          charts.push(...result.pythonResult.charts);
        }
      }

      // Data lineage (DA4.3): from the SQL that ran (after any repair); the plan when a statement cannot be analysed
      const { lineage: dataLineage, unanalysed } = buildDataLineage({
        plan,
        stepResults,
        querySpecs: state.querySpecs,
        joinPlan,
        packDatasets: state.contextPack?.datasets?.map(tableRef),
        databaseType: state.databaseType,
        ...(state.sources ? { databaseTypeOf: (stepId: number) => databaseTypeOfStep(state, stepId) } : {}),
      });

      // Build caveats
      const caveats: string[] = [...leftOut, ...noData, ...resultCaveats, ...buildAnswerCheckCaveats(answerCheck), ...cutCaveats];
      for (const ambiguity of plan.ambiguities) {
        caveats.push(`Assumption: ${ambiguity.assumption}`);
      }
      // Nothing fails silently: lineage that fell back to the plan is stated
      if (unanalysed.length > 0) {
        caveats.push(
          `The data lineage and the evidence come from the plan, not from the SQL that ran: ${unanalysed
            .map((u) => `step ${u.stepId} could not be analysed (${sqlAnalysisReasonText(u.reason)})`)
            .join('; ')}.`,
        );
      }
      for (const result of stepResults) {
        if (result.error) {
          caveats.push(`Step ${result.stepId} error: ${result.error}`);
        }
        for (const note of result.chartCaveats ?? []) {
          caveats.push(note);
        }
      }

      // Evidence receipt (DA4.4): built in code from the SQL that ran, the pack and the verification report.
      // The verified query's verifier and date come with the pack's example (read by grounding).
      const usedVerified = detectVerifiedQueryUsed(state.contextPack?.verifiedExamples, [
        ...(state.querySpecs ?? []).map((q) => q.fullSql),
        ...stepResults.map((r) => r.repairedSql),
      ]);
      const usedExample = usedVerified ? state.contextPack?.verifiedExamples?.find((e) => e.id === usedVerified.id) : undefined;
      const evidence = buildEvidence({
        contextPack: state.contextPack,
        plan,
        querySpecs: state.querySpecs,
        stepResults,
        verificationReport,
        joinPlan,
        verifiedQueryUsed: usedVerified
          ? { ...usedVerified, verifiedBy: usedExample?.verifiedBy ?? null, verifiedAt: usedExample?.verifiedAt ?? null }
          : null,
        caveats: [],
        databaseType: state.databaseType,
        ...(state.sources ? { databaseTypeOf: (stepId: number) => databaseTypeOfStep(state, stepId) } : {}),
        now: new Date().toISOString(),
      });

      // Metric conformance guard (DA4.4): detection only, after the narrative, so the prompt is unchanged
      let metricConformance: MetricConformanceOutcome | undefined;
      if (guardOptions.metricConformance) {
        const repairRequested = stepResults.flatMap((r) => r.metricRepair?.metrics ?? []);
        // The Verifier's evaluation of the same statements when it made one (#564)
        metricConformance = verificationReport?.metricConformance
          ? { ...verificationReport.metricConformance, ...(repairRequested.length > 0 ? { repairRequested: [...new Set(repairRequested)] } : {}) }
          : metricConformanceOutcome(evidence, [...new Set(repairRequested)]);
        caveats.push(...metricConformanceCaveats(metricConformance, stepResults));
        if (!evidence.checks.some((c) => c.name === METRIC_CONFORMANCE_CHECK)) evidence.checks.push(conformanceEvidenceCheck(metricConformance));
        // Metric names and counts only: never an expression, the SQL or a literal
        logger.log(
          `metric_conformance checked=${metricConformance.checked} verbatim=${metricConformance.verbatim} ` +
            `adapted=${metricConformance.adapted.length}${metricConformance.adapted.length ? ` (${metricConformance.adapted.join(',')})` : ''} messageId=${state.messageId}`,
        );
      }
      evidence.caveats = [...caveats];

      // Failed twice: the answer is the rows themselves, followed by the caveats
      if (answerCheck?.outcome === 'fallback') {
        narrative = buildRowFallbackAnswer(dataStepsOf(state), caveats.filter((c) => !noData.includes(c) && !leftOut.includes(c)));
      }
      if (saidFirst) narrative = `${saidFirst}\n\n${narrative}`;

      const explainerOutput: ExplainerOutput = {
        narrative,
        dataLineage,
        caveats,
        charts,
        ...(answerCheck ? { answerCheck } : {}),
        evidence,
        ...(metricConformance ? { metricConformance } : {}),
      };

      emit({ type: 'phase_artifact', phase: 'explainer', artifact: explainerOutput });
      emit({ type: 'text', content: narrative });
      emit({ type: 'token_update', phase: 'explainer', tokensUsed: nodeTokens });
      emit({ type: 'phase_complete', phase: 'explainer' });

      return {
        explainerOutput,
        currentPhase: 'explainer',
        tokensUsed: nodeTokens,
      };
    } catch (error) {
      const msg = traceErrorText(error);
      const fallbackOutput: ExplainerOutput = {
        narrative: `I encountered an error while synthesizing the answer: ${msg}`,
        dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
        caveats: [`Explainer error: ${msg}`],
        charts: [],
      };
      emit({ type: 'text', content: fallbackOutput.narrative });
      emit({ type: 'phase_complete', phase: 'explainer' });
      return {
        explainerOutput: fallbackOutput,
        currentPhase: 'explainer',
        tokensUsed: { prompt: 0, completion: 0, total: 0 },
      };
    }
  };
}
