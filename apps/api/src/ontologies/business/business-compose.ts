/**
 * A concept as a person writes it in a form (BF.3, #1230): a name, attributes
 * with a kind of value, and what the concept relates to in words. Translates
 * between that and the Ossie documents, both ways, in the shape the seed
 * writes: a value type `<Concept><Attribute>` per attribute, a relationship on
 * the concept, `identify_by`. Pure: no I/O and no logging.
 *
 * An edit changes only what the form shows differently. All else, and every
 * document the edit does not concern, stays the same object. What a form
 * cannot show is named by `notShown` and kept.
 */
import { capitalize } from './business-seed';
import { cleanDomainName, conceptDomain, listedDomains, withDomain } from './business-domains';
import { conceptReferences, renameConcept, type BusinessProblem } from './business-edit';
import { usesRelationship } from './business-links';
import { closestName, knectaAnnotations } from './business-validator';
import {
  BUILT_IN_CONCEPTS,
  BUILT_IN_ENTITY_ROOT,
  KNECTA_ANNOTATION,
  type ConceptDocument,
  type ConceptMapping,
  type LinkMapping,
  type ObjectMapping,
  type OntologyDocument,
  type ProblemCode,
  type RelationshipDocument,
} from './business.types';

/** The kinds of value of the form and the built-in value type each one is stored as. */
const BUILT_IN_OF = {
  text: 'String',
  integer: 'Integer',
  decimal: 'Decimal',
  boolean: 'Boolean',
  date: 'Date',
  datetime: 'DateTime',
} as const;

export type ValueKind = keyof typeof BUILT_IN_OF;
export const VALUE_KINDS = Object.keys(BUILT_IN_OF) as [ValueKind, ...ValueKind[]];
const KIND_OF = new Map<string, ValueKind>(VALUE_KINDS.map((k) => [BUILT_IN_OF[k], k]));

/**
 * What a concept has that the form does not show, in this order. Stable codes:
 * - `rules`: rules of the concept, an attribute or a relationship
 * - `hierarchy`: it is a kind of another concept
 * - `derived_concept`, `derived_attributes`, `derived_relationships`: calculated
 * - `multi_role_relationships`: a relationship of more than two concepts
 * - `flags`: a relationship of the concept alone (yes or no)
 * - `custom_value_types`: an attribute of a built-in or shared value type, or of one no kind of value stands for
 * - `identifiers`: it is identified by something that is not an attribute of the form
 * - `multiplicity`: a relationship that is not "many to one", or an identifier that is not "one to one"
 * - `wording`: other sentences than the one the form writes, or a second description
 * - `attribute_synonyms`: other names of an attribute
 * - `annotations`: annotations Knecta does not use here, or an iri
 */
export const NOT_SHOWN_CODES = [
  'rules',
  'hierarchy',
  'derived_concept',
  'derived_attributes',
  'derived_relationships',
  'multi_role_relationships',
  'flags',
  'custom_value_types',
  'identifiers',
  'multiplicity',
  'wording',
  'attribute_synonyms',
  'annotations',
] as const;
export type NotShownCode = (typeof NOT_SHOWN_CODES)[number];

export interface ComposeBody {
  displayName: string;
  domain?: string | null;
  description?: string | null;
  synonyms: string[];
  attributes: Array<{ name?: string; displayName: string; valueKind: ValueKind; description?: string | null; identifier?: boolean }>;
  relationships: Array<{ name?: string; verb: string; concept: string; createIfMissing?: boolean; description?: string | null }>;
}

export interface ComposedAttribute {
  name: string;
  displayName: string;
  valueKind: ValueKind;
  description: string | null;
  identifier: boolean;
  mapped: boolean;
}

export interface ComposedRelationship {
  name: string;
  verb: string;
  concept: string;
  conceptDisplayName: string;
  description: string | null;
}

export interface ComposedConcept {
  name: string;
  displayName: string;
  domain: string | null;
  description: string | null;
  synonyms: string[];
  attributes: ComposedAttribute[];
  relationships: ComposedRelationship[];
  notShown: NotShownCode[];
}

/** What `composedConcept` needs besides the concept: the documents its roles name, and its mapping. */
export interface ComposeContext {
  conceptOf: (name: string) => ConceptDocument | undefined;
  /** Whether a value type is used by more than one relationship, or extended. */
  isShared: (valueType: string) => boolean;
  mapping: ConceptMapping | null;
}

/** The body cannot be saved; `path` of each problem points into the body. */
export class ComposeInvalid extends Error {
  constructor(readonly problems: BusinessProblem[]) {
    super('The concept is not valid');
  }
}

export interface Composition {
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
  /** The name of the concept after the write. */
  name: string;
  /** Old name -> new name. */
  renames?: Record<string, string>;
  /** Concepts created by name only. */
  createdConcepts: string[];
  /** False when the body says what is stored already. */
  changed: boolean;
  /** Where in the body a problem of the resulting documents comes from; `''` when it cannot be told. */
  bodyPathOf: (problem: BusinessProblem) => string;
  /** Of a deferred edit: the value types its removed attributes had, still in the documents. */
  removedValueTypes?: string[];
}

// ---------------------------------------------------------------------------
// Texts and names
// ---------------------------------------------------------------------------

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : null);
const oneLine = (v: string): string => v.replace(/\s+/g, ' ').trim();
const lc = (s: string): string => s.toLowerCase();
const isEmpty = (v: unknown): boolean => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The words of a name in any script, without accents on Latin letters. */
function wordsOf(name: string): string[] {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
}

/** `Monthly fees` -> `MonthlyFees`, as the seed's `pascalCase`; null without a letter or digit. */
function pascalName(display: string): string | null {
  const out = wordsOf(display).map(capitalize).join('');
  if (out.length === 0) return null;
  return /^[0-9]/.test(out) ? `N${out}` : out;
}

