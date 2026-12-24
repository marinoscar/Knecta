import { TableKeys, isQueryDataset } from '../../sources/dataset-source';
import { candidateEnds } from '../types/relationship-candidate';
import { z } from 'zod';
import { AgentStateType } from '../state';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { SemanticModelsService } from '../../semantic-models.service';
import { databasesLabel, fallbackModelName, promptConnectionOfDataset } from '../../sources/run-sources';
import { OSIAIContext, OSIDataset } from '../osi/types';
import { buildGenerateRelationshipsPrompt } from '../prompts/generate-relationships-prompt';
import {
  RelationshipSelectionSchema,
  numberCandidates,
  sanitiseSelection,
} from '../relationships/relationship-proposals';
import { extractJson, extractTokenUsage } from '../utils';
import { ContextCall, ContextExceedsModelWindowError, PhaseWindow, runWithContext } from '../../context/context-window';
import { extractTextContent } from '../../../data-agent/agent/utils/content-extractor';
import { Logger } from '@nestjs/common';

const logger = new Logger('GenerateRelationships');

const RelationshipOutputSchema = RelationshipSelectionSchema;

function parseSelection(extracted: Record<string, any> | null): z.infer<typeof RelationshipOutputSchema> | null {
  if (!extracted) return null;
  const parsed = RelationshipOutputSchema.safeParse(extracted);
  return parsed.success ? parsed.data : null;
}

