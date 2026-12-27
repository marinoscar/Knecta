/**
 * The deterministic seed of the business layer (epic #202, BO.5): a draft
 * Ossie ontology and mapping derived from the stored 0.1.1 semantic model.
 * Pure: no I/O, no model call, no randomness. The same semantic model gives
 * the same documents, concept for concept and key for key.
 *
 * | Semantic model | Draft business layer |
 * |---|---|
 * | Dataset | `EntityType`; name = singular PascalCase of the dataset name |
 * | Field | `ValueType` `<Concept><Field>` extending the built-in for `ai_context.data_type` (default `String`), and an attribute `"{Concept} has {ValueType}"`, `ManyToOne` |
 * | Key | `identify_by` naming the key attribute(s); `OneToOne` when the key is one field. The key is the `primary_key`, else a `unique_keys` entry (one a relationship points at first), else the `to_columns` most relationships into the dataset name (#508) |
 * | Relationship (`from` many, `to` one) | A link on the `from` concept, `ManyToOne`, `"{From} relates to {To}"` (no verb is invented); a self-relationship gets a role name |
 * | Metric | Nothing: KPIs stay in the semantic model |
 * | Dataset domain (Knecta extension data, SMQ.19) | `knecta:domain` on the entity concept; a dataset without a domain gives none, and value types never get one |
 * | Description | The description of the dataset or field, as it is; its SHA-256 is stored with the concept (`seed_description_hash`, #1139) |
 * | Mapping | One concept mapping per dataset: object mapping from the key, one link mapping with a child per field and per relationship. A dataset without any key is mapped by row identity: the object mapping names every field, and the concept gets no `identify_by`. Only a dataset without fields gets no mapping |
 */
import { createHash } from 'crypto';
import { expressionFieldRefs } from './business-expressions';
import { buildMappingDocument } from './business-rows';
import { datasetLabel, knectaValue } from '../../semantic-models/agent/osi/knecta-extensions';
import { readDomains } from '../../semantic-models/domains/domain-document';
import {
  BUILT_IN_CONCEPTS,
  KNECTA_ANNOTATION,
  type BuiltInValueType,
  type ConceptDocument,
  type ConceptMapping,
  type LinkMapping,
  type MappingDocument,
  type ObjectMapping,
  type OntologyDocument,
  type ReferentMapping,
  type RelationshipDocument,
} from './business.types';

// ---------------------------------------------------------------------------
// Input shapes (the stored Knecta 0.1.1 semantic model, read defensively)
// ---------------------------------------------------------------------------

interface SmField {
  name?: unknown;
  label?: unknown;
  description?: unknown;
  ai_context?: unknown;
  custom_extensions?: unknown;
}

interface SmDataset {
  name?: unknown;
  label?: unknown;
  description?: unknown;
  primary_key?: unknown;
  unique_keys?: unknown;
  ai_context?: unknown;
  fields?: unknown;
  custom_extensions?: unknown;
}

interface SmRelationship {
  name?: unknown;
  from?: unknown;
  to?: unknown;
  from_columns?: unknown;
  to_columns?: unknown;
  ai_context?: unknown;
}

export interface Dataset {
  name: string;
  label?: string;
  description?: string;
  synonyms: string[];
  primaryKey: string[];
  /** `unique_keys`: each entry a list of column names, in document order. */
  uniqueKeys: string[][];
  /** Business domain of the dataset in the semantic model (SMQ.19), if any. */
  domain?: string;
  fields: Array<{ name: string; label?: string; description?: string; synonyms: string[]; dataType?: string }>;
}

export interface Relationship {
  name: string;
  from: string;
  to: string;
  fromColumns: string[];
  toColumns: string[];
  description?: string;
}

export interface SeedInput {
  /** The stored semantic model JSON (`{ semantic_model: [{ datasets, relationships, metrics }] }`). */
  semanticModel: unknown;
  /** Name of the ontology document (the Knecta ontology name). */
  ontologyName: string;
  /** Root description of the ontology document (replace mode only). */
  description?: string | null;
  /** Name of the semantic model, for `semantic_model_ref`. */
  semanticModelName?: string | null;
  /**
   * `add_missing`: the stored layer. Only datasets that no stored mapping
   * references are seeded, and not a dataset whose concept exists without a
   * mapping (#510); names never clash with stored concepts; stored concepts
   * are never changed (no link is added to them).
   */
  existing?: { concepts: ConceptDocument[]; mappings: ConceptMapping[] };
}

/**
 * Where the key of a seeded concept comes from (#508), in order of preference:
 * the declared `primary_key`; a `unique_keys` entry; the `to_columns` of the
 * relationships into the dataset; `row` when none exists (mapped by row
 * identity: every field, no `identify_by`); `none` for a dataset without
 * fields (no mapping).
 */
export type SeedKeySource = 'primary_key' | 'unique_key' | 'relationship' | 'row' | 'none';

export interface SeedDatasetOutcome {
  dataset: string;
  /** The concept seeded for the dataset, or with `unmapped_concept` the stored concept that has no mapping; absent when `already_mapped`. */
  concept?: string;
  /** True when the concept is mapped to the dataset: every key source but `none`. */
  mapped: boolean;
  /** How the concept's key was chosen; absent when the dataset was skipped. */
  keySource?: SeedKeySource;
  /**
   * Why the dataset was not seeded (add_missing). `already_mapped`: a stored
   * mapping references it. `unmapped_concept` (#510): its concept exists but
   * has no concept mapping; `map_unmapped` gives it one.
   */
  skipped?: 'already_mapped' | 'unmapped_concept';
}

export interface SeedResult {
  ontology: OntologyDocument;
  mapping: MappingDocument;
  datasets: SeedDatasetOutcome[];
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function strings(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const s of v) {
    const t = str(s);
    if (t !== undefined && !out.includes(t)) out.push(t);
  }
  return out;
}