/** `Order date` -> `order_date`. */
function snakeName(display: string): string | null {
  const out = wordsOf(display).map(lc).join('_');
  if (out.length === 0) return null;
  return /^[0-9]/.test(out) ? `n_${out}` : out;
}

/** The first candidate not taken, else the first one with 2, 3, ... */
function claim(taken: Pick<Set<string>, 'has' | 'add'>, candidates: string[], separator = ''): string {
  let name = candidates.find((c) => !taken.has(c));
  for (let n = 2; name === undefined; n++) if (!taken.has(`${candidates[0]}${separator}${n}`)) name = `${candidates[0]}${separator}${n}`;
  taken.add(name);
  return name;
}

/** The document with a key set, or without it when `value` is undefined. */
function withKey<T extends object, K extends keyof T>(doc: T, key: K, value: T[K] | undefined): T {
  if (value !== undefined) return { ...doc, [key]: value };
  const { [key]: _old, ...rest } = doc;
  return rest as unknown as T;
}

function withAnnotation<T extends { annotations?: Record<string, unknown> }>(doc: T, key: string, value: unknown): T {
  const annotations = { ...(doc.annotations ?? {}) };
  if (value === undefined) delete annotations[key];
  else annotations[key] = value;
  return withKey(doc, 'annotations', Object.keys(annotations).length > 0 ? annotations : undefined);
}

export const conceptDisplayName = (doc: ConceptDocument): string => oneLine(knectaAnnotations(doc).displayName ?? '') || doc.name;

const synonymsOf = (doc: { annotations?: Record<string, unknown> }): string[] => [...new Set(knectaAnnotations(doc).synonyms.map(oneLine))];

// ---------------------------------------------------------------------------
// Documents to form
// ---------------------------------------------------------------------------

type Part =
  | { kind: 'attribute'; rel: RelationshipDocument; valueType: ConceptDocument; view: ComposedAttribute }
  | { kind: 'link'; rel: RelationshipDocument; view: ComposedRelationship; sentence: Sentence }
  /** Not shown: kept as it is. */
  | { kind: 'kept'; rel: RelationshipDocument };

interface Sentence {
  /** Its place in `verbalizes`. */
  at: number;
  /** The placeholder of the other concept, as written. */
  placeholder: string;
  verb: string;
}

/** The first sentence of the form `{Concept} verb {Other}`; null without one. */
function sentenceOf(owner: string, rel: RelationshipDocument): Sentence | null {
  const role = rel.roles?.[0];
  if (!role) return null;
  const others = [...(role.name ? [`{${role.concept}:${role.name}}`] : []), `{${role.concept}}`];
  const start = `{${owner}} `;
  for (const [at, pattern] of (rel.verbalizes ?? []).entries()) {
    const placeholder = others.find((o) => pattern.endsWith(` ${o}`));
    if (!placeholder || !pattern.startsWith(start) || pattern.length <= start.length + placeholder.length) continue;
    const verb = oneLine(pattern.slice(start.length, -placeholder.length));
    if (verb.length > 0 && !/[{}]/.test(verb)) return { at, placeholder, verb };
  }
  return null;
}

/** The kind of value a value type stands for; null when the form has none for it. */
function valueKindOf(doc: ConceptDocument | undefined): ValueKind | null {
  if (!doc || doc.type !== 'ValueType' || doc.extends?.length !== 1) return null;
  if (![doc.derived_by, doc.identify_by, doc.relationships].every(isEmpty)) return null;
  return KIND_OF.get(doc.extends[0]) ?? null;
}

const otherAnnotations = (doc: { annotations?: Record<string, unknown>; iri?: string }, known: readonly string[]): boolean =>
  !isEmpty(doc.iri) || Object.keys(doc.annotations ?? {}).some((k) => !known.includes(k));

const { displayName: DISPLAY_NAME, synonyms: SYNONYMS, domain: DOMAIN } = KNECTA_ANNOTATION;

/** Every relationship of the concept as the form sees it, with the codes of what it does not see. */
function read(concept: ConceptDocument, ctx: ComposeContext): { parts: Part[]; notShown: Set<NotShownCode> } {
  const notShown = new Set<NotShownCode>();
  const note = (code: NotShownCode, when: boolean) => when && notShown.add(code);
  const identifiers = concept.identify_by ?? [];
  const sole = identifiers.length === 1 ? identifiers[0] : undefined;

  note('rules', !isEmpty(concept.requires));
  note('hierarchy', !isEmpty(concept.extends));
  note('derived_concept', !isEmpty(concept.derived_by));
  note('annotations', otherAnnotations(concept, [DISPLAY_NAME, SYNONYMS, DOMAIN]));

  const parts = (concept.relationships ?? []).map((rel): Part => {
    const roles = rel.roles ?? [];
    const kept = (code: NotShownCode): Part => {
      notShown.add(code);
      return { kind: 'kept', rel };
    };
    if (roles.length === 0) return kept('flags');
    if (roles.length > 1) return kept('multi_role_relationships');
    const role = roles[0];
    const played = ctx.conceptOf(role.concept);
    const isLink = role.concept === BUILT_IN_ENTITY_ROOT || played?.type === 'EntityType';
    if (!isEmpty(rel.derived_by)) return kept(isLink ? 'derived_relationships' : 'derived_attributes');

    if (isLink) {
      const sentence = sentenceOf(concept.name, rel);
      if (!sentence) return kept('wording');
      note('wording', rel.verbalizes.length > 1 || (role.name !== undefined && role.concept !== concept.name));
      note('rules', !isEmpty(rel.requires));
      note('multiplicity', rel.multiplicity !== 'ManyToOne');
      note('annotations', otherAnnotations(rel, []) || !isEmpty(role.annotations));
      const view = {
        name: rel.name,
        verb: sentence.verb,
        concept: role.concept,
        conceptDisplayName: played ? conceptDisplayName(played) : role.concept,
        description: text(rel.description),
      };
      return { kind: 'link', rel, view, sentence };
    }

    const valueKind = valueKindOf(played);
    if (!played || valueKind === null || ctx.isShared(role.concept)) return kept('custom_value_types');
    const own = knectaAnnotations(rel);
    const ofType = knectaAnnotations(played);
    note('wording', !sameList(rel.verbalizes, [`{${concept.name}} has {${played.name}}`]) || role.name !== undefined || (!!text(rel.description) && !!text(played.description)));
    note('rules', !isEmpty(rel.requires) || !isEmpty(played.requires));
    note('multiplicity', rel.multiplicity !== (rel.name === sole ? 'OneToOne' : 'ManyToOne'));
    note('attribute_synonyms', own.synonyms.length > 0 || ofType.synonyms.length > 0);
    note('annotations', otherAnnotations(rel, [DISPLAY_NAME, SYNONYMS]) || otherAnnotations(played, [DISPLAY_NAME, SYNONYMS]) || !isEmpty(role.annotations));
    const view = {
      name: rel.name,
      displayName: oneLine(own.displayName ?? ofType.displayName ?? rel.name),
      valueKind,
      description: text(played.description) ?? text(rel.description),
      identifier: identifiers.includes(rel.name),
      mapped: ctx.mapping !== null && usesRelationship(ctx.mapping, rel.name),
    };
    return { kind: 'attribute', rel, valueType: played, view };
  });
  const attributes = new Set(parts.flatMap((p) => (p.kind === 'attribute' ? [p.rel.name] : [])));
  note('identifiers', identifiers.some((i) => !attributes.has(i)));
  return { parts, notShown };
}

