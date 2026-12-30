/**
 * `propose_metrics` (SMQ.8, #316): one structured-output call per model after
 * the relationships, asking for at most `semanticModel.metrics.maxPerModel`
 * business metrics. A model larger than the prompt budget is asked once per
 * connected group of datasets. An empty answer is valid; a failed or invalid
 * answer gives no metrics and is recorded on the run report (never retried
 * into a different answer). Logs hold counts and reason codes only.
 */
import { Logger } from '@nestjs/common';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { fallbackModelName, promptConnectionOfDataset, severalSources } from '../../sources/run-sources';
import { AgentStateType } from '../state';
import { OSIDataset, OSIRelationship } from '../osi/types';
import { knectaValue } from '../osi/knecta-extensions';
import { ProposeMetricsOutputSchema, sanitiseProposedMetrics } from '../metrics/propose-metrics-output';
import { columnTextsOf, type ProposedMetric } from '../metrics/metric-checks';
import { acceptProposedFormat } from '../osi/number-format-proposal';
import {
  buildProposeMetricsPrompt,
  MetricPromptDataset,
  MetricPromptRelationship,
} from '../prompts/propose-metrics-prompt';
import { metricUsageBlock } from '../prompts/observed-usage-block';
import { callTablesOf, givenCall } from '../../context/given-context';
import { tableIdsOf } from '../../evidence/run-tables';
import { extractTokenUsage } from '../utils';
import { contextText, lengthWithoutContext, type PromptContext } from '../../context/context-block';
import { promptOfCall } from '../../context/run-call-context';
import { promptBudgetTokens } from '../../context/context-selection';
import { tablesOfDatasets } from '../../context/sections/section-vocabulary';
import { ContextCall, PhaseWindow, endsAllCalls, runWithContext } from '../../context/context-window';
import { warehouseEngineName } from '../metrics/warehouse-engine';
import { candidateFromRaw } from '../describe/describe-table';
import type { MetricsProposalReport } from '../report/run-report';
import { MAX_SAMPLE_VALUE_LENGTH, type TableProfile } from '../profile/table-profile';
import { byDataset } from '../../sources/dataset-source';

const logger = new Logger('ProposeMetrics');

/** Prompt size without the generation context (estimated tokens, 4 characters each) above which the model is split into connected groups; less when the context every call carries leaves less of the window. */
export const METRICS_PROMPT_TOKEN_BUDGET = 30000;

export interface ProposeMetricsSettings {
  maxPerModel: number;
  /** The model of the `metrics` phase and its context window. */
  window?: PhaseWindow;
}

const lc = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

/**
 * Dataset summaries for the prompt: labels, data types, flags and, of a column
 * with few values, those the profile kept (#1345). The profile reads no value of
 * a column the value index may not hold, and keeps at most
 * `profiling.maxSampleValues`; one that may have been cut is left out.
 */
export function metricPromptDatasets(
  datasets: OSIDataset[],
  relationships: OSIRelationship[],
  profiles: TableProfile[],
  /** The connection of a dataset and its engine, in a model with several sources. */
  connectionOf: (dataset: unknown) => string | undefined = () => undefined,
): MetricPromptDataset[] {
  const profileOf = byDataset(datasets, profiles);
  return datasets.map((ds) => {
    const profile = profileOf(ds);
    const fks = new Set(
      relationships.filter((r) => r.from === ds.name).flatMap((r) => r.from_columns.map(lc)),
    );
    for (const fk of profile?.foreignKeys ?? []) fk.fromColumns.forEach((c) => fks.add(lc(c)));
    const pk = new Set((ds.primary_key ?? []).map(lc));
    const connection = connectionOf(ds);
    return {
      name: ds.name,
      ...(connection ? { connection } : {}),
      label: typeof knectaValue(ds, 'label') === 'string' ? (knectaValue(ds, 'label') as string) : ds.label,
      description: ds.description,
      fields: (ds.fields ?? []).map((f) => {
        const col = profile?.columns.find((c) => lc(c.name) === lc(f.name));
        const t = knectaValue(f, 'data_type');
        const flags: string[] = [];
        if (pk.has(lc(f.name)) || col?.isPrimaryKey) flags.push('primary key');
        if (fks.has(lc(f.name))) flags.push('foreign key');
        if (col?.isUnique) flags.push('unique');
        if (col?.allEmpty) flags.push('empty');
        if (f.dimension?.is_time) flags.push('time');
        const values = (col?.sampleValues ?? []).filter((v) => v.trim() !== '' && v.length < MAX_SAMPLE_VALUE_LENGTH);
        return {
          name: f.name,
          label: f.label,
          dataType: typeof t === 'string' ? t : col?.dataType,
          flags,
          ...(values.length > 0 ? { values } : {}),
        };
      }),
    };
  });
}

