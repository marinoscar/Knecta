import { ChatOpenAI } from '@langchain/openai';
import { endsNodeRetries, isLlmTimeoutError } from '../utils/activity';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { DataAgentStateType } from '../state';
import { PlanArtifact } from '../types';
import { EmitFn } from '../graph';
import { promptDatabaseType } from '../prompts/connections.prompt';
import { buildPlannerPrompt } from '../prompts/planner.prompt';
import { buildPlannerFollowUpSection } from '../prompts/follow-up.prompt';
import { z } from 'zod';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer, emitInvalidOutputRetry, traceStructured } from '../utils/data-agent-tracer';
import { buildVerifiedExamplesSection } from '../prompts/verified-examples.prompt';
import { buildPlannerEscalationSection } from '../prompts/router.prompt';
import { buildPlannerRequiredConceptsSection } from '../prompts/planner.prompt';
import { OutputSchemaGuards, RequiredConceptsSchema } from './router.node';
import { noMatchingDataArtifact } from '../utils/concept-coverage';
import { decideCoverage, type CoverageRetry } from '../utils/coverage-retry';
import { buildPlannerInformationSection } from '../prompts/information.prompt';
import { informationNoMatchingData, informationPackIsEmpty } from '../utils/information';
import { groundRequirements, QuestionRequirementsSchema } from '../utils/question-requirements';
import { buildRequirementsSection } from '../prompts/requirements.prompt';

const PlanStepSchema = z.object({
  id: z.number().describe('Step number (1, 2, 3, ...)'),
  description: z.string().describe('What this step does'),
  strategy: z.enum(['sql', 'python', 'sql_then_python']).describe('Execution strategy'),
  dependsOn: z.array(z.number()).describe('IDs of steps this depends on'),
  datasets: z.array(z.string()).describe('Dataset names needed for this step'),
  expectedOutput: z.string().describe('What this step produces'),
  measureDatasets: z.array(z.string()).describe(
    'Datasets (from this step\'s datasets) whose columns are aggregated (SUM, COUNT, AVG, ...). Empty when nothing is aggregated.'
  ),
  groupByDatasets: z.array(z.string()).describe(
    'Datasets (from this step\'s datasets) whose columns the result is grouped by. Empty for a single total.'
  ),
  chartType: z.enum(['bar', 'line', 'pie', 'scatter'])
    .nullable()
    .optional()
    .describe(
      'Chart type for visualization steps. Set when the step should produce an interactive chart. ' +
      'Use "bar" for comparisons/rankings, "line" for trends, "pie" for proportions (<=6 categories), ' +
      '"scatter" for correlations. Omit or set null for non-visualization steps.'
    ),
});

const PlanArtifactSchema = z.object({
  complexity: z.enum(['simple', 'analytical', 'conversational']).describe('simple=single-table data query, analytical=multi-table/complex, conversational=no data needed (schema questions, explanations)'),
  intent: z.string().describe('High-level intent of the question'),
  metrics: z.array(z.string()).describe('Metrics/measures referenced'),
  dimensions: z.array(z.string()).describe('Dimensions/groupings referenced'),
  timeWindow: z.string().nullable().describe('Time range if applicable'),
  filters: z.array(z.string()).describe('Filter conditions mentioned'),
  grain: z.string().describe('Level of detail (e.g., per-store, per-month)'),
  ambiguities: z.array(z.object({
    question: z.string(),
    assumption: z.string(),
  })).describe('Ambiguities found and assumptions made'),
  acceptanceChecks: z.array(z.string()).describe('Checks the verifier should run to validate results'),
  shouldClarify: z.boolean().describe(
    'Set to true ONLY when the question has critical ambiguities that would significantly change the analysis result. Do NOT set true for minor ambiguities where reasonable defaults exist.'
  ),
  clarificationQuestions: z.array(z.object({
    question: z.string().describe('A specific, clear question to ask the user'),
    assumption: z.string().describe('What the agent will assume if the user does not answer'),
  })).max(3).describe('Up to 3 clarification questions. Only populated when shouldClarify is true. Empty array when shouldClarify is false.'),
  confidenceLevel: z.enum(['high', 'medium', 'low']).describe(
    'Your confidence that the question is unambiguous: ' +
    '"high" = clear intent, known metrics, reasonable defaults available; ' +
    '"medium" = some ambiguity but safe assumptions exist; ' +
    '"low" = critical ambiguity that would significantly change the analysis'
  ),
  steps: z.array(PlanStepSchema).describe('Ordered sub-tasks to execute'),
  followUpOf: z.enum(['previous']).nullable().describe(
    '"previous" when the question refers to the previous data answer and the plan starts from its query; ' +
    'null when the question is a new topic or there is no previous data answer'
  ),
});