/** The form is for entity concepts. */
function refuseValueType(concept: ConceptDocument): void {
  if (concept.type === 'EntityType') return;
  const message = `"${concept.name}" is a kind of value, not a concept with attributes. Edit it as YAML.`;
  throw new ComposeInvalid([{ severity: 'error', code: 'shape', message, path: '', document: 'ontology' }]);
}

/** An entity concept as the form shows it; `ComposeInvalid` for a value type. */
export function composedConcept(concept: ConceptDocument, ctx: ComposeContext): ComposedConcept {
  refuseValueType(concept);
  const { parts, notShown } = read(concept, ctx);
  return {
    name: concept.name,
    displayName: conceptDisplayName(concept),
    domain: conceptDomain(concept),
    description: text(concept.description),
    synonyms: synonymsOf(concept),
    attributes: parts.flatMap((p) => (p.kind === 'attribute' ? [p.view] : [])),
    relationships: parts.flatMap((p) => (p.kind === 'link' ? [p.view] : [])),
    notShown: NOT_SHOWN_CODES.filter((c) => notShown.has(c)),
  };
}

/** Names in `names` that more than one relationship uses as a role, or that a concept extends. */
export function sharedValueTypes(concepts: Iterable<Pick<ConceptDocument, 'extends' | 'relationships'>>, names: ReadonlySet<string>): Set<string> {
  const used = new Set<string>();
  const shared = new Set<string>();
  for (const c of concepts) {
    for (const s of c.extends ?? []) if (names.has(s)) shared.add(s);
    for (const r of c.relationships ?? []) {
      for (const { concept } of r.roles ?? []) {
        if (!names.has(concept)) continue;
        if (used.has(concept)) shared.add(concept);
        used.add(concept);
      }
    }
  }
  return shared;
}

/** The concepts a concept's relationships name. */
export const rolesOf = (concept: ConceptDocument): Set<string> =>
  new Set((concept.relationships ?? []).flatMap((r) => (r.roles ?? []).map((role) => role.concept)));

/** The context of a concept in a whole layer. */
export function layerContext(ontology: OntologyDocument, mappings: readonly ConceptMapping[], concept: ConceptDocument): ComposeContext {
  const byName = new Map(ontology.concepts.map((c) => [c.name, c]));
  const shared = sharedValueTypes(ontology.concepts, rolesOf(concept));
  return {
    conceptOf: (name) => byName.get(name),
    isShared: (name) => shared.has(name),
    mapping: mappings.find((m) => m.concept === concept.name) ?? null,
  };
}

// ---------------------------------------------------------------------------
// The mapping of a concept without one of its relationships
// ---------------------------------------------------------------------------

/**
 * `null` when nothing would be left to find the objects of the concept with.
 * The mapping itself when it does not name the relationship.
 */
export function withoutRelationship(mapping: ConceptMapping, relationship: string): ConceptMapping | null {
  if (!usesRelationship(mapping, relationship) && !findsBy(mapping, mapping.concept, relationship)) return mapping;
  const names = (ref: string | undefined) => ref === relationship || ref === `${mapping.concept}.${relationship}`;
  /** Undefined when no referent is left. */
  const objects = (om: ObjectMapping, ofConcept: boolean): ObjectMapping | undefined => {
    if (!ofConcept || !om.referent_mappings?.some((r) => names(r.relationship))) return om;
    const referent_mappings = om.referent_mappings.filter((r) => !names(r.relationship));
    if (referent_mappings.length > 0) return { ...om, referent_mappings };
    return om.expression === undefined ? undefined : withKey(om, 'referent_mappings', undefined);
  };
  /** Undefined when the node has nothing left to say. */
  const links = (node: LinkMapping, top: boolean): LinkMapping | undefined => {
    const object_mapping = objects(node.object_mapping, top || node.object_mapping.concept === mapping.concept);
    if (!object_mapping) return undefined;
    const children = node.children?.map((c) => links(c, false)).filter((c): c is LinkMapping => c !== undefined);
    const gone = names(node.relationship);
    if (isEmpty(children) && (gone || (node.relationship === undefined && !isEmpty(node.children)))) return undefined;
    const next = withKey({ ...node, object_mapping }, 'children', isEmpty(children) && !isEmpty(node.children) ? undefined : children);
    return gone ? withKey(next, 'relationship', undefined) : next;
  };
  let lost = false;
  const object_mappings = mapping.object_mappings?.flatMap((om) => {
    const next = objects(om, om.concept === undefined || om.concept === mapping.concept);
    if (!next) lost = true;
    return next ? [next] : [];
  });
  for (const l of mapping.link_mappings ?? []) if (!objects(l.object_mapping, true)) lost = true;
  if (lost) return null;
  const link_mappings = mapping.link_mappings?.flatMap((l) => links(l, true) ?? []);
  return withKey({ ...mapping, ...(object_mappings ? { object_mappings } : {}) }, 'link_mappings', isEmpty(link_mappings) ? undefined : link_mappings);
}

