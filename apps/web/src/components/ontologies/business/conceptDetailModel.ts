/**
 * Pure helpers of the concept details drawer (BO.10): the words the drawer
 * uses for kinds of value, multiplicity, status reasons, rules and the data
 * mapping of one concept. No React here, so each rule is unit-tested alone.
 */
import type {
  ConceptDetail,
  ConceptMapping,
  ConceptRelationshipView,
  LinkMapping,
  MappingStatus,
  MappingStatusReason,
  Multiplicity,
  ObjectMapping,
  ReferentMapping,
} from '../../../services/businessOntology';
import { BUILTIN_VALUE_TYPES, STATUS_HELP, STATUS_LABELS, fillSentence } from './businessGraphModel';

export { STATUS_HELP, STATUS_LABELS };

/** The drawer's tabs, in order; the value is the `?tab=` of the URL. */
export const CONCEPT_TABS = ['overview', 'attributes', 'relationships', 'rules', 'data', 'yaml'] as const;
export type ConceptTab = (typeof CONCEPT_TABS)[number];

export function parseConceptTab(value: string | null): ConceptTab {
  return CONCEPT_TABS.includes(value as ConceptTab) ? (value as ConceptTab) : 'overview';
}

/** Overview shows this many attributes and rules before "View all". */
export const OVERVIEW_ATTRIBUTES = 4;
export const OVERVIEW_RULES = 2;
/** Past this many characters (or with a paragraph break) the description is clamped. */
export const DESCRIPTION_CLAMP_CHARS = 280;

/** A built-in value type in words. */
const BUILTIN_WORDS: Record<string, string> = {
  String: 'text',
  Integer: 'number',
  Decimal: 'number',
  Float: 'number',
  Boolean: 'yes or no',
  Date: 'date',
  DateTime: 'date and time',
};

export function builtinWords(builtin: string | null | undefined): string | null {
  return builtin ? (BUILTIN_WORDS[builtin] ?? null) : null;
}

/** What the drawer knows about a value type (fetched with the concept). */
export interface ValueTypeInfo {
  displayName: string | null;
  /** The built-in it extends (`String`, `Date`...), or null when unknown. */
  builtin: string | null;
}

/** "spud_date" → "Spud date"; "WellStatus" → "Well status". */
export function humanize(name: string): string {
  const text = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The name a person reads for a concept. */
export function conceptLabel(detail: Pick<ConceptDetail, 'name' | 'displayName'>): string {
  return detail.displayName || detail.name;
}

/** The name of another concept in words, when only its technical name is known: "RiskAssessment" → "Risk assessment", "HSEPlan" → "HSE plan". */
export function conceptNameInWords(name: string): string {
  const words = name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .trim()
    .split(/\s+/)
    .map((w, i) => (i === 0 || /^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase()))
    .join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A relationship as a person reads it beside its concept ("is signed with Supplier"): its first sentence without the concept that starts it. */
export function relationshipLabel(rel: ConceptRelationshipView, detail: Pick<ConceptDetail, 'name' | 'displayName'>): string {
  const display = (name: string) => (name === detail.name ? conceptLabel(detail) : conceptNameInWords(name));
  const sentence = rel.verbalizes[0];
  if (!sentence) return [humanize(rel.name), ...rel.concepts.map(display)].join(' · ');
  const start = /^\s*\{([^}:]+)(?::[^}]+)?\}\s*/.exec(sentence);
  const rest = start && start[1].trim() === detail.name ? sentence.slice(start[0].length) : sentence;
  return fillSentence(rest, display);
}

/** The value type of an attribute: the concept of its one additional role. */
export function valueTypeOf(rel: ConceptRelationshipView): string | null {
  return rel.concepts[0] ?? null;
}

/** An attribute's display name: its value type's display name, else its own name in words. */
export function attributeLabel(rel: ConceptRelationshipView, valueTypes: Record<string, ValueTypeInfo>): string {
  const vt = valueTypeOf(rel);
  const fromVt = vt ? valueTypes[vt]?.displayName : null;
  return fromVt || humanize(rel.name);
}

/** "Uwi · text", "text", or "Yes or no" for a flag. */
export function kindOfValue(rel: ConceptRelationshipView, valueTypes: Record<string, ValueTypeInfo>): string {
  if (rel.kind === 'flag') return 'Yes or no';
  const vt = valueTypeOf(rel);
  if (!vt) return '—';
  if (BUILTIN_VALUE_TYPES.has(vt)) return builtinWords(vt) ?? vt;
  const words = builtinWords(valueTypes[vt]?.builtin);
  return words ? `${vt} · ${words}` : vt;
}