/** The Planner's output with `requiredConcepts`, used when the concept coverage guard is on (DA3.1). */
const PlanArtifactWithConceptsSchema = PlanArtifactSchema.extend({ requiredConcepts: RequiredConceptsSchema });

/** Complexity values with `information` (DA3.6), used when the information guard is on. */
const ComplexityWithInformationSchema = z
  .enum(['simple', 'analytical', 'conversational', 'information'])
  .describe('simple=single-table data query, analytical=multi-table/complex, conversational=no data and no ontology content needed, information=what the data contains, what a term or metric means, or how datasets relate (answered from the ontology definitions, no SQL)');

/**
 * The Planner's structured output for the guards that are on: `requiredConcepts`
 * (DA3.1), `requirements` (DA3.3) and the `information` complexity (DA3.6).
 * All off is the plan schema as before.
 */
export function planOutputSchemaFor(guards: OutputSchemaGuards = {}): z.AnyZodObject {
  const { conceptCoverage = false, requirementsCheck = false, information = false } = guards;
  let schema: z.AnyZodObject = conceptCoverage ? PlanArtifactWithConceptsSchema : PlanArtifactSchema;
  if (information) schema = schema.extend({ complexity: ComplexityWithInformationSchema });
  if (requirementsCheck) schema = schema.extend({ requirements: QuestionRequirementsSchema });
  return schema;
}

/** Ontology dataset names that are not in the context pack (listed by name only). */
function otherDatasetNames(state: DataAgentStateType): string[] {
  const inPack = new Set(
    (state.relevantDatasetDetails?.length ? state.relevantDatasetDetails.map((d) => d.name) : state.relevantDatasets) ?? [],
  );
  return (state.ontologyDatasetNames ?? []).filter((n) => !inPack.has(n));
}

/** Prefix of `state.error` when the Planner could not produce a plan */
export const PLANNING_FAILED_PREFIX = 'Planning failed';

/** Number of structured-output attempts before giving up (first call + one retry) */
const MAX_PLANNER_ATTEMPTS = 2;

/**
 * Planner section of a research sub-run (#345): steps are SQL only. Results
 * of earlier sub-questions are combined in SQL (their statements as CTEs),
 * never in Python.
 */
export const PLANNER_SQL_ONLY_SECTION =
  '\n\n## Strategy in this research step\n\nUse only the "sql" strategy. Do not use "python" or "sql_then_python": ' +
  'results of earlier steps are combined in SQL, with their statements as CTEs.\n';