/** Whether a mapping finds the objects of `concept` with its relationship. */
function findsBy(mapping: ConceptMapping, concept: string, relationship: string): boolean {
  const inObject = (om: ObjectMapping | undefined): boolean =>
    om?.concept === concept && (om.referent_mappings ?? []).some((r) => r.relationship === relationship || r.relationship === `${concept}.${relationship}`);
  const inLink = (l: LinkMapping): boolean => inObject(l.object_mapping) || (l.children ?? []).some(inLink);
  return (mapping.object_mappings ?? []).some(inObject) || (mapping.link_mappings ?? []).some(inLink);
}

// ---------------------------------------------------------------------------
// The layer being composed
// ---------------------------------------------------------------------------

/** `concept`, then a relationship as a mapping may name it. */
const findKey = (concept: string, relationship: string): string => `${concept}\u0000${relationship}`;

/** Every `findKey` for which `findsBy(mapping, ...)` is true. */
function findKeys(mapping: ConceptMapping): Set<string> {
  const keys = new Set<string>();
  const inObject = (om: ObjectMapping | undefined) => {
    if (om?.concept === undefined) return;
    const prefix = `${om.concept}.`;
    for (const { relationship } of om.referent_mappings ?? []) {
      if (relationship === undefined) continue;
      keys.add(findKey(om.concept, relationship));
      if (relationship.startsWith(prefix)) keys.add(findKey(om.concept, relationship.slice(prefix.length)));
    }
  };
  const inLink = (l: LinkMapping) => {
    inObject(l.object_mapping);
    l.children?.forEach(inLink);
  };
  mapping.object_mappings?.forEach(inObject);
  mapping.link_mappings?.forEach(inLink);
  return keys;
}

const count = <K>(counts: Map<K, number>, key: K, by: number): void => {
  const next = (counts.get(key) ?? 0) + by;
  if (next > 0) counts.set(key, next);
  else counts.delete(key);
};

/**
 * A copy of a layer with the lookups a composition needs, for many edits in a
 * row: given to `composeNew` and `composeEdit` in place of the layer, it takes
 * their result, so that no edit reads the whole layer again. The given
 * documents are not changed.
 */
export class LayerDraft {
  private readonly concepts: ConceptDocument[];
  private readonly mappings: ConceptMapping[];
  private readonly byName = new Map<string, ConceptDocument>();
  private readonly positions = new Map<string, number>();
  /** Built-in names and those of the concepts. */
  private readonly names = new Set<string>(BUILT_IN_CONCEPTS);
  /** How many `extends` entries and how many roles name a concept. */
  private readonly extended = new Map<string, number>();
  private readonly roled = new Map<string, number>();
  /** Positions of the entity concepts, by display name in lower case. */
  private readonly displayed = new Map<string, Set<number>>();
  /** Domain in lower case -> each spelling and how many concepts write it so. */
  private readonly domains = new Map<string, Map<string, number>>();
  /** Listed domain in lower case -> its spelling. */
  private readonly listed: Map<string, string>;
  private readonly mappingPositions = new Map<string, number>();
  /** `findKey` -> the places of the mappings that find a concept that way; built on the first question. */
  private finds: Map<string, Set<number>> | null = null;

  constructor(private readonly layer: { ontology: OntologyDocument; mappings: ConceptMapping[] }) {
    this.concepts = [...layer.ontology.concepts];
    this.mappings = [...layer.mappings];
    this.listed = new Map(listedDomains(layer.ontology).map((d) => [lc(d.name), d.name]));
    this.concepts.forEach((c, i) => this.index(c, i, 1));
    this.mappings.forEach((m, i) => {
      if (!this.mappingPositions.has(m.concept)) this.mappingPositions.set(m.concept, i);
    });
  }

  get ontology(): OntologyDocument {
    return { ...this.layer.ontology, concepts: this.concepts };
  }

  get mappingList(): ConceptMapping[] {
    return this.mappings;
  }

  conceptOf(name: string): ConceptDocument | undefined {
    return this.byName.get(name);
  }

  isTaken(name: string): boolean {
    return this.names.has(name);
  }

  mappingOf(concept: string | null): ConceptMapping | null {
    const at = concept === null ? undefined : this.mappingPositions.get(concept);
    return at === undefined ? null : this.mappings[at];
  }

  /** As `sharedValueTypes` says it of the whole layer. */
  isShared(name: string): boolean {
    return this.extended.has(name) || (this.roled.get(name) ?? 0) > 1;
  }

  /** The first entity concept with this display name, letter case ignored. */
  entityDisplayed(display: string): ConceptDocument | undefined {
    const at = this.displayed.get(lc(display));
    return at && this.concepts[[...at].reduce((a, b) => Math.min(a, b))];
  }

  /** As `existingSpelling` over the whole layer. */
  domainSpelling(name: string): string {
    const listed = this.listed.get(lc(name));
    if (listed !== undefined) return listed;
    const spellings = this.domains.get(lc(name));
    return !spellings || spellings.has(name) ? name : [...spellings.keys()].sort()[0];
  }

