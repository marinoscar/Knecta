import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { isLlmTimeoutError } from '../utils/activity';
import { buildLeftOutSqlSection } from '../partial-answer/partial-answer.prompt';
import { DataAgentStateType } from '../state';
import { CannotAnswerArtifact, GroundedStep, JoinPlanArtifact, QuerySpec, RequirementCheck, RequirementsReport, RouterQuery, RoutingInfo } from '../types';
import { EmitFn } from '../graph';
import type { QuerySource } from '../../../ontologies/sources/answer-sources';
import { promptDatabaseType } from '../prompts/connections.prompt';
import { canBeJoined, routeSteps, statementRoute, stateSource } from '../utils/source-routing';
import { buildRouterPrompt } from '../prompts/router.prompt';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer, traceStructured } from '../utils/data-agent-tracer';
import { checkSimpleQuery, SimpleCheckDataset, SimpleCheckResult } from '../utils/simple-query-check';
import { buildDatasetNameResolver, GroundingDatasetSource, GroundingJoinResolver, joinPathsFromSteps } from './grounding.node';
import { normalizeRouterQuery, planFromRouterQuery, QUERY_ASSUMPTION, RouterQuerySchema } from './router.node';
import { formatNameSuggestions, suggestRepairNames } from '../utils/name-suggestions';
import { sqlDialectOf } from '../../../common/sql/sql-analysis';
import { findPlaceholders, placeholderError, UNFILLED_PLACEHOLDER } from '../sql/step-values';
import { errorCodeOf } from '../utils/validated-query';
import { neededByStatements, type SourceChangeGuard } from '../utils/source-changes';
import type { SqlErrorLog, SqlFailure } from '../../diagnostics/sql-error-log';
import type { DiscoveryService } from '../../../discovery/discovery.service';
import { shownWarehouseError } from '../../../connections/drivers/warehouse-error';
import { buildRequirementsReport, checkRequirements, unmetRequirementViolations } from '../utils/question-requirements';
import { queryDatasetFields } from '../utils/dataset-queries';
import { traceErrorText } from '../../../llm/credential-redaction';

/**
 * Simple tier checks (fast path, DA2.13; epic #108 section 6.3 VALIDATE).
 * No LLM call unless a repair is needed:
 *
 *  1. Join check, column check and fan-out classification (`checkSimpleQuery`).
 *  2. Warehouse dry run (DA2.11), only once the structural checks pass.
 *  3. Any failure: ONE repair call at the `repair` phase's model with the
 *     specific violations, then every check again.
 *  4. A second failure escalates once to the analytical tier with the
 *     diagnosis (Planner, grounding, SQL Builder...).
 *
 * Requirements check (DA3.3, when `dataAgent.guards.requirementsCheck` is on):
 * a requirement the question states and the query does not meet is a
 * violation sent with the same single repair. It never escalates on its own:
 * still unmet after the repair, the query is accepted and the report records
 * it (a caveat in the answer).
 *
 * On success the node writes what the rest of the pipeline reads: a one-step
 * plan, a version 2 join plan with the edges used, and the query spec
 * (marked `dryRunPassed`, so the Executor does not dry-run it again).
 */

/** Why a query goes to the analytical tier when its data is in several connections (#649). */
const NEEDS_SEVERAL_CONNECTIONS = 'the question needs data of several connections';

type DatasetDetail = { name: string; description: string; source: string; yaml: string; sourceKind?: 'query'; sourceTables?: string[] };