export function createPlannerNode(
  llm: any,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
  /** `dataAgent.guards.conceptCoverage.enabled` (DA3.1); off keeps the Planner as before. */
  conceptCoverage = false,
  /** `dataAgent.guards.requirementsCheck.enabled` (DA3.3); off keeps the Planner as before. */
  requirementsCheck = false,
  /** `dataAgent.guards.information.enabled` (DA3.6); off keeps the three complexities as before. */
  information = false,
  /**
   * Research sub-runs only (DA4.12, #345): only the "sql" strategy is
   * offered, and a python or sql_then_python step becomes a sql step. Off
   * keeps the Planner as before (Standard mode's analytical tier).
   */
  sqlOnly = false,
  /** The second look for a missing concept (#852); null when it is off. */
  coverageRetry: CoverageRetry | null = null,
) {
  // Ends the run: plan stays null and routeAfterPlanner goes to END.
  const planningFailed = (
    detail: string,
    tokensUsed: { prompt: number; completion: number; total: number },
  ): Partial<DataAgentStateType> => {
    emit({ type: 'token_update', phase: 'planner', tokensUsed });
    emit({ type: 'phase_complete', phase: 'planner' });
    return {
      plan: null,
      currentPhase: 'planner',
      error: `${PLANNING_FAILED_PREFIX}: ${detail}`,
      tokensUsed,
    };
  };

  type Tokens = { prompt: number; completion: number; total: number };

  /** `spent`: tokens of a plan made before the second look found more data (#852). */
  const createPlan = async (state: DataAgentStateType, spent: Tokens): Promise<Partial<DataAgentStateType>> => {
    try {
      const systemPrompt = buildPlannerPrompt(
        state.conversationContext,
        state.relevantDatasets,
        state.relevantDatasetDetails,
        state.userPreferences,
        state.clarificationRound,
        !!webSearchTool,
        state.semanticContext,
        promptDatabaseType(state),
        state.contextPack?.relationships ?? [],
        otherDatasetNames(state),
        state.today,
      ) + buildPlannerFollowUpSection(state.previousTurn) + buildVerifiedExamplesSection(state.contextPack?.verifiedExamples)
        + buildPlannerEscalationSection(state.routing)
        + (conceptCoverage ? buildPlannerRequiredConceptsSection() : '')
        + (requirementsCheck ? buildRequirementsSection() : '')
        + (information ? buildPlannerInformationSection() : '')
        + (sqlOnly ? PLANNER_SQL_ONLY_SECTION : '');

      // Do NOT bind web search tool here — server-side tools (OpenAI/Anthropic web search)
      // interfere with withStructuredOutput, causing response.parsed to be null and
      // returning no plan. Web search is available in other phases (Python
      // analysis, verification, explainer) that use llm.invoke() instead of withStructuredOutput.
      const structuredLlm = llm.withStructuredOutput(planOutputSchemaFor({ conceptCoverage, requirementsCheck, information }), {
        name: 'create_plan',
        includeRaw: true,
      });

      const messages = [
        new SystemMessage(systemPrompt),
        new HumanMessage(state.userQuestion),
      ];

      // Call structured output; on a missing plan or an exception retry once.
      // There is no fallback plan: an invented plan would be executed and explained
      // as if it answered the question.
      let nodeTokens = spent;
      let result: PlanArtifact | null = null;
      let lastFailure = 'structured output produced no plan';
      for (let attempt = 1; attempt <= MAX_PLANNER_ATTEMPTS && !result; attempt++) {
        if (attempt > 1) emitInvalidOutputRetry(tracer, 'planner', attempt, MAX_PLANNER_ATTEMPTS);
        try {
          const { response } = await traceStructured<any>(tracer, 
            {
              phase: 'planner',
              purpose: attempt === 1 ? 'plan_generation' : 'plan_generation_retry',
              structuredOutput: true,
            },
            messages,
            structuredLlm,
          );
          nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(response.raw));
          const parsed = response.parsed as PlanArtifact | null | undefined;
          if (parsed && Array.isArray(parsed.steps)) {
            result = parsed;
          } else {
            lastFailure = 'structured output produced no plan';
          }
        } catch (invokeError) {
          // A model call past its time limit ends the answer (DA5.1)
          if (isLlmTimeoutError(invokeError)) throw invokeError;
          lastFailure = invokeError instanceof Error ? invokeError.message : String(invokeError);
          if (endsNodeRetries(invokeError)) break;
        }
      }

      if (!result) {
        return planningFailed(lastFailure, nodeTokens);
      }

      // Research sub-run (#345): Python is not offered for combining; every step is SQL
      if (sqlOnly) {
        for (const step of result.steps ?? []) if (step.strategy !== 'sql') step.strategy = 'sql';
      }

      // A follow-up needs a previous data turn to follow (DA2.16)
      result.followUpOf = result.followUpOf === 'previous' && state.previousTurn ? 'previous' : null;

      // Information (DA3.6): exists only with its guard on; answered without
      // steps or SQL, never by a clarifying question. With nothing in the pack
      // to describe, DA3.1's no_matching_data refusal answers.
      let informationRefusal: Partial<DataAgentStateType> | null = null;
      if (result.complexity === 'information') {
        if (!information) {
          result.complexity = 'analytical';
        } else {
          result.steps = [];
          result.shouldClarify = false;
          result.clarificationQuestions = [];
          if (informationPackIsEmpty(state.contextPack)) {
            informationRefusal = { cannotAnswer: informationNoMatchingData(state.contextPack) };
          }
        }
      }
      // Information answers record their tier when the fast path escalated here
      const informationRouting = result.complexity === 'information' && state.routing
        ? { ...state.routing, tier: 'information' as const }
        : null;

      // Requirements check (DA3.3): the Planner's requirements replace the router's when it reports them
      const requirementsUpdate =
        requirementsCheck && result.complexity !== 'conversational' && (Array.isArray(result.requirements) || !state.questionRequirements)
          ? { questionRequirements: groundRequirements(result.requirements, state.userQuestion) }
          : {};

      // Round-limit backstop: if >= 3 clarification rounds already, force proceed
      if (state.clarificationRound >= 3 && result.shouldClarify) {
        result.shouldClarify = false;
        if (result.clarificationQuestions.length > 0) {
          result.ambiguities = [
            ...result.ambiguities,
            ...result.clarificationQuestions.map(q => ({
              question: q.question,
              assumption: q.assumption,
            })),
          ];
          result.clarificationQuestions = [];
        }
      }

      // Concept coverage (DA3.1): a measure or an entity the pack does not hold
      // makes the question unanswerable; decided in code, before grounding and
      // SQL, and instead of a clarifying question.
      if (conceptCoverage && result.complexity !== 'conversational') {
        // An information question asks what a term means: a business concept defines it even without data (BO.13)
        const { coverage, info, recovered } = await decideCoverage(result.requiredConcepts, state, coverageRetry, {
          definitionsOnly: result.complexity === 'information',
        });
        if (recovered) {
          // #852: this plan was made without the datasets found; plan again with the larger pack (one second look per run)
          const larger = { ...recovered, conceptCoverage: info };
          return { ...larger, ...(await createPlan({ ...state, ...larger }, nodeTokens)) };
        }
        const baseRouting = informationRouting ?? state.routing;
        const routing = baseRouting ? { ...baseRouting, conceptCoverage: info } : null;
        if (coverage.missing.length > 0) {
          const cannotAnswer = noMatchingDataArtifact(coverage, state.contextPack);
          result.shouldClarify = false;
          result.clarificationQuestions = [];
          emit({ type: 'phase_artifact', phase: 'planner', artifact: { ...result, conceptCoverage: info, cannotAnswer } });
          emit({ type: 'token_update', phase: 'planner', tokensUsed: nodeTokens });
          emit({ type: 'phase_complete', phase: 'planner' });
          return {
            plan: result,
            cannotAnswer,
            conceptCoverage: info,
            ...(routing ? { routing } : {}),
            ...requirementsUpdate,
            currentPhase: 'planner',
            tokensUsed: nodeTokens,
          };
        }
        emit({ type: 'phase_artifact', phase: 'planner', artifact: { ...result, conceptCoverage: info, ...(informationRefusal ?? {}) } });
        emit({ type: 'token_update', phase: 'planner', tokensUsed: nodeTokens });
        emit({ type: 'phase_complete', phase: 'planner' });
        return {
          plan: result,
          ...(informationRefusal ?? {}),
          conceptCoverage: info,
          ...(routing ? { routing } : {}),
          ...requirementsUpdate,
          currentPhase: 'planner',
          tokensUsed: nodeTokens,
        };
      }

      emit({ type: 'phase_artifact', phase: 'planner', artifact: informationRefusal ? { ...result, ...informationRefusal } : result });
      emit({ type: 'token_update', phase: 'planner', tokensUsed: nodeTokens });
      emit({ type: 'phase_complete', phase: 'planner' });

      return {
        plan: result,
        ...(informationRefusal ?? {}),
        ...(informationRouting ? { routing: informationRouting } : {}),
        ...requirementsUpdate,
        currentPhase: 'planner',
        tokensUsed: nodeTokens,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return planningFailed(msg, spent);
    }
  };

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'planner', description: 'Analyzing question and creating execution plan' });
    return createPlan(state, { prompt: 0, completion: 0, total: 0 });
  };
}
