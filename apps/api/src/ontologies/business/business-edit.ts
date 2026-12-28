/**
 * Pure edits of a whole business layer (epic #202, BO.4): rename with
 * reference rewriting, reference lookup for delete, merge for import, the
 * diff between two states, and problem annotation for editors.
 *
 * No I/O. The service loads the layer, applies one of these, validates the
 * whole result with `validateBusinessModel` and writes the diff.
 */
import { isListedDomain, sameDomain } from './business-domains';
import {
  KNECTA_ANNOTATION,
  type ConceptDocument,
  type ConceptMapping,
  type LinkMapping,
  type ObjectMapping,
  type OntologyDocument,
  type Problem,
  type ReferentMapping,
  type RelationshipDocument,
} from './business.types';
import { runToEnd, runYielding, type Steps } from '../../common/utils/yield-to-event-loop';
import { conceptMappingToRow, conceptToRow, rowToConcept, rowToConceptMapping } from './business-rows';

/** A validation problem with the concept it concerns, for editors of one concept. */
export interface BusinessProblem extends Problem {
  /** The concept whose document (or concept mapping) the path points into. */
  concept?: string;
  /** JSON pointer relative to that concept's document (or its concept mapping). */
  conceptPath?: string;
}

/** One reference to a concept, found before a delete. */
export interface ConceptReference {
  /** The referring concept; absent for a rule of the ontology itself. */
  concept?: string;
  document: 'ontology' | 'mapping';
  /** JSON pointer into the ontology or mapping document. */
  path: string;
}

