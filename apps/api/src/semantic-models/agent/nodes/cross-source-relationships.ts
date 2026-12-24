/**
 * `cross_source_relationships` (#644, #645): relationships between tables of
 * different connections. It runs after `prove_relationships`, only in a run
 * with several sources; nothing before it proposes or proves such a
 * relationship.
 *
 * Candidates come from code, the generation context and the model
 * (`relationships/cross-source/`). Each is proven on sampled keys; one that
 * fails stays out of the model and is reported. Off
 * (`semanticModel.crossSource.enabled`, or a limit of 0): no model call, no
 * read. Logs hold names, codes and counts; never a value or SQL.
 */
import { Logger } from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { SemanticModelsService } from '../../semantic-models.service';
import { RunSource, connectionOfDataset, fallbackModelName, promptConnection, severalSources } from '../../sources/run-sources';
import { ContextExceedsModelWindowError, PhaseWindow } from '../../context/context-window';
import type { AgentStateType } from '../state';
import { buildCrossSourceRelationshipsPrompt } from '../prompts/cross-source-relationships-prompt';
import { CrossSourceCandidate, SourceDataset, codeCandidates, proposalOf, sourceDatasets } from '../relationships/cross-source/candidates';
import { CrossSourceProofRunner, proveAcrossSources } from '../relationships/cross-source/prove-across-sources';
import { CrossSourceSelection, CrossSourceSelectionSchema, selectCandidates } from '../relationships/cross-source/selection';
import { RelationshipOutcome, countChecks, outcomeOf } from '../relationships/relationship-outcome';
import { RELATIONSHIP_CHECKED, checkedRelationship } from '../relationships/relationship-progress';
import { MAX_REPORT_LIST } from '../report/run-report';
import { extractTokenUsage } from '../utils';
import { createConcurrencyLimiter } from '../utils/concurrency';
import { SourceReads, tableConcurrency } from '../utils/source-reads';
import { invokeStructured } from './verify-model';

const logger = new Logger('CrossSourceRelationships');

const STEP = 'cross_source_relationships';
const LABEL = 'Relationships Across Connections';

export interface CrossSourceOptions {
  /** `semanticModel.crossSource`. */
  enabled: boolean;
  sampleKeys: number;
  maxCandidates: number;
  /** The model of the `relationships` phase and its context window. */
  window?: PhaseWindow;
  /** Time limit of one statement. */
  timeoutMs?: number;
}

