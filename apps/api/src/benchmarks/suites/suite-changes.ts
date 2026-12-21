/**
 * Differences between a suite's factory semantics and the installed ones
 * (BM.6, #243; docs/specs/BENCHMARKS.md §5): one entry per differing dataset,
 * field, relationship, metric or verified example, with the factory value and
 * the current value. Elements are matched by name (verified examples by their
 * question, ignoring case and punctuation) and compared by canonical JSON, so
 * key order and the order of unordered lists never count as a change.
 */
import { inlineKnectaDocument } from '../../semantic-models/agent/osi/knecta-extensions';
import { canonicalJson, normalizeVerifiedExample, type HashableVerifiedExample } from '../../semantic-models/utils/semantic-model-hash';
import { normalizeQuestion } from './verified-queries';

export type SuiteChangeKind = 'model' | 'dataset' | 'field' | 'relationship' | 'metric' | 'verified_example';
export type SuiteChangeType = 'added' | 'removed' | 'changed';

export interface SuiteChange {
  kind: SuiteChangeKind;
  /** Element name: `dataset`, `dataset.field`, relationship or metric name, or the example's question. */
  name: string;
  change: SuiteChangeType;
  /** Null when the element is not in the factory semantics. */
  factory: unknown;
  /** Null when the element was removed. */
  current: unknown;
}

type Obj = Record<string, unknown>;

function definition(model: unknown): Obj {
  const def = (model as { semantic_model?: unknown[] } | null)?.semantic_model?.[0];
  return def && typeof def === 'object' ? (def as Obj) : {};
}

function byName(items: unknown, keyOf: (item: Obj) => string = (i) => String(i.name ?? '')): Map<string, Obj> {
  const map = new Map<string, Obj>();
  if (Array.isArray(items)) {
    for (const item of items) if (item && typeof item === 'object') map.set(keyOf(item as Obj), item as Obj);
  }
  return map;
}

function without(obj: Obj, ...keys: string[]): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(obj)) if (!keys.includes(k)) out[k] = v;
  return out;
}

function diffMaps(
  kind: SuiteChangeKind,
  factory: Map<string, Obj>,
  current: Map<string, Obj>,
  view: (o: Obj) => unknown = (o) => o,
  label: (key: string, o: Obj) => string = (key) => key,
): SuiteChange[] {
  const out: SuiteChange[] = [];
  const keys = [...new Set([...factory.keys(), ...current.keys()])].sort();
  for (const key of keys) {
    const f = factory.get(key);
    const c = current.get(key);
    if (f && !c) out.push({ kind, name: label(key, f), change: 'removed', factory: view(f), current: null });
    else if (!f && c) out.push({ kind, name: label(key, c), change: 'added', factory: null, current: view(c) });
    else if (f && c && canonicalJson(view(f)) !== canonicalJson(view(c))) {
      out.push({ kind, name: label(key, c), change: 'changed', factory: view(f), current: view(c) });
    }
  }
  return out;
}

/** Per-element differences between two OSI semantic models. */
export function diffSemanticModels(factoryModel: unknown, currentModel: unknown): SuiteChange[] {
  // Compared in the pre-SMQ.4 shape: moving Knecta values into the extension
  // (and adding the root version) is not a change.
  const f = definition(inlineKnectaDocument(factoryModel));
  const c = definition(inlineKnectaDocument(currentModel));
  const changes: SuiteChange[] = [];

  // Model-level properties (name, description, AI context, extensions)
  const fTop = without(f, 'datasets', 'relationships', 'metrics');
  const cTop = without(c, 'datasets', 'relationships', 'metrics');
  if (canonicalJson(fTop) !== canonicalJson(cTop)) {
    changes.push({ kind: 'model', name: String(c.name ?? f.name ?? 'model'), change: 'changed', factory: fTop, current: cTop });
  }

  const fDatasets = byName(f.datasets);
  const cDatasets = byName(c.datasets);
  changes.push(...diffMaps('dataset', fDatasets, cDatasets, (d) => without(d, 'fields')));

  // Fields of every dataset present on either side, named `dataset.field`
  const fieldsOf = (datasets: Map<string, Obj>) => {
    const map = new Map<string, Obj>();
    for (const [dsName, ds] of datasets) {
      for (const [fieldName, field] of byName(ds.fields)) map.set(`${dsName}.${fieldName}`, field);
    }
    return map;
  };
  changes.push(...diffMaps('field', fieldsOf(fDatasets), fieldsOf(cDatasets)));
  changes.push(...diffMaps('relationship', byName(f.relationships), byName(c.relationships)));
  changes.push(...diffMaps('metric', byName(f.metrics), byName(c.metrics)));
  return changes;
}

/** Per-example differences between the factory and current verified examples. */
export function diffVerifiedExamples(
  factory: HashableVerifiedExample[],
  current: HashableVerifiedExample[],
): SuiteChange[] {
  const index = (items: HashableVerifiedExample[]) => {
    const map = new Map<string, Obj>();
    for (const item of items) {
      const n = normalizeVerifiedExample(item);
      let key = normalizeQuestion(n.question);
      // Two current examples with the same question: keep both, apart
      while (map.has(key)) key = `${key}#`;
      map.set(key, n as unknown as Obj);
    }
    return map;
  };
  return diffMaps('verified_example', index(factory), index(current), (o) => o, (_k, o) => String(o.question));
}