  entityNames(): string[] {
    return this.concepts.filter((c) => c.type === 'EntityType').map((c) => c.name);
  }

  /** The concepts other than `owner` whose mapping finds `owner` by the relationship, in mapping order. */
  foundBy(owner: string, relationship: string): string[] {
    if (!this.finds) {
      this.finds = new Map();
      this.mappings.forEach((m, i) => this.indexFinds(m, i));
    }
    const at = [...(this.finds.get(findKey(owner, relationship)) ?? [])].sort((a, b) => a - b);
    return at.map((i) => this.mappings[i].concept).filter((concept) => concept !== owner);
  }

  /** Puts concepts in the place of those of the same name, and new ones at the end. */
  put(replaced: Iterable<ConceptDocument>, added: ConceptDocument[] = []): void {
    for (const concept of replaced) {
      const at = this.positions.get(concept.name) as number;
      this.index(this.concepts[at], at, -1);
      this.concepts[at] = concept;
      this.index(concept, at, 1);
    }
    for (const concept of added) this.index(concept, this.concepts.push(concept) - 1, 1);
  }

  putMapping(mapping: ConceptMapping): void {
    const at = this.mappingPositions.get(mapping.concept) as number;
    const old = this.mappings[at];
    if (old === mapping) return;
    this.mappings[at] = mapping;
    if (!this.finds) return;
    for (const key of findKeys(old)) this.finds.get(key)?.delete(at);
    this.indexFinds(mapping, at);
  }

  private indexFinds(mapping: ConceptMapping, at: number): void {
    for (const key of findKeys(mapping)) {
      const set = this.finds!.get(key);
      if (set) set.add(at);
      else this.finds!.set(key, new Set([at]));
    }
  }

  /** Adds (`by` 1) or takes away (-1) what the concept at `at` says. */
  private index(concept: ConceptDocument, at: number, by: 1 | -1): void {
    if (by > 0) {
      this.byName.set(concept.name, concept);
      this.positions.set(concept.name, at);
      this.names.add(concept.name);
    }
    for (const name of concept.extends ?? []) count(this.extended, name, by);
    for (const r of concept.relationships ?? []) for (const role of r.roles ?? []) count(this.roled, role.concept, by);
    if (concept.type === 'EntityType') {
      const key = lc(conceptDisplayName(concept));
      const places = this.displayed.get(key) ?? new Set<number>();
      if (by > 0) places.add(at);
      else places.delete(at);
      if (places.size > 0) this.displayed.set(key, places);
      else this.displayed.delete(key);
    }
    const domain = conceptDomain(concept);
    if (domain === null) return;
    const spellings = this.domains.get(lc(domain)) ?? new Map<string, number>();
    count(spellings, domain, by);
    if (spellings.size > 0) this.domains.set(lc(domain), spellings);
    else this.domains.delete(lc(domain));
  }
}

// ---------------------------------------------------------------------------
// Form to documents
// ---------------------------------------------------------------------------

type ComposeLayer = { ontology: OntologyDocument; mappings: ConceptMapping[] } | LayerDraft;

/** The layer with a new concept from the body. */
export function composeNew(layer: ComposeLayer, body: ComposeBody): Composition {
  return new Composer(layer instanceof LayerDraft ? layer : new LayerDraft(layer), null, body).run();
}

/**
 * The layer with the concept `name`, which it has, changed to what the body says.
 * `deferred`, for many edits in a row: the rename and the removal of unused value
 * types, each a pass over the whole layer, are only reported (`renames`,
 * `removedValueTypes`) for the caller to make once (`renameConcepts`,
 * `withoutUnused`); until then the concept keeps its old technical name. An edit
 * of a `LayerDraft` is always deferred.
 */
export function composeEdit(layer: ComposeLayer, name: string, body: ComposeBody, options: { deferred?: boolean } = {}): Composition {
  const draft = layer instanceof LayerDraft ? layer : new LayerDraft(layer);
  return new Composer(draft, name, body).run(options.deferred || layer instanceof LayerDraft);
}

class Composer {
  private readonly problems: BusinessProblem[] = [];
  /** The names of the draft and those this composition claimed; the draft gets none of a refused one. */
  private readonly taken: Pick<Set<string>, 'has' | 'add'>;
  /** Replaced and added concepts by name, in the order they are added. */
  private readonly replaced = new Map<string, ConceptDocument>();
  private readonly added: ConceptDocument[] = [];
  private readonly created: string[] = [];
  private readonly removedValueTypes: string[] = [];
  /** Where in the body a relationship, a value type and a created concept come from. */
  private readonly entryOf = new Map<string, string>();
  private readonly sourceOf = new Map<string, string>();
  /** The concept as it is stored, or an empty one. */
  private readonly base: ConceptDocument;
  /** Its name after the write. */
  private newName = '';
  private displayName = '';
  private mapping: ConceptMapping | null;

  constructor(
    private readonly draft: LayerDraft,
    private readonly storedName: string | null,
    private readonly body: ComposeBody,
  ) {
    const claimed = new Set<string>();
    this.taken = { has: (n) => draft.isTaken(n) || claimed.has(n), add: (n) => claimed.add(n) };
    this.base = (storedName !== null && draft.conceptOf(storedName)) || { name: '', type: 'EntityType' };
    this.mapping = draft.mappingOf(storedName);
  }