export function createGenerateRelationshipsNode(
  llm: BaseChatModel,
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
  /** The model of the `relationships` phase and its context window. */
  window?: PhaseWindow,
) {
  async function invokeAndParse(
    llmInstance: BaseChatModel,
    prompt: string,
    call: ContextCall,
  ): Promise<{ parsed: z.infer<typeof RelationshipOutputSchema> | null; rawResponse: any }> {
    try {
      const structured = llmInstance.withStructuredOutput(RelationshipOutputSchema, {
        name: 'generate_relationships',
        includeRaw: true,
      });
      const result = await runWithContext(llmInstance, prompt, call, (message) => structured.invoke([message]));
      return { parsed: parseSelection(result.parsed as Record<string, any>), rawResponse: result.raw };
    } catch (err) {
      if (err instanceof ContextExceedsModelWindowError) throw err;
      // The name only: the message can quote the prompt or the answer
      logger.warn(`withStructuredOutput failed, falling back to plain invoke (${(err as Error)?.name ?? 'error'})`);
      const response = await runWithContext(llmInstance, prompt, call, (message) => llmInstance.invoke([message]));
      const content = extractTextContent(response.content);
      const parsed = parseSelection(extractJson(content));
      return { parsed, rawResponse: response };
    }
  }

  return async (state: AgentStateType) => {
    if (state.datasets.length === 0) {
      logger.warn('No datasets available for relationship generation');
      return {
        relationships: [],
        relationshipProposals: [],
        modelAiContext: null,
      };
    }

    // Build dataset summaries for the prompt
    const connectionOf = (ds: OSIDataset) => {
      const connection = promptConnectionOfDataset(ds, state.sources ?? [], { stated: true });
      return connection ? { connection } : {};
    };
    const datasetSummaries = state.datasets.map(ds => ({
      name: ds.name,
      // A query dataset is named as a query: its text never enters a prompt (#673)
      source: isQueryDataset(ds) ? 'a query' : ds.source,
      ...connectionOf(ds),
      primaryKey: ds.primary_key || [],
      columns: (ds.fields || []).map(f => f.name),
    }));

    // SMQ.7: candidates built in code, numbered; the model may only pick ids
    // or propose a pair by exact names. Junction tables are flagged, never a
    // many-to-many relationship.
    const junctionKeys = new Set((state.junctionTables ?? []).map((t) => t.toLowerCase()));
    const keys = new TableKeys(state.datasets);
    for (const c of state.relationshipCandidates) {
      if (junctionKeys.has(keys.of(candidateEnds(c)[0]))) c.fromJunction = true;
    }
    const numbered = numberCandidates(state.relationshipCandidates, state.datasets);
    const junctionDatasets = state.datasets
      .filter((d) => junctionKeys.has(keys.ofDataset(d)))
      .map((d) => d.name);

    const prompt = buildGenerateRelationshipsPrompt({
      modelName: state.modelName || fallbackModelName(state.sources),
      databaseName: databasesLabel(state.sources),
      datasetSummaries,
      candidates: numbered,
      junctionDatasets,
      instructions: state.instructions || undefined,
      osiSpecText: state.osiSpecText || undefined,
    });

    const call: ContextCall = { phase: 'relationships', ...window, context: state.instructions };
    let selectionFailed = false;
    let parsed: z.infer<typeof RelationshipOutputSchema> | null = null;
    let rawResponse: any = null;
    try {
      ({ parsed, rawResponse } = await invokeAndParse(llm, prompt, call));
    } catch (err) {
      if (err instanceof ContextExceedsModelWindowError) throw err;
      logger.warn(`Relationship selection call failed (${(err as Error)?.name ?? 'error'})`);
    }

    const callTokens = extractTokenUsage(rawResponse ?? {});
    const tokensUsed = {
      prompt: state.tokensUsed.prompt + callTokens.prompt,
      completion: state.tokensUsed.completion + callTokens.completion,
      total: state.tokensUsed.total + callTokens.total,
    };

    emitProgress({ type: 'token_update', tokensUsed });

    // Retry once at temperature 0.2 when the call answered nothing despite candidates
    const answeredNothing = (p: typeof parsed) =>
      !p || ((p.selected_candidate_ids ?? []).length === 0 && (p.proposed_relationships ?? []).length === 0);
    const hadCandidates = numbered.length > 0;
    let retried = false;

    if (hadCandidates && answeredNothing(parsed)) {
      retried = true;
      logger.warn(`Relationship selection answered nothing from ${numbered.length} candidates. Retrying with temperature=0.2...`);
      emitProgress({
        type: 'text',
        content: `Relationship selection produced no results from ${numbered.length} candidates. Retrying...`,
      });

      try {
        const retryLlm = (llm as any).bind({ temperature: 0.2 });
        const retryResult = await invokeAndParse(retryLlm, prompt, call);
        const retryTokens = extractTokenUsage(retryResult.rawResponse);
        tokensUsed.prompt += retryTokens.prompt;
        tokensUsed.completion += retryTokens.completion;
        tokensUsed.total += retryTokens.total;
        if (retryResult.parsed) parsed = retryResult.parsed;
      } catch (err) {
        if (err instanceof ContextExceedsModelWindowError) throw err;
        logger.warn(`Relationship selection retry failed (${(err as Error)?.name ?? 'error'})`);
      }
      emitProgress({ type: 'token_update', tokensUsed });
    }
    if (!parsed) {
      selectionFailed = true;
      logger.warn('Failed to parse relationship selection response; only declared keys go on to the proof');
    }

    const selection = sanitiseSelection(parsed, numbered, state.datasets);
    for (const r of selection.relationships) {
      const c = numbered.find((n) => n.id === r.id)?.candidate;
      if (c?.fromJunction) r.junction = true;
    }
    const modelAiContext = ((parsed?.model_ai_context ?? null) as unknown) as OSIAIContext | null;

    if (hadCandidates && selection.relationships.length === 0) {
      emitProgress({
        type: 'text',
        content: `Warning: no relationship was selected from ${numbered.length} candidates. The model will be saved without relationships.`,
      });
    }

    // Update progress
    await semanticModelsService.updateRunProgress(runId, {
      currentStep: 'generate_relationships',
      currentStepLabel: 'Generating Relationships',
      completedTables: state.datasets.length,
      totalTables: state.selectedTables.length,
      failedTables: state.failedTables,
      percentComplete: 85,
      tokensUsed,
      partialModel: {
        datasets: state.datasets,
        foreignKeys: state.foreignKeys,
        tableMetrics: state.tableMetrics,
        relationships: [],
      },
      tableStatus: [],
      steps: [],
    }).catch(() => {});

    logger.log(
      `Selected ${selection.relationships.length} relationships from ${numbered.length} candidates ` +
        `(${selection.unknownIds} unknown ids, ${selection.droppedNames} proposals with unknown names dropped; ${callTokens.total} tokens)`,
    );

    return {
      // Metrics come only from propose_metrics (SMQ.8)
      relationshipProposals: selection.relationships,
      modelAiContext,
      tokensUsed,
      relationshipDetail: {
        candidates: numbered.length,
        declared: numbered.filter((n) => n.candidate.source === 'database_constraint').length,
        picked: selection.relationships.filter((r) => r.origin !== 'model_suggested').length,
        modelProposed: selection.relationships.filter((r) => r.origin === 'model_suggested').length,
        unknownIds: selection.unknownIds,
        droppedNames: selection.droppedNames,
        duplicateProposals: selection.duplicateProposals,
        notPicked: selection.notPicked,
        retried,
        selectionFailed,
      },
    };
  };
}
