/**
 * Schema trimming for the context pack (DA2.6). When the datasets' YAML is
 * estimated above the token budget, the lowest-scored datasets are trimmed
 * first, each to its matched fields plus keys, time fields and join columns.
 */
import * as yaml from 'js-yaml';
import type { ContextPackTrimming } from './grounding.types';
import { sourceColumnOf } from '../../semantic-models/elements/source-columns';

/** Rough token estimate used for budgeting: about four characters per token. */
export const CHARS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  return Math.ceil((text ?? '').length / CHARS_PER_TOKEN);
}

const YAML_OPTIONS = { indent: 2, lineWidth: 120, noRefs: true, sortKeys: false };

function columnNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v): v is string => typeof v === 'string');
}

/**
 * Trim one dataset's YAML to the fields in `keep` (by field name, or by source
 * column as join columns are given) plus its primary key, unique keys and time
 * fields. Returns null when the YAML cannot be parsed
 * or nothing would be removed.
 */
export function trimDatasetYaml(datasetYaml: string, keep: Iterable<string>): string | null {
  let doc: any;
  try {
    doc = yaml.load(datasetYaml);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.fields)) return null;

  const keepSet = new Set([...keep].map((k) => k.toLowerCase()));
  for (const k of columnNames(doc.primary_key)) keepSet.add(k.toLowerCase());
  for (const k of columnNames(doc.unique_keys)) keepSet.add(k.toLowerCase());

  const keeps = (name: unknown) => typeof name === 'string' && keepSet.has(name.toLowerCase());
  const fields: any[] = doc.fields;
  const kept = fields.filter(
    (f) =>
      f &&
      typeof f === 'object' &&
      (keeps(f.name) || keeps(sourceColumnOf(f)) || f.dimension?.is_time === true),
  );
  if (kept.length === fields.length) return null;

  const trimmed = { ...doc, fields: kept };
  return (
    `# Trimmed to fit the prompt: ${kept.length} of ${fields.length} fields shown ` +
    `(matched, key, time and join columns).\n` +
    yaml.dump(trimmed, YAML_OPTIONS)
  );
}

/** The field names a dataset's YAML shows; none when it cannot be parsed. */
export function shownFields(datasetYaml: string): string[] {
  try {
    const doc = yaml.load(datasetYaml) as { fields?: unknown } | null;
    return (Array.isArray(doc?.fields) ? doc.fields : []).map((f) => f?.name).filter((n): n is string => typeof n === 'string');
  } catch {
    return [];
  }
}

export interface TrimmableDataset {
  name: string;
  yaml: string;
  score: number;
  role: 'candidate' | 'bridge';
  /** Matched fields and join columns of this dataset. */
  keepFields: string[];
}

/**
 * Trim datasets, lowest score first (bridges before candidates on a tie),
 * until the estimated total fits `budgetTokens`. Returns the new YAML per
 * trimmed dataset and what happened.
 */
export function trimToBudget(
  datasets: TrimmableDataset[],
  budgetTokens: number,
): { yamlByName: Map<string, string>; trimming: ContextPackTrimming } {
  const yamlByName = new Map<string, string>();
  const before = datasets.reduce((n, d) => n + estimateTokens(d.yaml), 0);
  let total = before;
  const trimmedDatasets: string[] = [];

  if (before > budgetTokens) {
    const order = [...datasets].sort(
      (a, b) =>
        a.score - b.score ||
        (a.role === b.role ? 0 : a.role === 'bridge' ? -1 : 1) ||
        (a.name < b.name ? 1 : a.name > b.name ? -1 : 0),
    );
    for (const d of order) {
      if (total <= budgetTokens) break;
      const trimmed = trimDatasetYaml(d.yaml, d.keepFields);
      if (trimmed === null) continue;
      const saved = estimateTokens(d.yaml) - estimateTokens(trimmed);
      if (saved <= 0) continue;
      yamlByName.set(d.name, trimmed);
      trimmedDatasets.push(d.name);
      total -= saved;
    }
  }

  return {
    yamlByName,
    trimming: {
      applied: trimmedDatasets.length > 0,
      budgetTokens,
      estimatedTokensBefore: before,
      estimatedTokensAfter: total,
      trimmedDatasets,
    },
  };
}
