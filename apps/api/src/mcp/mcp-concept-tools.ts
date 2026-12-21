import { z } from 'zod';
import type {
  BusinessLayer,
  ConceptDetail,
  ConceptRelationshipView,
} from '../ontologies/business/business-ontology-read.service';
import { describeConcept } from '../ontologies/business/business-ontology-read.service';
import { knectaAnnotations } from '../ontologies/business/business-validator';

/**
 * Pure helpers of the read-only concept tools `list_concepts` and
 * `get_concept` (epic #202, BO.14). They shape the business layer read by
 * BusinessOntologyReadService; nothing here writes.
 */

/** Concept descriptions are cut to this many characters, with `truncated: true`. */
export const CONCEPT_DESCRIPTION_LIMIT = 2000;
/** `list_concepts` summaries: the first sentence of the description, at most this long. */
export const CONCEPT_SUMMARY_LIMIT = 200;
export const LIST_CONCEPTS_DEFAULT_LIMIT = 50;
export const LIST_CONCEPTS_MAX_LIMIT = 100;

// ─── Mapping status (switch to the real field after #208) ───

/**
 * TEMPORARY until #208 (BO.6) merges: `ConceptDetail` gains `status` and
 * `statusReason` from `deriveStatus` (ontologies/business/mapping-status.ts).
 * Until then the fields are read when present and are null otherwise.
 * After #208, replace the body with
 * `return { status: detail.status ?? null, statusReason: detail.statusReason ?? null };`.
 */
export function conceptStatusOf(detail: ConceptDetail): {
  status: string | null;
  statusReason: string | null;
} {
  const d = detail as ConceptDetail & { status?: unknown; statusReason?: unknown };
  return {
    status: typeof d.status === 'string' ? d.status : null,
    statusReason: typeof d.statusReason === 'string' ? d.statusReason : null,
  };
}

// ─── Text helpers ───

/** Cuts a description to the limit; `truncated` says whether it was cut. */
export function trimDescription(
  text: string | undefined | null,
  limit = CONCEPT_DESCRIPTION_LIMIT,
): { text: string; truncated: boolean } {
  const value = (text ?? '').trim();
  if (value.length <= limit) return { text: value, truncated: false };
  return { text: `${value.slice(0, limit - 1).trimEnd()}…`, truncated: true };
}

/** First sentence of a description, at most CONCEPT_SUMMARY_LIMIT characters. */
export function summaryOf(text: string | undefined | null): string {
  const value = (text ?? '').trim().replace(/\s+/g, ' ');
  if (!value) return '';
  const match = value.match(/^(.+?[.!?])(\s|$)/);
  const first = match ? match[1] : value;
  return first.length <= CONCEPT_SUMMARY_LIMIT
    ? first
    : `${first.slice(0, CONCEPT_SUMMARY_LIMIT - 1).trimEnd()}…`;
}

/** A verbalization pattern as a sentence: `{Customer} places {Order:placed}` → `Customer places Order`. */
export function renderSentence(pattern: string): string {
  return pattern.replace(/\{\s*([^}:]+?)\s*(?::[^}]*)?\}/g, '$1').trim();
}

// ─── Cursor paging ───

/** Opaque cursor: base64url of the offset of the next page. */
export function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
}