  run(deferred = false): Composition {
    const { base } = this;
    refuseValueType(base);
    this.nameConcept();
    // An existing concept is renamed last, with every reference to it
    const owner = this.storedName ?? this.newName;
    let concept: ConceptDocument = this.storedName === null ? { ...base, name: owner } : base;

    concept = this.texts(concept);
    concept = this.parts(concept, owner);
    if (this.problems.length > 0) throw new ComposeInvalid(this.problems);

    if (this.storedName === null) this.added.unshift(concept);
    else if (concept !== base) this.replaced.set(owner, concept);

    this.draft.put(this.replaced.values(), this.added);
    if (this.mapping) this.draft.putMapping(this.mapping);
    let ontology = this.draft.ontology;
    let mappings = this.draft.mappingList;
    for (const name of deferred ? [] : this.removedValueTypes) {
      if (conceptReferences(ontology, mappings, name).length > 0) continue;
      ontology = { ...ontology, concepts: ontology.concepts.filter((c) => c.name !== name) };
      mappings = mappings.filter((m) => m.concept !== name);
    }
    const renamed = this.storedName !== null && this.newName !== this.storedName;
    const changed = renamed || this.added.length > 0 || this.replaced.size > 0;
    const composition = { name: this.newName, createdConcepts: this.created, changed, bodyPathOf: (p: BusinessProblem) => this.bodyPathOf(p, concept) };
    if (deferred) {
      const renames = renamed ? { [owner]: this.newName } : undefined;
      return { ontology, mappings, ...composition, renames, removedValueTypes: this.removedValueTypes };
    }
    if (!renamed) return { ontology, mappings, ...composition };
    const after = renameConcept(ontology, mappings, owner, this.newName);
    return { ontology: after.ontology, mappings: after.mappings, renames: { [owner]: this.newName }, ...composition };
  }

  private problem(path: string, code: ProblemCode, message: string, suggestion?: string): void {
    this.problems.push({ severity: 'error', code, message, path, document: 'ontology', ...(suggestion ? { suggestion } : {}) });
  }

  // --- the concept itself ---------------------------------------------------

  private nameConcept(): void {
    const stored = this.storedName;
    this.displayName = oneLine(this.body.displayName);
    this.newName = stored ?? '';
    if (stored !== null && this.displayName === conceptDisplayName(this.base)) return;
    const name = pascalName(this.displayName);
    if (name === null) return this.problem('displayName', 'shape', 'Give the concept a name with at least one letter or digit.');
    const same = this.entityNamed(this.displayName, name);
    if (same && same.name !== stored) {
      return this.problem('displayName', 'duplicate_name', `The concept "${conceptDisplayName(same)}" exists already. Choose another name.`);
    }
    if (name === stored) return;
    this.newName = claim(this.taken, [name, `${name}Concept`]);
  }

  /** The entity concept a person means by a name: its technical name, else its display name in any letter case. */
  private entityNamed(display: string, name: string | null): ConceptDocument | undefined {
    const known = name === null ? undefined : this.draft.conceptOf(name);
    return known?.type === 'EntityType' ? known : this.draft.entityDisplayed(display);
  }

  private texts(concept: ConceptDocument): ConceptDocument {
    const { body } = this;
    let out = concept;
    if (this.storedName === null || this.displayName !== conceptDisplayName(this.base)) out = withAnnotation(out, DISPLAY_NAME, this.displayName);

    const synonyms = [...new Set(body.synonyms.map(oneLine).filter((s) => s.length > 0))];
    if (!sameList(synonyms, synonymsOf(concept))) out = withAnnotation(out, SYNONYMS, synonyms.length > 0 ? synonyms : undefined);

    const description = text(body.description);
    if (description !== text(concept.description)) out = withKey(out, 'description', description ?? undefined);

    const wanted = text(body.domain);
    if (wanted !== conceptDomain(concept)) {
      const domain = wanted === null ? null : cleanDomainName(wanted);
      if (wanted !== null && domain === null) this.problem('domain', 'shape', 'A domain name has 1 to 60 characters and cannot be "Unassigned".');
      else out = withDomain(out, domain === null ? null : this.draft.domainSpelling(domain));
    }
    return out;
  }

  // --- attributes and relationships -----------------------------------------

