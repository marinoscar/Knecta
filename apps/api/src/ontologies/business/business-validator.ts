/**
 * Validator of the business layer (epic #202, BO.3).
 *
 * Pure: no I/O, no expression evaluation. Takes the whole ontology document
 * (after the change being validated), an optional mapping document and the
 * optional stored semantic model, and returns every problem with a JSON
 * pointer into the document it concerns. The checks follow the Apache Ossie
 * ontology and mapping drafts (0.3.0.dev0, see ./spec/README.md).
 *
 * Codes: shape, duplicate_name, unknown_reference, bad_extends,
 * bad_verbalization, ambiguous_role, bad_multiplicity, bad_iri,
 * bad_identifier, unknown_mapping_target. See docs/specs/ONTOLOGY.md,
 * "Business layer".
 */
import {
  BUILT_IN_CONCEPTS,
  BUILT_IN_ENTITY_ROOT,
  BUILT_IN_VALUE_TYPES,
  KNECTA_ANNOTATION,
  OSSIE_SPEC_VERSION,
  type BusinessValidationInput,
  type BusinessValidationResult,
  type ConceptDocument,
  type ConceptType,
  type KnectaAnnotations,
  type LinkMapping,
  type ObjectMapping,
  type Problem,
  type ProblemCode,
  type ReferentMapping,
  type RelationshipDocument,
  type RelationshipKind,
  type RoleDocument,
} from './business.types';
import { MAX_DOMAIN_DESCRIPTION_LENGTH, MAX_DOMAIN_NAME_LENGTH, MAX_LISTED_DOMAINS, cleanDomainName } from './business-domains';
import { runToEnd, runYielding, type Steps } from '../../common/utils/yield-to-event-loop';
import { expressionFieldRefs, indexSemanticModel, type SemanticModelIndex } from './business-expressions';
import { closestName } from '../../common/utils/closest-name';

export { closestName, rankByCloseness } from '../../common/utils/closest-name';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

const VALUE_BUILT_INS = new Set<string>(BUILT_IN_VALUE_TYPES);
const BUILT_INS = new Set<string>(BUILT_IN_CONCEPTS);

function isObject(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

/** Escape one JSON pointer token (RFC 6901). */
function token(t: string | number): string {
  return String(t).replace(/~/g, '~0').replace(/\//g, '~1');
}

function ptr(...parts: Array<string | number>): string {
  return parts.length === 0 ? '' : '/' + parts.map(token).join('/');
}

function join(base: string, ...parts: Array<string | number>): string {
  return base + ptr(...parts);
}

function withSuggestion(message: string, suggestion: string | undefined): string {
  return suggestion ? `${message} Did you mean "${suggestion}"?` : message;
}

class Problems {
  readonly list: Problem[] = [];
  constructor(private readonly document: Problem['document']) {}

  add(
    severity: Problem['severity'],
    code: ProblemCode,
    path: string,
    message: string,
    suggestion?: string,
  ): void {
    const p: Problem = { severity, code, message, path, document: this.document };
    if (suggestion) p.suggestion = suggestion;
    this.list.push(p);
  }
  error(code: ProblemCode, path: string, message: string, suggestion?: string): void {
    this.add('error', code, path, message, suggestion);
  }
  warning(code: ProblemCode, path: string, message: string, suggestion?: string): void {
    this.add('warning', code, path, message, suggestion);
  }
}

// ---------------------------------------------------------------------------
// Shape checks (code `shape`)
// ---------------------------------------------------------------------------

function checkUnknownKeys(obj: Json, allowed: readonly string[], path: string, what: string, p: Problems): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      p.error('shape', join(path, key), `Unknown key "${key}" in ${what}.`);
    }
  }
}

function checkOptionalString(obj: Json, key: string, path: string, p: Problems, nonEmpty = false): void {
  if (!(key in obj) || obj[key] === undefined) return;
  const v = obj[key];
  if (typeof v !== 'string') {
    p.error('shape', join(path, key), `"${key}" must be a string.`);
  } else if (nonEmpty && v.length === 0) {
    p.error('shape', join(path, key), `"${key}" must not be empty.`);
  }
}

function checkRequiredName(obj: Json, key: string, path: string, what: string, p: Problems): boolean {
  if (!(key in obj) || obj[key] === undefined) {
    p.error('shape', path, `${what} needs "${key}".`);
    return false;
  }
  if (!isNonEmptyString(obj[key])) {
    p.error('shape', join(path, key), `"${key}" must be a non-empty string.`);
    return false;
  }
  return true;
}

