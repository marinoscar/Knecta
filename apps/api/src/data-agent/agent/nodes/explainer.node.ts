import { SystemMessage, HumanMessage, BaseMessage } from '@langchain/core/messages';
import { DataAgentStateType } from '../state';
import { ExplainerOutput, DataLineage } from '../types';
import { EmitFn } from '../graph';
import { buildExplainerPrompt, buildConversationalPrompt } from '../prompts/explainer.prompt';
import { SandboxService } from '../../../sandbox/sandbox.service';
import { extractTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { extractTextContent } from '../utils/content-extractor';
import { buildResultCaveats } from '../utils/result-caveats';
import { SQL_GENERATION_FAILED } from './sql-builder.node';
import { buildNoMatchingDataAnswer, conceptCoverageCaveats, NO_MATCHING_DATA } from '../utils/concept-coverage';
import {
  buildInformationPrompt,
  INFORMATION_CAVEAT,
  INFORMATION_NARRATIVE,
  informationLineage,
  informationNoMatchingData,
  informationPackIsEmpty,
} from '../utils/information';

export function createExplainerNode(
  llm: any,
  sandboxService: SandboxService,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
) {
  // Bind web search (server-side) once at node creation time.
  const invoker = webSearchTool ? llm.bindTools([webSearchTool]) : llm;

  // Write the narrative token by token: each text delta is sent as a
  // `message_chunk` event. If the model has no stream interface, or the stream
  // fails mid-way, fall back to one `invoke`; the caller then emits the full
  // `text` event, which replaces any partial text on the client.
  const writeNarrative = async (
    purpose: string,
    messages: BaseMessage[],
    model: any = invoker,
  ): Promise<{ narrative: string; tokens: { prompt: number; completion: number; total: number } }> => {
    if (typeof model.stream === 'function') {
      try {
        const { response, text } = await tracer.traceStream(
          { phase: 'explainer', purpose, structuredOutput: false },
          messages,
          () => model.stream(messages),
          (delta) => emit({ type: 'message_chunk', content: delta }),
        );
        return { narrative: text, tokens: extractTokenUsage(response) };
      } catch {
        // Recorded as an error trace by the tracer; fall through to invoke.
      }
    }
    const { response } = await tracer.trace<any>(
      { phase: 'explainer', purpose, structuredOutput: false },
      messages,
      () => model.invoke(messages),
    );
    return { narrative: extractTextContent(response.content), tokens: extractTokenUsage(response) };
  };

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'explainer', description: 'Synthesizing answer' });

    try {
      // Handle "cannot answer" — Navigator determined ontology can't support the query
      if (state.cannotAnswer?.reason === SQL_GENERATION_FAILED) {
        // SQL Builder could not produce a query (after its retry). No query was run.
        const narrative =
          'I could not generate a query for this question, so no data was queried and I have no answer to give.\n\n' +
          '**Suggestion**: Try asking again, or rephrase the question with the specific measures, filters and time range you need.';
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

      // Information (DA3.6) with nothing in the pack to describe: the
      // no_matching_data refusal below (normally decided by the router or Planner).
      const informationRefusal =
        !state.cannotAnswer && state.plan?.complexity === 'information' && informationPackIsEmpty(state.contextPack)
          ? informationNoMatchingData(state.contextPack)
          : null;

      // Concept coverage (DA3.1): the ontology has no term for a measure or an
      // entity of the question. Written in code, no LLM call.
      if (state.cannotAnswer?.reason === NO_MATCHING_DATA || informationRefusal) {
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
        const { narrative, tokens: nodeTokens } = await writeNarrative(INFORMATION_NARRATIVE, messages, llm);
        const output: ExplainerOutput = {
          narrative,
          dataLineage: informationLineage(state.contextPack),
          caveats: [...conceptCoverageCaveats(state.conceptCoverage), INFORMATION_CAVEAT],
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
          webSearchTool !== null,
        );
        const messages = [
          new SystemMessage(conversationalPrompt),
          new HumanMessage('Provide the answer.'),
        ];
        const { narrative, tokens: nodeTokens } = await writeNarrative('conversational_narrative', messages);
        const output: ExplainerOutput = {
          narrative,
          dataLineage: { datasets: [], joins: [], timeWindow: null, filters: [], grain: '', rowCount: null },
          caveats: [],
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

      // What was changed or not checked (repair, verification status, truncation)
      const resultCaveats = [
        ...buildResultCaveats(stepResults, verificationReport, state.routing),
        ...conceptCoverageCaveats(state.conceptCoverage),
      ];

      const prompt = buildExplainerPrompt(
        state.userQuestion,
        plan,
        stepResults,
        verificationReport,
        state.conversationContext,
        state.userPreferences,
        webSearchTool !== null,
        resultCaveats,
      );

      // Get narrative from LLM
      const messages = [
        new SystemMessage(prompt),
        new HumanMessage('Provide the answer.'),
      ];
      const { narrative, tokens: nodeTokens } = await writeNarrative('narrative', messages);

      // Collect charts from all step results
      const charts: string[] = [];
      for (const result of stepResults) {
        if (result.pythonResult?.charts) {
          charts.push(...result.pythonResult.charts);
        }
      }

      // Build data lineage
      const datasetsUsed = new Set<string>();
      for (const step of plan.steps) {
        for (const ds of step.datasets) {
          datasetsUsed.add(ds);
        }
      }

      const joins: DataLineage['joins'] = [];
      if (joinPlan) {
        for (const jp of joinPlan.joinPaths) {
          for (const edge of jp.edges) {
            joins.push({
              from: edge.fromDataset,
              to: edge.toDataset,
              on: `${edge.fromColumns.join(', ')} = ${edge.toColumns.join(', ')}`,
            });
          }
        }
      }

      const totalRows = stepResults.reduce((sum, r) => sum + (r.sqlResult?.rowCount || 0), 0);

      const dataLineage: DataLineage = {
        datasets: [...datasetsUsed],
        joins,
        timeWindow: plan.timeWindow,
        filters: plan.filters,
        grain: plan.grain,
        rowCount: totalRows || null,
      };

      // Build caveats
      const caveats: string[] = [...resultCaveats];
      for (const ambiguity of plan.ambiguities) {
        caveats.push(`Assumption: ${ambiguity.assumption}`);
      }
      for (const result of stepResults) {
        if (result.error) {
          caveats.push(`Step ${result.stepId} error: ${result.error}`);
        }
        for (const note of result.chartCaveats ?? []) {
          caveats.push(note);
        }
      }

      const explainerOutput: ExplainerOutput = {
        narrative,
        dataLineage,
        caveats,
        charts,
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
      const msg = error instanceof Error ? error.message : String(error);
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
