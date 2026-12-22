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
 * | `primary_key` | `identify_by` naming the key attribute(s); `OneToOne` when the key is one field |
 * | Relationship (`from` many, `to` one) | A link on the `from` concept, `ManyToOne`, `"{From} relates to {To}"` (no verb is invented); a self-relationship gets a role name |
 * | Metric | Nothing: KPIs stay in the semantic model |
 * | Dataset domain (Knecta extension data, SMQ.19) | `knecta:domain` on the entity concept; a dataset without a domain gives none, and value types never get one |
 * | Mapping | One concept mapping per keyed dataset: object mapping from the key, one link mapping with a child per field and per relationship. A dataset without a key gets no mapping |
 */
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

interface Dataset {
  name: string;
  label?: string;
  description?: string;
  synonyms: string[];
  primaryKey: string[];
  /** Business domain of the dataset in the semantic model (SMQ.19), if any. */
  domain?: string;
  fields: Array<{ name: string; label?: string; description?: string; synonyms: string[]; dataType?: string }>;
}

interface Relationship {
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
   * references are seeded; names never clash with stored concepts; stored
   * concepts are never changed (no link is added to them).
   */
  existing?: { concepts: ConceptDocument[]; mappings: ConceptMapping[] };
}

export interface SeedDatasetOutcome {
  dataset: string;
  /** The concept seeded for the dataset; absent when skipped. */
  concept?: string;
  /** True when the dataset has a usable primary key, so the concept is mapped. */
  mapped: boolean;
  /** Why the dataset was not seeded (`already_mapped`: add_missing). */
  skipped?: 'already_mapped';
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

function capitalize(word: string): string {
  const flat = word === word.toUpperCase() || word === word.toLowerCase();
  const rest = flat ? word.slice(1).toLowerCase() : word.slice(1);
  return word.charAt(0).toUpperCase() + rest;
}

function words(name: string): string[] {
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

function readModel(model: unknown): { datasets: Dataset[]; relationships: Relationship[]; description?: string } {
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
  /** The primary key, when every key field is a field of the dataset. */
  key: string[];
}

/**
 * Build the draft ontology and mapping documents for a semantic model. With
 * `existing` (add_missing), only datasets no stored mapping references are
 * seeded and links to stored concepts use their stored names.
 */
export function seedBusinessModel(input: SeedInput): SeedResult {
  const { datasets, relationships, description } = readModel(input.semanticModel);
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

  const outcomes: SeedDatasetOutcome[] = [];
  const planned: Planned[] = [];
  // Entity names first, so a value type never takes a dataset's name.
  for (const ds of datasets) {
    if (alreadyMapped.has(ds.name.toLowerCase())) {
      outcomes.push({ dataset: ds.name, mapped: true, skipped: 'already_mapped' });
      continue;
    }
    const singular = conceptNameFor(ds.name);
    const concept = claim(taken, [singular, pascalCase(ds.name)]);
    const fieldNames = new Set(ds.fields.map((f) => f.name));
    const key = ds.primaryKey.length > 0 && ds.primaryKey.every((k) => fieldNames.has(k)) ? ds.primaryKey : [];
    planned.push({ dataset: ds, concept, valueTypes: new Map(), key });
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
  const target = (dataset: string): { concept: string; attributes: Set<string> } | undefined => {
    const seeded = seededByDataset.get(dataset.toLowerCase());
    if (seeded) return { concept: seeded.concept, attributes: new Set(seeded.dataset.fields.map((f) => f.name)) };
    const stored = storedByDataset.get(dataset.toLowerCase());
    if (!stored) return undefined;
    const doc = existingByName.get(stored);
    return { concept: stored, attributes: new Set((doc?.relationships ?? []).map((r) => r.name)) };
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
    for (const r of relationships) {
      if (r.from.toLowerCase() !== ds.name.toLowerCase()) continue;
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
      const pairs = r.toColumns.map((tc, i) => [tc, r.fromColumns[i]] as const);
      const usable =
        pairs.length > 0 &&
        pairs.every(([tc, fc]) => typeof fc === 'string' && fc.length > 0 && to.attributes.has(tc) && ds.fields.some((f) => f.name === fc));
      if (usable) {
        children.push({
          relationship: name,
          object_mapping: {
            concept: to.concept,
            referent_mappings: pairs.map(([tc, fc]) => ({ relationship: tc, expression: fieldExpression(ds.name, fc) })),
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

    if (p.key.length > 0) {
      const identity = (): ObjectMapping => ({
        referent_mappings: p.key.map((k) => ({ relationship: k, expression: fieldExpression(ds.name, k) })),
      });
      conceptMappings.push({
        concept: p.concept,
        object_mappings: [identity()],
        ...(children.length > 0 ? { link_mappings: [{ object_mapping: identity(), children }] } : {}),
      });
    }
    outcomes.push({ dataset: ds.name, concept: p.concept, mapped: p.key.length > 0 });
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