/** "How many" of an attribute or relationship. */
export function howMany(multiplicity: Multiplicity, conceptName: string, kind?: ConceptRelationshipView['kind']): string {
  if (kind === 'flag') return '—';
  if (multiplicity === 'OneToOne') return 'One each way';
  if (multiplicity === 'ManyToOne') return `One per ${conceptName.toLowerCase()}`;
  return 'Many';
}

const PLACEHOLDER = /\{([^}:]+)(?::([^}]+))?\}/g;

/** One piece of a sentence pattern: text, or a concept (with its role name). */
export type SentencePart = { text: string } | { concept: string; role?: string };

/** Split a sentence pattern into text and concept parts, for rendering concepts as links. */
export function sentenceParts(pattern: string): SentencePart[] {
  const parts: SentencePart[] = [];
  let last = 0;
  for (const m of pattern.matchAll(PLACEHOLDER)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ text: pattern.slice(last, at) });
    parts.push(m[2] ? { concept: m[1].trim(), role: m[2].trim() } : { concept: m[1].trim() });
    last = at + m[0].length;
  }
  if (last < pattern.length) parts.push({ text: pattern.slice(last) });
  return parts;
}

/** A status reason in words, for people. */
export const REASON_TEXT: Record<MappingStatusReason, string> = {
  no_object_mapping: 'No mapping says which records of the data are this concept.',
  no_link_mapping: 'No mapping fills this in from the data.',
  unmapped_members: 'Some of its attributes or relationships have no data.',
  unknown_dataset: 'The mapping names a dataset the semantic model does not have.',
  unknown_field: 'The mapping names a field its dataset does not have.',
  several_sources: 'Several datasets hold these records and none is marked as the preferred source.',
};

export function reasonText(status: MappingStatus | null | undefined, reason: MappingStatusReason | null | undefined): string | null {
  if (reason) return REASON_TEXT[reason] ?? null;
  if (status === 'none') return 'Nothing in the data fills this in yet.';
  return null;
}

const NOT_MAPPED_REASONS: ReadonlyArray<MappingStatusReason> = ['no_object_mapping', 'no_link_mapping'];

/** One item of the Data tab, as far as `nothingMapped` needs it. */
export interface MappedItem {
  expressions: string[];
  status: MappingStatus | null;
  reason: MappingStatusReason | null;
  calculated: boolean;
}

/**
 * True when no item has a source and every one that is not calculated is "No
 * data yet" because nothing maps it. Any other status or reason is worth its own row.
 */
export function nothingMapped(items: MappedItem[]): boolean {
  const own = items.filter((i) => !i.calculated);
  return (
    own.length > 0 &&
    items.every((i) => i.expressions.length === 0) &&
    own.every((i) => i.status === 'none' && (i.reason === null || NOT_MAPPED_REASONS.includes(i.reason)))
  );
}

/** Why there is no data, once for the whole concept. */
export function nothingMappedText(detail: Pick<ConceptDetail, 'attributes' | 'flags' | 'links' | 'calculated'>): string {
  const members = [detail.attributes.length + detail.flags.length > 0 && 'attributes', detail.links.length > 0 && 'relationships'].filter(Boolean).join(' and ');
  if (detail.calculated) return `This concept is calculated. Nothing in the data fills in its ${members} yet.`;
  return members ? `No dataset is mapped to this concept, so nothing fills in its ${members}.` : 'No dataset is mapped to this concept.';
}

/** Everything the concept owns that has a data status: attributes and flags, and links. */
export function dataCounts(detail: Pick<ConceptDetail, 'attributes' | 'flags' | 'links'>) {
  const has = (r: ConceptRelationshipView) => !!r.status && r.status !== 'none';
  const members = [...detail.attributes, ...detail.flags].filter((r) => !r.calculated);
  const links = detail.links.filter((r) => !r.calculated);
  return {
    attributes: members.length,
    attributesWithData: members.filter(has).length,
    relationships: links.length,
    relationshipsWithData: links.filter(has).length,
  };
}

export function dataSummaryText(detail: Pick<ConceptDetail, 'attributes' | 'flags' | 'links'>): string {
  const c = dataCounts(detail);
  return `${c.attributesWithData} of ${c.attributes} attributes and ${c.relationshipsWithData} of ${c.relationships} relationships have data.`;
}

/** A safe file name stem, as the API builds it (`fileStem` of the read service). */
export function fileStem(name: string): string {
  const stem = name.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|_+$/g, '');
  return stem.length > 0 ? stem.slice(0, 120) : 'ontology';
}

/** The name of the mapping document of a business model (as the export names it). */
export function mappingDocumentName(modelName: string): string {
  return `${fileStem(modelName).toLowerCase()}_mapping`;
}