function synonymsOf(aiContext: unknown): string[] {
  return isObject(aiContext) ? strings(aiContext.synonyms) : [];
}

export function capitalize(word: string): string {
  const flat = word === word.toUpperCase() || word === word.toLowerCase();
  const rest = flat ? word.slice(1).toLowerCase() : word.slice(1);
  return word.charAt(0).toUpperCase() + rest;
}

export function words(name: string): string[] {
  return name.split(/[^A-Za-z0-9]+/).filter((w) => w.length > 0);
}

/** `order_items` → `OrderItems`. A name that starts with a digit gets a `N` prefix. */
export function pascalCase(name: string): string {
  const out = words(name).map(capitalize).join('');
  if (out.length === 0) return 'Unnamed';
  return /^[0-9]/.test(out) ? `N${out}` : out;
}

/** English plural to singular for the last word, by suffix rules only. */
export function singularize(word: string): string {
  const lower = word.toLowerCase();
  if (lower.length <= 3) return word;
  if (lower.endsWith('ies')) return `${word.slice(0, -3)}${word.slice(-3) === 'IES' ? 'Y' : 'y'}`;
  if (/(sses|shes|ches|xes)$/.test(lower)) return word.slice(0, -2);
  if (/(ss|us|is)$/.test(lower)) return word;
  if (lower.endsWith('s')) return word.slice(0, -1);
  return word;
}

/** `order_items` → `OrderItem`: PascalCase with the last word made singular. */
export function conceptNameFor(dataset: string): string {
  const parts = words(dataset).map(capitalize);
  if (parts.length === 0) return 'Unnamed';
  parts[parts.length - 1] = singularize(parts[parts.length - 1]);
  const out = parts.join('');
  return /^[0-9]/.test(out) ? `N${out}` : out;
}

/** `order_items` → `Order items`. */
export function humanize(name: string): string {
  const text = words(name).join(' ').toLowerCase();
  return text.length > 0 ? text.charAt(0).toUpperCase() + text.slice(1) : name;
}

/** The built-in value type for a field's `ai_context.data_type` (default `String`). */
export function builtInFor(dataType: string | undefined): BuiltInValueType {
  if (!dataType) return 'String';
  const t = dataType.trim().toLowerCase();
  if (/^bool/.test(t)) return 'Boolean';
  if (/timestamp|datetime/.test(t)) return 'DateTime';
  if (/^date\b/.test(t)) return 'Date';
  if (/^(tiny|small|medium|big)?int|^integer|^long|^short|^serial|^bigserial/.test(t)) return 'Integer';
  if (/^(decimal|numeric|money|number)/.test(t)) return 'Decimal';
  if (/^(float|double|real)/.test(t)) return 'Float';
  return 'String';
}

const PLAIN_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/;

function identifier(name: string): string {
  return PLAIN_IDENTIFIER.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** `dataset.field` as a mapping expression (quoted when not a plain identifier). */
export function fieldExpression(dataset: string, field: string): string {
  return `${identifier(dataset)}.${identifier(field)}`;
}

/** First unused name of the candidates, then the first one with 2, 3, ... appended. */
function claim(taken: Set<string>, candidates: string[]): string {
  for (const c of candidates) {
    if (!taken.has(c)) {
      taken.add(c);
      return c;
    }
  }
  for (let n = 2; ; n++) {
    const c = `${candidates[0]}${n}`;
    if (!taken.has(c)) {
      taken.add(c);
      return c;
    }
  }
}

// ---------------------------------------------------------------------------
// Reading the semantic model
// ---------------------------------------------------------------------------

export function readModel(model: unknown): { datasets: Dataset[]; relationships: Relationship[]; description?: string } {
  const defs = isObject(model) && Array.isArray(model.semantic_model) ? model.semantic_model.filter(isObject) : isObject(model) ? [model] : [];
  const datasets: Dataset[] = [];
  const relationships: Relationship[] = [];
  const seen = new Set<string>();
  let description: string | undefined;
  // Domains are extension data of the document's first definition (SMQ.19, #482)
  const domainOf = readDomains(model).assignments;
  for (const def of defs) {
    description ??= str(def.description);
    for (const raw of Array.isArray(def.datasets) ? (def.datasets as SmDataset[]) : []) {
      if (!isObject(raw)) continue;
      const name = str(raw.name);
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      const fields: Dataset['fields'] = [];
      const fieldSeen = new Set<string>();
      for (const f of Array.isArray(raw.fields) ? (raw.fields as SmField[]) : []) {
        if (!isObject(f)) continue;
        const fname = str(f.name);
        if (!fname || fieldSeen.has(fname.toLowerCase())) continue;
        fieldSeen.add(fname.toLowerCase());
        fields.push({
          name: fname,
          label: str(f.label),
          description: str(f.description),
          synonyms: synonymsOf(f.ai_context),
          // The Knecta extension (SMQ.4), else ai_context (models stored before)
          dataType: str(knectaValue(f, 'data_type')),
        });
      }
      datasets.push({
        name,
        label: str(datasetLabel(raw)),
        description: str(raw.description),
        synonyms: synonymsOf(raw.ai_context),
        primaryKey: strings(raw.primary_key),
        uniqueKeys: Array.isArray(raw.unique_keys) ? raw.unique_keys.map((k) => strings(k)).filter((k) => k.length > 0) : [],
        domain: def === defs[0] && Object.prototype.hasOwnProperty.call(domainOf, name) ? str(domainOf[name].domain) : undefined,
        fields,
      });
    }
    for (const raw of Array.isArray(def.relationships) ? (def.relationships as SmRelationship[]) : []) {
      if (!isObject(raw)) continue;
      const name = str(raw.name);
      const from = str(raw.from);
      const to = str(raw.to);
      if (!name || !from || !to) continue;
      const note = str(raw.ai_context) ?? (isObject(raw.ai_context) ? str(raw.ai_context.instructions) : undefined);
      relationships.push({
        name,
        from,
        to,
        fromColumns: Array.isArray(raw.from_columns) ? raw.from_columns.map((c) => String(c)) : [],
        toColumns: Array.isArray(raw.to_columns) ? raw.to_columns.map((c) => String(c)) : [],
        description: note,
      });
    }
  }
  return { datasets, relationships, description };
}

/** Domain of each dataset of the semantic model that has one, keyed by the lower-cased dataset name. */
export function datasetDomains(semanticModel: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of readModel(semanticModel).datasets) if (d.domain) out.set(d.name.toLowerCase(), d.domain);
  return out;
}

