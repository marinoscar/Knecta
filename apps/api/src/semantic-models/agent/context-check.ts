/**
 * SMC.7 (#642), SCE.5 (#1339): a run whose generation context does not fit the
 * model of a phase fails before its first model call, with the numbers.
 *
 * `read_context` looks at what goes to every call, before anything is read
 * from the warehouse. `checkRunPrompts` looks again once the tables are
 * profiled, with the size of each phase's prompt and the context its calls
 * get. The describe prompts are exact. The later ones are built
 * from names and types, so they are a lower bound; `runWithContext` checks
 * each of them again when it is sent. Models with an unknown window are not
 * checked.
 */
import type { SemanticModelPhaseKey } from '../../llm/llm.service';
import type { PromptContext } from '../context/context-block';
import { promptBudgetTokens, type CallTable } from '../context/context-selection';
import type { PhaseWindows } from '../context/phase-windows';
import { assertContextFits } from '../context/context-window';
import type { AgentStateType } from './state';
import type { TableProfile } from './profile/table-profile';
import { batchColumns, buildDescribeDatasetPrompt } from './prompts/describe-dataset-prompt';
import { buildGenerateRelationshipsPrompt } from './prompts/generate-relationships-prompt';
import { buildProposeMetricsPrompt } from './prompts/propose-metrics-prompt';
import { buildSuggestDomainsPrompt } from '../domains/suggest-domains-prompt';
import { tableId } from '../evidence/claims';
import { usageByTable, type TableUsage } from '../evidence/observed-usage';
import { evidenceTableId, profiledTables } from '../evidence/run-tables';
import { describeUsageBlock, metricUsageBlock } from './prompts/observed-usage-block';
import { databaseOfProfile, databasesLabel, fallbackModelName, promptConnection, tableOfProfile } from '../sources/run-sources';
import { METRICS_PROMPT_TOKEN_BUDGET } from './nodes/propose-metrics';

export type { PhaseWindows };

/** The settings that switch a phase on or off. */
export interface PhaseSwitches {
  metricsMaxPerModel: number;
  verifierEnabled: boolean;
  domainsEnabled: boolean;
}

export interface ContextCheckSettings extends PhaseSwitches {
  windows: PhaseWindows;
  columnsPerCall: number;
  verifierTokenBudget: number;
}

export type RunShape = { tables: number; includeMetrics: boolean; isRegeneration: boolean };

/** The phases that will call their model. A regeneration may skip domains, so its call is checked when it is made. */
export function phasesOn(s: PhaseSwitches, run: RunShape): SemanticModelPhaseKey[] {
  const phases: SemanticModelPhaseKey[] = ['describe', 'relationships'];
  if (s.domainsEnabled && run.tables > 1 && !run.isRegeneration) phases.push('domains');
  if (s.metricsMaxPerModel > 0 && run.includeMetrics) phases.push('metrics');
  if (s.verifierEnabled) phases.push('verifier', 'repair');
  return phases;
}

export const runShape = (state: AgentStateType): RunShape => ({
  tables: state.tables.length,
  includeMetrics: !state.regeneration || state.regeneration.includeMetrics,
  isRegeneration: !!state.regeneration,
});

/** Size of the largest describe prompt of a table, without the context: every call about the table gets the same context. */
export function describeCharacters(profile: TableProfile, state: AgentStateType, columnsPerCall: number, used: Map<string, TableUsage>): number {
  const modelName = state.modelName || fallbackModelName(state.sources);
  const table = profile.queryDataset ? undefined : state.tables[tableOfProfile(profile, state.tables)];
  const usage = table && used.get(tableId(table));
  return Math.max(
    ...batchColumns(profile.columns, columnsPerCall).map(
      (batch) =>
        buildDescribeDatasetPrompt({
          profile,
          databaseName: databaseOfProfile(profile, state.sources),
          connection: promptConnection(profile.sourceKey, state.sources),
          modelName,
          batch,
          usage: describeUsageBlock(usage, batch.columns.map((c) => c.name)),
        }).length,
    ),
  );
}

export function checkRunPrompts(state: AgentStateType, s: ContextCheckSettings): void {
  const profiles = state.tableProfiles ?? [];
  if (!state.instructions || profiles.length === 0 || !Object.values(s.windows).some((w) => w?.windowTokens)) return;
  const modelName = state.modelName || fallbackModelName(state.sources);

  const relationships = buildGenerateRelationshipsPrompt({
    modelName,
    databaseName: databasesLabel(state.sources),
    datasetSummaries: profiles.map((p) => ({ name: p.name, source: p.table, primaryKey: [], columns: p.columns.map((c) => c.name) })),
    candidates: [],
    osiSpecText: state.osiSpecText || undefined,
  }).length;
  const metricsOf = (shown: readonly TableProfile[]) => buildProposeMetricsPrompt({
    modelName,
    datasets: shown.map((p) => ({ name: p.name, fields: p.columns.map((c) => ({ name: c.name, dataType: c.dataType, flags: [] })) })),
    relationships: [],
    maxMetrics: s.metricsMaxPerModel,
    usage: metricUsageBlock(state.usage ?? [], new Set(profiledTables({ tableProfiles: [...shown], tables: state.tables }).map(evidenceTableId))),
  }).length;
  const metrics = metricsOf(profiles);
  const domains = buildSuggestDomainsPrompt({
    modelName,
    datasets: profiles.map((p) => ({ name: p.name })),
    relationships: [],
    max: 2,
  }).length;
  const used = usageByTable(state.usage ?? []);
  const contextOf = (phase: SemanticModelPhaseKey, tables: readonly CallTable[], characters = 0): PromptContext =>
    state.context ? state.context.previewFor({ phase, tables, promptCharacters: () => characters }) : state.instructions;
  const check = (phase: SemanticModelPhaseKey, tables: readonly CallTable[], characters: number) =>
    assertContextFits({ phase, ...s.windows[phase] }, contextOf(phase, tables, characters), characters);
  // Above their budgets these two are sent in groups, each with the context of its tables: at least the largest table alone
  const groupCharacters = (phase: 'metrics' | 'verifier', limit: number) =>
    metrics <= promptBudgetTokens(limit, { phase, ...s.windows[phase] }, contextOf(phase, [])) * 4
      ? metrics
      : Math.min(limit * 4, Math.max(...profiles.map((p) => metricsOf([p]))));
  const inGroups: Partial<Record<SemanticModelPhaseKey, number>> = {
    metrics: groupCharacters('metrics', METRICS_PROMPT_TOKEN_BUDGET),
    verifier: groupCharacters('verifier', s.verifierTokenBudget),
    domains,
  };
  for (const phase of phasesOn(s, { ...runShape(state), tables: profiles.length })) {
    if (phase === 'describe') {
      for (const profile of profiles) {
        const at = tableOfProfile(profile, state.tables);
        check(phase, state.tables.slice(at, at + 1), describeCharacters(profile, state, s.columnsPerCall, used));
      }
    } else if (phase === 'relationships') check(phase, state.tables, relationships);
    else check(phase, [], inGroups[phase] ?? 0);
  }
}