interface AttemptOutcome {
  check: SimpleCheckResult;
  violations: string[];
  /** True when the dry run ran and passed (or was skipped by the driver for this statement). */
  dryRunPassed: boolean;
  /** The warehouse's dry run error, when the dry run failed (DA3.5). */
  warehouseError?: string;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createValidateNode(
  repairLlm: any,
  joinPathResolver: GroundingJoinResolver,
  datasetSource: GroundingDatasetSource,
  discoveryService: Pick<DiscoveryService, 'validateQuery'>,
  ontologyId: string,
  connectionId: string,
  databaseName: string,
  emit: EmitFn,
  tracer: DataAgentTracer,
  /** `dataAgent.guards.requirementsCheck.enabled` (DA3.3); off keeps the checks as before. */
  requirementsCheck = false,
  /** DIAG2.2: categories of the dry run errors; never changes the run. */
  sqlErrors: SqlErrorLog | null = null,
  /** Source changes guard (OD.17); null when it is off. */
  sourceChanges: SourceChangeGuard | null = null,
) {
  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    const started = Date.now();
    emit({ type: 'phase_start', phase: 'validate', description: 'Checking the query against the ontology' });

    let tokens = { prompt: 0, completion: 0, total: 0 };
    const baseRouting: RoutingInfo = state.routing ?? {
      fastPath: true,
      route: 'simple',
      tier: 'simple',
      escalated: false,
      repairs: 0,
    };

    // Requirements check (DA3.3): the question's grounded requirements against the query
    const grounded = requirementsCheck ? state.questionRequirements : null;
    let requirementsReport: RequirementsReport | null = null;
    const checkQueryRequirements = (q: RouterQuery, sentBack: boolean): RequirementCheck[] => {
      if (!grounded) return [];
      const checked = checkRequirements(grounded.requirements, [q.sql], state.contextPack);
      requirementsReport = buildRequirementsReport(grounded, checked, sentBack);
      return checked;
    };

    const escalate = (reason: string, routing: Partial<RoutingInfo>): Partial<DataAgentStateType> => {
      const next: RoutingInfo = { ...baseRouting, ...routing, tier: 'analytical', escalated: true, escalationReason: reason };
      emit({ type: 'route_escalated', phase: 'validate', reason });
      emit({ type: 'phase_artifact', phase: 'validate', artifact: { routing: next } });
      emit({ type: 'token_update', phase: 'validate', tokensUsed: tokens });
      emit({ type: 'phase_complete', phase: 'validate' });
      return {
        routing: next,
        plan: null,
        routerQuery: null,
        querySpecs: null,
        joinPlan: null,
        ...(requirementsReport ? { requirementsReport } : {}),
        currentPhase: 'validate',
        tokensUsed: tokens,
      };
    };

    /** Source changes guard (OD.17): the query needs a broken element. */
    const refuse = (cannotAnswer: CannotAnswerArtifact, routing: Partial<RoutingInfo>): Partial<DataAgentStateType> => {
      const next: RoutingInfo = { ...baseRouting, ...routing };
      emit({ type: 'phase_artifact', phase: 'validate', artifact: { routing: next, cannotAnswer } });
      emit({ type: 'token_update', phase: 'validate', tokensUsed: tokens });
      emit({ type: 'phase_complete', phase: 'validate' });
      return { routing: next, cannotAnswer, currentPhase: 'validate', tokensUsed: tokens };
    };
    const brokenIn = async (q: RouterQuery, error: string | null): Promise<CannotAnswerArtifact | null> =>
      sourceChanges ? sourceChanges.check({ ...neededByStatements(state, [q]), error }) : null;

    try {
      let query = state.routerQuery;
      if (!query?.sql) return escalate('the router returned no query', {});

      const stored = await joinPathResolver.getTopology(ontologyId);
      const topology = state.sources ? state.sources.markTopology(stored) : stored;
      const known = new Map<string, DatasetDetail>();
      const packDetails: DatasetDetail[] = state.contextPack?.datasets?.length
        ? state.contextPack.datasets.map((d) => ({ name: d.name, description: d.description, source: d.source, yaml: d.yaml, ...queryDatasetFields(d) }))
        : state.relevantDatasetDetails ?? [];
      for (const d of packDetails) known.set(d.name, d);
      const resolveName = buildDatasetNameResolver(topology.datasets, packDetails);

      /** Schemas for the check: the pack, plus datasets the query names outside it. */
      const loadSchemas = async (q: RouterQuery): Promise<Map<string, SimpleCheckDataset>> => {
        const missing = q.datasetsUsed
          .map((d) => resolveName(d))
          .filter((d): d is string => d !== null && !known.has(d));
        if (missing.length > 0) {
          const fetched = await datasetSource.getDatasetsByNames(ontologyId, [...new Set(missing)]);
          for (const d of fetched) known.set(d.name, d);
        }
        return new Map([...known.values()].map((d) => [d.name, { name: d.name, source: d.source, yaml: d.yaml, ...queryDatasetFields(d) }]));
      };

      // ── Which connection the query runs on (#649), when the model has several ──
      const { sources } = state;
      let place: QuerySource | null = null;
      /**
       * Null when the query reads one connection, which sets `place`. Else the
       * refusal, or `several`: the plan of the analytical tier is split over
       * connections, one query cannot be.
       */
      const notOnOneConnection = async (q: RouterQuery): Promise<CannotAnswerArtifact | 'several' | null> => {
        if (!sources) return null;
        const datasets = [...new Set(q.datasetsUsed.map((d) => resolveName(d)).filter((d): d is string => d !== null))];
        const across = datasets.length > 1 && sources.forDatasets(datasets).status !== 'source';
        const resolution = across ? await joinPathResolver.resolve(ontologyId, datasets, { sources }) : undefined;
        const answer = routeSteps(sources, [{ datasets, resolution }], state.carriedDatasets);
        if (answer.status === 'several') return 'several';
        if (answer.status === 'refused') return answer.cannotAnswer;
        // The tables of the statement have to be there too, those it does not list included
        const route = statementRoute(sources, answer.status === 'source' ? answer.source.sourceKey : null, state.contextPack?.metrics);
        const [main, reconcile] = [route(q.sql), q.reconcileSql ? route(q.reconcileSql) : null];
        for (const statement of [main, reconcile]) {
          if (!statement || statement.ok) continue;
          return canBeJoined(statement.cannotAnswer) ? 'several' : statement.cannotAnswer;
        }
        if (!main.ok) return main.cannotAnswer;
        place = main.source;
        return null;
      };
      const runsOn = () => (place as QuerySource | null) ?? { connectionId, databaseName, databaseType: state.databaseType };

      /** Error of the last dry run, until it is known whether a repair replaced the query. */
      let dryRunFailure: Pick<SqlFailure, 'message' | 'code'> | null = null;
      const recordFailure = (attemptName: SqlFailure['attempt']) => {
        if (!dryRunFailure) return;
        sqlErrors?.record({ kind: 'simple_query', engine: runsOn().databaseType, stepId: 1, datasets: packDetails }, [
          { attempt: attemptName, stage: 'validate', ...dryRunFailure },
        ]);
      };

      const attempt = async (q: RouterQuery): Promise<AttemptOutcome> => {
        dryRunFailure = null;
        const check = await checkSimpleQuery(q, {
          topology,
          resolveName,
          datasets: await loadSchemas(q),
          resolve: (datasets) =>
            sources ? joinPathResolver.resolve(ontologyId, datasets, { sources }) : joinPathResolver.resolve(ontologyId, datasets),
        });
        // A placeholder nothing fills (#558) is a violation before the dry run
        const placeholders = findPlaceholders(q.sql, { dialect: sqlDialectOf(runsOn().databaseType) });
        const violations = [...check.violations, ...(placeholders.length > 0 ? [placeholderError(placeholders)] : [])];
        if (placeholders.length > 0) dryRunFailure = { message: placeholderError(placeholders), code: UNFILLED_PLACEHOLDER };
        if (violations.length > 0) return { check, violations, dryRunPassed: false };
        try {
          const at = runsOn();
          const { data } = await discoveryService.validateQuery(at.connectionId, q.sql, at.databaseName);
          if (data.ok) return { check, violations: [], dryRunPassed: true };
          const warehouseError = shownWarehouseError({ code: data.code, message: data.error });
          dryRunFailure = { message: data.error, code: errorCodeOf(data) };
          return {
            check,
            violations: [`The warehouse dry run failed: ${warehouseError}`],
            dryRunPassed: false,
            warehouseError,
          };
        } catch (err) {
          if ((err as { code?: string })?.code === 'READ_ONLY_VIOLATION') {
            dryRunFailure = { message: messageOf(err) };
            return { check, violations: [`The query is not read-only: ${messageOf(err)}`], dryRunPassed: false };
          }
          // Connection failure: the SQL is not at fault. The Executor runs its own dry run and reports the error.
          return { check, violations: [], dryRunPassed: false };
        }
      };

      const elsewhere = await notOnOneConnection(query);
      if (elsewhere === 'several') return escalate(NEEDS_SEVERAL_CONNECTIONS, {});
      if (elsewhere) return refuse(elsewhere, {});
      let outcome = await attempt(query);
      let repairs = 0;
      let firstViolations: string[] | undefined;
      const requirementViolations = unmetRequirementViolations(checkQueryRequirements(query, false));
      let repairSuggestions: string[] | undefined;

      if (outcome.violations.length > 0 || requirementViolations.length > 0) {
        // Unmet requirements go with the other violations into the single repair (DA3.3)
        const sentViolations = [...outcome.violations, ...requirementViolations];
        firstViolations = sentViolations;
        emit({ type: 'simple_check_failed', phase: 'validate', attempt: 1, violations: sentViolations });
        const broken = outcome.warehouseError ? await brokenIn(query, outcome.warehouseError) : null;
        if (broken) {
          recordFailure('final');
          return refuse(broken, { violations: firstViolations });
        }

        // ── One repair call with the specific violations ──
        const routerPrompt = buildRouterPrompt({
          databaseType: place ? runsOn().databaseType : promptDatabaseType(state),
          clarificationRound: state.clarificationRound,
          datasets: state.relevantDatasetDetails ?? [],
          otherDatasetNames: [],
          relationships: state.contextPack?.relationships ?? [],
          semanticContext: state.semanticContext,
          verifiedExamples: state.contextPack?.verifiedExamples,
          userPreferences: state.userPreferences ?? [],
          previousTurn: state.previousTurn,
          conversationContext: state.conversationContext,
          today: state.today,
          todayKind: state.todayKind,
        }) + buildLeftOutSqlSection(state.partialAnswer);
        // DA3.5: closest real names for an unknown table or column in the dry run error (context pack only)
        const named = outcome.warehouseError
          ? suggestRepairNames({
              error: outcome.warehouseError,
              databaseType: runsOn().databaseType,
              datasets: packDetails,
              datasetsUsed: outcome.check.datasets,
            })
          : null;
        if (named) repairSuggestions = named.suggestions;
        const messages = [
          new SystemMessage(routerPrompt),
          new HumanMessage(state.userQuestion),
          new AIMessage(`route: simple\nquery: ${JSON.stringify(query)}`),
          new HumanMessage(
            'The query was rejected by these checks:\n' +
              sentViolations.map((v) => `- ${v}`).join('\n') +
              (named ? `\n\n${formatNameSuggestions(named)}` : '') +
              '\n\nReturn the corrected query for the same question. Fix every violation; join only through declared relationships, ' +
              'use only columns from the schemas, and report datasetsUsed, relationshipsUsed and measureDatasets exactly.',
          ),
        ];
        let repaired: RouterQuery | null = null;
        let repairError: string | null = null;
        try {
          const structured = repairLlm.withStructuredOutput(RouterQuerySchema, { name: 'repair_query', includeRaw: true });
          const { response } = await traceStructured<any>(tracer, 
            { phase: 'validate', purpose: 'simple_query_repair', structuredOutput: true },
            messages,
            structured,
          );
          tokens = mergeTokenUsage(tokens, extractTokenUsage(response.raw));
          repaired = response.parsed?.sql ? normalizeRouterQuery(response.parsed as RouterQuery) : null;
        } catch (err) {
          // A model call past its time limit ends the answer (DA5.1)
          if (isLlmTimeoutError(err)) {
            recordFailure('final');
            throw err;
          }
          repairError = traceErrorText(err);
        }
        repairs = 1;
        recordFailure(repaired ? 'first' : 'final');
        if (!repaired) {
          return escalate(
            `the query failed its checks and the repair ${repairError ? `call failed (${repairError})` : 'returned no query'}: ${sentViolations.join(' ')}`,
            { repairs, violations: firstViolations, ...(repairSuggestions ? { repairSuggestions } : {}) },
          );
        }
        const brokenRepair = await brokenIn(repaired, null);
        if (brokenRepair) return refuse(brokenRepair, { repairs, violations: firstViolations });
        const repairedElsewhere = await notOnOneConnection(repaired);
        if (repairedElsewhere === 'several') return escalate(NEEDS_SEVERAL_CONNECTIONS, { repairs, violations: firstViolations });
        if (repairedElsewhere) return refuse(repairedElsewhere, { repairs, violations: firstViolations });
        query = repaired;
        outcome = await attempt(query);
        // Still unmet after the repair: accepted, recorded, stated as a caveat (no third call)
        checkQueryRequirements(query, requirementViolations.length > 0);
        recordFailure('final');
        if (outcome.violations.length > 0) {
          emit({ type: 'simple_check_failed', phase: 'validate', attempt: 2, violations: outcome.violations });
          const brokenAgain = outcome.warehouseError ? await brokenIn(query, outcome.warehouseError) : null;
          if (brokenAgain) return refuse(brokenAgain, { repairs, violations: firstViolations });
          return escalate(`the query failed its checks twice: ${outcome.violations.join(' ')}`, {
            repairs,
            violations: firstViolations,
            ...(repairSuggestions ? { repairSuggestions } : {}),
          });
        }
      }

      // ── Passed: plan, join plan and query spec for the Executor ──
      const { check } = outcome;
      const datasets = check.datasets;
      const step: GroundedStep = {
        stepId: 1,
        strategy: 'sql',
        datasets: [...datasets],
        bridgeDatasets: [],
        status: datasets.length > 1 ? 'ok' : 'single',
        tree: check.tree,
        alternatives: [],
        droppedDatasets: [],
        warnings: [],
        relationshipsUsed: [...query.relationshipsUsed],
        ...(place ? { sourceKey: (place as QuerySource).sourceKey } : {}),
        ...(check.fanOut
          ? { fanOut: { classification: check.fanOut.classification, measureDatasets: check.measureDatasets, reasons: check.fanOut.reasons } }
          : {}),
      };
      const joinPlan: JoinPlanArtifact = {
        version: 2,
        relevantDatasets: datasets
          .filter((d) => known.has(d))
          .map((d) => {
            const k = known.get(d)!;
            return { name: k.name, description: k.description ?? '', source: k.source ?? '', yaml: k.yaml ?? '', ...queryDatasetFields(k), ...(state.sources?.sourceKeyOf(k.name) ? { sourceKey: state.sources.sourceKeyOf(k.name)! } : {}) };
          }),
        joinPaths: joinPathsFromSteps([step]),
        notes: '',
        steps: [step],
        warnings: [],
        timings: { resolveMs: 0, totalMs: Date.now() - started },
      };
      const querySpec: QuerySpec = {
        stepId: 1,
        description: query.description,
        fullSql: query.sql,
        expectedColumns: query.expectedColumns,
        notes: query.assumptions.join('; '),
        chart: query.chart ?? null,
        relationshipsUsed: [...query.relationshipsUsed],
        datasetsUsed: [...datasets],
        measureDatasets: check.measureDatasets,
        groupByColumns: [...query.groupByColumns],
        ...(query.reconcileSql ? { reconcileSql: query.reconcileSql } : {}),
        ...(outcome.dryRunPassed ? { dryRunPassed: true } : {}),
      };
      // The router's own ambiguities, then the (possibly repaired) query's assumptions
      const base = state.plan;
      const plan = planFromRouterQuery(
        {
          intent: base?.intent || query.description,
          ambiguities: (base?.ambiguities ?? []).filter((a) => a.question !== QUERY_ASSUMPTION),
          confidenceLevel: base?.confidenceLevel ?? 'medium',
          followUpOf: base?.followUpOf ?? null,
        },
        query,
        datasets,
      );
      const routing: RoutingInfo = {
        ...baseRouting,
        tier: 'simple',
        repairs,
        ...(firstViolations ? { violations: firstViolations } : {}),
        ...(check.fanOut ? { fanOut: check.fanOut.classification } : {}),
        ...(repairSuggestions ? { repairSuggestions } : {}),
      };

      emit({ type: 'phase_artifact', phase: 'validate', artifact: { ...joinPlan, querySpecs: [querySpec], routing } });
      emit({ type: 'token_update', phase: 'validate', tokensUsed: tokens });
      emit({ type: 'phase_complete', phase: 'validate' });

      return {
        routing,
        routerQuery: query,
        plan,
        joinPlan,
        querySpecs: [querySpec],
        ...(place ? stateSource(place) : {}),
        ...(requirementsReport ? { requirementsReport } : {}),
        currentPhase: 'validate',
        tokensUsed: tokens,
      };
    } catch (error) {
      // Topology or schema load failed: the analytical tier reports its own grounding error.
      return escalate(`the query could not be checked (${traceErrorText(error)})`, {});
    }
  };
}
