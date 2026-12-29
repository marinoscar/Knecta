import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { endsNodeRetries, isLlmTimeoutError } from '../utils/activity';
import { z } from 'zod';
import { buildLeftOutSqlSection } from '../partial-answer/partial-answer.prompt';
import { DataAgentStateType } from '../state';
import { QuerySpec } from '../types';
import { EmitFn } from '../graph';
import { buildSqlBuilderPrompt } from '../prompts/sql-builder.prompt';
import { buildSqlBuilderFollowUpSection } from '../prompts/follow-up.prompt';
import { NeoOntologyService } from '../../../ontologies/neo-ontology.service';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer, emitInvalidOutputRetry, traceStructured } from '../utils/data-agent-tracer';
import { ChartIntentSchema } from '../charts/build-chart-spec';
import { applyUsedJoins, joinCheckReport, QueryJoinCheck } from '../utils/join-check';
import { checkPart, sidesOf } from '../combine/check-part';
import { databaseTypeOfStep, dialectOfStep, sharesConnection } from '../utils/step-engine';
import { combineRefusal } from '../utils/source-routing';
import { datasetsIn, sqlDialectOf, tableRef } from '../../../common/sql/sql-analysis';
import { PLACEHOLDER_FEEDBACK, stepValueProblems } from '../sql/step-values';
import { buildVerifiedExamplesSection } from '../prompts/verified-examples.prompt';
import {
  acceptedUnmetKeys,
  buildRequirementsReport,
  checkRequirements,
  unmetRequirementViolations,
} from '../utils/question-requirements';
import { queryDatasetFields } from '../utils/dataset-queries';

export const QuerySpecSchema = z.object({
  queries: z.array(z.object({
    stepId: z.number().describe('The step ID from the plan'),
    description: z.string().describe('What this query does'),
    fullSql: z.string().describe('Full query without artificial LIMIT'),
    expectedColumns: z.array(z.string()).describe('Expected column names in the result'),
    notes: z.string().describe('Any notes about the query'),
    chart: ChartIntentSchema.nullable().optional()
      .describe('Only for steps with a chartType: which result columns to plot. Column names must be in expectedColumns. Null otherwise.'),
    relationshipsUsed: z.array(z.string())
      .describe('Names of the relationships the query joins through, exactly as listed for the step. Empty for a one-dataset query.'),
    datasetsUsed: z.array(z.string())
      .describe('Every dataset the query reads (dataset names, bridge tables included).'),
    measureDatasets: z.array(z.string())
      .describe('Datasets whose columns the query aggregates (SUM, COUNT, AVG, ...). Empty when nothing is aggregated.'),
    groupByColumns: z.array(z.string())
      .describe('Output column names that identify one result row (the GROUP BY, as result aliases). Empty for a single total.'),
    reconcileSql: z.string().nullable()
      .describe('Only for steps that must pre-aggregate (fan-out guard): one row with each additive measure column of the main query, same aliases, aggregated on its own dataset with the same filters. Null otherwise.'),
  })),
});

/**
 * Structured output to QuerySpecs: the fan-out fields (DA2.8) default to empty
 * lists, and an empty or null reconcileSql is dropped.
 */
export function normalizeQuerySpecs(queries: any[] | null | undefined): QuerySpec[] {
  return (queries ?? []).map((q) => {
    const { reconcileSql, ...rest } = q ?? {};
    const spec: QuerySpec = {
      ...rest,
      measureDatasets: Array.isArray(q?.measureDatasets) ? q.measureDatasets : [],
      groupByColumns: Array.isArray(q?.groupByColumns) ? q.groupByColumns : [],
    };
    if (typeof reconcileSql === 'string' && reconcileSql.trim()) spec.reconcileSql = reconcileSql.trim();
    return spec;
  });
}

/** Reason code set on `cannotAnswer` when no query could be generated */
export const SQL_GENERATION_FAILED = 'sql_generation_failed';

/** Reason code prefix set on `cannotAnswer` when queries failed the join check twice */
export const JOIN_CHECK_FAILED = 'join_check_failed';

/** Number of structured-output attempts before giving up (first call + one retry) */
const MAX_SQL_BUILDER_ATTEMPTS = 2;