function promptRelationships(relationships: OSIRelationship[]): MetricPromptRelationship[] {
  return relationships.map((r) => ({ from: r.from, to: r.to, fromColumns: r.from_columns, toColumns: r.to_columns }));
}

/** Datasets split into groups connected by relationships (singletons included). */
export function connectedDatasetGroups(datasets: OSIDataset[], relationships: OSIRelationship[]): OSIDataset[][] {
  const parent = new Map(datasets.map((d) => [d.name, d.name]));
  const find = (x: string): string => {
    const p = parent.get(x)!;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  for (const r of relationships) {
    if (parent.has(r.from) && parent.has(r.to)) parent.set(find(r.from), find(r.to));
  }
  const groups = new Map<string, OSIDataset[]>();
  for (const d of datasets) {
    const root = find(d.name);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(d);
  }
  return [...groups.values()];
}

/**
 * One call: structured output when the model supports it (the raw message is
 * read when the parsed answer is missing), plain text with a JSON object
 * otherwise. Throws on a provider error.
 */
export async function invokeProposeMetrics(
  llm: BaseChatModel,
  prompt: string,
  call?: ContextCall,
): Promise<{ candidate: unknown; raw: any }> {
  let structured: { invoke: (input: unknown) => Promise<any> } | null = null;
  try {
    structured = llm.withStructuredOutput(ProposeMetricsOutputSchema, { name: 'propose_metrics', includeRaw: true }) as any;
  } catch {
    structured = null; // the model has no tool calling
  }
  if (structured) {
    const result = await runWithContext(llm, prompt, call, (message) => structured!.invoke([message]));
    return { candidate: result?.parsed ?? candidateFromRaw(result?.raw), raw: result?.raw };
  }
  const raw = await runWithContext(llm, prompt, call, (message) => llm.invoke([message]));
  return { candidate: candidateFromRaw(raw), raw };
}

export function createProposeMetricsNode(
  llm: BaseChatModel,
  runId: string,
  emitProgress: (event: object) => void,
  settings: ProposeMetricsSettings,
) {
  return async (state: AgentStateType) => {
    const base = { calls: 0, groups: 0, proposed: 0, dropped: 0, truncated: 0, renamed: 0 };
    if (state.datasets.length === 0) {
      const report: MetricsProposalReport = { answer: 'skipped', reason: 'no_datasets', ...base };
      return { proposedMetrics: [], metricsProposal: report };
    }
    if (settings.maxPerModel <= 0) {
      const report: MetricsProposalReport = { answer: 'skipped', reason: 'max_per_model_zero', ...base };
      return { proposedMetrics: [], metricsProposal: report };
    }

    const modelName = state.modelName || fallbackModelName(state.sources);
    const relationships = state.relationships ?? [];
    const build = (datasets: OSIDataset[]) => {
      const names = new Set(datasets.map((d) => d.name));
      const rels = relationships.filter((r) => names.has(r.from) && names.has(r.to));
      const call = { step: 'check_metrics', phase: 'metrics', tables: tablesOfDatasets(datasets, state.sources ?? []) } as const;
      return promptOfCall(state, call, (context) => buildProposeMetricsPrompt({
        modelName,
        datasets: metricPromptDatasets(datasets, rels, state.tableProfiles ?? [], (d) => promptConnectionOfDataset(d, state.sources ?? [], { stated: true })),
        relationships: promptRelationships(rels),
        maxMetrics: settings.maxPerModel,
        context,
        usage: metricUsageBlock(state.usage ?? [], tableIdsOf(datasets, state.sources ?? [])),
        // #563: the engine the formulas must run on; with several sources each dataset names its own
        engine: severalSources(state.sources) ? null : warehouseEngineName(state.sources[0]?.dbType),
      }));
    };

    let prompts = [build(state.datasets)];
    let groups = 1;
    let calledWith = [state.datasets];
    if (lengthWithoutContext(prompts[0].prompt, prompts[0].context) / 4 > promptBudgetTokens(METRICS_PROMPT_TOKEN_BUDGET, settings.window, prompts[0].context)) {
      const split = connectedDatasetGroups(state.datasets, relationships);
      if (split.length > 1) {
        prompts = split.map(build);
        calledWith = split;
        groups = split.length;
      }
    }

    const tokensUsed = { ...state.tokensUsed };
    const answers: { candidate: unknown; context: PromptContext }[] = [];
    let calls = 0;
    let failure: string | undefined;
    for (const { prompt, context } of prompts) {
      calls += 1;
      try {
        const { candidate, raw } = await invokeProposeMetrics(llm, prompt, {
          phase: 'metrics',
          ...settings.window,
          context,
          cache: prompts.length > 1,
        });
        const usage = extractTokenUsage(raw ?? {});
        tokensUsed.prompt += usage.prompt;
        tokensUsed.completion += usage.completion;
        tokensUsed.total += usage.total;
        if (candidate == null) {
          failure ??= 'invalid_response';
          continue;
        }
        answers.push({ candidate, context });
      } catch (error) {
        if (endsAllCalls(error)) throw error;
        failure ??= 'llm_error';
        logger.warn(`Run ${runId}: metrics call ${calls} of ${prompts.length} failed (${(error as Error)?.name ?? 'Error'})`);
      }
    }
    emitProgress({ type: 'token_update', tokensUsed });

    // Merge the answers; one cap and one name space for the whole model
    const merged: ProposedMetric[] = [];
    const counts = { dropped: 0, truncated: 0, renamed: 0 };
    let numberFormatsDropped = 0;
    let invalid = 0;
    const columns = { datasets: state.datasets, relationships, profiles: state.tableProfiles ?? [], sources: state.sources };
    for (const { candidate, context } of answers) {
      const v = sanitiseProposedMetrics(candidate, settings.maxPerModel - merged.length, merged.map((m) => m.name), (proposed, expression) =>
        // NF.6: a currency only when this call's context or a column it reads states it
        acceptProposedFormat(proposed, { context: contextText(context), texts: columnTextsOf(expression, columns), numeric: true }),
      );
      if (!v.ok) {
        invalid += 1;
        continue;
      }
      merged.push(...v.metrics);
      counts.dropped += v.dropped;
      counts.truncated += v.truncated;
      counts.renamed += v.renamed;
      numberFormatsDropped += v.numberFormatsDropped;
    }
    if (invalid > 0) failure ??= 'invalid_response';

    const answer: MetricsProposalReport['answer'] =
      merged.length > 0 ? 'proposed' : failure && answers.length - invalid === 0 ? 'failed' : 'empty';
    const report: MetricsProposalReport = {
      answer,
      ...(failure ? { reason: failure } : {}),
      calls,
      groups,
      proposed: merged.length,
      ...counts,
      numberFormatsDropped,
    };

    logger.log(
      `Run ${runId}: metrics answer ${answer}${failure ? ` (${failure})` : ''}: ${merged.length} proposed, ${counts.dropped} dropped, ${counts.truncated} over the limit, ${calls} call(s)`,
    );
    return { proposedMetrics: merged, metricsProposal: report, tokensUsed, calls: calledWith.map((datasets, i) => givenCall(state, 'propose_metrics', callTablesOf(datasets, state.sources ?? []), prompts[i].context)) };
  };
}
