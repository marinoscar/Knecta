import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { z } from 'zod';
import { DataAgentStateType } from '../state';
import { QuerySpec } from '../types';
import { EmitFn } from '../graph';
import { buildSqlBuilderPrompt } from '../prompts/sql-builder.prompt';
import { buildSqlBuilderFollowUpSection } from '../prompts/follow-up.prompt';
import { NeoOntologyService } from '../../../ontologies/neo-ontology.service';
import { extractTokenUsage, mergeTokenUsage } from '../utils/token-tracker';
import { DataAgentTracer } from '../utils/data-agent-tracer';
import { ChartIntentSchema } from '../charts/build-chart-spec';
import { buildVerifiedExamplesSection } from '../prompts/verified-examples.prompt';

const QuerySpecSchema = z.object({
  queries: z.array(z.object({
    stepId: z.number().describe('The step ID from the plan'),
    description: z.string().describe('What this query does'),
    fullSql: z.string().describe('Full query without artificial LIMIT'),
    expectedColumns: z.array(z.string()).describe('Expected column names in the result'),
    notes: z.string().describe('Any notes about the query'),
    chart: ChartIntentSchema.nullable().optional()
      .describe('Only for steps with a chartType: which result columns to plot. Column names must be in expectedColumns. Null otherwise.'),
  })),
});

/** Reason code set on `cannotAnswer` when no query could be generated */
export const SQL_GENERATION_FAILED = 'sql_generation_failed';

/** Number of structured-output attempts before giving up (first call + one retry) */
const MAX_SQL_BUILDER_ATTEMPTS = 2;

export function createSqlBuilderNode(
  llm: any,
  neoOntologyService: NeoOntologyService,
  ontologyId: string,
  databaseType: string,
  emit: EmitFn,
  tracer: DataAgentTracer,
  webSearchTool: Record<string, unknown> | null = null,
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

    try {
      const plan = state.plan!;
      const joinPlan = state.joinPlan!;

      // A plan with no SQL step needs no query (python-only analysis)
      const needsSql = plan.steps.some((s) => s.strategy === 'sql' || s.strategy === 'sql_then_python');
      if (!needsSql) {
        emit({ type: 'phase_artifact', phase: 'sql_builder', artifact: [] });
        emit({ type: 'phase_complete', phase: 'sql_builder' });
        return {
          querySpecs: [],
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
          })),
        };
      }

      const dialectType = (databaseType === 's3' || databaseType === 'azure_blob') ? 'DuckDB' : databaseType;

      const systemPrompt = buildSqlBuilderPrompt(
        plan,
        enrichedJoinPlan,
        dialectType,
        state.revisionDiagnosis,
        !!webSearchTool,
        state.semanticContext,
      ) + buildSqlBuilderFollowUpSection(plan, state.previousTurn) + buildVerifiedExamplesSection(state.contextPack?.verifiedExamples);

      // Do NOT bind web search tool here — server-side tools (OpenAI/Anthropic web search)
      // interfere with withStructuredOutput, causing response.parsed to be null and
      // returning no queries. Web search is available in other phases (navigator,
      // executor, explainer) that use llm.invoke() instead of withStructuredOutput.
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
        try {
          const { response } = await tracer.trace<any>(
            {
              phase: 'sql_builder',
              purpose: attempt === 1 ? 'query_generation' : 'query_generation_retry',
              structuredOutput: true,
            },
            messages,
            () => structuredLlm.invoke(messages),
          );
          nodeTokens = mergeTokenUsage(nodeTokens, extractTokenUsage(response.raw));
          // Null-safe access: response.parsed can be null when structured output fails
          querySpecs = response.parsed?.queries ?? [];
          if (querySpecs.length === 0) {
            lastFailure = 'structured output produced no queries';
          }
        } catch (invokeError) {
          lastFailure = invokeError instanceof Error ? invokeError.message : String(invokeError);
        }
      }

      if (querySpecs.length === 0) {
        return sqlGenerationFailed(lastFailure, nodeTokens);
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