export function createSqlBuilderNode(
  llm: any,
  neoOntologyService: NeoOntologyService,
  ontologyId: string,
  runDatabaseType: string,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
  /**
   * `dataAgent.guards.requirementsCheck.enabled` (DA3.3): unmet requirements of
   * the question are an input to the one regeneration; off keeps the node as before.
   */
  requirementsCheck = false,
  /**
   * Research sub-runs only (DA4.12, #345): the SQL of the findings this
   * sub-question depends on, to reuse as CTEs. Empty keeps the prompt as before.
   */
  dependencyContext = '',
) {
  const sqlGenerationFailed = (
    detail: string,
    tokensUsed: { prompt: number; completion: number; total: number },
  ): Partial<DataAgentStateType> => {
    const cannotAnswer = { reason: SQL_GENERATION_FAILED, detail };
    emit({ type: 'phase_artifact', phase: 'sql_builder', artifact: [] });
    emit({ type: 'token_update', phase: 'sql_builder', tokensUsed });
    emit({ type: 'phase_complete', phase: 'sql_builder' });
    return {
      querySpecs: [],
      cannotAnswer,
      currentPhase: 'sql_builder',
      error: `SQL Builder error: ${detail}`,
      tokensUsed,
    };
  };

  return async (state: DataAgentStateType): Promise<Partial<DataAgentStateType>> => {
    emit({ type: 'phase_start', phase: 'sql_builder', description: 'Generating SQL queries for each step' });

    // Requirements check (DA3.3): the question's grounded requirements, when the guard is on
    const grounded = requirementsCheck ? state.questionRequirements : null;
    const previouslySentBack = state.requirementsReport?.sentBack === true;

    try {
      const plan = state.plan!;
      // #649: with several connections, the type of the one the answer was routed to
      const databaseType = state.sources ? state.databaseType : runDatabaseType;
      const joinPlan = state.joinPlan ?? { relevantDatasets: [], joinPaths: [], notes: '' };

      // A plan with no SQL step needs no query (python-only analysis)
      const needsSql = plan.steps.some((s) => (s.strategy === 'sql' || s.strategy === 'sql_then_python') && !s.combine);
      if (!needsSql) {
        emit({ type: 'phase_artifact', phase: 'sql_builder', artifact: [] });
        emit({ type: 'phase_complete', phase: 'sql_builder' });
        return {
          querySpecs: [],
          // No SQL to check: every checkable requirement is inconclusive
          ...(grounded
            ? { requirementsReport: buildRequirementsReport(grounded, checkRequirements(grounded.requirements, []), previouslySentBack) }
            : {}),
          currentPhase: 'sql_builder',
          error: null,
          tokensUsed: { prompt: 0, completion: 0, total: 0 },
        };
      }

      // If joinPlan has no dataset details yet (e.g. on revision), fetch them
      let enrichedJoinPlan = joinPlan;
      if (joinPlan.relevantDatasets.length === 0 && plan.steps.length > 0) {
        const allDatasets = new Set<string>();
        plan.steps.forEach((s) => s.datasets.forEach((d) => allDatasets.add(d)));
        const details = await neoOntologyService.getDatasetsByNames(ontologyId, [...allDatasets]);
        enrichedJoinPlan = {
          ...joinPlan,
          relevantDatasets: details.map((ds) => ({
            name: ds.name,
            description: ds.description,
            source: ds.source,
            yaml: ds.yaml,
            ...queryDatasetFields(ds),
            ...(state.sources?.sourceKeyOf(ds.name) ? { sourceKey: state.sources.sourceKeyOf(ds.name)! } : {}),
          })),
        };
      }

      const engineName = (type: string) => (type === 's3' || type === 'azure_blob' ? 'DuckDB' : type);
      const dialectType = engineName(databaseType);
      // #649: steps on several connections; those that feed a combine are checked for what it needs
      const combines = plan.steps.filter((s) => s.combine);
      const engines = { sources: state.sources, databaseType, joinPlan: enrichedJoinPlan };
      const stepDialects = state.sources && !databaseType
        ? Object.fromEntries(plan.steps.map((s) => [s.id, engineName(databaseTypeOfStep(engines, s.id))]))
        : null;
      // The combine statement is written later, when its tables exist
      const ownQueries = (queries: any[] | null | undefined) => normalizeQuerySpecs(queries).filter((q) => !combines.some((s) => s.id === q.stepId));

      const systemPrompt = buildSqlBuilderPrompt(
        plan,
        enrichedJoinPlan,
        dialectType,
        state.revisionDiagnosis,
        !!webSearchTool,
        state.semanticContext,
        stepDialects,
        state.today,
        state.todayKind,
      ) + buildSqlBuilderFollowUpSection(plan, state.previousTurn) + buildVerifiedExamplesSection(state.contextPack?.verifiedExamples)
        + (dependencyContext ? `\n\n${dependencyContext}` : '')
        + buildLeftOutSqlSection(state.partialAnswer);

      // Do NOT bind web search tool here — server-side tools (OpenAI/Anthropic web search)
      // interfere with withStructuredOutput, causing response.parsed to be null and
      // returning no queries. Web search is available in other phases (Python
      // analysis, verification, explainer) that use llm.invoke() instead of withStructuredOutput.
      const structuredLlm = llm.withStructuredOutput(QuerySpecSchema, {
        name: 'generate_queries',
        includeRaw: true,
      });

      const messages = [
        new SystemMessage(systemPrompt),
        new HumanMessage(
          `Generate SQL queries for the plan. User question: "${state.userQuestion}"`,
        ),
      ];

      // Call structured output; on an empty result or an exception retry once.
      // There is no fallback query: a guessed query would be executed and explained
      // as if it answered the question.
      let nodeTokens = { prompt: 0, completion: 0, total: 0 };
      let querySpecs: QuerySpec[] = [];
      let lastFailure = 'structured output produced no queries';
      for (let attempt = 1; attempt <= MAX_SQL_BUILDER_ATTEMPTS && querySpecs.length === 0; attempt++) {
        if (attempt > 1) emitInvalidOutputRetry(tracer, 'sql_builder', attempt, MAX_SQL_BUILDER_ATTEMPTS);
        try {
          const { response } = await traceStructured<any>(tracer, 
            {
              phase: 'sql_builder',
              purpose: attempt === 1 ? 'query_generation' : 'query_generation_retry',
              structuredOutput: true,
            },
            messages,
            structuredLlm,
          );
          nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(response.raw));
          // Null-safe access: response.parsed can be null when structured output fails
          querySpecs = ownQueries(response.parsed?.queries);
          if (querySpecs.length === 0) {
            lastFailure = 'structured output produced no queries';
          }
        } catch (invokeError) {
          // A model call past its time limit ends the answer (DA5.1)
          if (isLlmTimeoutError(invokeError)) throw invokeError;
          lastFailure = invokeError instanceof Error ? invokeError.message : String(invokeError);
          if (endsNodeRetries(invokeError)) break;
        }
      }

      if (querySpecs.length === 0) {
        return sqlGenerationFailed(lastFailure, nodeTokens);
      }

      // ── Requirements check (DA3.3): what the question states, against the SQL of every step ──
      // With a combine (#649) the statement that ranks and cuts is not written yet: not checked, and reported so.
      // Requirements already accepted as unmet (a previous send-back) are not sent back again.
      const checkSpecs = (specs: QuerySpec[]) => (grounded ? checkRequirements(grounded.requirements, combines.length > 0 ? [] : specs.map((q) => q.fullSql), state.contextPack) : []);
      let requirementChecks = checkSpecs(querySpecs);
      const requirementViolations = unmetRequirementViolations(requirementChecks, acceptedUnmetKeys(state.requirementsReport));
      const requirementsSentBack = requirementViolations.length > 0;

      // ── Join check: relationships must come from the step's join tree or alternatives,
      //    and the joins parsed from each statement must be those relationships (DA4.3) ──
      const joinCheckOptions = { dialect: state.sources ? (stepId: number) => dialectOfStep(engines, stepId) : sqlDialectOf(databaseType) };
      const checkParts = (specs: QuerySpec[]) => {
        const found = { problems: [] as string[], advice: [] as string[] };
        const tables = enrichedJoinPlan.relevantDatasets.map(tableRef);
        for (const { combine } of combines) {
          for (const { stepId, sourceKey } of combine!.inputs) {
            const spec = specs.find((q) => q.stepId === stepId);
            const part = spec
              ? checkPart(spec.fullSql, dialectOfStep(engines, stepId), sidesOf(combine!.links, stepId), datasetsIn(tables, sourceKey))
              : { problems: ['there is no query for this step'], advice: [] };
            found.problems.push(...part.problems.map((p) => `Step ${stepId}: ${p}.`));
            found.advice.push(...part.advice.map((p) => `Step ${stepId}: ${p}.`));
          }
        }
        return found;
      };
      let joinReport = joinCheckReport(querySpecs, enrichedJoinPlan, joinCheckOptions);
      let joinChecks: QueryJoinCheck[] = joinReport.checks;
      let violations = joinReport.violations;
      // ── References to earlier steps and placeholders (#558): what nothing can fill is sent back once.
      //    One that is left does not cost the answer: the executor stops only that step. ──
      const placeholderProblems = stepValueProblems({
        steps: plan.steps.filter((s) => !s.combine),
        querySpecs,
        dialect: joinCheckOptions.dialect,
        ...(state.sources ? { shares: (id: number, earlier: number) => sharesConnection(engines, id, earlier) } : {}),
      });
      let parts = checkParts(querySpecs);
      const partProblems = [...parts.problems, ...parts.advice];
      if (violations.length > 0 || requirementsSentBack || placeholderProblems.length > 0 || partProblems.length > 0) {
        // The one regeneration: join violations, unmet requirements, placeholders, or several of them
        const joinFailed = violations.length > 0;
        const originalSpecs = querySpecs;
        if (joinFailed) emit({ type: 'join_check_failed', phase: 'sql_builder', attempt: 1, violations });
        const feedback = [
          ...(joinFailed ? ['Your previous queries were rejected by the join check:\n' + violations.map((v) => `- ${v}`).join('\n')] : []),
          ...(requirementsSentBack
            ? ['Your previous queries do not do what the question explicitly states:\n' + requirementViolations.map((v) => `- ${v}`).join('\n')]
            : []),
          ...(placeholderProblems.length > 0
            ? ['Your previous queries hold values that cannot be filled in:\n' + placeholderProblems.map((v) => `- ${v}`).join('\n') + `\n${PLACEHOLDER_FEEDBACK}`]
            : []),
          ...(partProblems.length > 0
            ? ['The results of these queries are joined to those of other connections, and cannot be as they are:\n' + partProblems.map((v) => `- ${v}`).join('\n')]
            : []),
        ].join('\n\n');
        const retryMessages = [
          ...messages,
          new HumanMessage(
            feedback +
              '\n\nPrevious queries:\n' +
              querySpecs.map((q) => `Step ${q.stepId}:\n${q.fullSql}\nrelationshipsUsed: ${JSON.stringify(q.relationshipsUsed ?? [])}\ndatasetsUsed: ${JSON.stringify(q.datasetsUsed ?? [])}`).join('\n\n') +
              '\n\nRegenerate ALL queries. Join only through the relationships listed for each step (its join tree, or one alternative), ' +
              'and report relationshipsUsed and datasetsUsed exactly.' +
              (requirementsSentBack ? ' Make the queries satisfy every requirement listed above.' : ''),
          ),
        ];
        let regenerated: QuerySpec[] = [];
        try {
          const { response } = await traceStructured<any>(tracer, 
            {
              phase: 'sql_builder',
              purpose: joinFailed
                ? 'query_generation_join_check_retry'
                : requirementsSentBack
                  ? 'query_generation_requirements_retry'
                  : placeholderProblems.length > 0
                    ? 'query_generation_placeholder_retry'
                    : 'query_generation_parts_retry',
              structuredOutput: true,
            },
            retryMessages,
            structuredLlm,
          );
          nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(response.raw));
          regenerated = ownQueries(response.parsed?.queries);
        } catch (invokeError) {
          if (isLlmTimeoutError(invokeError)) throw invokeError;
          violations = [
            ...violations,
            `Regeneration failed: ${invokeError instanceof Error ? invokeError.message : String(invokeError)}`,
          ];
        }
        if (regenerated.length > 0) {
          querySpecs = regenerated;
          joinReport = joinCheckReport(querySpecs, enrichedJoinPlan, joinCheckOptions);
          joinChecks = joinReport.checks;
          violations = joinReport.violations;
        } else if (!violations.some((v) => v.startsWith('Regeneration failed'))) {
          violations = [...violations, 'Regeneration produced no queries.'];
        }

        // Sent back for requirements (DA3.3) or placeholders (#558) only: a regeneration that
        // failed or broke the join check does not cost the answer; the original queries stand,
        // their unmet requirements are stated as caveats, and the executor stops a step it cannot fill.
        if (!joinFailed && (violations.length > 0 || regenerated.length === 0)) {
          querySpecs = originalSpecs;
          violations = [];
          joinChecks = joinCheckReport(querySpecs, enrichedJoinPlan, joinCheckOptions).checks;
        }
        requirementChecks = checkSpecs(querySpecs);
        parts = checkParts(querySpecs);

        if (violations.length > 0) {
          // Second violation: the step fails. Nothing is executed; no free-form join runs.
          emit({ type: 'join_check_failed', phase: 'sql_builder', attempt: 2, violations });
          const cannotAnswer = {
            reason:
              'The generated query joined tables through relationships the ontology does not declare for this question, ' +
              `even after one regeneration (${violations.join(' ')}). No data was queried: the agent does not run free-form joins.`,
            detail: `${JOIN_CHECK_FAILED}: ${violations.join(' | ')}`,
          };
          emit({ type: 'phase_artifact', phase: 'sql_builder', artifact: querySpecs });
          emit({ type: 'token_update', phase: 'sql_builder', tokensUsed: nodeTokens });
          emit({ type: 'phase_complete', phase: 'sql_builder' });
          return {
            querySpecs: [],
            cannotAnswer,
            currentPhase: 'sql_builder',
            error: `SQL Builder error: ${JOIN_CHECK_FAILED}`,
            tokensUsed: nodeTokens,
          };
        }
      }

      // #649: a result that cannot be joined, or not completely, after the one regeneration
      if (parts.problems.length > 0) {
        const cannotAnswer = combineRefusal([...new Set(combines.flatMap((s) => s.combine!.inputs.map((i) => i.sourceKey)))]);
        emit({ type: 'phase_artifact', phase: 'sql_builder', artifact: querySpecs });
        emit({ type: 'token_update', phase: 'sql_builder', tokensUsed: nodeTokens });
        emit({ type: 'phase_complete', phase: 'sql_builder' });
        return { querySpecs: [], cannotAnswer, currentPhase: 'sql_builder', error: `SQL Builder error: ${parts.problems.join(' ')}`, tokensUsed: nodeTokens };
      }

      // ── Column validation against YAML schemas (defense-in-depth) ──
      const knownColumns = new Set<string>();
      for (const ds of enrichedJoinPlan.relevantDatasets) {
        // Extract field names from YAML using simple regex
        const fieldMatches = ds.yaml.matchAll(/^\s*-?\s*name:\s*(\S+)/gm);
        for (const match of fieldMatches) {
          knownColumns.add(match[1].toLowerCase());
        }
      }

      // Warn if expectedColumns reference unknown fields
      if (knownColumns.size > 0) {
        for (const qs of querySpecs) {
          for (const col of qs.expectedColumns) {
            if (!knownColumns.has(col.toLowerCase())) {
              qs.notes += qs.notes ? ` WARNING: "${col}" not found in YAML schemas.` : `WARNING: "${col}" not found in YAML schemas.`;
            }
          }
        }
      }

      emit({ type: 'phase_artifact', phase: 'sql_builder', artifact: querySpecs });
      emit({ type: 'token_update', phase: 'sql_builder', tokensUsed: nodeTokens });
      emit({ type: 'phase_complete', phase: 'sql_builder' });

      return {
        querySpecs,
        ...(grounded
          ? { requirementsReport: buildRequirementsReport(grounded, requirementChecks, requirementsSentBack || previouslySentBack) }
          : {}),
        // Record the relationships used; join paths become the edges actually joined
        ...(joinPlan?.steps?.length ? { joinPlan: applyUsedJoins(joinPlan, querySpecs, joinChecks) } : {}),
        currentPhase: 'sql_builder',
        error: undefined,
        tokensUsed: nodeTokens,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return sqlGenerationFailed(msg, { prompt: 0, completion: 0, total: 0 });
    }
  };
}