/** What a write changes, by concept name. */
export interface LayerDiff {
  added: string[];
  changed: string[];
  removed: string[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Stable JSON: object keys sorted, so equal documents compare equal. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

/** The concept as it reads back from storage (empty lists dropped), for comparisons. */
export function normalizeConcept(doc: ConceptDocument): ConceptDocument {
  const { concept, relationships } = conceptToRow(clone(doc));
  return rowToConcept(concept, relationships);
}

/** The concept mapping as it reads back from storage, for comparisons. */
export function normalizeConceptMapping(cm: ConceptMapping): ConceptMapping {
  return rowToConceptMapping(cm.concept, conceptMappingToRow(clone(cm)));
}

/**
 * Occurrences of a concept name as an identifier in an expression: not inside
 * a single-quoted literal, not part of a longer identifier, not after a dot
 * (a member such as `X.Name` is a relationship, not the concept).
 */
function identifierPattern(name: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_$.])${escapeRegExp(name)}(?![A-Za-z0-9_$])`, 'g');
}

function mapOutsideLiterals(expression: string, fn: (code: string) => string): string {
  return expression
    .split(/('(?:[^']|'')*')/)
    .map((part, i) => (i % 2 === 1 ? part : fn(part)))
    .join('');
}

function expressionMentions(expression: string, name: string): boolean {
  let found = false;
  mapOutsideLiterals(expression, (code) => {
    if (identifierPattern(name).test(code)) found = true;
    return code;
  });
  return found;
}

/** Old name -> new name. No new name may be an old one. */
type Renames = ReadonlyMap<string, string>;

function renameInExpression(expression: string, renames: Renames): string {
  let out = expression;
  // The text is looked at before it is parsed, so many names cost little
  for (const [from, to] of renames) {
    if (out.includes(from)) out = mapOutsideLiterals(out, (code) => code.replace(identifierPattern(from), to));
  }
  return out;
}

function verbalizationPattern(name: string): RegExp {
  return new RegExp(`\\{${escapeRegExp(name)}(?=[}:])`, 'g');
}

/** `{Name}` and `{Name:role}` placeholders; a name holds neither a brace nor, with several renames, a colon. */
function renameInVerbalization(v: string, renames: Renames): string {
  if (renames.size === 1) {
    const [[from, to]] = renames;
    return v.replace(verbalizationPattern(from), `{${to}`);
  }
  return v.replace(/\{([^{}:]+)(?=[}:])/g, (match, name: string) => (renames.has(name) ? `{${renames.get(name)}` : match));
}

/** `Concept.relationship` names a relationship of a concept; rewrite the concept part. */
function renameQualified(rel: string | undefined, renames: Renames): string | undefined {
  if (typeof rel !== 'string') return rel;
  // A concept name can itself hold dots
  for (let i = rel.indexOf('.'); i !== -1; i = rel.indexOf('.', i + 1)) {
    const to = renames.get(rel.slice(0, i));
    if (to !== undefined) return `${to}${rel.slice(i)}`;
  }
  return rel;
}

// ---------------------------------------------------------------------------
// Mapping walkers
// ---------------------------------------------------------------------------

function walkReferent(rm: ReferentMapping, visit: { relationship?: (r: string) => string | undefined }): ReferentMapping {
  const out = { ...rm };
  if (visit.relationship && typeof out.relationship === 'string') out.relationship = visit.relationship(out.relationship) ?? out.relationship;
  if (Array.isArray(out.referent_mappings)) out.referent_mappings = out.referent_mappings.map((r) => walkReferent(r, visit));
  return out;
}

interface MappingVisitor {
  concept?: (c: string) => string;
  relationship?: (r: string) => string | undefined;
}

function walkObject(om: ObjectMapping, visit: MappingVisitor): ObjectMapping {
  const out = { ...om };
  if (visit.concept && typeof out.concept === 'string') out.concept = visit.concept(out.concept);
  if (Array.isArray(out.referent_mappings)) out.referent_mappings = out.referent_mappings.map((r) => walkReferent(r, visit));
  return out;
}

function walkLink(lm: LinkMapping, visit: MappingVisitor): LinkMapping {
  const out = { ...lm };
  if (visit.relationship && typeof out.relationship === 'string') out.relationship = visit.relationship(out.relationship) ?? out.relationship;
  if (out.object_mapping) out.object_mapping = walkObject(out.object_mapping, visit);
  if (Array.isArray(out.children)) out.children = out.children.map((c) => walkLink(c, visit));
  return out;
}

function walkConceptMapping(cm: ConceptMapping, visit: MappingVisitor): ConceptMapping {
  const out = { ...cm };
  if (visit.concept && typeof out.concept === 'string') out.concept = visit.concept(out.concept);
  if (Array.isArray(out.object_mappings)) out.object_mappings = out.object_mappings.map((o) => walkObject(o, visit));
  if (Array.isArray(out.link_mappings)) out.link_mappings = out.link_mappings.map((l) => walkLink(l, visit));
  return out;
}

// ---------------------------------------------------------------------------
// Rename
// ---------------------------------------------------------------------------

function renameInRelationship(rel: RelationshipDocument, renames: Renames): RelationshipDocument {
  const out = { ...rel };
  if (Array.isArray(out.roles)) out.roles = out.roles.map((r) => (r && renames.has(r.concept) ? { ...r, concept: renames.get(r.concept)! } : r));
  if (Array.isArray(out.verbalizes)) {
    out.verbalizes = out.verbalizes.map((v) => (typeof v === 'string' ? renameInVerbalization(v, renames) : v));
  }
  if (Array.isArray(out.derived_by)) out.derived_by = out.derived_by.map((e) => renameInExpression(e, renames));
  if (Array.isArray(out.requires)) out.requires = out.requires.map((e) => renameInExpression(e, renames));
  return out;
}

function renameInConcept(c: ConceptDocument, renames: Renames): ConceptDocument {
  const out = { ...c };
  out.name = renames.get(out.name) ?? out.name;
  if (Array.isArray(out.extends)) out.extends = out.extends.map((s) => renames.get(s) ?? s);
  if (Array.isArray(out.derived_by)) out.derived_by = out.derived_by.map((e) => renameInExpression(e, renames));
  if (Array.isArray(out.requires)) out.requires = out.requires.map((e) => renameInExpression(e, renames));
  if (Array.isArray(out.relationships)) out.relationships = out.relationships.map((r) => renameInRelationship(r, renames));
  return out;
}

function renameMappings(mappings: ConceptMapping[], renames: Renames): ConceptMapping[] {
  const visit: MappingVisitor = {
    concept: (c) => renames.get(c) ?? c,
    relationship: (r) => renameQualified(r, renames),
  };
  return mappings.map((cm) => walkConceptMapping(cm, visit));
}

/** `renameConcept` for many names in one pass over the layer (#1265): the work does not grow with layer × names. */
export function renameConcepts(
  ontology: OntologyDocument,
  mappings: ConceptMapping[],
  renames: Renames,
): { ontology: OntologyDocument; mappings: ConceptMapping[] } {
  const out: OntologyDocument = { ...ontology, concepts: ontology.concepts.map((c) => renameInConcept(c, renames)) };
  if (Array.isArray(ontology.requires)) out.requires = ontology.requires.map((e) => renameInExpression(e, renames));
  return { ontology: out, mappings: renameMappings(mappings, renames) };
}

/**
 * The layer without those of `names` (value types) that nothing else refers to:
 * no role, `extends`, rule or mapping. One pass, as `conceptsReferencing`.
 */
export function withoutUnused(
  ontology: OntologyDocument,
  mappings: ConceptMapping[],
  names: ReadonlySet<string>,
): { ontology: OntologyDocument; mappings: ConceptMapping[] } {
  if (names.size === 0) return { ontology, mappings };
  const used = new Set<string>();
  const texts: string[] = [...(ontology.requires ?? [])];
  for (const c of ontology.concepts) {
    for (const s of c.extends ?? []) used.add(s);
    texts.push(...(c.derived_by ?? []), ...(c.requires ?? []));
    for (const r of c.relationships ?? []) {
      for (const role of r.roles ?? []) if (role && role.concept !== c.name) used.add(role.concept);
      texts.push(...(r.derived_by ?? []), ...(r.requires ?? []));
    }
  }
  for (const cm of mappings) {
    walkConceptMapping(cm, {
      concept: (c) => {
        if (c !== cm.concept) used.add(c);
        return c;
      },
      relationship: (r) => r,
    });
  }
  const rules = texts.join('\n');
  const drop = new Set([...names].filter((n) => !used.has(n) && !(rules.includes(n) && texts.some((t) => expressionMentions(t, n)))));
  if (drop.size === 0) return { ontology, mappings };
  return {
    ontology: { ...ontology, concepts: ontology.concepts.filter((c) => !drop.has(c.name)) },
    mappings: mappings.filter((m) => !drop.has(m.concept)),
  };
}

/**
 * Rename a concept and rewrite every reference to it: `extends`, role
 * concepts, `{Concept}` / `{Concept:role}` placeholders in verbalizations,
 * the concept as an identifier in `requires` and `derived_by` (concepts,
 * relationships and the ontology), and in the mapping the concept mapping,
 * object mapping concepts and `Concept.relationship` names.
 * Returns the new documents and the names (after the rename) of the other
 * concepts whose document or mapping changed.
 */
export function renameConcept(
  ontology: OntologyDocument,
  mappings: ConceptMapping[],
  from: string,
  to: string,
): { ontology: OntologyDocument; mappings: ConceptMapping[]; rewritten: string[] } {
  const renames = new Map([[from, to]]);
  const rewritten = new Set<string>();
  const concepts = ontology.concepts.map((c) => {
    const next = renameInConcept(c, renames);
    if (c.name !== from && canonicalJson(next) !== canonicalJson(c)) rewritten.add(next.name);
    return next;
  });
  const out: OntologyDocument = { ...ontology, concepts };
  if (Array.isArray(ontology.requires)) out.requires = ontology.requires.map((e) => renameInExpression(e, renames));
  const nextMappings = renameMappings(mappings, renames).map((next, i) => {
    const cm = mappings[i];
    if (cm.concept !== from && canonicalJson(next) !== canonicalJson(cm)) rewritten.add(next.concept);
    return next;
  });
  return { ontology: out, mappings: nextMappings, rewritten: [...rewritten].sort() };
}

// ---------------------------------------------------------------------------
// References (delete)
// ---------------------------------------------------------------------------

/**
 * Every place outside the concept itself that names it: another concept's
 * `extends`, a role, a verbalization placeholder, an identifier in
 * `requires` / `derived_by`, a rule of the ontology, or another concept's
 * mapping (object mapping concept or `Concept.relationship`).
 */
export function conceptReferences(ontology: OntologyDocument, mappings: ConceptMapping[], name: string): ConceptReference[] {
  const refs: ConceptReference[] = [];
  const placeholder = new RegExp(`\\{${escapeRegExp(name)}[}:]`);
  ontology.concepts.forEach((c, ci) => {
    if (c.name === name) return;
    const base = `/concepts/${ci}`;
    const add = (path: string) => refs.push({ concept: c.name, document: 'ontology', path: base + path });
    (c.extends ?? []).forEach((s, i) => s === name && add(`/extends/${i}`));
    (c.derived_by ?? []).forEach((e, i) => expressionMentions(e, name) && add(`/derived_by/${i}`));
    (c.requires ?? []).forEach((e, i) => expressionMentions(e, name) && add(`/requires/${i}`));
    (c.relationships ?? []).forEach((r, ri) => {
      const rp = `/relationships/${ri}`;
      (r.roles ?? []).forEach((role, i) => role?.concept === name && add(`${rp}/roles/${i}/concept`));
      (r.verbalizes ?? []).forEach((v, i) => typeof v === 'string' && placeholder.test(v) && add(`${rp}/verbalizes/${i}`));
      (r.derived_by ?? []).forEach((e, i) => expressionMentions(e, name) && add(`${rp}/derived_by/${i}`));
      (r.requires ?? []).forEach((e, i) => expressionMentions(e, name) && add(`${rp}/requires/${i}`));
    });
  });
  (ontology.requires ?? []).forEach((e, i) => {
    if (expressionMentions(e, name)) refs.push({ document: 'ontology', path: `/requires/${i}` });
  });
  mappings.forEach((cm, mi) => {
    if (cm.concept === name) return;
    let found = false;
    walkConceptMapping(cm, {
      concept: (c) => {
        if (c === name) found = true;
        return c;
      },
      relationship: (r) => {
        if (r.startsWith(`${name}.`)) found = true;
        return r;
      },
    });
    if (found) refs.push({ concept: cm.concept, document: 'mapping', path: `/concept_mappings/${mi}` });
  });
  return refs;
}

const IDENTIFIER_BEFORE = /[A-Za-z0-9_$.]/;
const IDENTIFIER_AFTER = /[A-Za-z0-9_$]/;

/**
 * The concepts outside `names` that reference at least one of `names`: for
 * every other concept, the same as asking `conceptReferences` name by name,
 * but in one pass over the layer, so the work does not grow with
 * layer × names (#692). A rule of the ontology itself has no referring
 * concept, so `requires` at the root is not read.
 */
export function conceptsReferencing(ontology: OntologyDocument, mappings: ConceptMapping[], names: ReadonlySet<string>): Set<string> {
  // Names can hold spaces, dots and any other character, so the text is not
  // split into tokens: at each position the names that could start there are
  // looked up by length.
  const lengthsByFirst = new Map<string, Set<number>>();
  for (const name of names) {
    const lengths = lengthsByFirst.get(name.charAt(0)) ?? new Set<number>();
    lengths.add(name.length);
    lengthsByFirst.set(name.charAt(0), lengths);
  }
  /** Whether a requested name starts at `at` and the character after it passes `ends` ('' at the end of the text). */
  const nameAt = (text: string, at: number, ends: (next: string) => boolean): boolean => {
    for (const length of lengthsByFirst.get(text.charAt(at)) ?? []) {
      const end = at + length;
      if (end <= text.length && ends(text.charAt(end)) && names.has(text.slice(at, end))) return true;
    }
    return false;
  };
  // As `identifierPattern`.
  const inExpression = (expression: string): boolean => {
    let found = false;
    mapOutsideLiterals(expression, (code) => {
      for (let i = 0; i < code.length && !found; i++) {
        if (i > 0 && IDENTIFIER_BEFORE.test(code.charAt(i - 1))) continue;
        found = nameAt(code, i, (next) => !IDENTIFIER_AFTER.test(next));
      }
      return code;
    });
    return found;
  };
  // As the `{Name}` and `{Name:role}` placeholders of `conceptReferences`.
  const inVerbalization = (v: unknown): boolean => {
    if (typeof v !== 'string') return false;
    for (let i = v.indexOf('{'); i !== -1; i = v.indexOf('{', i + 1)) {
      if (nameAt(v, i + 1, (next) => next === '}' || next === ':')) return true;
    }
    return false;
  };
  // `Concept.relationship`; the concept name itself can hold dots.
  const inQualified = (r: string): boolean => {
    for (let i = r.indexOf('.'); i !== -1; i = r.indexOf('.', i + 1)) {
      if (names.has(r.slice(0, i))) return true;
    }
    return false;
  };

  const found = new Set<string>();
  for (const c of ontology.concepts) {
    if (names.has(c.name) || found.has(c.name)) continue;
    const mentions =
      (c.extends ?? []).some((s) => names.has(s)) ||
      (c.derived_by ?? []).some(inExpression) ||
      (c.requires ?? []).some(inExpression) ||
      (c.relationships ?? []).some(
        (r) =>
          (r.roles ?? []).some((role) => names.has(role?.concept)) ||
          (r.verbalizes ?? []).some(inVerbalization) ||
          (r.derived_by ?? []).some(inExpression) ||
          (r.requires ?? []).some(inExpression),
      );
    if (mentions) found.add(c.name);
  }
  for (const cm of mappings) {
    if (names.has(cm.concept) || found.has(cm.concept)) continue;
    walkConceptMapping(cm, {
      concept: (c) => {
        if (names.has(c)) found.add(cm.concept);
        return c;
      },
      relationship: (r) => {
        if (inQualified(r)) found.add(cm.concept);
        return r;
      },
    });
  }
  return found;
}

// ---------------------------------------------------------------------------
// Merge (import)
// ---------------------------------------------------------------------------

/**
 * Merge an imported ontology into the current one: imported concepts are
 * added or replace the concept of the same name (in place); other concepts
 * stay. At the root, imported fields win, `prefixes` and `annotations` are
 * merged key by key, `requires` is the union. The current name is kept.
 */
export function mergeOntology(current: OntologyDocument, imported: OntologyDocument): OntologyDocument {
  const byName = new Map(imported.concepts.map((c) => [c.name, c]));
  const concepts = current.concepts.map((c) => byName.get(c.name) ?? c);
  const existing = new Set(current.concepts.map((c) => c.name));
  for (const c of imported.concepts) if (!existing.has(c.name)) concepts.push(c);
  const out: OntologyDocument = { ...current, concepts };
  if (imported.description !== undefined) out.description = imported.description;
  if (imported.ai_context !== undefined) out.ai_context = clone(imported.ai_context);
  if (imported.prefixes) out.prefixes = { ...(current.prefixes ?? {}), ...imported.prefixes };
  if (imported.annotations) {
    out.annotations = { ...(current.annotations ?? {}), ...clone(imported.annotations) };
    const domains = mergeListedDomains(current.annotations?.[KNECTA_ANNOTATION.domains], out.annotations[KNECTA_ANNOTATION.domains]);
    if (domains !== undefined) out.annotations[KNECTA_ANNOTATION.domains] = domains;
  }
  if (imported.requires) out.requires = [...new Set([...(current.requires ?? []), ...imported.requires])];
  return out;
}

/**
 * The domain lists merged by name: the imported entry wins for its name, the
 * others stay. A value that is not a list is returned as it is, and entries
 * that cannot be read stay, for the validator to report.
 */
function mergeListedDomains(current: unknown, imported: unknown): unknown {
  if (!Array.isArray(current) || !Array.isArray(imported) || current === imported) return imported;
  const incoming = imported.filter(isListedDomain);
  const merged = [...current.filter((c) => !isListedDomain(c) || !incoming.some((i) => sameDomain(i.name, c.name))), ...imported];
  return merged.every(isListedDomain) ? merged.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) : merged;
}

/** Imported concept mappings replace the current one of the same concept. */
export function mergeMappings(current: ConceptMapping[], imported: ConceptMapping[]): ConceptMapping[] {
  const byConcept = new Map(imported.map((m) => [m.concept, m]));
  const out = current.map((m) => byConcept.get(m.concept) ?? m);
  const existing = new Set(current.map((m) => m.concept));
  for (const m of imported) if (!existing.has(m.concept)) out.push(m);
  return out;
}

// ---------------------------------------------------------------------------
// Diff
// ---------------------------------------------------------------------------

/**
 * Concepts added, changed (document or concept mapping) and removed between
 * two states. `renames` maps an old name to its new name: a renamed concept
 * is "changed" under its new name, not removed and added.
 */
export function diffLayers(before: LayerState, after: LayerState, renames: Record<string, string> = {}): LayerDiff {
  return runToEnd(diffSteps(before, after, renames));
}

/** `diffLayers` in slices, so a large layer does not hold the main thread (#712). */
export function diffLayersYielding(before: LayerState, after: LayerState, renames: Record<string, string> = {}): Promise<LayerDiff> {
  return runYielding(diffSteps(before, after, renames));
}

interface LayerState {
  concepts: ConceptDocument[];
  mappings: ConceptMapping[];
}

function mappingContent(cm: ConceptMapping | undefined): string {
  if (cm === undefined) return '';
  const { object_mappings, link_mappings } = normalizeConceptMapping(cm);
  return canonicalJson(object_mappings ?? []) + canonicalJson(link_mappings ?? []);
}

/**
 * Contents are compared only for a concept that is in both states, and only
 * when it is not the same object in both: an edit of one concept carries every
 * other concept over as it is, so the cost follows the change, not the layer.
 */
function* diffSteps(before: LayerState, after: LayerState, renames: Record<string, string>): Steps<LayerDiff> {
  const oldNameOf = new Map(Object.entries(renames).map(([from, to]) => [to, from]));
  const beforeConcepts = new Map(before.concepts.map((c) => [c.name, c]));
  const beforeMappings = new Map(before.mappings.map((m) => [m.concept, m]));
  const afterMappings = new Map(after.mappings.map((m) => [m.concept, m]));
  const added: string[] = [];
  const changed: string[] = [];
  const seen = new Set<string>();
  for (const c of after.concepts) {
    yield;
    const old = oldNameOf.get(c.name) ?? c.name;
    seen.add(old);
    const prev = beforeConcepts.get(old);
    if (prev === undefined) {
      added.push(c.name);
      continue;
    }
    const prevMapping = beforeMappings.get(old);
    const nextMapping = afterMappings.get(c.name);
    const differs =
      old !== c.name ||
      (prev !== c && canonicalJson(normalizeConcept(prev)) !== canonicalJson(normalizeConcept(c))) ||
      (prevMapping !== nextMapping && mappingContent(prevMapping) !== mappingContent(nextMapping));
    if (differs) changed.push(c.name);
  }
  const removed = before.concepts.map((c) => c.name).filter((n) => !seen.has(n));
  return { added, changed, removed };
}

// ---------------------------------------------------------------------------
// Problems
// ---------------------------------------------------------------------------

/**
 * Add `concept` and `conceptPath` to each problem whose path points into one
 * concept (`/concepts/<i>/...`) or one concept mapping
 * (`/concept_mappings/<i>/...`), so the editor of that concept can find the
 * line in its own document.
 */
export function annotateProblems(
  problems: Problem[],
  ontology: { concepts?: unknown } | null | undefined,
  mappings: Array<{ concept?: unknown }> | undefined,
): BusinessProblem[] {
  const concepts = Array.isArray(ontology?.concepts) ? (ontology!.concepts as Array<{ name?: unknown }>) : [];
  return problems.map((p) => {
    const re = p.document === 'ontology' ? /^\/concepts\/(\d+)(\/.*)?$/ : /^\/concept_mappings\/(\d+)(\/.*)?$/;
    const m = re.exec(p.path);
    if (!m) return { ...p };
    const entry = p.document === 'ontology' ? concepts[Number(m[1])] : mappings?.[Number(m[1])];
    const name = p.document === 'ontology' ? (entry as { name?: unknown } | undefined)?.name : (entry as { concept?: unknown } | undefined)?.concept;
    if (typeof name !== 'string') return { ...p };
    return { ...p, concept: name, conceptPath: m[2] ?? '' };
  });
}