/** A list of non-empty strings, each listed once. Returns the valid entries. */
function checkStringList(obj: Json, key: string, path: string, p: Problems): string[] {
  if (!(key in obj) || obj[key] === undefined) return [];
  const v = obj[key];
  if (!Array.isArray(v)) {
    p.error('shape', join(path, key), `"${key}" must be a list.`);
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  v.forEach((entry, i) => {
    if (!isNonEmptyString(entry)) {
      p.error('shape', join(path, key, i), `Each entry of "${key}" must be a non-empty string.`);
      return;
    }
    if (seen.has(entry)) {
      p.error('shape', join(path, key, i), `"${entry}" is listed more than once in "${key}".`);
      return;
    }
    seen.add(entry);
    out.push(entry);
  });
  return out;
}

function checkAnnotations(obj: Json, path: string, p: Problems): void {
  if (!('annotations' in obj) || obj.annotations === undefined) return;
  const a = obj.annotations;
  if (!isObject(a)) {
    p.error('shape', join(path, 'annotations'), '"annotations" must be an object.');
    return;
  }
  const at = join(path, 'annotations');
  for (const key of [KNECTA_ANNOTATION.domain, KNECTA_ANNOTATION.displayName, KNECTA_ANNOTATION.preferredSource]) {
    if (key in a && a[key] !== undefined && !isNonEmptyString(a[key])) {
      p.error('shape', join(at, key), `"${key}" must be a non-empty string.`);
    }
  }
  const syn = a[KNECTA_ANNOTATION.synonyms];
  if (syn !== undefined) {
    if (!Array.isArray(syn) || syn.some((s) => !isNonEmptyString(s))) {
      p.error('shape', join(at, KNECTA_ANNOTATION.synonyms), `"${KNECTA_ANNOTATION.synonyms}" must be a list of non-empty strings.`);
    }
  }
}

/** `knecta:domains` of the ontology document (#1291). Messages name no description. */
function checkListedDomains(doc: Json, p: Problems): void {
  const list = isObject(doc.annotations) ? doc.annotations[KNECTA_ANNOTATION.domains] : undefined;
  if (list === undefined) return;
  const at = join('/annotations', KNECTA_ANNOTATION.domains);
  if (!Array.isArray(list) || list.length > MAX_LISTED_DOMAINS) {
    p.error('shape', at, `"${KNECTA_ANNOTATION.domains}" must be a list of at most ${MAX_LISTED_DOMAINS} domains.`);
    return;
  }
  const seen = new Set<string>();
  list.forEach((entry, i) => {
    const path = join(at, i);
    const name = isObject(entry) ? cleanDomainName(entry.name) : null;
    if (!isObject(entry) || name === null) {
      p.error('shape', path, `A domain is an object with a "name" of 1 to ${MAX_DOMAIN_NAME_LENGTH} characters that is not "Unassigned".`);
      return;
    }
    const { description } = entry;
    if (description !== undefined && (typeof description !== 'string' || description.length > MAX_DOMAIN_DESCRIPTION_LENGTH)) {
      p.error('shape', path, `The description of a domain is a text of at most ${MAX_DOMAIN_DESCRIPTION_LENGTH} characters.`);
    }
    if (seen.has(name.toLowerCase())) p.error('shape', path, `The domain "${name}" is listed more than once.`);
    seen.add(name.toLowerCase());
  });
}

function checkAiContext(obj: Json, path: string, p: Problems): void {
  if (!('ai_context' in obj) || obj.ai_context === undefined) return;
  const v = obj.ai_context;
  if (typeof v === 'string') return;
  if (!isObject(v)) {
    p.error('shape', join(path, 'ai_context'), '"ai_context" must be a string or an object.');
    return;
  }
  checkOptionalString(v, 'instructions', join(path, 'ai_context'), p);
  for (const key of ['synonyms', 'examples']) {
    const list = v[key];
    if (list !== undefined && (!Array.isArray(list) || list.some((s) => typeof s !== 'string'))) {
      p.error('shape', join(path, 'ai_context', key), `"${key}" must be a list of strings.`);
    }
  }
}

const ONTOLOGY_KEYS = [
  'version',
  'name',
  'description',
  'ai_context',
  'requires',
  'concepts',
  'ontology_mappings',
  'annotations',
  'prefixes',
] as const;
const CONCEPT_KEYS = [
  'name',
  'type',
  'description',
  'extends',
  'derived_by',
  'identify_by',
  'requires',
  'relationships',
  'annotations',
  'iri',
] as const;
const RELATIONSHIP_KEYS = [
  'name',
  'description',
  'roles',
  'multiplicity',
  'derived_by',
  'requires',
  'verbalizes',
  'annotations',
  'iri',
] as const;
const ROLE_KEYS = ['concept', 'name', 'annotations'] as const;

/** A concept that passed the shape check well enough to be checked further. */
interface ConceptInfo {
  doc: ConceptDocument;
  path: string;
  /** Relationships that passed the shape check, with their paths. */
  relationships: Array<{ doc: RelationshipDocument; path: string }>;
}

function shapeRole(role: unknown, path: string, p: Problems): RoleDocument | null {
  if (!isObject(role)) {
    p.error('shape', path, 'A role must be an object with "concept".');
    return null;
  }
  checkUnknownKeys(role, ROLE_KEYS, path, 'a role', p);
  const ok = checkRequiredName(role, 'concept', path, 'A role', p);
  checkOptionalString(role, 'name', path, p, true);
  checkAnnotations(role, path, p);
  return ok ? (role as unknown as RoleDocument) : null;
}

function shapeRelationship(rel: unknown, path: string, p: Problems): RelationshipDocument | null {
  if (!isObject(rel)) {
    p.error('shape', path, 'A relationship must be an object.');
    return null;
  }
  checkUnknownKeys(rel, RELATIONSHIP_KEYS, path, 'a relationship', p);
  let ok = checkRequiredName(rel, 'name', path, 'A relationship', p);
  checkOptionalString(rel, 'description', path, p);
  checkOptionalString(rel, 'iri', path, p, true);
  checkStringList(rel, 'derived_by', path, p);
  checkStringList(rel, 'requires', path, p);
  checkAnnotations(rel, path, p);
  if (rel.multiplicity !== undefined && rel.multiplicity !== 'ManyToOne' && rel.multiplicity !== 'OneToOne') {
    p.error('shape', join(path, 'multiplicity'), '"multiplicity" must be ManyToOne or OneToOne.');
  }
  if (!('verbalizes' in rel) || rel.verbalizes === undefined) {
    p.error('shape', path, 'A relationship needs "verbalizes": at least one sentence pattern.');
    ok = false;
  } else if (!Array.isArray(rel.verbalizes)) {
    p.error('shape', join(path, 'verbalizes'), '"verbalizes" must be a list.');
    ok = false;
  } else {
    checkStringList(rel, 'verbalizes', path, p);
    if (rel.verbalizes.length === 0) {
      p.error('shape', join(path, 'verbalizes'), '"verbalizes" needs at least one sentence pattern.');
    }
  }
  if (rel.roles !== undefined) {
    if (!Array.isArray(rel.roles)) {
      p.error('shape', join(path, 'roles'), '"roles" must be a list.');
      ok = false;
    } else {
      rel.roles.forEach((role, i) => {
        if (!shapeRole(role, join(path, 'roles', i), p)) ok = false;
      });
    }
  }
  return ok ? (rel as unknown as RelationshipDocument) : null;
}

function shapeConcept(concept: unknown, path: string, p: Problems): ConceptInfo | null {
  if (!isObject(concept)) {
    p.error('shape', path, 'A concept must be an object with "name" and "type".');
    return null;
  }
  checkUnknownKeys(concept, CONCEPT_KEYS, path, 'a concept', p);
  let ok = checkRequiredName(concept, 'name', path, 'A concept', p);
  if (!('type' in concept) || concept.type === undefined) {
    p.error('shape', path, 'A concept needs "type": EntityType or ValueType.');
    ok = false;
  } else if (concept.type !== 'EntityType' && concept.type !== 'ValueType') {
    p.error('shape', join(path, 'type'), '"type" must be EntityType or ValueType.');
    ok = false;
  }
  checkOptionalString(concept, 'description', path, p);
  checkOptionalString(concept, 'iri', path, p, true);
  for (const key of ['extends', 'derived_by', 'identify_by', 'requires']) checkStringList(concept, key, path, p);
  checkAnnotations(concept, path, p);
  const relationships: ConceptInfo['relationships'] = [];
  if (concept.relationships !== undefined) {
    if (!Array.isArray(concept.relationships)) {
      p.error('shape', join(path, 'relationships'), '"relationships" must be a list.');
    } else {
      concept.relationships.forEach((rel, i) => {
        const rp = join(path, 'relationships', i);
        const r = shapeRelationship(rel, rp, p);
        if (r) relationships.push({ doc: r, path: rp });
      });
    }
  }
  return ok ? { doc: concept as unknown as ConceptDocument, path, relationships } : null;
}

// ---------------------------------------------------------------------------
// The model the semantic checks read
// ---------------------------------------------------------------------------

/** Lookup structure over the declared concepts and their relationships. */
export class ConceptIndex {
  readonly concepts = new Map<string, ConceptInfo>();

  constructor(infos: ConceptInfo[]) {
    for (const info of infos) {
      if (!this.concepts.has(info.doc.name)) this.concepts.set(info.doc.name, info);
    }
  }

  has(name: string): boolean {
    return this.concepts.has(name) || BUILT_INS.has(name);
  }

  typeOf(name: string): ConceptType | undefined {
    if (name === BUILT_IN_ENTITY_ROOT) return 'EntityType';
    if (VALUE_BUILT_INS.has(name)) return 'ValueType';
    return this.concepts.get(name)?.doc.type;
  }

  names(): string[] {
    return [...this.concepts.keys(), ...BUILT_IN_CONCEPTS];
  }

  /** The concept and all its declared supertypes (transitively, cycle-safe), nearest first. */
  lineage(name: string): string[] {
    const out: string[] = [];
    const queue = [name];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const n = queue.shift() as string;
      if (seen.has(n)) continue;
      seen.add(n);
      out.push(n);
      const info = this.concepts.get(n);
      for (const s of info?.doc.extends ?? []) if (typeof s === 'string') queue.push(s);
    }
    return out;
  }

  /** A relationship the concept owns or inherits from a supertype. */
  relationship(concept: string, name: string): { owner: string; doc: RelationshipDocument } | undefined {
    for (const c of this.lineage(concept)) {
      const r = this.concepts.get(c)?.relationships.find((x) => x.doc.name === name);
      if (r) return { owner: c, doc: r.doc };
    }
    return undefined;
  }

  relationshipNames(concept: string): string[] {
    const out: string[] = [];
    for (const c of this.lineage(concept)) {
      for (const r of this.concepts.get(c)?.relationships ?? []) out.push(r.doc.name);
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Ontology checks
// ---------------------------------------------------------------------------

const ABSOLUTE_IRI = /^[A-Za-z][A-Za-z0-9+.-]*:(\/\/[^\s<>"{}|\\^`]+|[^\s<>"{}|\\^`/][^\s<>"{}|\\^`]*)$/;
const QNAME = /^([A-Za-z_][A-Za-z0-9_.-]*)?:([^\s<>"{}|\\^`]*)$/;
const FULL_IRI_SCHEMES = /^(https?|urn|ftp|file|mailto|tag|did):/i;

function isFullIri(v: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+$/.test(v) || (FULL_IRI_SCHEMES.test(v) && ABSOLUTE_IRI.test(v));
}

function checkIri(iri: unknown, path: string, prefixes: Record<string, unknown>, p: Problems): void {
  if (!isNonEmptyString(iri)) return; // shape already reported
  const q = QNAME.exec(iri);
  if (q) {
    const prefix = q[1] ?? '';
    if (Object.prototype.hasOwnProperty.call(prefixes, prefix)) return;
    if (isFullIri(iri)) return;
    const suggestion = closestName(prefix, Object.keys(prefixes));
    p.error('bad_iri', path, withSuggestion(`The prefix "${prefix}" of "${iri}" is not declared in "prefixes".`, suggestion), suggestion);
    return;
  }
  p.error('bad_iri', path, `"${iri}" is neither a full IRI nor a prefix:local name.`);
}

/** Placeholders of a verbalization pattern: `{Concept}` or `{Concept:role}`. */
function placeholders(pattern: string): Array<{ concept: string; role?: string; raw: string }> {
  const out: Array<{ concept: string; role?: string; raw: string }> = [];
  const re = /\{([^{}:]*)(?::([^{}]*))?\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pattern)) !== null) {
    out.push({ concept: m[1].trim(), role: m[2] === undefined ? undefined : m[2].trim(), raw: m[0] });
  }
  return out;
}

interface RoleSlot {
  concept: string;
  name?: string;
}

function roleSlots(owner: string, rel: RelationshipDocument): RoleSlot[] {
  return [{ concept: owner }, ...(rel.roles ?? []).map((r) => ({ concept: r.concept, name: r.name }))];
}

/** Index of the role a placeholder names, or -1. */
function resolvePlaceholder(slots: RoleSlot[], ph: { concept: string; role?: string }): number {
  if (ph.role !== undefined) {
    return slots.findIndex((s) => s.concept === ph.concept && s.name === ph.role);
  }
  const unnamed = slots.findIndex((s) => s.concept === ph.concept && s.name === undefined);
  if (unnamed >= 0) return unnamed;
  const all = slots.map((s, i) => (s.concept === ph.concept ? i : -1)).filter((i) => i >= 0);
  return all.length === 1 ? all[0] : -1;
}

function* checkOntology(doc: unknown, givenVersion: BusinessValidationInput['givenVersion'], p: Problems): Steps<ConceptIndex | null> {
  if (!isObject(doc)) {
    p.error('shape', '', 'The ontology document must be an object with "name" and "concepts".');
    return null;
  }
  checkUnknownKeys(doc, ONTOLOGY_KEYS, '', 'the ontology', p);
  const { version } = givenVersion ?? doc;
  if (givenVersion && version === undefined) {
    p.error('shape', '', `The ontology needs "version" ("${OSSIE_SPEC_VERSION}").`);
  } else if (version !== undefined && version !== OSSIE_SPEC_VERSION) {
    p.error('shape', '/version', `"version" must be "${OSSIE_SPEC_VERSION}".`);
  }
  checkRequiredName(doc, 'name', '', 'The ontology', p);
  checkOptionalString(doc, 'description', '', p);
  checkAiContext(doc, '', p);
  checkStringList(doc, 'requires', '', p);
  checkAnnotations(doc, '', p);
  checkListedDomains(doc, p);
  if (doc.ontology_mappings !== undefined) {
    p.warning('shape', '/ontology_mappings', '"ontology_mappings" is deprecated in Ossie and is ignored; use a mapping document.');
  }
  let prefixes: Record<string, unknown> = {};
  if (doc.prefixes !== undefined) {
    if (!isObject(doc.prefixes)) {
      p.error('shape', '/prefixes', '"prefixes" must be an object of prefix to IRI.');
    } else {
      prefixes = doc.prefixes;
      for (const [key, value] of Object.entries(doc.prefixes)) {
        if (!isNonEmptyString(value)) {
          p.error('shape', join('/prefixes', key), `The IRI of prefix "${key}" must be a non-empty string.`);
        } else if (!isFullIri(value)) {
          p.error('bad_iri', join('/prefixes', key), `The prefix "${key}" must map to a full IRI, not "${value}".`);
        }
      }
    }
  }

  const infos: ConceptInfo[] = [];
  if (!('concepts' in doc) || doc.concepts === undefined) {
    p.error('shape', '', 'The ontology needs "concepts".');
  } else if (!Array.isArray(doc.concepts)) {
    p.error('shape', '/concepts', '"concepts" must be a list.');
  } else {
    if (doc.concepts.length === 0) {
      p.warning('shape', '/concepts', 'The ontology has no concepts; an Ossie document needs at least one.');
    }
    for (let i = 0; i < doc.concepts.length; i++) {
      const info = shapeConcept(doc.concepts[i], join('/concepts', i), p);
      if (info) infos.push(info);
      yield;
    }
  }

  // duplicate_name
  const firstAt = new Map<string, string>();
  for (const info of infos) {
    const name = info.doc.name;
    if (BUILT_INS.has(name)) {
      p.error('duplicate_name', join(info.path, 'name'), `"${name}" is a built-in concept and cannot be declared.`);
    } else if (firstAt.has(name)) {
      p.error('duplicate_name', join(info.path, 'name'), `The concept "${name}" is declared more than once (first at ${firstAt.get(name)}).`);
    } else {
      firstAt.set(name, info.path);
    }
    const relSeen = new Set<string>();
    for (const r of info.relationships) {
      if (relSeen.has(r.doc.name)) {
        p.error('duplicate_name', join(r.path, 'name'), `The relationship "${name}.${r.doc.name}" is declared more than once.`);
      }
      relSeen.add(r.doc.name);
    }
  }

  const index = new ConceptIndex(infos.filter((i) => !BUILT_INS.has(i.doc.name)));

  for (const info of infos) {
    yield;
    const c = info.doc;
    const extendsList = Array.isArray(c.extends) ? c.extends.filter(isNonEmptyString) : [];

    // unknown_reference: extends
    extendsList.forEach((s, i) => {
      if (!index.has(s)) {
        const suggestion = closestName(s, index.names());
        p.error('unknown_reference', join(info.path, 'extends', i), withSuggestion(`"${c.name}" extends "${s}", which is not a declared or built-in concept.`, suggestion), suggestion);
      }
    });

    // bad_extends: entity extends only entity types
    if (c.type === 'EntityType') {
      extendsList.forEach((s, i) => {
        if (index.typeOf(s) === 'ValueType') {
          p.error('bad_extends', join(info.path, 'extends', i), `The entity type "${c.name}" cannot extend the value type "${s}".`);
        }
      });
    } else if (c.type === 'ValueType') {
      extendsList.forEach((s, i) => {
        if (index.typeOf(s) === 'EntityType') {
          p.error('bad_extends', join(info.path, 'extends', i), `The value type "${c.name}" cannot extend the entity type "${s}".`);
        }
      });
    }

    // relationships
    for (const r of info.relationships) {
      const rel = r.doc;
      const roles = rel.roles ?? [];
      roles.forEach((role, i) => {
        if (!index.has(role.concept)) {
          const suggestion = closestName(role.concept, index.names());
          p.error('unknown_reference', join(r.path, 'roles', i, 'concept'), withSuggestion(`The role of "${c.name}.${rel.name}" is played by "${role.concept}", which is not a declared or built-in concept.`, suggestion), suggestion);
        }
      });

      // ambiguous_role
      const slots = roleSlots(c.name, rel);
      for (let i = 1; i < slots.length; i++) {
        for (let j = 0; j < i; j++) {
          if (slots[j].concept !== slots[i].concept) continue;
          if (slots[i].name === undefined) {
            p.error('ambiguous_role', join(r.path, 'roles', i - 1), `"${slots[i].concept}" plays more than one role in "${c.name}.${rel.name}"; give this role a "name".`);
            break;
          }
          if (slots[j].name === slots[i].name) {
            p.error('ambiguous_role', join(r.path, 'roles', i - 1, 'name'), `Two roles of "${c.name}.${rel.name}" are "${slots[i].concept}:${slots[i].name}".`);
            break;
          }
        }
      }

      // bad_multiplicity
      if (rel.multiplicity === 'OneToOne' && roles.length !== 1) {
        p.error('bad_multiplicity', join(r.path, 'multiplicity'), `OneToOne needs exactly one additional role; "${c.name}.${rel.name}" has ${roles.length}.`);
      } else if (rel.multiplicity === 'ManyToOne' && roles.length === 0) {
        p.warning('bad_multiplicity', join(r.path, 'multiplicity'), `"${c.name}.${rel.name}" has no additional role, so ManyToOne says nothing.`);
      }

      // bad_verbalization
      const covered = new Set<number>();
      const patterns = Array.isArray(rel.verbalizes) ? rel.verbalizes : [];
      patterns.forEach((pattern, k) => {
        if (typeof pattern !== 'string') return;
        for (const ph of placeholders(pattern)) {
          const idx = resolvePlaceholder(slots, ph);
          if (idx < 0) {
            const known = slots.map((s) => (s.name ? `{${s.concept}:${s.name}}` : `{${s.concept}}`));
            p.error('bad_verbalization', join(r.path, 'verbalizes', k), `${ph.raw} in "${pattern}" names no role of "${c.name}.${rel.name}"; use ${known.join(', ')}.`);
          } else {
            covered.add(idx);
          }
        }
      });
      if (patterns.length > 0) {
        slots.forEach((s, i) => {
          if (!covered.has(i)) {
            const label = s.name ? `{${s.concept}:${s.name}}` : `{${s.concept}}`;
            p.warning('bad_verbalization', join(r.path, 'verbalizes'), `The role ${label} of "${c.name}.${rel.name}" appears in no sentence pattern.`);
          }
        });
      }

      if (rel.iri !== undefined) checkIri(rel.iri, join(r.path, 'iri'), prefixes, p);
    }

    // identify_by
    const ids = Array.isArray(c.identify_by) ? c.identify_by : [];
    ids.forEach((id, i) => {
      if (!isNonEmptyString(id)) return;
      const found = index.relationship(c.name, id);
      if (!found) {
        const suggestion = closestName(id, index.relationshipNames(c.name));
        p.error('unknown_reference', join(info.path, 'identify_by', i), withSuggestion(`"${c.name}" is identified by "${id}", which is not a relationship of "${c.name}" or its supertypes.`, suggestion), suggestion);
        return;
      }
      const arity = (found.doc.roles ?? []).length + 1;
      if (arity !== 2) {
        p.error('bad_identifier', join(info.path, 'identify_by', i), `"${found.owner}.${id}" relates ${arity} role(s); an identifying relationship must be binary.`);
      }
    });

    if (c.iri !== undefined) checkIri(c.iri, join(info.path, 'iri'), prefixes, p);
  }

  // bad_extends: value types reach a built-in value type; no cycles
  yield;
  checkExtendsGraph(infos, index, p);

  return index;
}

function checkExtendsGraph(infos: ConceptInfo[], index: ConceptIndex, p: Problems): void {
  // Cycles: depth-first search over declared concepts.
  const state = new Map<string, 'visiting' | 'done'>();
  const reported = new Set<string>();
  const visit = (name: string, stack: string[]): void => {
    state.set(name, 'visiting');
    stack.push(name);
    for (const s of index.concepts.get(name)?.doc.extends ?? []) {
      if (!index.concepts.has(s)) continue;
      if (state.get(s) === 'visiting') {
        const cycle = stack.slice(stack.indexOf(s));
        const key = [...cycle].sort().join('|');
        if (!reported.has(key)) {
          reported.add(key);
          // The edge name -> s closes the cycle; report it where it is written.
          const at = index.concepts.get(name) as ConceptInfo;
          const i = (at.doc.extends ?? []).indexOf(s);
          p.error('bad_extends', join(at.path, 'extends', Math.max(0, i)), `"extends" forms a cycle: ${[...cycle, s].join(' → ')}.`);
        }
      } else if (state.get(s) !== 'done') {
        visit(s, stack);
      }
    }
    stack.pop();
    state.set(name, 'done');
  };
  for (const name of index.concepts.keys()) if (!state.has(name)) visit(name, []);

  for (const info of infos) {
    const c = info.doc;
    if (c.type !== 'ValueType' || index.concepts.get(c.name) !== info) continue;
    const reaches = index.lineage(c.name).some((n) => VALUE_BUILT_INS.has(n));
    if (reaches) continue;
    const ext = Array.isArray(c.extends) ? c.extends : [];
    // An unknown supertype (unknown_reference) or an entity supertype (bad_extends
    // above) is already reported; do not pile on.
    if (index.lineage(c.name).some((n) => n !== c.name && !index.has(n))) continue;
    if (ext.some((s) => index.typeOf(s) === 'EntityType')) continue;
    p.error(
      'bad_extends',
      ext.length > 0 ? join(info.path, 'extends') : info.path,
      `The value type "${c.name}" must extend, directly or through other value types, a built-in value type (${BUILT_IN_VALUE_TYPES.join(', ')}).`,
    );
  }
}

// ---------------------------------------------------------------------------
// Mapping checks
// ---------------------------------------------------------------------------

const MAPPING_KEYS = [
  'version',
  'name',
  'description',
  'ontology_ref',
  'semantic_model_ref',
  'concept_mappings',
  'nonportable_extensions',
] as const;

function checkDocumentRef(doc: Json, key: string, p: Problems): void {
  if (!(key in doc) || doc[key] === undefined) {
    p.error('shape', '', `The mapping needs "${key}".`);
    return;
  }
  const ref = doc[key];
  if (!isObject(ref)) {
    p.error('shape', join('', key), `"${key}" must be an object with "name".`);
    return;
  }
  checkUnknownKeys(ref, ['name', 'iri'], join('', key), `"${key}"`, p);
  checkRequiredName(ref, 'name', join('', key), `"${key}"`, p);
  checkOptionalString(ref, 'iri', join('', key), p, true);
}

interface MappingContext {
  index: ConceptIndex | null;
  model: SemanticModelIndex | null;
  p: Problems;
}

function checkExpression(expr: unknown, path: string, ctx: MappingContext): void {
  if (!isNonEmptyString(expr)) {
    ctx.p.error('shape', path, '"expression" must be a non-empty string.');
    return;
  }
  if (!ctx.model) return;
  for (const ref of expressionFieldRefs(expr)) {
    const ds = ctx.model.get(ref.dataset.toLowerCase());
    if (!ds) {
      const suggestion = closestName(ref.dataset, [...ctx.model.values()].map((d) => d.name));
      ctx.p.warning('unknown_mapping_target', path, withSuggestion(`The semantic model has no dataset "${ref.dataset}" (in ${ref.dataset}.${ref.field}).`, suggestion), suggestion);
    } else if (!ds.fields.has(ref.field.toLowerCase())) {
      const suggestion = closestName(ref.field, ds.fields.values());
      ctx.p.warning('unknown_mapping_target', path, withSuggestion(`The dataset "${ds.name}" has no field "${ref.field}".`, suggestion), suggestion);
    }
  }
}

/**
 * Resolve a relationship name used in a mapping. `X.y` names relationship y
 * of concept X; a bare name is looked up on the context concept and its
 * supertypes. Returns the concept playing the last role (the context for
 * nested referent mappings), null when not found, or undefined when the
 * context is unknown (nothing to check).
 */
function resolveMappedRelationship(
  ref: string,
  context: string | undefined,
  path: string,
  ctx: MappingContext,
): { lastRole: string | undefined } | null | undefined {
  if (!ctx.index) return undefined;
  let concept = context;
  let name = ref;
  const dot = ref.indexOf('.');
  if (dot > 0) {
    concept = ref.slice(0, dot);
    name = ref.slice(dot + 1);
    if (!ctx.index.concepts.has(concept)) {
      const suggestion = closestName(concept, ctx.index.concepts.keys());
      ctx.p.error('unknown_mapping_target', path, withSuggestion(`"${ref}" names the concept "${concept}", which the ontology does not declare.`, suggestion), suggestion);
      return null;
    }
  }
  if (concept === undefined || !ctx.index.concepts.has(concept)) return undefined;
  const found = ctx.index.relationship(concept, name);
  if (!found) {
    const suggestion = closestName(name, ctx.index.relationshipNames(concept));
    ctx.p.error('unknown_mapping_target', path, withSuggestion(`"${concept}" has no relationship "${name}".`, suggestion), suggestion);
    return null;
  }
  const roles = found.doc.roles ?? [];
  return { lastRole: roles.length > 0 ? roles[roles.length - 1].concept : found.owner };
}

function checkMappedConcept(name: unknown, path: string, ctx: MappingContext): string | undefined {
  if (!isNonEmptyString(name)) {
    ctx.p.error('shape', path, '"concept" must be a non-empty string.');
    return undefined;
  }
  if (ctx.index && !ctx.index.has(name)) {
    const suggestion = closestName(name, ctx.index.names());
    ctx.p.error('unknown_mapping_target', path, withSuggestion(`The ontology has no concept "${name}".`, suggestion), suggestion);
    return undefined;
  }
  return name;
}

function checkReferentMapping(rm: unknown, path: string, context: string | undefined, ctx: MappingContext): void {
  if (!isObject(rm)) {
    ctx.p.error('shape', path, 'A referent mapping must be an object with "relationship".');
    return;
  }
  checkUnknownKeys(rm, ['relationship', 'expression', 'referent_mappings'], path, 'a referent mapping', ctx.p);
  let nested: string | undefined;
  if (checkRequiredName(rm, 'relationship', path, 'A referent mapping', ctx.p)) {
    const res = resolveMappedRelationship(rm.relationship as string, context, join(path, 'relationship'), ctx);
    nested = res ? res.lastRole : undefined;
  }
  if (rm.expression === undefined && rm.referent_mappings === undefined) {
    ctx.p.error('shape', path, 'A referent mapping needs "expression" or "referent_mappings".');
  }
  if (rm.expression !== undefined) checkExpression(rm.expression, join(path, 'expression'), ctx);
  checkReferentList(rm, path, nested, ctx);
}

function checkReferentList(obj: Json, path: string, context: string | undefined, ctx: MappingContext): void {
  if (obj.referent_mappings === undefined) return;
  if (!Array.isArray(obj.referent_mappings) || obj.referent_mappings.length === 0) {
    ctx.p.error('shape', join(path, 'referent_mappings'), '"referent_mappings" must be a non-empty list.');
    return;
  }
  obj.referent_mappings.forEach((r, i) => checkReferentMapping(r, join(path, 'referent_mappings', i), context, ctx));
}

function checkObjectMapping(om: unknown, path: string, defaultConcept: string | undefined, ctx: MappingContext): void {
  if (!isObject(om)) {
    ctx.p.error('shape', path, 'An object mapping must be an object.');
    return;
  }
  checkUnknownKeys(om, ['concept', 'referent_mappings', 'expression'], path, 'an object mapping', ctx.p);
  let concept = defaultConcept;
  if (om.concept !== undefined) concept = checkMappedConcept(om.concept, join(path, 'concept'), ctx);
  if (om.expression === undefined && om.referent_mappings === undefined) {
    ctx.p.error('shape', path, 'An object mapping needs "expression" or "referent_mappings".');
  }
  if (om.expression !== undefined) checkExpression(om.expression, join(path, 'expression'), ctx);
  checkReferentList(om, path, concept, ctx);
}

function checkLinkMapping(lm: unknown, path: string, mappedConcept: string | undefined, topLevel: boolean, ctx: MappingContext): void {
  if (!isObject(lm)) {
    ctx.p.error('shape', path, 'A link mapping must be an object with "object_mapping".');
    return;
  }
  checkUnknownKeys(lm, ['relationship', 'object_mapping', 'children'], path, 'a link mapping', ctx.p);
  // The objects of a top-level link mapping play the first role (the mapped
  // concept); a child's play the last role of the relationship it names.
  let objectConcept = topLevel ? mappedConcept : undefined;
  if (lm.relationship !== undefined) {
    if (!isNonEmptyString(lm.relationship)) {
      ctx.p.error('shape', join(path, 'relationship'), '"relationship" must be a non-empty string.');
    } else {
      const res = resolveMappedRelationship(lm.relationship, mappedConcept, join(path, 'relationship'), ctx);
      if (res && !topLevel) objectConcept = res.lastRole;
    }
  }
  if (lm.object_mapping === undefined) {
    ctx.p.error('shape', path, 'A link mapping needs "object_mapping".');
  } else {
    checkObjectMapping(lm.object_mapping, join(path, 'object_mapping'), objectConcept, ctx);
  }
  if (lm.children !== undefined) {
    if (!Array.isArray(lm.children)) {
      ctx.p.error('shape', join(path, 'children'), '"children" must be a list.');
    } else {
      lm.children.forEach((child, i) => checkLinkMapping(child, join(path, 'children', i), mappedConcept, false, ctx));
    }
  }
}

function* checkMapping(doc: unknown, ctx: MappingContext): Steps<void> {
  const { p } = ctx;
  if (!isObject(doc)) {
    p.error('shape', '', 'The mapping document must be an object.');
    return;
  }
  checkUnknownKeys(doc, MAPPING_KEYS, '', 'the mapping', p);
  if (doc.version === undefined) {
    p.error('shape', '', `The mapping needs "version" ("${OSSIE_SPEC_VERSION}").`);
  } else if (doc.version !== OSSIE_SPEC_VERSION) {
    p.error('shape', '/version', `"version" must be "${OSSIE_SPEC_VERSION}".`);
  }
  checkRequiredName(doc, 'name', '', 'The mapping', p);
  checkOptionalString(doc, 'description', '', p);
  checkDocumentRef(doc, 'ontology_ref', p);
  checkDocumentRef(doc, 'semantic_model_ref', p);
  if (doc.nonportable_extensions !== undefined && !Array.isArray(doc.nonportable_extensions)) {
    p.error('shape', '/nonportable_extensions', '"nonportable_extensions" must be a list.');
  }
  if (doc.concept_mappings === undefined) {
    p.error('shape', '', 'The mapping needs "concept_mappings".');
    return;
  }
  if (!Array.isArray(doc.concept_mappings)) {
    p.error('shape', '/concept_mappings', '"concept_mappings" must be a list.');
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < doc.concept_mappings.length; i++) {
    yield;
    const cm: unknown = doc.concept_mappings[i];
    const path = join('/concept_mappings', i);
    if (!isObject(cm)) {
      p.error('shape', path, 'A concept mapping must be an object with "concept".');
      continue;
    }
    checkUnknownKeys(cm, ['concept', 'object_mappings', 'link_mappings'], path, 'a concept mapping', p);
    let concept: string | undefined;
    if (!('concept' in cm) || cm.concept === undefined) {
      p.error('shape', path, 'A concept mapping needs "concept".');
    } else {
      concept = checkMappedConcept(cm.concept, join(path, 'concept'), ctx);
      if (isNonEmptyString(cm.concept)) {
        if (seen.has(cm.concept)) {
          p.error('duplicate_name', join(path, 'concept'), `The concept "${cm.concept}" has more than one concept mapping; merge them into one.`);
        }
        seen.add(cm.concept);
      }
    }
    if (cm.object_mappings === undefined && cm.link_mappings === undefined) {
      p.error('shape', path, 'A concept mapping needs "object_mappings" or "link_mappings".');
    }
    for (const key of ['object_mappings', 'link_mappings'] as const) {
      const list = cm[key];
      if (list === undefined) continue;
      if (!Array.isArray(list) || list.length === 0) {
        p.error('shape', join(path, key), `"${key}" must be a non-empty list.`);
        continue;
      }
      list.forEach((entry, j) => {
        if (key === 'object_mappings') checkObjectMapping(entry, join(path, key, j), concept, ctx);
        else checkLinkMapping(entry, join(path, key, j), concept, true, ctx);
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validate an ontology document, and optionally a mapping document against it
 * and a semantic model. Problems of the ontology come first, then those of
 * the mapping; each carries `document` and a JSON pointer `path`.
 *
 * With `yielding` the same checks run in slices and other requests are
 * answered in between: whole layers go up to tens of thousands of concepts
 * (#712).
 */
export function validateBusinessModel(input: BusinessValidationInput): BusinessValidationResult;
export function validateBusinessModel(input: BusinessValidationInput, mode: 'yielding'): Promise<BusinessValidationResult>;
export function validateBusinessModel(
  input: BusinessValidationInput,
  mode?: 'yielding',
): BusinessValidationResult | Promise<BusinessValidationResult> {
  return mode === 'yielding' ? runYielding(validationSteps(input)) : runToEnd(validationSteps(input));
}

function* validationSteps(input: BusinessValidationInput): Steps<BusinessValidationResult> {
  const onto = new Problems('ontology');
  const index = yield* checkOntology(input.ontology, input.givenVersion, onto);
  let problems = onto.list;
  if (input.mapping !== undefined) {
    const map = new Problems('mapping');
    const model = input.semanticModel === undefined ? null : indexSemanticModel(input.semanticModel);
    yield* checkMapping(input.mapping, { index, model, p: map });
    problems = problems.concat(map.list);
  }
  return { problems };
}

/** True when no problem is an error. */
export function isValid(result: BusinessValidationResult): boolean {
  return !result.problems.some((p) => p.severity === 'error');
}

/**
 * How the UI shows a relationship (epic 4.3):
 * - `flag`: no additional role;
 * - `link`: at least one additional role played by an entity type
 *   (a declared EntityType or the built-in `Any`);
 * - `attribute`: otherwise, i.e. every additional role is played by a value
 *   type, a built-in value type or a concept the ontology does not declare.
 */
export function classifyRelationship(
  rel: Pick<RelationshipDocument, 'roles'>,
  concepts:
    | ReadonlyArray<Pick<ConceptDocument, 'name' | 'type'>>
    | ReadonlyMap<string, ConceptType | Pick<ConceptDocument, 'type'>>,
): RelationshipKind {
  const roles = Array.isArray(rel.roles) ? rel.roles : [];
  if (roles.length === 0) return 'flag';
  const typeOf = (name: string): ConceptType | undefined => {
    if (name === BUILT_IN_ENTITY_ROOT) return 'EntityType';
    if (VALUE_BUILT_INS.has(name)) return 'ValueType';
    if (concepts instanceof Map) {
      const v = (concepts as ReadonlyMap<string, ConceptType | Pick<ConceptDocument, 'type'>>).get(name);
      return typeof v === 'string' ? v : v?.type;
    }
    return (concepts as ReadonlyArray<Pick<ConceptDocument, 'name' | 'type'>>).find((c) => c.name === name)?.type;
  };
  return roles.some((r) => r && typeOf(r.concept) === 'EntityType') ? 'link' : 'attribute';
}

/**
 * The Knecta-only data in an `annotations` object (epic 4.3):
 * `knecta:domain`, `knecta:display_name`, `knecta:synonyms`,
 * `knecta:preferred_source`. Values of the wrong type are ignored; strings
 * are trimmed and empty ones dropped.
 */
export function knectaAnnotations(doc: { annotations?: unknown } | null | undefined): KnectaAnnotations {
  const a = doc && isObject(doc.annotations) ? doc.annotations : {};
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined);
  const synonyms = Array.isArray(a[KNECTA_ANNOTATION.synonyms])
    ? (a[KNECTA_ANNOTATION.synonyms] as unknown[]).map(str).filter((s): s is string => s !== undefined)
    : [];
  const out: KnectaAnnotations = { synonyms: [...new Set(synonyms)] };
  const domain = str(a[KNECTA_ANNOTATION.domain]);
  const displayName = str(a[KNECTA_ANNOTATION.displayName]);
  const preferredSource = str(a[KNECTA_ANNOTATION.preferredSource]);
  if (domain) out.domain = domain;
  if (displayName) out.displayName = displayName;
  if (preferredSource) out.preferredSource = preferredSource;
  return out;
}

// Re-exported for callers that only import the validator.
export type { LinkMapping, ObjectMapping, ReferentMapping };
