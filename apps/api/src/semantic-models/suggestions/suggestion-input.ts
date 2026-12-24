/**
 * SMS.2 (#461): the facts a suggestion prompt receives, built in code from
 * what the model already stores: the Ossie document (names, labels, types,
 * descriptions, synonyms, the sample values the describe phase kept) and the
 * element rows' evidence (profile counts of SMQ.12). Nothing is read from the
 * warehouse. Also the index of every name, label and synonym used to flag
 * conflicts. Pure functions: no database, no logging.
 */
import { compileDenyPatterns } from '../../ontologies/value-index/field-selection';
import { datasetLabel, knectaValue } from '../agent/osi/knecta-extensions';
import { synonymKey } from '../agent/describe/describe-output';
import { definitionOf, extractElements, metricContext, summarizeFragment } from '../elements/element-document';
import { isQueryDataset } from '../sources/dataset-source';
import type { DatasetFacts, FieldFacts, FieldProfileFacts, MetricFacts, RelationshipFacts, SuggestionConflict } from './suggestion-types';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
const num = (v: unknown): number | null | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : v === null ? null : undefined);

/** Synonyms of an element (ai_context object only; a string ai_context has none). */
export function synonymsOf(element: unknown): string[] {
  if (!isObj(element) || !isObj(element.ai_context)) return [];
  const list = element.ai_context.synonyms;
  return Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map((s) => s.trim()) : [];
}

/** The datasets of a document (objects with a name). */
export function datasetsOf(doc: unknown): Obj[] {
  const def = definitionOf(doc);
  return Array.isArray(def?.datasets) ? def!.datasets.filter((d: unknown) => isObj(d) && typeof (d as Obj).name === 'string') : [];
}

export function findDataset(doc: unknown, name: string): Obj | undefined {
  return datasetsOf(doc).find((d) => d.name === name);
}

export function fieldsOf(dataset: Obj): Obj[] {
  return Array.isArray(dataset.fields) ? dataset.fields.filter((f: unknown) => isObj(f) && typeof (f as Obj).name === 'string') : [];
}

/** Profile counts from an element row's evidence (SMQ.12); never a value. */
export function profileFromEvidence(evidence: unknown): FieldProfileFacts | undefined {
  if (!isObj(evidence)) return undefined;
  const p: FieldProfileFacts = {};
  if (num(evidence.distinctCount) !== undefined) p.distinctCount = num(evidence.distinctCount);
  if (num(evidence.emptyShare) !== undefined) p.emptyShare = num(evidence.emptyShare);
  if (num(evidence.sampledRows) !== undefined) p.sampledRows = num(evidence.sampledRows);
  if (typeof evidence.isUnique === 'boolean') p.isUnique = evidence.isUnique;
  if (typeof evidence.allEmpty === 'boolean') p.allEmpty = evidence.allEmpty;
  if (typeof evidence.dateFormat === 'string') p.dateFormat = evidence.dateFormat;
  return Object.keys(p).length > 0 ? p : undefined;
}

export interface FieldFactsOptions {
  /** `semanticModel.profiling.maxSampleValues` (0 sends none). */
  maxSampleValues: number;
  /** `dataAgent.valueIndex.denyPatterns`: a matching column sends no value. */
  denyPatterns: string[];
}

/**
 * Facts of one field: its document entry, its row's evidence, and at most
 * `maxSampleValues` of the sample values already stored in the document
 * (none for a column whose name matches a deny pattern). Pure.
 */
export function buildFieldFacts(datasetName: string, field: Obj, evidence: unknown, opts: FieldFactsOptions): FieldFacts {
  const dataType = knectaValue(field, 'data_type');
  const isPk = knectaValue(field, 'is_primary_key');
  const samples = knectaValue(field, 'sample_data');
  const denied = compileDenyPatterns(opts.denyPatterns).some((re) => re.test(field.name));
  const limit = Math.max(0, Math.floor(opts.maxSampleValues));
  const sampleValues =
    denied || limit === 0 || !Array.isArray(samples)
      ? []
      : samples
          .filter((v) => v !== null && v !== undefined && typeof v !== 'object')
          .map((v) => String(v).slice(0, 25))
          .slice(0, limit);
  const profile = profileFromEvidence(evidence);
  return {
    dataset: datasetName,
    name: field.name,
    ...(text(field.label) ? { label: text(field.label) } : {}),
    ...(typeof dataType === 'string' ? { dataType } : {}),
    ...(text(field.description) ? { description: text(field.description) } : {}),
    synonyms: synonymsOf(field),
    ...(isPk === true ? { isPrimaryKey: true } : {}),
    ...(isObj(field.dimension) && field.dimension.is_time === true ? { isTime: true } : {}),
    ...(profile ? { profile } : {}),
    sampleValues,
  };
}

/** How a prompt names the source of a query dataset: never its query text (#673). */
export const QUERY_SOURCE_LABEL = 'a query';

/** Facts of one dataset, with the names of its fields. Pure. */
export function buildDatasetFacts(dataset: Obj, evidence: unknown): DatasetFacts {
  const ev = isObj(evidence) ? evidence : {};
  return {
    name: dataset.name,
    ...(text(datasetLabel(dataset)) ? { label: text(datasetLabel(dataset)) } : {}),
    // A query dataset is named as a query: its text never enters a prompt (#673)
    ...(isQueryDataset(dataset) ? { source: QUERY_SOURCE_LABEL } : text(dataset.source) ? { source: text(dataset.source) } : {}),
    ...(text(dataset.description) ? { description: text(dataset.description) } : {}),
    synonyms: synonymsOf(dataset),
    primaryKey: Array.isArray(dataset.primary_key) ? dataset.primary_key.filter((c: unknown) => typeof c === 'string') : [],
    ...(num(ev.rowCountEstimate) !== undefined ? { rowCountEstimate: num(ev.rowCountEstimate) } : {}),
    ...(num(ev.sampledRows) !== undefined ? { sampledRows: num(ev.sampledRows) } : {}),
    fieldNames: fieldsOf(dataset).map((f) => f.name),
  };
}