export function createCrossSourceRelationshipsNode(
  llm: BaseChatModel,
  runner: CrossSourceProofRunner,
  semanticModelsService: SemanticModelsService,
  runId: string,
  emitProgress: (event: object) => void,
  options: CrossSourceOptions,
) {
  type Tokens = AgentStateType['tokensUsed'];

  const select = async (state: AgentStateType, datasets: SourceDataset[], found: CrossSourceCandidate[]) => {
    const tokensUsed: Tokens = { ...state.tokensUsed };
    let answer: CrossSourceSelection | null = null;
    const prompt = buildCrossSourceRelationshipsPrompt({
      modelName: state.modelName || fallbackModelName(state.sources),
      datasets: datasets.map((d) => ({ ...d, connection: promptConnection(d.sourceKey, state.sources) })),
      candidates: found.slice(0, options.maxCandidates),
      max: options.maxCandidates,
      instructions: state.instructions ?? undefined,
    });
    try {
      const call = { phase: 'relationships', ...options.window, context: state.instructions };
      const { candidate, raw } = await invokeStructured(llm, CrossSourceSelectionSchema, 'cross_source_relationships', prompt, call);
      const usage = extractTokenUsage(raw ?? {});
      for (const key of ['prompt', 'completion', 'total'] as const) tokensUsed[key] += usage[key];
      const parsed = CrossSourceSelectionSchema.safeParse(candidate);
      if (parsed.success) answer = parsed.data;
    } catch (err) {
      if (err instanceof ContextExceedsModelWindowError) throw err;
      // The name only: the message can quote the prompt
      logger.warn(`The call for relationships between connections failed in run ${runId} (${(err as Error)?.name ?? 'error'})`);
    }
    emitProgress({ type: 'token_update', tokensUsed });
    return { answer, tokensUsed };
  };

  return async (state: AgentStateType, config?: { signal?: AbortSignal }) => {
    const { sources } = state;
    if (!options.enabled || options.maxCandidates < 1 || !severalSources(sources)) return {};
    const profiles = state.tableProfiles ?? [];
    const datasets = sourceDatasets(state.datasets, profiles, sources);
    if (!datasets.some((d) => d.inRun) || new Set(datasets.map((d) => d.sourceKey)).size < 2) return {};
    const signal = config?.signal;
    emitProgress({ type: 'step_start', step: STEP, label: LABEL });

    const found = codeCandidates(datasets);
    const { answer, tokensUsed } = await select(state, datasets, found);
    signal?.throwIfAborted();
    const { candidates, excluded, dropped, overLimit } = selectCandidates(answer, found, {
      datasets,
      context: state.instructions,
      max: options.maxCandidates,
    });
    emitProgress({
      type: 'text',
      content:
        `Relationships between connections: ${candidates.length} candidates` +
        (excluded.length > 0 ? `, ${excluded.length} excluded by the context` : '') +
        (overLimit > 0 ? `, ${overLimit} over the limit and not checked` : ''),
    });

    const saveProgress = () =>
      semanticModelsService
        .updateRunProgress(runId, {
          currentStep: STEP,
          currentStepLabel: LABEL,
          completedTables: state.datasets.length,
          totalTables: state.selectedTables.length,
          failedTables: state.failedTables,
          percentComplete: 89,
          tokensUsed,
          tableStatus: [],
          steps: [],
        })
        .catch(() => {});

    const names = new Set([...(state.relationships ?? []).map((r) => r.name), ...(state.relationshipOutcomes ?? []).map((o) => o.key)]);
    const proposals = candidates.map((c, i) => ({ candidate: c, proposal: proposalOf(c, `x${i + 1}`, state.datasets, names) }));
    // One statement at a time per proof, each when its own connection has a free place
    const reads = new SourceReads();
    const limit = createConcurrencyLimiter(tableConcurrency());
    const outcomes: RelationshipOutcome[] = await Promise.all(
      proposals.map(({ candidate, proposal }) =>
        limit(async () => {
          signal?.throwIfAborted();
          const proof = await proveAcrossSources(
            proposal,
            endsOf(candidate, state, sources),
            {
              datasets: state.datasets,
              profiles,
              sampleKeys: options.sampleKeys,
              timeoutMs: options.timeoutMs,
              sources,
              signal,
              schedule: (at, read) => reads.run({ key: at.sourceKey, connectionId: at.connectionId }, read),
            },
            runner,
          );
          const outcome = outcomeOf(proposal, proof);
          // The proof reads columns; the document names fields
          outcome.fragment.from_columns = [...candidate.fromColumns];
          outcome.fragment.to_columns = [...candidate.toColumns];
          logger.log(`Relationship ${proposal.name} between connections: ${proof.checkStatus}${proof.reasonCode ? ` ${proof.reasonCode}` : ''}`);
          emitProgress({ type: RELATIONSHIP_CHECKED, relationship: checkedRelationship(outcome) });
          await saveProgress();
          return outcome;
        }),
      ),
    );

    const { checks, reasons } = countChecks(outcomes);
    logger.log(`Relationships between connections in run ${runId}: ${checks.passed} passed, ${checks.inconclusive} inconclusive, ${checks.failed} rejected`);
    await saveProgress();
    emitProgress({ type: 'step_end', step: STEP });

    const bySource = (source: string) => candidates.filter((c) => c.source === source).length;
    return {
      relationships: [...(state.relationships ?? []), ...outcomes.filter((o) => o.inModel).map((o) => o.fragment)],
      relationshipOutcomes: [...(state.relationshipOutcomes ?? []), ...outcomes],
      rejectedRelationshipCandidates: (state.rejectedRelationshipCandidates ?? 0) + checks.failed,
      sourceDurations: reads.durations(),
      tokensUsed,
      relationshipDetail: {
        crossSource: {
          candidates: candidates.length,
          fromCode: bySource('naming_pattern'),
          fromContext: bySource('context_link'),
          modelProposed: candidates.filter((c) => c.origin === 'model_suggested').length,
          dropped,
          overLimit,
          excluded: excluded.slice(0, MAX_REPORT_LIST).map((e) => ({
            fromDataset: e.from,
            fromColumns: e.fromColumns,
            toDataset: e.to,
            toColumns: e.toColumns,
            reasonCode: e.reasonCode,
          })),
          // The proofs that failed, with their rate: they are not in the model
          rejected: outcomes.filter((o) => o.checkStatus === 'failed').map((o) => checkedRelationship(o)!),
          selectionFailed: answer === null,
          checks,
          reasons,
        },
      },
    };
  };
}

/** Both ends were built from datasets whose source is known. */
function endsOf(c: CrossSourceCandidate, state: AgentStateType, sources: RunSource[]) {
  const at = (name: string) => connectionOfDataset(state.datasets.find((d) => d.name === name), sources)!;
  return { from: at(c.from), to: at(c.to) };
}
