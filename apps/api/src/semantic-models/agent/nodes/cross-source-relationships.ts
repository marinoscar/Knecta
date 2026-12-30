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
import { RunSource, connectionOfDataset, fallbackModelName, promptConnection, severalSources } from '../../sources/run-sources';
import { contextText, type PromptContext } from '../../context/context-block';
import { PhaseWindow, endsAllCalls } from '../../context/context-window';
import { contextOfCall } from '../../context/run-call-context';
import { tablesOfDatasets } from '../../context/sections/section-vocabulary';
import type { RunProgress } from '../run-progress';
import type { AgentStateType } from '../state';
import { buildCrossSourceRelationshipsPrompt } from '../prompts/cross-source-relationships-prompt';
import { CrossSourceCandidate, SourceDataset, codeCandidates, proposalOf, sourceDatasets } from '../relationships/cross-source/candidates';
import { joinsToTry } from '../../evidence/observed-usage';
import { callTablesOf, givenCall } from '../../context/given-context';
import { DEFAULT_MIN_FINGERPRINTS } from '../../../common/schemas/settings.schema';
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

export interface CrossSourceOptions {
  /** `semanticModel.crossSource`. */
  enabled: boolean;
  /** `semanticModel.evidence.minFingerprints` (#1348) */
  minFingerprints?: number;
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
  progress: RunProgress,
  runId: string,
  emitProgress: (event: object) => void,
  options: CrossSourceOptions,
) {
  type Tokens = AgentStateType['tokensUsed'];

  const select = async (state: AgentStateType, datasets: SourceDataset[], found: CrossSourceCandidate[], context: PromptContext) => {
    const tokensUsed: Tokens = { ...state.tokensUsed };
    let answer: CrossSourceSelection | null = null;
    const prompt = buildCrossSourceRelationshipsPrompt({
      modelName: state.modelName || fallbackModelName(state.sources),
      datasets: datasets.map((d) => ({ ...d, connection: promptConnection(d.sourceKey, state.sources) })),
      candidates: found.slice(0, options.maxCandidates),
      max: options.maxCandidates,
      instructions: context,
    });
    try {
      const call = { phase: 'relationships', ...options.window, context };
      const { candidate, raw } = await invokeStructured(llm, CrossSourceSelectionSchema, 'cross_source_relationships', prompt, call);
      const usage = extractTokenUsage(raw ?? {});
      for (const key of ['prompt', 'completion', 'total'] as const) tokensUsed[key] += usage[key];
      const parsed = CrossSourceSelectionSchema.safeParse(candidate);
      if (parsed.success) answer = parsed.data;
    } catch (err) {
      if (endsAllCalls(err)) throw err;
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

    const found = codeCandidates(datasets, joinsToTry(state.usage ?? [], options.minFingerprints ?? DEFAULT_MIN_FINGERPRINTS), sources);
    // One call shows the datasets of every connection
    const shown = new Set(datasets.map((d) => d.name));
    const context = contextOfCall(state, {
      step: 'cross_source_relationships',
      phase: 'relationships',
      tables: tablesOfDatasets(state.datasets.filter((d) => shown.has(d.name)), sources),
    });
    const { answer, tokensUsed } = await select(state, datasets, found, context);
    signal?.throwIfAborted();
    const { candidates, excluded, dropped, overLimit } = selectCandidates(answer, found, {
      datasets,
      context: contextText(context) || null,
      max: options.maxCandidates,
    });
    emitProgress({
      type: 'text',
      content:
        `Relationships between connections: ${candidates.length} candidates` +
        (excluded.length > 0 ? `, ${excluded.length} excluded by the context` : '') +
        (overLimit > 0 ? `, ${overLimit} over the limit and not checked` : ''),
    });

    const names = new Set([...(state.relationships ?? []).map((r) => r.name), ...(state.relationshipOutcomes ?? []).map((o) => o.key)]);
    const proposals = candidates.map((c, i) => ({ candidate: c, proposal: proposalOf(c, `x${i + 1}`, state.datasets, names) }));
    let checked = 0;
    progress.counted('cross_source_relationships', checked, proposals.length);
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
          progress.counted('cross_source_relationships', ++checked, proposals.length);
          return outcome;
        }),
      ),
    );

    const { checks, reasons } = countChecks(outcomes);
    logger.log(`Relationships between connections in run ${runId}: ${checks.passed} passed, ${checks.inconclusive} inconclusive, ${checks.failed} rejected`);

    const bySource = (source: string) => candidates.filter((c) => c.source === source).length;
    return {
      calls: [givenCall(state, 'cross_source_relationships', callTablesOf(datasets.map((d) => d.dataset), sources), context)],
      relationships: [...(state.relationships ?? []), ...outcomes.filter((o) => o.inModel).map((o) => o.fragment)],
      relationshipOutcomes: [...(state.relationshipOutcomes ?? []), ...outcomes],
      rejectedRelationshipCandidates: (state.rejectedRelationshipCandidates ?? 0) + checks.failed,
      sourceDurations: reads.durations(),
      tokensUsed,
      relationshipDetail: {
        crossSource: {
          candidates: candidates.length,
          fromCode: bySource('naming_pattern') + bySource('query_join'),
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
