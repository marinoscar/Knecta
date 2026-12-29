// The words of AI usage: the features (docs/specs/AI-USAGE.md, "Features") and
// the providers, and the bar rows made from them.
import type { UsageFeatureRow, UsageModelRow } from '../../types/aiUsage';
import type { BreakdownRow } from './UsageBreakdownBars';

export const FEATURE_LABELS: Record<string, string> = {
  data_agent: 'Data Agent',
  deep_research: 'Deep research',
  semantic_model_generation: 'Semantic model generation',
  semantic_model_suggestions: 'Synonyms and descriptions',
  semantic_model_drafts: 'Dataset and query drafts',
  domain_suggestions: 'Domain suggestions',
  ontology_build: 'Ontology build',
  business_search: 'Business search',
  verified_queries: 'Verified queries',
  provider_test: 'Provider test',
  benchmarks: 'Benchmarks',
  unattributed: 'Other',
};

/** A feature this version does not know shows its code in words. */
export const featureLabel = (code: string): string => FEATURE_LABELS[code] ?? code.replace(/_/g, ' ');

const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  azure_openai: 'Azure OpenAI',
  snowflake_cortex: 'Snowflake Cortex',
  databricks: 'Databricks',
  openai_compatible: 'OpenAI-compatible',
};

export const providerLabel = (code: string): string => PROVIDER_LABELS[code] ?? code;

export const PROVIDER_COUNTS_NOTE = 'Token counts are the ones each provider reports.';

/** The rows of "By feature". */
export function featureRows(rows: readonly UsageFeatureRow[]): BreakdownRow[] {
  return rows.map((row) => ({
    key: row.feature,
    label: featureLabel(row.feature),
    // Work without a person is not counted either, but only benchmarks are a feature people ask about.
    note: row.feature === 'benchmarks' ? 'not counted toward caps' : undefined,
    value: row.totalTokens,
  }));
}

/** The rows of "By model". */
export function modelRows(rows: readonly UsageModelRow[]): BreakdownRow[] {
  return rows.map((row) => ({
    key: `${row.provider}/${row.model}/${row.kind}`,
    label: row.model,
    note: providerLabel(row.provider),
    value: row.totalTokens,
  }));
}