/** Facts of a relationship of the document; undefined when it is not in it. Pure. */
export function buildRelationshipFacts(doc: unknown, key: string): RelationshipFacts | undefined {
  const rel = extractElements(doc).find((e) => e.kind === 'relationship' && e.key === key)?.fragment as Obj | undefined;
  if (!rel) return undefined;
  const end = (name: unknown) => {
    const ds = findDataset(doc, String(name ?? ''));
    const label = text(datasetLabel(ds));
    return {
      name: String(name ?? ''),
      ...(label ? { label } : {}),
      ...(text(ds?.description) ? { description: text(ds?.description) } : {}),
    };
  };
  const typeOf = (dataset: unknown, column: string) => {
    const ds = findDataset(doc, String(dataset ?? ''));
    return text(knectaValue(ds ? fieldsOf(ds).find((f) => f.name === column) : undefined, 'data_type'));
  };
  const summary = summarizeFragment('relationship', rel);
  const to = summary.toColumns as unknown[];
  return {
    name: key,
    from: end(rel.from),
    to: end(rel.to),
    columns: (summary.fromColumns as unknown[]).map((c, i) => {
      const [f, t] = [String(c), String(to[i] ?? '')];
      const [fromType, toType] = [typeOf(rel.from, f), typeOf(rel.to, t)];
      return { from: f, ...(fromType ? { fromType } : {}), to: t, ...(toType ? { toType } : {}) };
    }),
    ...(text(summary.cardinality) ? { cardinality: text(summary.cardinality) } : {}),
    ...(text(summary.note) ? { description: text(summary.note) } : {}),
  };
}

/** Facts of a metric of the document; undefined when it is not in it. Pure. */
export function buildMetricFacts(doc: unknown, key: string): MetricFacts | undefined {
  const metric = extractElements(doc).find((e) => e.kind === 'metric' && e.key === key);
  if (!metric) return undefined;
  const label = text(knectaValue(metric.fragment, 'label'));
  const { question } = metricContext(metric.fragment);
  return {
    name: metric.name,
    ...(label ? { label } : {}),
    expression: String(summarizeFragment('metric', metric.fragment).expression ?? ''),
    ...(text(metric.fragment.description) ? { description: text(metric.fragment.description) } : {}),
    ...(question ? { question } : {}),
    synonyms: synonymsOf(metric.fragment),
  };
}

/** One use of a term by an element of the model. */
interface TermUse extends SuggestionConflict {}

/**
 * Every name, label and synonym of the model's datasets, fields and metrics, by
 * `synonymKey`, for conflict flags. A suggested synonym conflicts with any
 * element other than the one it is for: for a field, any other field (in
 * any dataset); for a dataset, any other dataset; for a metric, any other
 * metric.
 */
export class ModelTermIndex {
  private readonly uses = new Map<string, TermUse[]>();

  constructor(doc: unknown) {
    for (const ds of datasetsOf(doc)) {
      this.add('dataset', ds.name, ds.name, 'name');
      const label = datasetLabel(ds);
      if (label) this.add('dataset', ds.name, label, 'label');
      for (const s of synonymsOf(ds)) this.add('dataset', ds.name, s, 'synonym');
      for (const f of fieldsOf(ds)) {
        const key = `${ds.name}.${f.name}`;
        this.add('field', key, f.name, 'name');
        if (typeof f.label === 'string') this.add('field', key, f.label, 'label');
        for (const s of synonymsOf(f)) this.add('field', key, s, 'synonym');
      }
    }
    for (const m of extractElements(doc)) {
      if (m.kind !== 'metric') continue;
      this.add('metric', m.key, m.name, 'name');
      const label = knectaValue(m.fragment, 'label');
      if (typeof label === 'string') this.add('metric', m.key, label, 'label');
      for (const s of synonymsOf(m.fragment)) this.add('metric', m.key, s, 'synonym');
    }
  }

  private add(kind: SuggestionConflict['kind'], name: string, term: string, matchedOn: TermUse['matchedOn']) {
    const k = synonymKey(term);
    if (!k) return;
    const list = this.uses.get(k) ?? [];
    if (!list.some((u) => u.kind === kind && u.name === name && u.matchedOn === matchedOn)) list.push({ kind, name, matchedOn });
    this.uses.set(k, list);
  }

  /** The first other element of the same kind that uses `term` (name before label before synonym). */
  conflictFor(term: string, own: { kind: SuggestionConflict['kind']; key: string }): SuggestionConflict | undefined {
    const list = this.uses.get(synonymKey(term)) ?? [];
    const order = { name: 0, label: 1, synonym: 2 } as const;
    const hit = list
      .filter((u) => u.kind === own.kind && u.name !== own.key)
      .sort((a, b) => order[a.matchedOn] - order[b.matchedOn])[0];
    return hit ? { kind: hit.kind, name: hit.name, matchedOn: hit.matchedOn } : undefined;
  }
}
