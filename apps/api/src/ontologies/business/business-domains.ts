/**
 * Domains of the business layer (SMQ.20, #483; OSD.3, #1291). Ossie has no
 * domain: a concept names one with the annotation `knecta:domain`, and the
 * ontology lists in its root annotation `knecta:domains` what a concept cannot
 * say: a description, or a domain without concepts. The domains of an ontology
 * are the listed ones and every one a concept names. Names are compared
 * ignoring letter case. Pure functions: no database, no logging.
 */
import { KNECTA_ANNOTATION, type ConceptDocument, type OntologyDocument } from './business.types';
import { UNASSIGNED_DOMAIN } from './business-slices';

export const MAX_DOMAIN_NAME_LENGTH = 60;
/** Most concepts one `domains/assign` call names. */
export const MAX_DOMAIN_ASSIGN_CONCEPTS = 500;
export const MAX_DOMAIN_DESCRIPTION_LENGTH = 1000;
export const MAX_LISTED_DOMAINS = 500;

/** One entry of `knecta:domains`. Unknown keys are kept. */
export interface ListedDomain {
  name: string;
  description?: string;
  [key: string]: unknown;
}

/** What the functions below read of an ontology document. */
export interface DomainDocument {
  annotations?: Record<string, unknown>;
  concepts: ReadonlyArray<Pick<ConceptDocument, 'annotations'>>;
}

/** A domain of an ontology: its name as shown, and its description. */
export interface DocumentDomain {
  name: string;
  description: string | null;
}

/** What a write changes of the domains, by name. */
export interface DomainChanges {
  added: string[];
  changed: string[];
  removed: string[];
}

export interface DomainCount {
  name: string;
  /** Entity concepts of the domain. */
  concepts: number;
  description: string | null;
}

export interface DomainList {
  /** Every listed domain and every domain a concept names, in name order. */
  domains: DomainCount[];
  /** Entity concepts without a domain. */
  unassigned: number;
}

const lc = (s: string) => s.toLowerCase();

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The domain of a concept document; null when it has none. */
export function conceptDomain(doc: Pick<ConceptDocument, 'annotations'>): string | null {
  const v = doc.annotations?.[KNECTA_ANNOTATION.domain];
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

/**
 * A domain name as given by a caller, on one line and trimmed; null when it
 * is not usable: empty, over 60 characters, or the reserved "Unassigned"
 * (letter case ignored), which is how concepts without a domain are shown.
 */
export function cleanDomainName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input.replace(/\s+/g, ' ').trim();
  if (name.length === 0 || name.length > MAX_DOMAIN_NAME_LENGTH) return null;
  if (lc(name) === lc(UNASSIGNED_DOMAIN)) return null;
  return name;
}

/** A copy of the concept with the domain set, or removed when `domain` is null. Nothing else changes. */
export function withDomain(doc: ConceptDocument, domain: string | null): ConceptDocument {
  const annotations: Record<string, unknown> = { ...(doc.annotations ?? {}) };
  if (domain === null) delete annotations[KNECTA_ANNOTATION.domain];
  else annotations[KNECTA_ANNOTATION.domain] = domain;
  const { annotations: _old, ...rest } = doc;
  return (Object.keys(annotations).length > 0 ? { ...rest, annotations } : rest) as ConceptDocument;
}

const domainKey = (name: string) => lc(name.replace(/\s+/g, ' ').trim());

/** Whether two names are the same domain: letter case, outer and repeated spaces ignored. */
export function sameDomain(a: string, b: string): boolean {
  return domainKey(a) === domainKey(b);
}

/** Whether a value can be read as an entry of the list. */
export function isListedDomain(entry: unknown): entry is ListedDomain {
  return typeof entry === 'object' && entry !== null && typeof (entry as ListedDomain).name === 'string' && (entry as ListedDomain).name.trim().length > 0;
}

/** The listed domains of an ontology document; `[]` when it has no list. */
export function listedDomains(document: Pick<DomainDocument, 'annotations'>): ListedDomain[] {
  const v = document.annotations?.[KNECTA_ANNOTATION.domains];
  return Array.isArray(v) ? v.filter(isListedDomain) : [];
}

const descriptionOf = (entry: ListedDomain): string | null => (typeof entry.description === 'string' && entry.description.length > 0 ? entry.description : null);

/** The domain names concepts write, value types included. A concept that is not an object (an invalid document) names none. */
function namedDomains(concepts: DomainDocument['concepts']): string[] {
  const names: string[] = [];
  for (const c of concepts) {
    const domain = c && typeof c === 'object' ? conceptDomain(c) : null;
    if (domain) names.push(domain);
  }
  return names;
}

/** Listed domains and those a concept names, one entry per name (the listed spelling first), in name order. */
export function documentDomains(document: DomainDocument): DocumentDomain[] {
  const out = new Map<string, DocumentDomain>();
  for (const l of listedDomains(document)) out.set(domainKey(l.name), { name: l.name, description: descriptionOf(l) });
  const named = namedDomains(Array.isArray(document.concepts) ? document.concepts : []).sort(byName);
  for (const name of named) if (!out.has(domainKey(name))) out.set(domainKey(name), { name, description: null });
  return [...out.values()].sort((a, b) => byName(a.name, b.name));
}