  private parts(concept: ConceptDocument, owner: string): ConceptDocument {
    const { body } = this;
    const { parts } = read(this.base, {
      conceptOf: (name) => this.draft.conceptOf(name),
      isShared: (name) => this.draft.isShared(name),
      mapping: this.draft.mappingOf(this.base.name),
    });
    const attributes = new Map(parts.flatMap((p) => (p.kind === 'attribute' ? [[p.rel.name, p] as const] : [])));
    const links = new Map(parts.flatMap((p) => (p.kind === 'link' ? [[p.rel.name, p] as const] : [])));
    const names = new Set(parts.map((p) => p.rel.name));
    const next = new Map<string, RelationshipDocument>();

    const newAttributes: RelationshipDocument[] = [];
    const identifiers: string[] = [];
    this.sameTwice('attributes', body.attributes, (a) => lc(oneLine(a.displayName)), (a) => a.name !== undefined && attributes.get(a.name)?.view.displayName === oneLine(a.displayName),
      (a) => `Two attributes are named "${oneLine(a.displayName)}". Give one of them another name.`, 'displayName');
    body.attributes.forEach((a, i) => {
      const at = `attributes[${i}]`;
      const stored = this.kept(attributes, a.name, at, next, 'attribute');
      if (stored === null) return;
      const displayName = oneLine(a.displayName);
      const unchanged = stored && displayName === stored.view.displayName;
      const word = pascalName(displayName);
      if (!unchanged && word === null) return this.problem(`${at}.displayName`, 'shape', 'Give the attribute a name with at least one letter or digit.');
      const rel = stored ? this.editAttribute(stored, a, displayName) : this.addAttribute(owner, names, a, displayName, word as string, at);
      if (stored) this.sourceOf.set(stored.valueType.name, at);
      else newAttributes.push(rel);
      next.set(rel.name, rel);
      this.entryOf.set(rel.name, at);
      if (a.identifier) identifiers.push(rel.name);
    });

    const newLinks: RelationshipDocument[] = [];
    this.sameTwice('relationships', body.relationships, (r) => `${lc(oneLine(r.verb))}\u0000${lc(oneLine(r.concept))}`,
      (r) => { const v = r.name === undefined ? undefined : links.get(r.name)?.view; return !!v && v.verb === oneLine(r.verb) && v.concept === r.concept; },
      (r) => `The relationship "${oneLine(r.verb)} ${oneLine(r.concept)}" is given twice.`, 'verb');
    body.relationships.forEach((r, i) => {
      const at = `relationships[${i}]`;
      const stored = this.kept(links, r.name, at, next, 'relationship');
      if (stored === null) return;
      const verb = oneLine(r.verb);
      if (verb.length === 0) this.problem(`${at}.verb`, 'shape', 'Say in words how the two concepts relate, for example "belongs to".');
      else if (/[{}]/.test(verb)) this.problem(`${at}.verb`, 'bad_verbalization', 'The words of a relationship cannot have { or }.');
      const target = stored && r.concept === stored.view.concept ? r.concept : this.target(r, at, owner);
      if (target === null) return;
      const rel = stored ? this.editLink(owner, stored, r, verb, target) : this.addLink(owner, names, r, verb, target);
      if (!stored) newLinks.push(rel);
      next.set(rel.name, rel);
      this.entryOf.set(rel.name, at);
    });
    if (this.problems.length > 0) return concept;

    const removed = [...attributes.keys(), ...links.keys()].filter((n) => !next.has(n));
    for (const name of removed) {
      const view = attributes.get(name)?.view.displayName ?? links.get(name)!.view.verb;
      this.unmap(owner, name, attributes.has(name) ? 'attributes' : 'relationships', view, 'removed');
      const valueType = attributes.get(name)?.valueType.name;
      if (valueType) this.removedValueTypes.push(valueType);
    }

    // Stored order; new attributes after the last one shown, new relationships at the end
    const gone = new Set(removed);
    let after = -1;
    parts.forEach((p, i) => p.kind === 'attribute' && (after = i));
    const relationships = parts.flatMap((p, i) => [...(gone.has(p.rel.name) ? [] : [next.get(p.rel.name) ?? p.rel]), ...(i === after ? newAttributes : [])]);
    const all = [...(after < 0 ? newAttributes : []), ...relationships, ...newLinks];

    const was = concept.identify_by ?? [];
    const identify = [...was.filter((n) => !gone.has(n) && (!attributes.has(n) || identifiers.includes(n))), ...identifiers.filter((n) => !was.includes(n))];
    const sole = (list: string[]) => (list.length === 1 ? list[0] : undefined);
    const resolved = sole(was) === sole(identify) ? all : all.map((r) => {
      if (!attributes.has(r.name) && !newAttributes.includes(r)) return r;
      if (r.name === sole(identify)) return { ...r, multiplicity: 'OneToOne' as const };
      return r.name === sole(was) ? { ...r, multiplicity: 'ManyToOne' as const } : r;
    });
    let out = concept;
    if (!sameList(identify, was)) out = withKey(out, 'identify_by', identify.length > 0 ? identify : undefined);
    if (resolved.length !== parts.length || resolved.some((r, i) => r !== parts[i].rel)) out = withKey(out, 'relationships', resolved.length > 0 ? resolved : undefined);
    return out;
  }

  /** The stored entry a body entry names: undefined for a new one, null when there is a problem with the name. */
  private kept<P>(stored: Map<string, P>, name: string | undefined, at: string, seen: Map<string, unknown>, what: string): P | undefined | null {
    if (name === undefined) return undefined;
    const found = stored.get(name);
    if (!found) this.problem(`${at}.name`, 'unknown_reference', `The concept has no ${what} "${name}" that this form can edit. Leave the name out to add one.`);
    else if (seen.has(name)) this.problem(`${at}.name`, 'duplicate_name', `The ${what} "${name}" is given twice.`);
    else return found;
    return null;
  }

  /** Refuses the second of two equal entries, unless both are stored that way. */
  private sameTwice<E>(list: string, entries: E[], keyOf: (e: E) => string, isStored: (e: E) => boolean, message: (e: E) => string, field: string): void {
    const first = new Map<string, number>();
    entries.forEach((e, i) => {
      const earlier = first.get(keyOf(e));
      if (earlier === undefined) first.set(keyOf(e), i);
      else if (!isStored(e)) this.problem(`${list}[${i}].${field}`, 'duplicate_name', message(e));
      else if (!isStored(entries[earlier])) this.problem(`${list}[${earlier}].${field}`, 'duplicate_name', message(entries[earlier]));
    });
  }

  private addAttribute(owner: string, names: Set<string>, a: ComposeBody['attributes'][number], displayName: string, word: string, at: string): RelationshipDocument {
    const short = word.startsWith(this.newName) && word.length > this.newName.length ? word : `${this.newName}${word}`;
    const description = text(a.description);
    const valueType: ConceptDocument = {
      name: claim(this.taken, [short, `${this.newName}${word}`, `${this.newName}${word}Value`]),
      type: 'ValueType',
      ...(description ? { description } : {}),
      extends: [BUILT_IN_OF[a.valueKind]],
      annotations: { [DISPLAY_NAME]: displayName },
    };
    this.added.push(valueType);
    this.sourceOf.set(valueType.name, at);
    return {
      name: claim(names, [snakeName(displayName) as string], '_'),
      roles: [{ concept: valueType.name }],
      multiplicity: 'ManyToOne',
      verbalizes: [`{${owner}} has {${valueType.name}}`],
    };
  }

  private editAttribute(stored: Extract<Part, { kind: 'attribute' }>, a: ComposeBody['attributes'][number], displayName: string): RelationshipDocument {
    const { view } = stored;
    let { rel, valueType } = stored;
    if (displayName !== view.displayName) {
      if (knectaAnnotations(rel).displayName) rel = withAnnotation(rel, DISPLAY_NAME, displayName);
      else valueType = withAnnotation(valueType, DISPLAY_NAME, displayName);
    }
    const description = text(a.description);
    if (description !== view.description) {
      // The text is changed where it is; without one it goes to the value type, as the seed writes it
      if (description !== null && !text(valueType.description) && text(rel.description)) rel = { ...rel, description };
      else {
        valueType = withKey(valueType, 'description', description ?? undefined);
        if (description === null) rel = withKey(rel, 'description', undefined);
      }
    }
    if (a.valueKind !== view.valueKind) valueType = { ...valueType, extends: [BUILT_IN_OF[a.valueKind]] };
    if (valueType !== stored.valueType) this.replaced.set(valueType.name, valueType);
    return rel;
  }

