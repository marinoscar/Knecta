import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { endsNodeRetries, isAbortError, isLlmTimeoutError } from '../utils/activity';
import { z } from 'zod';
import { DataAgentStateType } from '../state';
import { PlanArtifact, RouterOutput, RouterQuery, RoutingInfo } from '../types';
import { EmitFn } from '../graph';
import { mappedObjects, neededByStatements, type SourceChangeGuard } from '../utils/source-changes';
import { promptDatabaseType } from '../prompts/connections.prompt';
import { COVERAGE_RETRY } from '../utils/result-caveats';
import { metricRefusal } from '../utils/source-routing';
import { buildRouterPrompt, buildRouterRequiredConceptsSection } from '../prompts/router.prompt';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer, emitInvalidOutputRetry, traceStructured } from '../utils/data-agent-tracer';
import { ChartIntentSchema } from '../charts/build-chart-spec';
import { noMatchingDataArtifact, type CoveredConcept } from '../utils/concept-coverage';
import { decideCoverage, type CoverageDecision, type CoverageRetry } from '../utils/coverage-retry';
import { AmbiguousDateOutcome, checkAmbiguousDate, skippedDateOutcome } from '../utils/ambiguous-date';
import { runCompetingMeasures, type CompetingMeasuresOutcome, type MeasureCatalogReader } from '../utils/competing-measures';
import { buildRouterInformationSection } from '../prompts/information.prompt';
import { informationNoMatchingData, informationPackIsEmpty } from '../utils/information';
import { GroundedRequirements, groundRequirements, QuestionRequirementsSchema } from '../utils/question-requirements';
import { buildRequirementsSection } from '../prompts/requirements.prompt';
import { isWriteRequest, readOnlyArtifact } from '../utils/write-request';
import { placeholderToNull } from '../utils/placeholder-text';
import { buildEssentialSection } from '../partial-answer/partial-answer.prompt';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * Router (fast path, DA2.13; epic #108 sections 6.3 and 6.7). The graph's
 * entry point when `dataAgent.fastPath.enabled` is on. One structured call at
 * the `router` phase's model:
 *
 * - `conversational` → Explainer
 * - `clarify` → stop and ask (round limit as before)
 * - `simple` → the same call wrote the SQL; the `validate` phase checks it
 * - `analytical` → Planner and the full pipeline
 * - `information` (DA3.6, information guard on) → Explainer, answered from the
 *   context pack's definitions without SQL
 * - `write_request` (DA6.12) → Explainer, refused with a sentence written in code
 *
 * A router failure (after one retry) is not a dead end: the question goes to
 * the analytical tier and the escalation is recorded in metadata.
 */

export const RouterQuerySchema = z.object({
  sql: z.string().describe('The one SQL statement that answers the question, without an artificial LIMIT'),
  description: z.string().describe('What the query computes, in one sentence'),
  datasetsUsed: z.array(z.string()).describe('Every dataset the query reads (dataset names, bridge tables included)'),
  relationshipsUsed: z
    .array(z.string())
    .describe('Names of the declared relationships the query joins through, exactly as listed. Empty for a one-dataset query.'),
  measureDatasets: z.array(z.string()).describe('Datasets whose columns are aggregated (SUM, COUNT, AVG...)'),
  groupByColumns: z
    .array(z.string())
    .describe('Output column aliases that make one result row unique (the grain). Empty for a single-row result.'),
  expectedColumns: z.array(z.string()).describe('Every output column alias, in order'),
  reconcileSql: z
    .string()
    .nullable()
    .describe('Only when the joins fan out (see the rules): one row with each additive measure column of the main query (same aliases), aggregated on its own dataset with the same filters. Null otherwise.'),
  chart: ChartIntentSchema.nullable().describe('Which output columns to plot, or null for no chart'),
  assumptions: z.array(z.string()).describe('Defaults chosen while writing the query'),
  timeWindow: z.string().nullable().describe('Time range the query applies, or null'),
  filters: z.array(z.string()).describe('Filter conditions the query applies'),
});

export const RouterOutputSchema = z.object({
  route: z
    .enum(['conversational', 'clarify', 'simple', 'analytical', 'write_request'])
    .describe('write_request = the user asks to change data or tables; conversational = no data needed; clarify = ask first; simple = one SQL statement answers it; analytical = several queries, Python or statistics'),
  intent: z.string().describe('High-level intent of the question'),
  ambiguities: z
    .array(z.object({ question: z.string(), assumption: z.string() }))
    .describe('Ambiguities found and the assumptions made'),
  confidenceLevel: z.enum(['high', 'medium', 'low']).describe('Confidence that the question is unambiguous'),
  clarificationQuestions: z
    .array(
      z.object({
        question: z.string().describe('A specific, clear question to ask the user'),
        assumption: z.string().describe('What the agent will assume if the user does not answer'),
      }),
    )
    .max(3)
    .describe('Up to 3 questions when route is "clarify"; empty otherwise'),
  followUpOf: z
    .enum(['previous'])
    .nullable()
    .describe('"previous" when the question refers to the previous data answer; null for a new topic'),
  query: RouterQuerySchema.nullable().describe('The query when route is "simple"; null otherwise'),
});

/**
 * A concept the question needs (DA3.1, issue #168), labelled by the model
 * against the context pack. Shared by the router and the Planner.
 */
export const RequiredConceptSchema = z.object({
  phrase: z.string().describe('Words of the question that name the concept, copied from the question'),
  kind: z
    .enum(['measure', 'entity', 'attribute', 'filter_value', 'derived'])
    .describe('measure = a quantity the data holds; entity = a thing counted or grouped by; attribute = a property; filter_value = a value to filter on; derived = a quantity computed from other things in the question'),
  mappedTo: z
    .string()
    .nullable()
    .describe('Dataset, dataset.field or metric name from the context pack that holds the concept, exactly as listed; null when nothing does'),
  derivedFrom: z
    .array(z.string())
    .describe('Only for kind "derived": the phrases of the other concepts, or the names from the context pack, it is computed from. Empty for every other kind.'),
});

export const RequiredConceptsSchema = z
  .array(RequiredConceptSchema)
  .describe('Every business concept the question needs. A concept with no object in the context pack is missing data (mappedTo null), not an ambiguity.');

/** `requiredConcepts` in mode `on` of `dataAgent.guards.partialAnswer` (BF.6). */
export const RequiredConceptsWithEssentialSchema = z
  .array(
    RequiredConceptSchema.extend({
      essential: z.boolean().describe('false only when the question still has a useful, true answer without it; true when unsure'),
    }),
  )
  .describe(RequiredConceptsSchema.description!);

/** The router's output with `requiredConcepts`, used when the concept coverage guard is on (DA3.1). */
export const RouterOutputWithConceptsSchema = RouterOutputSchema.extend({ requiredConcepts: RequiredConceptsSchema });

/** Route values with `information` (DA3.6), used when the information guard is on. */
const RouteWithInformationSchema = z
  .enum(['conversational', 'clarify', 'simple', 'analytical', 'information', 'write_request'])
  .describe('write_request = the user asks to change data or tables; conversational = no data and no ontology content needed; clarify = ask first; simple = one SQL statement answers it; analytical = several queries, Python or statistics; information = what the data contains, what a term or metric means, or how datasets relate (no warehouse values)');

/** The router's output with the `information` route (DA3.6). */
export const RouterOutputWithInformationSchema = RouterOutputSchema.extend({ route: RouteWithInformationSchema });

/** The router's output with `requiredConcepts` (DA3.1) and the `information` route (DA3.6). */
export const RouterOutputWithConceptsAndInformationSchema = RouterOutputWithConceptsSchema.extend({ route: RouteWithInformationSchema });

/** The answer-time guards that change the router's or the Planner's structured output. */
export interface OutputSchemaGuards {
  /** `requiredConcepts` (DA3.1) */
  conceptCoverage?: boolean;
  /** `essential` on each required concept (BF.6) */
  essential?: boolean;
  /** `requirements` (DA3.3) */
  requirementsCheck?: boolean;
  /** the `information` route or complexity (DA3.6) */
  information?: boolean;
}

/**
 * The router's structured output for the guards that are on: `requiredConcepts`
 * (DA3.1), `requirements` (DA3.3) and the `information` route (DA3.6). All off
 * is `RouterOutputSchema` itself.
 */
export function routerOutputSchemaFor(guards: OutputSchemaGuards = {}): z.AnyZodObject {
  const { conceptCoverage = false, requirementsCheck = false, information = false, essential = false } = guards;
  const base: z.AnyZodObject = information
    ? conceptCoverage ? RouterOutputWithConceptsAndInformationSchema : RouterOutputWithInformationSchema
    : conceptCoverage ? RouterOutputWithConceptsSchema : RouterOutputSchema;
  const schema = conceptCoverage && essential ? base.extend({ requiredConcepts: RequiredConceptsWithEssentialSchema }) : base;
  return requirementsCheck ? schema.extend({ requirements: QuestionRequirementsSchema }) : schema;
}

/** Question label of a query assumption in the synthesized plan's ambiguities. */
export const QUERY_ASSUMPTION = 'Assumption made while writing the query';

/** Number of structured-output attempts before escalating (first call + one retry). */
const MAX_ROUTER_ATTEMPTS = 2;

/** Ontology dataset names outside the context pack. */
function otherDatasetNames(state: DataAgentStateType): string[] {
  const inPack = new Set(
    (state.relevantDatasetDetails?.length ? state.relevantDatasetDetails.map((d) => d.name) : state.relevantDatasets) ?? [],
  );
  return (state.ontologyDatasetNames ?? []).filter((n) => !inPack.has(n));
}

/** Normalize a structured query: arrays present, strings trimmed, no placeholder time window (#952). */
export function normalizeRouterQuery(q: RouterQuery): RouterQuery {
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : [];
  return {
    sql: (q.sql ?? '').trim(),
    description: q.description ?? '',
    datasetsUsed: list(q.datasetsUsed),
    relationshipsUsed: list(q.relationshipsUsed),
    measureDatasets: list(q.measureDatasets),
    groupByColumns: list(q.groupByColumns),
    expectedColumns: Array.isArray(q.expectedColumns) ? q.expectedColumns.map(String) : [],
    reconcileSql: q.reconcileSql && q.reconcileSql.trim() ? q.reconcileSql.trim() : null,
    chart: q.chart ?? null,
    assumptions: list(q.assumptions),
    timeWindow: placeholderToNull(q.timeWindow),
    filters: list(q.filters),
  };
}

/** A plan with no steps for the conversational, write request and clarify routes (the Explainer and the service read it). */
export function planFromRouter(output: RouterOutput, complexity: PlanArtifact['complexity']): PlanArtifact {
  return {
    complexity,
    intent: output.intent,
    metrics: [],
    dimensions: [],
    timeWindow: null,
    filters: [],
    grain: '',
    ambiguities: output.ambiguities ?? [],
    acceptanceChecks: [],
    shouldClarify: output.route === 'clarify',
    clarificationQuestions: output.route === 'clarify' ? output.clarificationQuestions ?? [] : [],
    confidenceLevel: output.confidenceLevel,
    steps: [],
    followUpOf: output.followUpOf ?? null,
  };
}

/**
 * The minimal plan of a simple-tier answer, synthesized from the router's
 * query so lineage, the Insights panel and stored-message rendering keep
 * working. One SQL step.
 */
export function planFromRouterQuery(
  output: Pick<RouterOutput, 'intent' | 'ambiguities' | 'confidenceLevel' | 'followUpOf'>,
  query: RouterQuery,
  datasets: string[] = query.datasetsUsed,
): PlanArtifact {
  return {
    complexity: 'simple',
    intent: output.intent,
    metrics: [],
    dimensions: [...query.groupByColumns],
    timeWindow: placeholderToNull(query.timeWindow),
    filters: [...(query.filters ?? [])],
    grain: query.groupByColumns.length > 0 ? `per ${query.groupByColumns.join(', ')}` : 'total',
    ambiguities: [
      ...(output.ambiguities ?? []),
      ...query.assumptions.map((a) => ({ question: QUERY_ASSUMPTION, assumption: a })),
    ],
    acceptanceChecks: [],
    shouldClarify: false,
    clarificationQuestions: [],
    confidenceLevel: output.confidenceLevel,
    steps: [
      {
        id: 1,
        description: query.description || output.intent,
        strategy: 'sql',
        dependsOn: [],
        datasets: [...datasets],
        expectedOutput: query.expectedColumns.join(', '),
        chartType: query.chart?.type ?? null,
      },
    ],
    followUpOf: output.followUpOf ?? null,
  };
}

export function createRouterNode(
  llm: any,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
  /** `dataAgent.guards.conceptCoverage.enabled` (DA3.1); off keeps the router as before. */
  conceptCoverage = false,
  ambiguousDateGuard: { enabled: boolean } = { enabled: true },
  /** `dataAgent.guards.requirementsCheck.enabled` (DA3.3); off keeps the router as before. */
  requirementsCheck = false,
  /** `dataAgent.guards.information.enabled` (DA3.6); off keeps the four routes as before. */
  information = false,
  /** Source changes guard (OD.17); null when it is off. */
  sourceChanges: SourceChangeGuard | null = null,
  /** The second look for a missing concept (#852); null when it is off. */
  coverageRetry: CoverageRetry | null = null,
  /** The competing measures guard's names (#853); null when it is off. */
  measureCatalog: MeasureCatalogReader | null = null,
  /** Mode `on` of `dataAgent.guards.partialAnswer` (BF.6); false keeps the router as before. */
  essential = false,
) {
  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'router', description: 'Routing the question' });

    const escalate = (
      reason: string,
      tokensUsed: { prompt: number; completion: number; total: number },
    ): Partial<DataAgentStateType> => {
      const routing: RoutingInfo = {
        fastPath: true,
        route: null,
        tier: 'analytical',
        escalated: true,
        escalationReason: reason,
        repairs: 0,
      };
      emit({ type: 'route_escalated', phase: 'router', reason });
      emit({ type: 'phase_artifact', phase: 'router', artifact: { routing } });
      emit({ type: 'token_update', phase: 'router', tokensUsed });
      emit({ type: 'phase_complete', phase: 'router' });
      return { routing, plan: null, routerQuery: null, currentPhase: 'router', tokensUsed };
    };

    const prompt = buildRouterPrompt({
      databaseType: promptDatabaseType(state),
      clarificationRound: state.clarificationRound,
      datasets: state.relevantDatasetDetails ?? [],
      otherDatasetNames: otherDatasetNames(state),
      relationships: state.contextPack?.relationships ?? [],
      semanticContext: state.semanticContext,
      verifiedExamples: state.contextPack?.verifiedExamples,
      userPreferences: state.userPreferences ?? [],
      previousTurn: state.previousTurn,
      conversationContext: state.conversationContext,
      webSearchEnabled: !!webSearchTool,
      today: state.today,
      todayKind: state.todayKind,
    }) + (conceptCoverage ? buildRouterRequiredConceptsSection() : '')
      + (essential ? buildEssentialSection() : '')
      + (requirementsCheck ? buildRequirementsSection() : '')
      + (information ? buildRouterInformationSection() : '');

    // No server-side tools here: they break withStructuredOutput (see the Planner).
    let structuredLlm: any;
    try {
      structuredLlm = llm.withStructuredOutput(routerOutputSchemaFor({ conceptCoverage, requirementsCheck, information, essential }), {
        name: 'route_question',
        includeRaw: true,
      });
    } catch (error) {
      return escalate(`router unavailable: ${traceErrorText(error)}`, {
        prompt: 0,
        completion: 0,
        total: 0,
      });
    }
    const messages = [new SystemMessage(prompt), new HumanMessage(state.userQuestion)];

    let tokens = { prompt: 0, completion: 0, total: 0 };
    let output: RouterOutput | null = null;
    let lastFailure = 'structured output produced no route';
    for (let attempt = 1; attempt <= MAX_ROUTER_ATTEMPTS && !output; attempt++) {
      // DA5.1: the second try is visible (the first reply was not a usable route)
      if (attempt > 1) emitInvalidOutputRetry(tracer, 'router', attempt, MAX_ROUTER_ATTEMPTS);
      try {
        // DA5.1: streamed for live activity; the result is what invoke returns
        const { response } = await traceStructured<any>(tracer, 
          { phase: 'router', purpose: attempt === 1 ? 'route' : 'route_retry', structuredOutput: true },
          messages,
          structuredLlm,
        );
        tokens = mergeTokenUsage(tokens, extractTokenUsage(response.raw));
        const parsed = response.parsed as RouterOutput | null | undefined;
        if (parsed && typeof parsed.route === 'string') output = parsed;
      } catch (error) {
        // A model call past its time limit ends the answer (DA5.1); so does a run that is
        // ending (DA6.2): an abort or a research budget stop is not a reason to escalate
        if (isLlmTimeoutError(error) || isAbortError(error) || (error as Error | null)?.name === 'ResearchBudgetStopError') throw error;
        lastFailure = traceErrorText(error);
        if (endsNodeRetries(error)) break;
      }
    }
    if (!output) return escalate(`router failed: ${lastFailure}`, tokens);
    // The information route exists only with its guard on (DA3.6)
    if (output.route === 'information' && !information) output.route = 'analytical';

    // Write request (DA6.12): refused with a sentence written in code. The
    // router's own choice, or a request with a write verb it called
    // conversational. No guard runs: there is nothing to look up.
    if (output.route === 'write_request' || (output.route === 'conversational' && isWriteRequest(state.userQuestion))) {
      const cannotAnswer = readOnlyArtifact();
      const routing: RoutingInfo = {
        fastPath: true,
        route: 'write_request',
        tier: 'write_request',
        escalated: false,
        escalationReason: null,
        repairs: 0,
      };
      const plan = planFromRouter({ ...output, route: 'write_request', ambiguities: [], followUpOf: null }, 'conversational');
      emit({ type: 'phase_artifact', phase: 'router', artifact: { routing, intent: output.intent, plan, cannotAnswer } });
      emit({ type: 'token_update', phase: 'router', tokensUsed: tokens });
      emit({ type: 'phase_complete', phase: 'router' });
      return { routing, plan, routerQuery: null, cannotAnswer, currentPhase: 'router', tokensUsed: tokens };
    }

    // A follow-up needs a previous data turn to follow (DA2.16)
    output.followUpOf = output.followUpOf === 'previous' && state.previousTurn ? 'previous' : null;
    const query = output.query ? normalizeRouterQuery(output.query) : null;
    let conceptCoverageResult: RoutingInfo['conceptCoverage'] | undefined;
    let concepts: CoveredConcept[] | null = null;
    let recovered: CoverageDecision['recovered'] = null;
    const routerConcepts = output.requiredConcepts ?? null;
    // Requirements check (DA3.3): keep only requirements grounded in the question
    const questionRequirements: GroundedRequirements | null =
      requirementsCheck && output.route !== 'conversational' ? groundRequirements(output.requirements, state.userQuestion) : null;

    // Concept coverage (DA3.1): a measure or an entity the pack does not hold
    // makes the question unanswerable. Decided in code, before any SQL runs
    // and instead of a clarifying question. Conversational questions need no data.
    if (conceptCoverage && output.route !== 'conversational') {
      // An information question asks what a term means: a business concept defines it even without data (BO.13)
      const decision = await decideCoverage(output.requiredConcepts, state, coverageRetry, {
        definitionsOnly: output.route === 'information',
      });
      const { coverage, info } = decision;
      recovered = decision.recovered;
      if (coverage.missing.length > 0) {
        const cannotAnswer = noMatchingDataArtifact(coverage, state.contextPack);
        const routing: RoutingInfo = {
          fastPath: true,
          route: output.route,
          tier: output.route === 'information' ? 'information' : 'analytical',
          escalated: false,
          escalationReason: null,
          repairs: 0,
          conceptCoverage: info,
        };
        const plan = planFromRouter({ ...output, route: 'analytical', clarificationQuestions: [] }, 'simple');
        emit({ type: 'phase_artifact', phase: 'router', artifact: { routing, intent: output.intent, plan, cannotAnswer } });
        emit({ type: 'token_update', phase: 'router', tokensUsed: tokens });
        emit({ type: 'phase_complete', phase: 'router' });
        return {
          routing,
          plan,
          routerQuery: null,
          cannotAnswer,
          conceptCoverage: info,
          routerConcepts,
          currentPhase: 'router',
          tokensUsed: tokens,
        };
      }
      conceptCoverageResult = info;
      concepts = info.checked ? coverage.covered : null;
    }

    // #852: the query was written without the datasets the second look found; the Planner plans with the larger pack
    let route = recovered ? 'analytical' : output.route;

    // Information route (DA3.6): with nothing in the pack to describe, the
    // answer is DA3.1's no_matching_data refusal (written in code, no LLM call).
    if (route === 'information' && informationPackIsEmpty(state.contextPack)) {
      const cannotAnswer = informationNoMatchingData(state.contextPack);
      const routing: RoutingInfo = {
        fastPath: true,
        route: 'information',
        tier: 'information',
        escalated: false,
        escalationReason: null,
        repairs: 0,
        ...(conceptCoverageResult ? { conceptCoverage: conceptCoverageResult } : {}),
      };
      const plan = planFromRouter({ ...output, clarificationQuestions: [] }, 'information');
      emit({ type: 'phase_artifact', phase: 'router', artifact: { routing, intent: output.intent, plan, cannotAnswer } });
      emit({ type: 'token_update', phase: 'router', tokensUsed: tokens });
      emit({ type: 'phase_complete', phase: 'router' });
      return {
        routing,
        plan,
        routerQuery: null,
        cannotAnswer,
        ...(conceptCoverageResult ? { conceptCoverage: conceptCoverageResult } : {}),
        routerConcepts,
        currentPhase: 'router',
        tokensUsed: tokens,
      };
    }
    // Clarification needs questions, and the round limit forces the agent to proceed.
    if (route === 'clarify' && (state.clarificationRound >= 3 || !(output.clarificationQuestions?.length > 0))) {
      output.ambiguities = [...(output.ambiguities ?? []), ...(output.clarificationQuestions ?? [])];
      output.clarificationQuestions = [];
      route = query?.sql ? 'simple' : 'analytical';
    }
    let escalationReason: string | null = recovered && output.route !== 'analytical' ? COVERAGE_RETRY : null;
    if (route === 'simple' && !query?.sql) {
      route = 'analytical';
      escalationReason = 'the router chose the simple tier but returned no query';
    }

    // Competing measures (#853): code, no LLM call. Several datasets hold the
    // measure and nothing says which: asked first, also when the model asks
    // something else. The Planner looks at the plan of an analytical question.
    const codeQuestions: Array<{ question: string; assumption: string }> = [];
    let competingMeasures: CompetingMeasuresOutcome | undefined;
    if (measureCatalog && (route === 'simple' || route === 'clarify')) {
      const guard = await runCompetingMeasures(
        measureCatalog,
        concepts,
        {
          question: state.userQuestion,
          packDatasets: (state.contextPack?.datasets ?? []).map((d) => d.name),
          preferences: state.userPreferences ?? [],
          previousDatasets: state.previousTurn?.datasets ?? [],
          usedDatasets: query?.datasetsUsed ?? [],
        },
        state.clarificationRound < 3,
      );
      competingMeasures = guard.outcome;
      output.ambiguities = [...(output.ambiguities ?? []), ...guard.assumptions];
      if (guard.ask) {
        codeQuestions.push(guard.ask);
        output.clarificationQuestions = (output.clarificationQuestions ?? []).filter((q) => !guard.asksTheSame(q.question));
      }
    }

    // Ambiguous date or join guard (#147): code, no LLM call. A time question
    // over several candidate date fields (or a join with parallel
    // alternatives) that nothing names is asked about instead of answered.
    let ambiguousDate: AmbiguousDateOutcome | undefined;
    if (ambiguousDateGuard.enabled) {
      if (route === 'simple' && query?.sql) {
        const guard = checkAmbiguousDate({
          question: state.userQuestion,
          query,
          datasets: state.contextPack?.datasets?.length ? state.contextPack.datasets : state.relevantDatasetDetails ?? [],
          relationships: state.contextPack?.relationships ?? [],
          preferences: state.userPreferences ?? [],
          previousSql: state.previousTurn?.sql ?? null,
        });
        ambiguousDate = guard.outcome;
        if (guard.clarification && state.clarificationRound >= 3) {
          // Round limit: answer with the query's own choice and say so (caveat)
          ambiguousDate = { ...ambiguousDate, roundLimitReached: true };
          query.assumptions = [...query.assumptions, guard.clarification.assumption];
        } else if (guard.clarification) {
          ambiguousDate = { ...ambiguousDate, clarified: true };
          codeQuestions.push(guard.clarification);
        }
      } else if (route !== 'simple' && route !== 'analytical') {
        // The Planner checks an analytical question on its plan (#853)
        ambiguousDate = skippedDateOutcome(state.userQuestion, route);
      }
    }
    if (codeQuestions.length > 0) {
      // A simple question carries no questions of the model's own
      const own = route === 'clarify' ? output.clarificationQuestions ?? [] : [];
      output.clarificationQuestions = [...codeQuestions, ...own].slice(0, 3);
      output.confidenceLevel = 'low';
      route = 'clarify';
    }

    const routing: RoutingInfo = {
      fastPath: true,
      route: output.route,
      tier: route,
      escalated: escalationReason !== null,
      escalationReason,
      repairs: 0,
      ...(conceptCoverageResult ? { conceptCoverage: conceptCoverageResult } : {}),
      ...(ambiguousDate ? { ambiguousDate } : {}),
      ...(competingMeasures ? { competingMeasures } : {}),
    };

    let plan: PlanArtifact | null = null;
    if (route === 'conversational') plan = planFromRouter(output, 'conversational');
    else if (route === 'clarify') plan = planFromRouter({ ...output, route: 'clarify' }, 'simple');
    else if (route === 'simple') plan = planFromRouterQuery(output, query!);
    else if (route === 'information') plan = planFromRouter(output, 'information');

    // Source changes guard (OD.17): the query is refused before any check or dry run of it
    const sourceChanged =
      sourceChanges && route === 'simple'
        ? await sourceChanges.check({
            ...neededByStatements(state, [query!]),
            objects: mappedObjects(output.requiredConcepts, state.contextPack, state.userQuestion),
          })
        : null;
    // #649: a metric over several connections is never written as one statement
    const crossingMetrics =
      state.sources && route === 'simple' && !sourceChanged
        ? mappedObjects(output.requiredConcepts, state.contextPack, state.userQuestion).filter((name) =>
            state.contextPack?.metrics.some((m) => m.crossSource && m.name === name),
          )
        : [];
    const refused = sourceChanged ?? (crossingMetrics.length > 0 ? metricRefusal(crossingMetrics) : null);

    emit({
      type: 'phase_artifact',
      phase: 'router',
      artifact: {
        routing,
        intent: output.intent,
        ...(plan ? { plan } : {}),
        ...(route === 'simple' ? { query } : {}),
        ...(refused ? { cannotAnswer: refused } : {}),
      },
    });
    if (escalationReason) emit({ type: 'route_escalated', phase: 'router', reason: escalationReason });
    emit({ type: 'token_update', phase: 'router', tokensUsed: tokens });
    emit({ type: 'phase_complete', phase: 'router' });

    return {
      ...(recovered ?? {}),
      routing,
      plan,
      routerQuery: route === 'simple' ? query : null,
      ...(refused ? { cannotAnswer: refused } : {}),
      ...(conceptCoverageResult ? { conceptCoverage: conceptCoverageResult } : {}),
      ...(questionRequirements ? { questionRequirements } : {}),
      routerConcepts,
      currentPhase: 'router',
      tokensUsed: tokens,
    };
  };
}