/** The name to show for a concept's domain: the listed spelling when it is listed, else as written. */
export function shownDomains(listed: readonly string[]): (domain: string) => string {
  const spelling = new Map(listed.map((name) => [domainKey(name), name]));
  return (domain) => spelling.get(domainKey(domain)) ?? domain;
}

/** A copy with the list in name order; without the key when the list is empty, and without `annotations` when nothing is left. */
export function withListedDomains<T extends { annotations?: Record<string, unknown> }>(document: T, list: readonly ListedDomain[]): T {
  const annotations: Record<string, unknown> = { ...(document.annotations ?? {}) };
  if (list.length === 0) delete annotations[KNECTA_ANNOTATION.domains];
  else annotations[KNECTA_ANNOTATION.domains] = [...list].sort((a, b) => byName(a.name, b.name));
  const { annotations: _old, ...rest } = document;
  return (Object.keys(annotations).length > 0 ? { ...rest, annotations } : rest) as T;
}

/**
 * `after`, with every domain of `before` that it no longer has (no entry and no
 * concept) put into its list, with the description it had. `after` itself when
 * nothing is lost, or when it cannot be read: the validator then says why.
 */
export function keepDomains(before: DomainDocument, after: OntologyDocument): OntologyDocument {
  const raw = after?.annotations?.[KNECTA_ANNOTATION.domains];
  if (!Array.isArray(after?.concepts) || (raw !== undefined && !(Array.isArray(raw) && raw.every(isListedDomain)))) return after;
  const kept = new Set(documentDomains(after).map((d) => domainKey(d.name)));
  // A name that cannot be listed (over 60 characters, "Unassigned") is left to its concepts
  const lost = documentDomains(before).filter((d) => !kept.has(domainKey(d.name)) && cleanDomainName(d.name) !== null);
  if (lost.length === 0) return after;
  const was = new Map(listedDomains(before).map((l) => [domainKey(l.name), l]));
  const list = listedDomains(after);
  const added = lost.map((d) => was.get(domainKey(d.name)) ?? { name: cleanDomainName(d.name)! }).slice(0, Math.max(0, MAX_LISTED_DOMAINS - list.length));
  return withListedDomains(after, [...list, ...added]);
}

/** Added, removed and changed (description or spelling) between two documents. */
export function domainChanges(before: DomainDocument, after: DomainDocument): DomainChanges {
  const was = new Map(documentDomains(before).map((d) => [domainKey(d.name), d]));
  const is = documentDomains(after);
  const names = new Set(is.map((d) => domainKey(d.name)));
  return {
    added: is.filter((d) => !was.has(domainKey(d.name))).map((d) => d.name),
    changed: is
      .filter((d) => {
        const old = was.get(domainKey(d.name));
        return !!old && (old.name !== d.name || old.description !== d.description);
      })
      .map((d) => d.name),
    removed: [...was.values()].filter((d) => !names.has(domainKey(d.name))).map((d) => d.name),
  };
}

/** The spelling the layer already uses for a domain name, the listed one first; the given name when it uses none. */
export function existingSpelling(document: DomainDocument, name: string): string {
  const listed = listedDomains(document).find((l) => sameDomain(l.name, name));
  if (listed) return listed.name;
  const matches = new Set(namedDomains(document.concepts).filter((d) => sameDomain(d, name)));
  if (matches.size === 0 || matches.has(name)) return name;
  return [...matches].sort(byName)[0];
}

/**
 * Domains with their entity concept counts, in name order, and the entity
 * concepts without one. A row stands for one concept, or for `count` of them.
 * A listed domain is there without concepts too, and a name that differs from a
 * listed one only by letter case is counted under it.
 */
export function listDomains(
  rows: ReadonlyArray<{ type: 'entity' | 'value'; domain: string | null; count?: number }>,
  listed: readonly ListedDomain[] = [],
): DomainList {
  const spelling = new Map<string, string>();
  const counts = new Map<string, DomainCount>();
  for (const l of listed) {
    spelling.set(domainKey(l.name), l.name);
    counts.set(l.name, { name: l.name, concepts: 0, description: descriptionOf(l) });
  }
  let unassigned = 0;
  for (const r of rows) {
    const entities = r.type === 'entity' ? (r.count ?? 1) : 0;
    if (!r.domain) {
      unassigned += entities;
      continue;
    }
    const name = spelling.get(domainKey(r.domain)) ?? r.domain;
    const entry = counts.get(name) ?? { name, concepts: 0, description: null };
    entry.concepts += entities;
    counts.set(name, entry);
  }
  return { domains: [...counts.values()].sort((a, b) => byName(a.name, b.name)), unassigned };
}

/** `listDomains` over an ontology document. */
export function listDocumentDomains(document: DomainDocument): DomainList {
  return listDomains(
    document.concepts.map((d) => ({ type: (d as ConceptDocument).type === 'ValueType' ? 'value' : 'entity', domain: conceptDomain(d) })),
    listedDomains(document),
  );
}