  /** The technical name of the other concept; null when there is a problem with it. */
  private target(r: ComposeBody['relationships'][number], at: string, owner: string): string | null {
    const path = `${at}.concept`;
    const known = this.draft.conceptOf(r.concept);
    if (known?.type === 'EntityType') return known.name;
    if (!r.createIfMissing) {
      if (known) this.problem(path, 'unknown_reference', `"${r.concept}" is a kind of value. Add it as an attribute.`);
      else {
        const suggestion = closestName(r.concept, this.draft.entityNames());
        this.problem(path, 'unknown_reference', `There is no concept "${r.concept}".${suggestion ? ` Did you mean "${suggestion}"?` : ''}`, suggestion);
      }
      return null;
    }
    const display = oneLine(r.concept);
    const name = pascalName(display);
    if (name === null) {
      this.problem(path, 'shape', 'Give the other concept a name with at least one letter or digit.');
      return null;
    }
    if (this.newName !== '' && (lc(display) === lc(this.displayName) || name === this.newName)) return owner;
    const existing = this.entityNamed(display, name) ?? this.added.find((c) => c.type === 'EntityType' && (c.name === name || lc(conceptDisplayName(c)) === lc(display)));
    if (existing) return existing.name;
    const created: ConceptDocument = { name: claim(this.taken, [name, `${name}Concept`]), type: 'EntityType', annotations: { [DISPLAY_NAME]: display } };
    this.added.push(created);
    this.created.push(created.name);
    this.sourceOf.set(created.name, path);
    return created.name;
  }

  private addLink(owner: string, names: Set<string>, r: ComposeBody['relationships'][number], verb: string, target: string): RelationshipDocument {
    const other = target === owner ? this.displayName : conceptDisplayName(this.draft.conceptOf(target) ?? (this.added.find((c) => c.name === target) as ConceptDocument));
    const name = claim(names, [snakeName(`${verb} ${other}`) ?? snakeName(target) ?? 'relates_to'], '_');
    const description = text(r.description);
    // A concept related to itself plays two roles: the second one needs a name
    const role = target === owner ? { concept: target, name } : { concept: target };
    return {
      name,
      ...(description ? { description } : {}),
      roles: [role],
      multiplicity: 'ManyToOne',
      verbalizes: [`{${owner}} ${verb} {${target}${role.name ? `:${name}` : ''}}`],
    };
  }

  private editLink(owner: string, stored: Extract<Part, { kind: 'link' }>, r: ComposeBody['relationships'][number], verb: string, target: string): RelationshipDocument {
    const { view, sentence } = stored;
    let { rel } = stored;
    const description = text(r.description);
    if (description !== view.description) rel = withKey(rel, 'description', description ?? undefined);
    if (target !== view.concept) {
      const role = { ...rel.roles![0], concept: target };
      if (target === owner && !role.name) role.name = rel.name;
      // The other sentences and the data are about the concept it named before
      this.unmap(owner, rel.name, `${this.entryAt(r)}.concept`, view.verb, 'pointed at another concept');
      return { ...rel, roles: [role], verbalizes: [`{${owner}} ${verb} {${target}${role.name ? `:${role.name}` : ''}}`] };
    }
    if (verb === view.verb) return rel;
    return { ...rel, verbalizes: rel.verbalizes.map((v, i) => (i === sentence.at ? `{${owner}} ${verb} ${sentence.placeholder}` : v)) };
  }

  private entryAt(r: ComposeBody['relationships'][number]): string {
    return `relationships[${this.body.relationships.indexOf(r)}]`;
  }

  /** Takes a relationship out of the mapping of the concept. */
  private unmap(owner: string, name: string, path: string, label: string, done: string): void {
    const others = this.draft.foundBy(owner, name);
    if (others.length > 0) {
      const last = others.length > 3 ? ` and ${others.length - 3} more` : '';
      this.problem(path, 'unknown_mapping_target', `"${label}" cannot be ${done}: the data of ${others.slice(0, 3).map((o) => `"${o}"`).join(', ')}${last} finds "${owner}" by it.`);
      return;
    }
    if (!this.mapping) return;
    const mapping = withoutRelationship(this.mapping, name);
    if (mapping) this.mapping = mapping;
    else this.problem(path, 'unknown_mapping_target', `"${label}" cannot be ${done}: it is how "${owner}" is found in the data. Change the data mapping of the concept first.`);
  }

  // --- problems of the result -----------------------------------------------

  private bodyPathOf(problem: BusinessProblem, concept: ConceptDocument): string {
    if (problem.document !== 'ontology' || problem.concept === undefined) return '';
    const source = this.sourceOf.get(problem.concept);
    if (source !== undefined) return source;
    if (problem.concept !== this.newName) return '';
    const pointer = problem.conceptPath ?? '';
    if (pointer === '/name') return 'displayName';
    if (pointer.startsWith('/identify_by')) return 'attributes';
    const at = /^\/relationships\/(\d+)(?:\/(verbalizes|roles))?/.exec(pointer);
    const entry = at && this.entryOf.get(concept.relationships?.[Number(at[1])]?.name ?? '');
    if (!entry) return '';
    if (!entry.startsWith('relationships')) return entry;
    return at[2] === 'verbalizes' ? `${entry}.verb` : at[2] === 'roles' ? `${entry}.concept` : entry;
  }
}
