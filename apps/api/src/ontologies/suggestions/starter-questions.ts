import type { OSIDataset, OSIMetric, OSIRelationship } from '../../semantic-models/agent/osi/types';
import { capitalize, firstDimensionOfMetric, metricLabel } from './dimensions';
import { compileDenyPatterns } from '../value-index/deny-patterns';

/**
 * Starter questions of an ontology (DA4.22, #356). Pure: no I/O, no model
 * call, never a value of a field (only names and labels of the semantic
 * model and the question text of verified queries).
 *
 * Spec: docs/specs/DATA_AGENT.md, "Suggested questions".
 */

export const MAX_STARTER_QUESTIONS = 6;

export type StarterQuestionSource = 'verified_query' | 'template';

export interface StarterQuestion {
  text: string;
  source: StarterQuestionSource;
}

/** The semantic model as stored in `semantic_models.model` (OSI), read loosely. */
export interface StarterModelParts {
  datasets: OSIDataset[];
  relationships: OSIRelationship[];
  metrics: OSIMetric[];
}

/** Datasets, relationships and metrics of a stored OSI model; empty lists when it has none or is malformed. */
export function modelParts(model: unknown): StarterModelParts {
  const def = (model as { semantic_model?: unknown[] } | null | undefined)?.semantic_model?.[0] as
    | { datasets?: unknown; relationships?: unknown; metrics?: unknown }
    | undefined;
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as T[]) : []);
  return {
    datasets: list<OSIDataset>(def?.datasets).filter((d) => typeof d.name === 'string'),
    relationships: list<OSIRelationship>(def?.relationships).filter((r) => typeof r.from === 'string' && typeof r.to === 'string'),
    metrics: list<OSIMetric>(def?.metrics).filter((m) => typeof m.name === 'string'),
  };
}

/**
 * "{Metric} by {dimension}" per metric, in model order, with business
 * labels; a metric without a dimension is skipped. Deny patterns (the value
 * index's) keep sensitive fields, such as a person's name, out.
 */
export function templateQuestions(parts: StarterModelParts, denyPatterns: ReadonlyArray<string> = []): string[] {
  const deny = compileDenyPatterns(denyPatterns);
  const out: string[] = [];
  for (const m of parts.metrics) {
    const dim = firstDimensionOfMetric(m, parts.datasets, parts.relationships, deny);
    if (!dim) continue;
    out.push(`${capitalize(metricLabel(m.name))} by ${dim.label}`);
  }
  return out;
}

/**
 * At most `limit` (6) starter questions: the verified questions first (the
 * caller passes them most recently validated first), then the templates.
 * Duplicates (case and spacing ignored) are dropped.
 */
export function buildStarterQuestions(input: {
  verifiedQuestions: ReadonlyArray<string>;
  templates: ReadonlyArray<string>;
  limit?: number;
}): StarterQuestion[] {
  const limit = Math.max(0, Math.min(input.limit ?? MAX_STARTER_QUESTIONS, MAX_STARTER_QUESTIONS));
  const seen = new Set<string>();
  const out: StarterQuestion[] = [];
  const push = (text: string, source: StarterQuestionSource) => {
    const t = (text ?? '').replace(/\s+/g, ' ').trim();
    const key = t.toLowerCase().replace(/[?.!]+$/, '');
    if (!t || seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push({ text: t, source });
  };
  for (const q of input.verifiedQuestions) push(q, 'verified_query');
  for (const q of input.templates) push(q, 'template');
  return out;
}