/** The offset of a cursor, or null when it is not one this server issued. */
export function decodeCursor(cursor: string): number | null {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const m = /^o:(\d{1,7})$/.exec(raw);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

// ─── Output shapes ───

export const conceptStatusSchema = z.string().nullable();

export const listConceptsOutput = {
  ontologyId: z.string(),
  concepts: z.array(
    z.object({
      name: z.string(),
      displayName: z.string().nullable(),
      domain: z.string().nullable(),
      summary: z.string(),
      status: conceptStatusSchema,
      linkCount: z.number(),
      attributeCount: z.number(),
    }),
  ),
  total: z.number(),
  nextCursor: z.string().nullable(),
  truncated: z.boolean().optional(),
};

export const getConceptOutput = {
  ontologyId: z.string(),
  name: z.string(),
  displayName: z.string().nullable(),
  description: z.string(),
  domain: z.string().nullable(),
  kindOf: z.array(z.string()),
  identifiedBy: z.array(z.string()),
  synonyms: z.array(z.string()),
  attributes: z.array(
    z.object({
      name: z.string(),
      sentence: z.string(),
      valueType: z.string().nullable(),
    }),
  ),
  relationships: z.array(
    z.object({
      key: z.string(),
      sentences: z.array(z.string()),
      concepts: z.array(z.string()),
      multiplicity: z.string().nullable(),
      calculated: z.boolean(),
    }),
  ),
  rules: z.array(z.string()),
  status: conceptStatusSchema,
  statusReason: z.string().nullable(),
  truncated: z.boolean().optional(),
};

export interface ConceptListItem {
  name: string;
  displayName: string | null;
  domain: string | null;
  summary: string;
  status: string | null;
  linkCount: number;
  attributeCount: number;
}

/** One `list_concepts` entry. */
export function conceptListItem(detail: ConceptDetail): ConceptListItem {
  return {
    name: detail.name,
    displayName: detail.displayName,
    domain: detail.domain,
    summary: summaryOf(detail.document.description),
    status: conceptStatusOf(detail).status,
    linkCount: detail.links.length,
    attributeCount: detail.attributes.length,
  };
}

/** Every concept of the layer, filtered by domain (exact, case-insensitive) and name (contains). */
export function filterConcepts(
  layer: BusinessLayer,
  filter: { domain?: string; query?: string },
): ConceptDetail[] {
  const domain = filter.domain?.trim().toLowerCase();
  const query = filter.query?.trim().toLowerCase();
  return layer.concepts
    .map((stored) => describeConcept(layer, stored))
    .filter((d) => !domain || (d.domain ?? '').toLowerCase() === domain)
    .filter(
      (d) =>
        !query ||
        d.name.toLowerCase().includes(query) ||
        (d.displayName ?? '').toLowerCase().includes(query),
    );
}

function relationshipOut(view: ConceptRelationshipView) {
  return {
    key: view.key,
    sentences: view.verbalizes.map(renderSentence),
    concepts: view.concepts,
    multiplicity: view.multiplicity ?? null,
    calculated: view.calculated,
  };
}

/** The `get_concept` result. Attributes, links and flags are the concept's own. */
export function conceptOutput(ontologyId: string, detail: ConceptDetail): Record<string, unknown> {
  const description = trimDescription(detail.document.description);
  const { status, statusReason } = conceptStatusOf(detail);
  const out: Record<string, unknown> = {
    ontologyId,
    name: detail.name,
    displayName: detail.displayName,
    description: description.text,
    domain: detail.domain,
    kindOf: detail.kindOf,
    identifiedBy: detail.document.identify_by ?? [],
    synonyms: detail.synonyms,
    attributes: detail.attributes.map((a) => ({
      name: a.name,
      sentence: a.verbalizes.length ? renderSentence(a.verbalizes[0]) : '',
      valueType: a.concepts[0] ?? null,
    })),
    relationships: [...detail.links, ...detail.flags].map(relationshipOut),
    rules: detail.rules,
    status,
    statusReason,
  };
  if (description.truncated) out.truncated = true;
  return out;
}

/** Concept count and sorted distinct domains, for `get_ontology`. */
export function conceptOverview(layer: BusinessLayer): { conceptCount: number; domains: string[] } {
  const domains = new Set<string>();
  for (const c of layer.concepts) {
    const domain = knectaAnnotations(c.document).domain;
    if (domain) domains.add(domain);
  }
  return {
    conceptCount: layer.concepts.length,
    domains: [...domains].sort((a, b) => a.localeCompare(b)),
  };
}