function objectExpressions(om: ObjectMapping | undefined, out: string[]): string[] {
  if (!om) return out;
  if (typeof om.expression === 'string') out.push(om.expression);
  const walk = (rms: ReferentMapping[] | undefined) => {
    for (const rm of rms ?? []) {
      if (typeof rm.expression === 'string') out.push(rm.expression);
      walk(rm.referent_mappings);
    }
  };
  walk(om.referent_mappings);
  return out;
}

/** Where each part of a concept comes from: expressions of the concept itself and per relationship. */
export interface MappingSources {
  /** Expressions that identify the concept's records (object mappings). */
  object: string[];
  /** Relationship name → expressions that fill it. */
  relationships: Record<string, string[]>;
}

export function mappingSources(mapping: ConceptMapping | null | undefined): MappingSources {
  const result: MappingSources = { object: [], relationships: {} };
  if (!mapping) return result;
  const add = (rel: string, expressions: string[]) => {
    if (expressions.length === 0) return;
    const list = (result.relationships[rel] ??= []);
    for (const e of expressions) if (!list.includes(e)) list.push(e);
  };
  for (const om of mapping.object_mappings ?? []) {
    objectExpressions(om, result.object);
    // Identifying attributes are filled by the referents of the object mapping.
    for (const rm of om?.referent_mappings ?? []) add(rm.relationship, objectExpressions({ expression: rm.expression, referent_mappings: rm.referent_mappings }, []));
  }
  const visit = (lm: LinkMapping | undefined) => {
    if (!lm) return;
    if (lm.relationship) add(lm.relationship, objectExpressions(lm.object_mapping, []));
    for (const child of lm.children ?? []) visit(child);
  };
  for (const lm of mapping.link_mappings ?? []) visit(lm);
  result.object = [...new Set(result.object)];
  return result;
}

/** One rule of the concept or of one of its relationships. */
export interface ConceptRule {
  expression: string;
  /** The relationship it belongs to, or null for the concept. */
  relationship: string | null;
}

interface RelationshipDoc {
  name?: unknown;
  requires?: unknown;
  derived_by?: unknown;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : [];
}

function relationshipDocs(detail: Pick<ConceptDetail, 'document'>): RelationshipDoc[] {
  const rels = detail.document.relationships;
  return Array.isArray(rels) ? (rels as RelationshipDoc[]) : [];
}

/** Every `requires` of the concept, then of its relationships. */
export function conceptRules(detail: Pick<ConceptDetail, 'rules' | 'document'>): ConceptRule[] {
  const out: ConceptRule[] = detail.rules.map((expression) => ({ expression, relationship: null }));
  for (const rel of relationshipDocs(detail)) {
    for (const expression of strings(rel.requires)) out.push({ expression, relationship: String(rel.name ?? '') });
  }
  return out;
}

/** Every `derived_by` of the concept, then of its relationships. */
export function conceptDerivations(detail: Pick<ConceptDetail, 'document'>): ConceptRule[] {
  const out: ConceptRule[] = strings(detail.document.derived_by).map((expression) => ({ expression, relationship: null }));
  for (const rel of relationshipDocs(detail)) {
    for (const expression of strings(rel.derived_by)) out.push({ expression, relationship: String(rel.name ?? '') });
  }
  return out;
}

/** The description of the concept, or null. */
export function conceptDescription(detail: Pick<ConceptDetail, 'document'>): string | null {
  const d = detail.document.description;
  return typeof d === 'string' && d.trim() ? d.trim() : null;
}

/** Relationship names that identify the concept (`identify_by`). */
export function identifiedBy(detail: Pick<ConceptDetail, 'document'>): string[] {
  return strings(detail.document.identify_by);
}

/** The IRI of the concept ("Same as"), or null. */
export function conceptIri(detail: Pick<ConceptDetail, 'document'>): string | null {
  const iri = detail.document.iri;
  return typeof iri === 'string' && iri.trim() ? iri.trim() : null;
}

/** Inherited relationships that link to other concepts (not attributes or flags). */
export function inheritedLinks(detail: Pick<ConceptDetail, 'inherited'>) {
  return detail.inherited.filter((r) => r.kind === 'link');
}

/** Other concepts that mention this one, other than its own subtypes. */
export function mentionedBy(detail: Pick<ConceptDetail, 'referencedBy' | 'subtypes' | 'name'>): string[] {
  return detail.referencedBy.filter((n) => n !== detail.name && !detail.subtypes.includes(n));
}

/** True when no relationship links the concept to another one, either way. */
export function isUnconnected(detail: Pick<ConceptDetail, 'links' | 'inherited' | 'referencedBy' | 'subtypes' | 'name'>): boolean {
  return detail.links.length === 0 && inheritedLinks(detail).length === 0 && mentionedBy(detail).length === 0;
}
