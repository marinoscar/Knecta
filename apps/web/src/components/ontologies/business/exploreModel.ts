/**
 * Pure rules of the Explore view (epic #202, BO.12): the card cap of the
 * canvas, the domain filter, "Show more", the count text and the grouping of
 * search results. No React here, so every rule is unit tested.
 */
import type {
  BusinessSearchMatch,
  BusinessSearchResult,
  BusinessSearchType,
  Neighbourhood,
} from '../../../services/businessOntology';

/** The canvas never holds more cards (concepts and group cards) than this. */
export const EXPLORE_CANVAS_CAP = 150;
/** Cards asked for in one neighbourhood, and added by each "Show more". */
export const EXPLORE_LIMIT_STEP = 60;
/** The domain name the API gives concepts without one. */
export const UNASSIGNED_DOMAIN = 'Unassigned';

export type ExploreDepth = 1 | 2 | 3;
export const EXPLORE_DEPTHS: ExploreDepth[] = [1, 2, 3];

/** A depth from the URL; 1 when missing or out of range. */
export function parseDepth(value: string | null): ExploreDepth {
  const n = Number(value);
  return n === 2 || n === 3 ? n : 1;
}

/** A neighbourhood limit from the URL: a multiple of the step, within the cap. */
export function parseLimit(value: string | null): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < EXPLORE_LIMIT_STEP) return EXPLORE_LIMIT_STEP;
  return Math.min(n, EXPLORE_CANVAS_CAP);
}

/** The limit after one "Show more"; null when the cap is reached. */
export function nextLimit(limit: number): number | null {
  if (limit >= EXPLORE_CANVAS_CAP) return null;
  return Math.min(limit + EXPLORE_LIMIT_STEP, EXPLORE_CANVAS_CAP);
}

/**
 * Keep at most `cap` cards: the centre first, then concepts by distance from
 * the centre (response order within a distance), then group cards with the
 * room left. Relationships keep only what they can still draw (the graph model
 * skips a role whose concept is gone). Returns the input when it fits.
 */
export function capNeighbourhood(hood: Neighbourhood, cap = EXPLORE_CANVAS_CAP): Neighbourhood {
  const cards = hood.concepts.length + hood.groups.length;
  if (cards <= cap) return hood;
  const order = hood.concepts
    .map((c, i) => ({ c, i, d: c.name === hood.center ? -1 : (c.depth ?? 1) }))
    .sort((a, b) => a.d - b.d || a.i - b.i);
  const kept = order.slice(0, cap).sort((a, b) => a.i - b.i).map((x) => x.c);
  const names = new Set(kept.map((c) => c.name));
  const room = Math.max(0, cap - kept.length);
  const groups = hood.groups.filter((g) => names.has(g.around)).slice(0, room);
  const relationships = hood.relationships.filter((r) => r.roles.some((role) => names.has(role.concept)));
  return { ...hood, concepts: kept, groups, relationships, truncated: true };
}

/** True when the concept belongs to the domain (`Unassigned` for none). */
export function inDomain(domain: string | null | undefined, filter: string): boolean {
  return filter === UNASSIGNED_DOMAIN ? !domain : domain === filter;
}

/**
 * Keep the concepts of one domain (and the centre, wherever it lives). Group
 * cards stay when the concept they fan out from stays.
 */
export function filterNeighbourhoodToDomain(hood: Neighbourhood, domain: string | null): Neighbourhood {
  if (!domain) return hood;
  const concepts = hood.concepts.filter((c) => c.name === hood.center || inDomain(c.domain, domain));
  if (concepts.length === hood.concepts.length) return hood;
  const names = new Set(concepts.map((c) => c.name));
  return {
    ...hood,
    concepts,
    groups: hood.groups.filter((g) => names.has(g.around)),
    relationships: hood.relationships.filter((r) => r.roles.some((role) => names.has(role.concept))),
  };
}

const nf = new Intl.NumberFormat('en');

/** "Showing 10 of 412 concepts" (the ontology's entity concepts). */
export function exploreCountText(shown: number, total: number): string {
  const of = Math.max(total, shown);
  return `Showing ${nf.format(shown)} of ${nf.format(of)} ${of === 1 ? 'concept' : 'concepts'}`;
}

export const SEARCH_GROUP_LABELS: Record<BusinessSearchType, string> = {
  concept: 'Concepts',
  relationship: 'Relationships',
  kpi: 'KPIs',
  rule: 'Rules',
};

export const MATCHED_BY_LABELS: Record<BusinessSearchMatch, string> = {
  meaning: 'Matched by meaning',
  name: 'Matched by name',
  synonym: 'Matched by another name',
  sentence: 'Matched by a sentence',
};

export interface SearchResultGroup {
  type: BusinessSearchType;
  label: string;
  results: BusinessSearchResult[];
}

/** Results in the fixed group order (Concepts, Relationships, KPIs, Rules), ranks kept within a group. */
export function groupSearchResults(results: BusinessSearchResult[]): SearchResultGroup[] {
  return (Object.keys(SEARCH_GROUP_LABELS) as BusinessSearchType[])
    .map((type) => ({ type, label: SEARCH_GROUP_LABELS[type], results: results.filter((r) => r.type === type) }))
    .filter((g) => g.results.length > 0);
}

/** The header of the results panel: "9 matches by meaning in 412 concepts". */
export function searchSummaryText(count: number, mode: 'hybrid' | 'lexical', concepts: number): string {
  const matches = `${nf.format(count)} ${count === 1 ? 'match' : 'matches'}`;
  return `${matches} ${mode === 'hybrid' ? 'by meaning' : 'by name'} in ${nf.format(concepts)} ${concepts === 1 ? 'concept' : 'concepts'}`;
}