// ---------------------------------------------------------------------------
// Datasets referenced by stored mappings
// ---------------------------------------------------------------------------

function collectObjectMappingExpressions(om: ObjectMapping | undefined, out: string[]): void {
  if (!isObject(om)) return;
  if (typeof om.expression === 'string') out.push(om.expression);
  const walk = (list: ReferentMapping[] | undefined) => {
    for (const rm of Array.isArray(list) ? list : []) {
      if (!isObject(rm)) continue;
      if (typeof rm.expression === 'string') out.push(rm.expression);
      walk(rm.referent_mappings as ReferentMapping[] | undefined);
    }
  };
  walk(om.referent_mappings as ReferentMapping[] | undefined);
}

function collectLinkMappingExpressions(lm: LinkMapping | undefined, out: string[]): void {
  if (!isObject(lm)) return;
  collectObjectMappingExpressions(lm.object_mapping, out);
  for (const child of Array.isArray(lm.children) ? lm.children : []) collectLinkMappingExpressions(child, out);
}

/** Every `dataset.field` a concept mapping references (object and link mappings), in order. */
export function mappingFieldRefs(cm: ConceptMapping, part: 'all' | 'object' = 'all'): Array<{ dataset: string; field: string }> {
  const expressions: string[] = [];
  for (const om of Array.isArray(cm.object_mappings) ? cm.object_mappings : []) collectObjectMappingExpressions(om, expressions);
  if (part === 'all') for (const lm of Array.isArray(cm.link_mappings) ? cm.link_mappings : []) collectLinkMappingExpressions(lm, expressions);
  const seen = new Set<string>();
  const refs: Array<{ dataset: string; field: string }> = [];
  for (const e of expressions) {
    for (const r of expressionFieldRefs(e)) {
      const key = `${r.dataset}\u0000${r.field}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(r);
    }
  }
  return refs;
}

/** Datasets (lower-cased) referenced by any of the mappings. */
export function mappedDatasets(mappings: ConceptMapping[]): Set<string> {
  const out = new Set<string>();
  for (const cm of mappings) for (const r of mappingFieldRefs(cm)) out.add(r.dataset.toLowerCase());
  return out;
}

// ---------------------------------------------------------------------------
// The seed
// ---------------------------------------------------------------------------

interface Planned {
  dataset: Dataset;
  concept: string;
  /** Field name -> value type name. */
  valueTypes: Map<string, string>;
  /** The key, in the dataset's field spelling; empty for `row` and `none`. */
  key: string[];
  keySource: SeedKeySource;
}

/** The name in `names` equal to `name`, else the first that differs only by letter case. */
export function spelledAs(name: string, names: string[]): string | undefined {
  if (names.includes(name)) return name;
  const lower = name.toLowerCase();
  return names.find((n) => n.toLowerCase() === lower);
}

/** The columns as the dataset spells its fields; undefined when empty or one is not a field. */
function fieldsFor(columns: string[], fieldNames: string[]): string[] | undefined {
  if (columns.length === 0) return undefined;
  const out: string[] = [];
  for (const c of columns) {
    const f = spelledAs(c, fieldNames);
    if (f === undefined || out.includes(f)) return undefined;
    out.push(f);
  }
  return out;
}

/** A column set regardless of order and letter case. */
function columnSetKey(columns: string[]): string {
  return columns.map((c) => c.toLowerCase()).sort().join('\u0000');
}

/**
 * The key of a dataset (#508): the primary key; else a unique key (one that a
 * relationship into the dataset points at first, else the first usable one);
 * else the `to_columns` that most relationships into the dataset name (ties:
 * first in document order); else none, and the concept is mapped by row
 * identity. Every key field is a field of the dataset, in its spelling.
 * `into` holds the relationships whose `to` is the dataset, in document order.
 */
export function chooseKey(ds: Dataset, into: Relationship[]): { key: string[]; keySource: SeedKeySource } {
  const fieldNames = ds.fields.map((f) => f.name);
  if (fieldNames.length === 0) return { key: [], keySource: 'none' };

  const primary = fieldsFor(ds.primaryKey, fieldNames);
  if (primary) return { key: primary, keySource: 'primary_key' };

  // Column sets that relationships into this dataset name, in document order.
  const targeted: Array<{ key: string[]; setKey: string; count: number }> = [];
  for (const r of into) {
    const key = fieldsFor(r.toColumns, fieldNames);
    if (!key) continue;
    const setKey = columnSetKey(key);
    const known = targeted.find((t) => t.setKey === setKey);
    if (known) known.count += 1;
    else targeted.push({ key, setKey, count: 1 });
  }

  const unique = ds.uniqueKeys.map((k) => fieldsFor(k, fieldNames)).filter((k): k is string[] => k !== undefined);
  const pointedAt = unique.find((k) => targeted.some((t) => t.setKey === columnSetKey(k)));
  if (pointedAt ?? unique[0]) return { key: (pointedAt ?? unique[0]) as string[], keySource: 'unique_key' };

  let best: (typeof targeted)[number] | undefined;
  for (const t of targeted) if (!best || t.count > best.count) best = t;
  if (best) return { key: best.key, keySource: 'relationship' };

  return { key: [], keySource: 'row' };
}

/** The relationships per dataset (lower-cased) they start from or lead to, each list in document order. */
export function relationshipsBy(end: 'from' | 'to', relationships: Relationship[]): Map<string, Relationship[]> {
  const out = new Map<string, Relationship[]>();
  for (const r of relationships) {
    const key = r[end].toLowerCase();
    const list = out.get(key);
    if (list) list.push(r);
    else out.set(key, [r]);
  }
  return out;
}

/**
 * Build the draft ontology and mapping documents for a semantic model. With
 * `existing` (add_missing), only datasets no stored mapping references are
 * seeded and links to stored concepts use their stored names. A dataset is
 * also left alone when the concept a fresh seed would give it (the name
 * `planMappingRepair` pairs by) is a stored entity concept without a concept
 * mapping (#510): it is reported as `unmapped_concept` and nothing is
 * produced for it, so no second concept appears beside the stored one.
 */
export function seedBusinessModel(input: SeedInput): SeedResult {
  const { datasets, relationships, description } = readModel(input.semanticModel);
  const relationshipsFrom = relationshipsBy('from', relationships);
  const relationshipsInto = relationshipsBy('to', relationships);
  const existingConcepts = input.existing?.concepts ?? [];
  const existingMappings = input.existing?.mappings ?? [];
  const taken = new Set<string>([...BUILT_IN_CONCEPTS, ...existingConcepts.map((c) => c.name)]);
  const alreadyMapped = input.existing ? mappedDatasets(existingMappings) : new Set<string>();

  // Stored concept per dataset (its object mapping references it), first in concept order.
  const storedByDataset = new Map<string, string>();
  for (const cm of existingMappings) {
    for (const r of mappingFieldRefs(cm, 'object')) {
      const k = r.dataset.toLowerCase();
      if (!storedByDataset.has(k)) storedByDataset.set(k, cm.concept);
    }
  }

  // The entity name a seed without `existing` gives each dataset, and the stored
  // entity concepts that have no concept mapping (#510).
  const freshName = new Map<string, string>();
  const unmappedStored = new Set<string>();
  if (input.existing) {
    const fresh = new Set<string>(BUILT_IN_CONCEPTS);
    for (const ds of datasets) freshName.set(ds.name.toLowerCase(), claim(fresh, [conceptNameFor(ds.name), pascalCase(ds.name)]));
    const withMapping = new Set(existingMappings.map((cm) => cm.concept));
    for (const c of existingConcepts) if (c.type === 'EntityType' && !withMapping.has(c.name)) unmappedStored.add(c.name);
  }
  /** Stored concept without a mapping per dataset it stands for. */
  const unmappedByDataset = new Map<string, string>();

  const outcomes: SeedDatasetOutcome[] = [];
  const planned: Planned[] = [];
  // Entity names first, so a value type never takes a dataset's name.
  for (const ds of datasets) {
    if (alreadyMapped.has(ds.name.toLowerCase())) {
      outcomes.push({ dataset: ds.name, mapped: true, skipped: 'already_mapped' });
      continue;
    }
    const storedName = freshName.get(ds.name.toLowerCase());
    if (storedName !== undefined && unmappedStored.has(storedName)) {
      // Its concept exists without a mapping: `map_unmapped` repairs it, a second concept never helps.
      unmappedByDataset.set(ds.name.toLowerCase(), storedName);
      outcomes.push({ dataset: ds.name, concept: storedName, mapped: false, skipped: 'unmapped_concept' });
      continue;
    }
    const singular = conceptNameFor(ds.name);
    const concept = claim(taken, [singular, pascalCase(ds.name)]);
    planned.push({ dataset: ds, concept, valueTypes: new Map(), ...chooseKey(ds, relationshipsInto.get(ds.name.toLowerCase()) ?? []) });
  }
  for (const p of planned) {
    for (const f of p.dataset.fields) {
      const fieldPart = pascalCase(f.name);
      const short = fieldPart.startsWith(p.concept) && fieldPart.length > p.concept.length ? fieldPart : `${p.concept}${fieldPart}`;
      p.valueTypes.set(f.name, claim(taken, [short, `${p.concept}${fieldPart}`, `${p.concept}${fieldPart}Value`]));
    }
  }

  const seededByDataset = new Map(planned.map((p) => [p.dataset.name.toLowerCase(), p]));
  const datasetByName = new Map(datasets.map((d) => [d.name.toLowerCase(), d]));
  const existingByName = new Map(existingConcepts.map((c) => [c.name, c]));

  /** Concept name and its attribute names, for the `to` side of a link. */
  const target = (dataset: string): { concept: string; attributes: string[] } | undefined => {
    const seeded = seededByDataset.get(dataset.toLowerCase());
    if (seeded) return { concept: seeded.concept, attributes: seeded.dataset.fields.map((f) => f.name) };
    const stored = storedByDataset.get(dataset.toLowerCase()) ?? unmappedByDataset.get(dataset.toLowerCase());
    if (!stored) return undefined;
    const doc = existingByName.get(stored);
    return { concept: stored, attributes: (doc?.relationships ?? []).map((r) => r.name) };
  };

  const concepts: ConceptDocument[] = [];
  const conceptMappings: ConceptMapping[] = [];

  for (const p of planned) {
    const ds = p.dataset;
    const relNames = new Set<string>();
    const rels: RelationshipDocument[] = [];
    const children: LinkMapping[] = [];
    const singleKey = p.key.length === 1 ? p.key[0] : undefined;

    // Attributes (one per field).
    for (const f of ds.fields) {
      const vt = p.valueTypes.get(f.name) as string;
      relNames.add(f.name);
      rels.push({
        name: f.name,
        roles: [{ concept: vt }],
        multiplicity: f.name === singleKey ? 'OneToOne' : 'ManyToOne',
        verbalizes: [`{${p.concept}} has {${vt}}`],
      });
      children.push({ relationship: f.name, object_mapping: { concept: vt, expression: fieldExpression(ds.name, f.name) } });
    }

    // Links (relationships whose many side is this dataset).
    for (const r of relationshipsFrom.get(ds.name.toLowerCase()) ?? []) {
      if (!datasetByName.has(r.to.toLowerCase())) continue;
      const to = target(r.to);
      if (!to) continue;
      const self = to.concept === p.concept;
      const name = claim(relNames, [r.name, `${r.name}_link`]);
      const roleName = self ? roleNameFor(r, ds.name) : undefined;
      const rel: RelationshipDocument = {
        name,
        ...(r.description ? { description: r.description } : {}),
        roles: [{ concept: to.concept, ...(roleName ? { name: roleName } : {}) }],
        multiplicity: 'ManyToOne',
        verbalizes: [self ? `{${p.concept}} relates to {${to.concept}:${roleName}}` : `{${p.concept}} relates to {${to.concept}}`],
      };
      rels.push(rel);
      // Columns are matched to attribute and field names regardless of letter case, and written in their spelling.
      const ownFields = ds.fields.map((f) => f.name);
      const pairs = r.toColumns.map((tc, i) => {
        const fc = r.fromColumns[i];
        return [spelledAs(tc, to.attributes), typeof fc === 'string' && fc.length > 0 ? spelledAs(fc, ownFields) : undefined] as const;
      });
      if (pairs.length > 0 && pairs.every(([tc, fc]) => tc !== undefined && fc !== undefined)) {
        children.push({
          relationship: name,
          object_mapping: {
            concept: to.concept,
            referent_mappings: pairs.map(([tc, fc]) => ({ relationship: tc as string, expression: fieldExpression(ds.name, fc as string) })),
          },
        });
      }
    }

    const annotations: Record<string, unknown> = { [KNECTA_ANNOTATION.displayName]: ds.label ?? humanize(ds.name) };
    if (ds.synonyms.length > 0) annotations[KNECTA_ANNOTATION.synonyms] = ds.synonyms;
    if (ds.domain) annotations[KNECTA_ANNOTATION.domain] = ds.domain;
    concepts.push({
      name: p.concept,
      type: 'EntityType',
      ...(ds.description ? { description: ds.description } : {}),
      ...(p.key.length > 0 ? { identify_by: [...p.key] } : {}),
      ...(rels.length > 0 ? { relationships: rels } : {}),
      annotations,
    });
    for (const f of ds.fields) {
      const vtAnnotations: Record<string, unknown> = { [KNECTA_ANNOTATION.displayName]: f.label ?? humanize(f.name) };
      if (f.synonyms.length > 0) vtAnnotations[KNECTA_ANNOTATION.synonyms] = f.synonyms;
      concepts.push({
        name: p.valueTypes.get(f.name) as string,
        type: 'ValueType',
        ...(f.description ? { description: f.description } : {}),
        extends: [builtInFor(f.dataType)],
        annotations: vtAnnotations,
      });
    }

    // Objects are found by the key; without one, by row identity: every field (#508).
    const identifying = p.keySource === 'row' ? ds.fields.map((f) => f.name) : p.key;
    if (identifying.length > 0) {
      const identity = (): ObjectMapping => ({
        referent_mappings: identifying.map((k) => ({ relationship: k, expression: fieldExpression(ds.name, k) })),
      });
      conceptMappings.push({
        concept: p.concept,
        object_mappings: [identity()],
        ...(children.length > 0 ? { link_mappings: [{ object_mapping: identity(), children }] } : {}),
      });
    }
    outcomes.push({ dataset: ds.name, concept: p.concept, mapped: identifying.length > 0, keySource: p.keySource });
  }

  // Outcomes in dataset order.
  const order = new Map(datasets.map((d, i) => [d.name, i]));
  outcomes.sort((a, b) => (order.get(a.dataset) ?? 0) - (order.get(b.dataset) ?? 0));

  const rootDescription = input.existing ? undefined : str(input.description ?? undefined) ?? description;
  const ontology: OntologyDocument = {
    name: input.ontologyName,
    ...(rootDescription ? { description: rootDescription } : {}),
    concepts,
  };
  const mapping = buildMappingDocument({
    name: `${mappingStem(input.ontologyName)}_mapping`,
    ontologyRef: { name: input.ontologyName },
    semanticModelRef: { name: input.semanticModelName ?? input.ontologyName },
    conceptMappings,
  });
  return { ontology, mapping, datasets: outcomes };
}

/** Same rule as `fileStem` of the read service, lower-cased. */
function mappingStem(name: string): string {
  const stem = name.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|_+$/g, '');
  return (stem.length > 0 ? stem.slice(0, 120) : 'ontology').toLowerCase();
}

/** Role name of a self-relationship: `stores_to_manager` → `manager`, else the relationship name. */
function roleNameFor(r: Relationship, dataset: string): string {
  const prefix = `${dataset.toLowerCase()}_to_`;
  const rest = r.name.toLowerCase().startsWith(prefix) ? r.name.slice(prefix.length) : '';
  return rest.length > 0 ? rest : r.name;
}

// ---------------------------------------------------------------------------
// Repair: map stored concepts that have no mapping (#508)
// ---------------------------------------------------------------------------

export type MappingRepairSkipReason = 'no_matching_dataset' | 'relationships_changed';

export interface MappingRepair {
  concept: string;
  /** The dataset the concept is mapped to. */
  dataset: string;
  keySource: SeedKeySource;
  /** The concept mapping to store. */
  mapping: ConceptMapping;
  /** Set only when the stored concept has no `identify_by` and the mapping has a key. */
  identifyBy?: string[];
}

export interface MappingRepairPlan {
  repairs: MappingRepair[];
  /** Unmapped concepts left as they are, in concept order. */
  skipped: Array<{ concept: string; reason: MappingRepairSkipReason }>;
}

/** The concept a relationship leads to: the one playing its last role. */
function lastRoleConcept(rel: RelationshipDocument | undefined): string | undefined {
  const roles = Array.isArray(rel?.roles) ? rel.roles : [];
  return roles.length > 0 ? str(roles[roles.length - 1]?.concept) : undefined;
}

/**
 * The mappings `mode: "map_unmapped"` would write: for each stored entity
 * concept that has no concept mapping at all (calculated concepts aside), the
 * mapping a seed of the current semantic model gives the concept of the same
 * name. Pure and deterministic.
 *
 * A concept is skipped with `no_matching_dataset` when the seed has no mapped
 * concept of that name, and with `relationships_changed` when the seeded
 * mapping names a relationship the stored concept (or, for a link, the stored
 * concept it leads to) no longer has. Each mapped relationship keeps the
 * concept it leads to in the stored layer. Nothing but the mapping, and
 * `identify_by` where the stored concept has none, is planned.
 */
export function planMappingRepair(input: {
  semanticModel: unknown;
  ontologyName: string;
  semanticModelName?: string | null;
  /** The stored concepts with their mappings (`BusinessLayer.concepts`). */
  concepts: Array<{ document: ConceptDocument; mapping: ConceptMapping | null }>;
}): MappingRepairPlan {
  const seed = seedBusinessModel({
    semanticModel: input.semanticModel,
    ontologyName: input.ontologyName,
    semanticModelName: input.semanticModelName,
  });
  const outcomeOf = new Map<string, SeedDatasetOutcome>();
  for (const o of seed.datasets) if (o.concept && o.mapped) outcomeOf.set(o.concept, o);
  const seededMapping = new Map(seed.mapping.concept_mappings.map((cm) => [cm.concept, cm]));
  const seededConcept = new Map(seed.ontology.concepts.map((c) => [c.name, c]));
  const stored = new Map(input.concepts.map((c) => [c.document.name, c.document]));
  const relationshipsOf = (concept: string | undefined) =>
    new Map((concept !== undefined ? stored.get(concept)?.relationships ?? [] : []).map((r) => [r.name, r]));

  const plan: MappingRepairPlan = { repairs: [], skipped: [] };
  for (const c of input.concepts) {
    const doc = c.document;
    if (doc.type !== 'EntityType' || c.mapping !== null || (doc.derived_by ?? []).length > 0) continue;
    const outcome = outcomeOf.get(doc.name);
    const seeded = seededMapping.get(doc.name);
    if (!outcome || !seeded) {
      plan.skipped.push({ concept: doc.name, reason: 'no_matching_dataset' });
      continue;
    }
    const own = relationshipsOf(doc.name);
    let matches = true;
    const identity = (om: ObjectMapping | undefined): ObjectMapping => {
      const referents = (om?.referent_mappings ?? []).map((rm) => ({ ...rm }));
      if (referents.some((rm) => !own.has(rm.relationship))) matches = false;
      return { referent_mappings: referents };
    };
    const child = (lm: LinkMapping): LinkMapping => {
      const rel = lm.relationship !== undefined ? own.get(lm.relationship) : undefined;
      // The stored relationship says which concept it leads to (a value type may have been renamed).
      const leadsTo = lastRoleConcept(rel);
      if (!rel || leadsTo === undefined || !(stored.has(leadsTo) || BUILT_IN_CONCEPTS.includes(leadsTo))) {
        matches = false;
        return lm;
      }
      const referents = lm.object_mapping.referent_mappings;
      if (referents !== undefined) {
        const targetRelationships = relationshipsOf(leadsTo);
        if (referents.some((rm) => !targetRelationships.has(rm.relationship))) matches = false;
      }
      return { relationship: lm.relationship, object_mapping: { ...lm.object_mapping, concept: leadsTo } };
    };
    const mapping: ConceptMapping = {
      concept: doc.name,
      object_mappings: (seeded.object_mappings ?? []).map(identity),
      ...(seeded.link_mappings
        ? { link_mappings: seeded.link_mappings.map((lm) => ({ object_mapping: identity(lm.object_mapping), children: (lm.children ?? []).map(child) })) }
        : {}),
    };
    if (!matches) {
      plan.skipped.push({ concept: doc.name, reason: 'relationships_changed' });
      continue;
    }
    // An identifying relationship is binary: the key attributes are, unless someone changed them.
    const key = seededConcept.get(doc.name)?.identify_by ?? [];
    const identifyBy =
      (doc.identify_by ?? []).length === 0 && key.length > 0 && key.every((k) => (own.get(k)?.roles ?? []).length === 1) ? [...key] : undefined;
    plan.repairs.push({
      concept: doc.name,
      dataset: outcome.dataset,
      keySource: outcome.keySource ?? 'none',
      mapping,
      ...(identifyBy ? { identifyBy } : {}),
    });
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Rebuild: mappings against a new semantic model
// ---------------------------------------------------------------------------

export interface MappingGap {
  concept: string;
  /** Datasets the mapping references that the semantic model no longer has. */
  missingDatasets: string[];
  /** `dataset.field` references whose dataset exists but field does not. */
  missingFields: string[];
}

/**
 * Concepts whose mapping references a dataset or a field the semantic model
 * does not have (after a rebuild). Concepts are reported in the given order;
 * concepts without gaps are left out.
 */
export function findMappingGaps(mappings: ConceptMapping[], semanticModel: unknown): MappingGap[] {
  const { datasets } = readModel(semanticModel);
  const index = new Map(datasets.map((d) => [d.name.toLowerCase(), new Set(d.fields.map((f) => f.name.toLowerCase()))]));
  const gaps: MappingGap[] = [];
  for (const cm of mappings) {
    const missingDatasets: string[] = [];
    const missingFields: string[] = [];
    for (const r of mappingFieldRefs(cm)) {
      const fields = index.get(r.dataset.toLowerCase());
      if (!fields) {
        if (!missingDatasets.includes(r.dataset)) missingDatasets.push(r.dataset);
      } else if (!fields.has(r.field.toLowerCase())) {
        missingFields.push(`${r.dataset}.${r.field}`);
      }
    }
    if (missingDatasets.length > 0 || missingFields.length > 0) gaps.push({ concept: cm.concept, missingDatasets, missingFields });
  }
  return gaps;
}

// ---------------------------------------------------------------------------
// Domains for concepts that have none (SMQ.20, #483)
// ---------------------------------------------------------------------------

/**
 * The domain a concept takes from its data: the domain of the one dataset its
 * object mapping reads (`domains` from `datasetDomains`). Undefined without a
 * mapping, with several datasets, or when the dataset has no domain.
 */
export function mappedDatasetDomain(mapping: ConceptMapping | null | undefined, domains: Map<string, string>): string | undefined {
  if (!mapping) return undefined;
  const datasets = [...new Set(mappingFieldRefs(mapping, 'object').map((r) => r.dataset.toLowerCase()))];
  return datasets.length === 1 ? domains.get(datasets[0]) : undefined;
}

export interface DomainFillPlan {
  /** Concept name -> the domain of its one mapped dataset. */
  assign: Record<string, string>;
  /** Entity concepts that already have a domain (never changed). */
  alreadyAssigned: number;
  /** Entity concepts without a domain whose mapping gives none: no mapping, several datasets, or a dataset without a domain. */
  noDatasetDomain: number;
  /** Entity concepts left alone because a person may have edited them (`onlySeededDrafts`). */
  notSeededDraft: number;
}

/**
 * Which entity concepts without a domain can take the domain of their
 * dataset: a concept whose object mapping reads exactly one dataset, when
 * that dataset has a domain in the semantic model. Pure and deterministic. A
 * domain that differs from one the layer already uses only by letter case
 * takes the layer's spelling.
 */
export function planDomainFill(
  concepts: Array<{ document: ConceptDocument; mapping: ConceptMapping | null; origin?: string; reviewStatus?: string }>,
  semanticModel: unknown,
  options: { onlySeededDrafts?: boolean } = {},
): DomainFillPlan {
  const domains = datasetDomains(semanticModel);
  const domainOf = (doc: ConceptDocument) => str(isObject(doc.annotations) ? doc.annotations[KNECTA_ANNOTATION.domain] : undefined);
  const spelling = new Map<string, string>();
  for (const c of concepts) {
    const d = domainOf(c.document);
    if (d && !spelling.has(d.toLowerCase())) spelling.set(d.toLowerCase(), d);
  }
  const plan: DomainFillPlan = { assign: {}, alreadyAssigned: 0, noDatasetDomain: 0, notSeededDraft: 0 };
  for (const c of concepts) {
    if (c.document.type !== 'EntityType') continue;
    if (domainOf(c.document)) {
      plan.alreadyAssigned += 1;
      continue;
    }
    if (options.onlySeededDrafts && !(c.origin === 'seeded' && c.reviewStatus === 'draft')) {
      plan.notSeededDraft += 1;
      continue;
    }
    const domain = mappedDatasetDomain(c.mapping, domains);
    if (!domain) {
      plan.noDatasetDomain += 1;
      continue;
    }
    const name = spelling.get(domain.toLowerCase()) ?? domain;
    spelling.set(domain.toLowerCase(), name);
    plan.assign[c.document.name] = name;
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Descriptions of seeded concepts that follow the semantic model (#1139)
// ---------------------------------------------------------------------------

/**
 * What the seed records about the description it gives a concept: the SHA-256
 * (hex) of the text, of the empty text for a concept seeded without one.
 */
export function seedDescriptionHash(description: string | null | undefined): string {
  return createHash('sha256').update(description ?? '', 'utf8').digest('hex');
}

/** Why `mode: "refresh_descriptions"` leaves a concept of the semantic model as it is. */
export type DescriptionSkipReason = 'not_seeded' | 'reviewed' | 'edited' | 'no_seed_record' | 'unchanged';

export const DESCRIPTION_SKIP_REASONS: DescriptionSkipReason[] = ['not_seeded', 'reviewed', 'edited', 'no_seed_record', 'unchanged'];

/** What a description refresh reads of a stored concept. */
export interface DescriptionRefreshConcept {
  origin?: string;
  reviewStatus?: string;
  version?: number;
  seedDescriptionHash?: string | null;
  document: Pick<ConceptDocument, 'name' | 'description'>;
}

/**
 * Whether a stored concept takes `wanted`, the description the seed gives it
 * from the current semantic model, in this order:
 *
 * - `not_seeded`: its origin is not `seeded`;
 * - `reviewed`: it is no longer a draft;
 * - `unchanged`: it has that description already;
 * - with a recorded seed hash: `refresh` when the stored description still has
 *   that hash (nobody changed the text), else `edited`;
 * - without one (seeded before #1139): `no_seed_record`, unless
 *   `includeUnrecorded` and the concept is at version 1. Every write of a
 *   concept raises its version, so version 1 means the row is as the seed
 *   made it; a later version may be a person's edit and cannot be told from
 *   one, so it stays `no_seed_record`.
 */
export function seededDescriptionState(
  concept: DescriptionRefreshConcept,
  wanted: string | undefined,
  includeUnrecorded = false,
): 'refresh' | DescriptionSkipReason {
  if (concept.origin !== 'seeded') return 'not_seeded';
  if (concept.reviewStatus !== 'draft') return 'reviewed';
  const stored = concept.document.description ?? '';
  if (stored === (wanted ?? '')) return 'unchanged';
  if (typeof concept.seedDescriptionHash === 'string') {
    return concept.seedDescriptionHash === seedDescriptionHash(stored) ? 'refresh' : 'edited';
  }
  return includeUnrecorded && concept.version === 1 ? 'refresh' : 'no_seed_record';
}

const datasetKey = (dataset: string) => `d\u0000${dataset.toLowerCase()}`;
const fieldKey = (dataset: string, field: string) => `f\u0000${dataset.toLowerCase()}\u0000${field.toLowerCase()}`;

/**
 * The model elements the mappings tie each concept to: the datasets an entity
 * concept's object mappings read, and the `dataset.field` an attribute of a
 * link mapping gives its value type.
 */
function mappedElements(mappings: ConceptMapping[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (concept: string, key: string) => {
    const set = out.get(concept);
    if (set) set.add(key);
    else out.set(concept, new Set([key]));
  };
  for (const cm of mappings) {
    if (!isObject(cm) || typeof cm.concept !== 'string') continue;
    for (const r of mappingFieldRefs(cm, 'object')) add(cm.concept, datasetKey(r.dataset));
    for (const lm of Array.isArray(cm.link_mappings) ? cm.link_mappings : []) {
      for (const child of isObject(lm) && Array.isArray(lm.children) ? lm.children : []) {
        const om = isObject(child) ? child.object_mapping : undefined;
        if (!isObject(om) || typeof om.concept !== 'string' || typeof om.expression !== 'string') continue;
        for (const r of expressionFieldRefs(om.expression)) add(om.concept, fieldKey(r.dataset, r.field));
      }
    }
  }
  return out;
}

export interface DescriptionRefreshPlan {
  /** Concepts to refresh, with the description to store (absent: none). */
  refresh: Array<{ concept: string; description?: string }>;
  /** Concepts of the semantic model left as they are, per reason. */
  skipped: Record<DescriptionSkipReason, number>;
  /**
   * Seeded drafts whose description differs from the text of their model
   * element: those refreshed, `edited` and `no_seed_record` together.
   */
  behind: number;
}

/**
 * The descriptions `mode: "refresh_descriptions"` would write (#1139). Pure
 * and deterministic.
 *
 * A stored concept stands for a dataset or field when it has the name a seed
 * of the current semantic model gives that element (the pairing of
 * `planMappingRepair`) and the stored mappings do not tie it to another
 * element: an entity concept whose object mapping reads other datasets, or a
 * value type that the stored link mappings fill from other fields, is not that
 * element's concept. A concept that stands for no element of the model (its
 * dataset or field is gone, or it was renamed) is left alone and not counted.
 */
export function planDescriptionRefresh(input: {
  semanticModel: unknown;
  ontologyName: string;
  semanticModelName?: string | null;
  /** The stored concepts with their mappings (`BusinessLayer.concepts`). */
  concepts: Array<DescriptionRefreshConcept & { mapping: ConceptMapping | null }>;
  includeUnrecorded?: boolean;
}): DescriptionRefreshPlan {
  const seed = seedBusinessModel({
    semanticModel: input.semanticModel,
    ontologyName: input.ontologyName,
    semanticModelName: input.semanticModelName,
  });
  // The element of each seeded concept: the dataset of an entity, the field of a value type.
  const elementOf = new Map<string, string>();
  for (const o of seed.datasets) if (o.concept) elementOf.set(o.concept, datasetKey(o.dataset));
  for (const [concept, keys] of mappedElements(seed.mapping.concept_mappings)) {
    if (!elementOf.has(concept) && keys.size === 1) elementOf.set(concept, [...keys][0]);
  }
  const stored = mappedElements(input.concepts.map((c) => c.mapping).filter((m): m is ConceptMapping => m !== null));

  const plan: DescriptionRefreshPlan = {
    refresh: [],
    skipped: { not_seeded: 0, reviewed: 0, edited: 0, no_seed_record: 0, unchanged: 0 },
    behind: 0,
  };
  const names = new Set(input.concepts.map((c) => c.document.name));
  for (const wanted of seed.ontology.concepts) {
    if (!names.has(wanted.name)) continue;
    const element = elementOf.get(wanted.name);
    const tied = stored.get(wanted.name);
    // A dataset without fields has no mapping: its concept is paired by name alone.
    if (tied && tied.size > 0 && (element === undefined || !tied.has(element))) names.delete(wanted.name);
  }
  const wantedOf = new Map(seed.ontology.concepts.filter((c) => names.has(c.name)).map((c) => [c.name, c.description]));
  for (const c of input.concepts) {
    if (!wantedOf.has(c.document.name)) continue;
    const wanted = wantedOf.get(c.document.name);
    const state = seededDescriptionState(c, wanted, input.includeUnrecorded === true);
    if (state === 'refresh') {
      plan.refresh.push({ concept: c.document.name, ...(wanted !== undefined ? { description: wanted } : {}) });
      plan.behind += 1;
    } else {
      plan.skipped[state] += 1;
      if (state === 'edited' || state === 'no_seed_record') plan.behind += 1;
    }
  }
  return plan;
}
