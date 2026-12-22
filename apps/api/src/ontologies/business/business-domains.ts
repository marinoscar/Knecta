/**
 * Domains of the business layer (SMQ.20, #483). A domain is the annotation
 * `knecta:domain` on a concept: Ossie has no domain, so nothing else stores
 * one. Pure functions: no database, no logging.
 */
import { KNECTA_ANNOTATION, type ConceptDocument } from './business.types';
import { UNASSIGNED_DOMAIN } from './business-slices';

export const MAX_DOMAIN_NAME_LENGTH = 60;
/** Most concepts one `domains/assign` call names. */
export const MAX_DOMAIN_ASSIGN_CONCEPTS = 500;

export interface DomainCount {
  name: string;
  /** Entity concepts of the domain. */
  concepts: number;
}

export interface DomainList {
  /** Every domain a concept names, in name order. */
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

/** The spelling the layer already uses for a domain name, letter case ignored; the given name when it uses none. */
export function existingSpelling(documents: ReadonlyArray<Pick<ConceptDocument, 'annotations'>>, name: string, except?: string): string {
  const matches = new Set<string>();
  for (const d of documents) {
    const domain = conceptDomain(d);
    if (domain && domain !== except && lc(domain) === lc(name)) matches.add(domain);
  }
  if (matches.size === 0 || matches.has(name)) return name;
  return [...matches].sort(byName)[0];
}

/**
 * Domains with their entity concept counts, in name order, and the entity
 * concepts without one. A row stands for one concept, or for `count` of them.
 */
export function listDomains(rows: ReadonlyArray<{ type: 'entity' | 'value'; domain: string | null; count?: number }>): DomainList {
  const counts = new Map<string, number>();
  let unassigned = 0;
  for (const r of rows) {
    const entities = r.type === 'entity' ? (r.count ?? 1) : 0;
    if (!r.domain) unassigned += entities;
    else counts.set(r.domain, (counts.get(r.domain) ?? 0) + entities);
  }
  return {
    domains: [...counts.entries()].map(([name, n]) => ({ name, concepts: n })).sort((a, b) => byName(a.name, b.name)),
    unassigned,
  };
}

/** `listDomains` over concept documents. */
export function listDocumentDomains(documents: ReadonlyArray<ConceptDocument>): DomainList {
  return listDomains(documents.map((d) => ({ type: d.type === 'ValueType' ? 'value' : 'entity', domain: conceptDomain(d) })));
}
