/**
 * A generated business ontology of 3,000 concepts in 12 domains (BO.12 tests),
 * with a fake of every slice endpoint over it: summary, overview, the concept
 * list (filters, sort, pages), neighbourhood (depth, limit, truncation),
 * hierarchy (a concept with two parents under each) and search. Deterministic:
 * the same calls give the same answers.
 */
import type {
  BusinessOverview,
  BusinessSearchResponse,
  BusinessSummary,
  ConceptListPage,
  ConceptListQuery,
  ConceptListRow,
  HierarchyLevel,
  MappingStatus,
  Neighbourhood,
  NeighbourhoodQuery,
} from '../../services/businessOntology';
import { OVERVIEW_STATUSES } from '../../services/businessOntology';

export const LARGE_CONCEPTS = 3000;
export const LARGE_DOMAINS = [
  'Wells',
  'Production',
  'Reservoir',
  'Drilling',
  'Equipment',
  'Facilities',
  'Maintenance',
  'Finance',
  'People',
  'HSE',
  'Supply chain',
  'Land and leases',
];
/** Every 40th concept links to nothing. */
const UNCONNECTED_EVERY = 40;
const CALCULATED_EVERY = 37;
/** Every 100th concept is also a kind of the next domain's root: two parents. */
const TWO_PARENTS_EVERY = 100;

export interface LargeConcept extends ConceptListRow {
  parents: string[];
}

const pad = (n: number) => String(n).padStart(4, '0');
export const largeName = (i: number) => `Concept ${pad(i)}`;

function statusOf(i: number): MappingStatus | null {
  if (i % CALCULATED_EVERY === 0) return null;
  const k = i % 10;
  return k < 6 ? 'mapped' : k < 8 ? 'partial' : k === 8 ? 'conflicting' : 'none';
}

/** Domain index of concept i: blocks of 250, so names group by domain. */
const domainIndex = (i: number) => Math.floor(i / (LARGE_CONCEPTS / LARGE_DOMAINS.length));
/** The root ("kind of" top) of a domain: its first concept. */
const rootOf = (d: number) => largeName(d * (LARGE_CONCEPTS / LARGE_DOMAINS.length));

function buildLinks(): Array<[number, number]> {
  const links: Array<[number, number]> = [];
  const size = LARGE_CONCEPTS / LARGE_DOMAINS.length;
  for (let i = 0; i < LARGE_CONCEPTS; i += 1) {
    if (i % UNCONNECTED_EVERY === 1) continue;
    const d = domainIndex(i);
    const first = d * size;
    // A star inside the domain: everyone links to its root, and to the next one.
    if (i !== first) links.push([i, first]);
    const next = i + 1;
    if (next < first + size && next % UNCONNECTED_EVERY !== 1 && i !== first) links.push([i, next]);
    // Cross-domain links from every 25th concept.
    if (i % 25 === 0) {
      const other = ((d + 1) % LARGE_DOMAINS.length) * size + (i % size) + 2;
      if (other % UNCONNECTED_EVERY !== 1) links.push([i, other]);
    }
  }
  return links;
}

export const largeLinks = buildLinks();

const adjacency: number[][] = Array.from({ length: LARGE_CONCEPTS }, () => []);
for (const [a, b] of largeLinks) {
  adjacency[a].push(b);
  adjacency[b].push(a);
}

export const largeConcepts: LargeConcept[] = Array.from({ length: LARGE_CONCEPTS }, (_, i) => {
  const d = domainIndex(i);
  const name = largeName(i);
  const root = rootOf(d);
  const parents = name === root ? [] : [root];
  if (i % TWO_PARENTS_EVERY === 50 && name !== root) parents.push(rootOf((d + 1) % LARGE_DOMAINS.length));
  const linkCount = adjacency[i].length;
  return {
    name,
    type: 'entity',
    displayName: null,
    domain: LARGE_DOMAINS[d],
    kindOf: parents.slice(0, 1),
    summary: `Generated concept ${i} of the ${LARGE_DOMAINS[d]} domain.`,
    linkCount,
    attributeCount: i % 12,
    degree: linkCount + parents.length,
    status: statusOf(i),
    statusReason: null,
    calculated: i % CALCULATED_EVERY === 0,
    parents,
  };
});

const byName = new Map(largeConcepts.map((c, i) => [c.name, i]));

/** The concept with two parents used by the tests. */
export const TWO_PARENT_CONCEPT = largeName(50);

export function largeSummary(): BusinessSummary {
  const status: Record<MappingStatus, number> = { mapped: 0, partial: 0, conflicting: 0, none: 0 };
  const domains = LARGE_DOMAINS.map((name) => ({ name, concepts: 0, attention: { none: 0, partial: 0, conflicting: 0 } }));
  for (const c of largeConcepts) {
    const d = domains[LARGE_DOMAINS.indexOf(c.domain!)];
    d.concepts += 1;
    if (c.status) {
      status[c.status] += 1;
      if (c.status !== 'mapped') d.attention[c.status] += 1;
    }
  }
  const pairs = new Map<string, number>();
  for (const [a, b] of largeLinks) {
    const da = largeConcepts[a].domain!;
    const db = largeConcepts[b].domain!;
    if (da === db) continue;
    const [x, y] = da < db ? [da, db] : [db, da];
    pairs.set(`${x}\u0000${y}`, (pairs.get(`${x}\u0000${y}`) ?? 0) + 1);
  }
  return {
    concepts: LARGE_CONCEPTS,
    valueTypes: 40,
    attributes: largeConcepts.reduce((s, c) => s + c.attributeCount, 0),
    links: largeLinks.length,
    domains,
    domainLinks: [...pairs.entries()].map(([k, count]) => {
      const [from, to] = k.split('\u0000');
      return { from, to, count };
    }),
    status,
    notConnected: largeConcepts.filter((c) => c.linkCount === 0).length,
    calculated: largeConcepts.filter((c) => c.calculated).length,
  };
}

export function largeOverview(): BusinessOverview {
  return {
    names: largeConcepts.map((c) => c.name),
    domain: largeConcepts.map((c) => LARGE_DOMAINS.indexOf(c.domain!)),
    degree: largeConcepts.map((c) => c.degree),
    status: largeConcepts.map((c) => (c.status ? OVERVIEW_STATUSES.indexOf(c.status) : -1)),
    domains: LARGE_DOMAINS,
    links: largeLinks.flat(),
  };
}

function row(c: LargeConcept): ConceptListRow {
  const { parents: _parents, ...rest } = c;
  return rest;
}

export function largeList(query: ConceptListQuery = {}): ConceptListPage {
  let items = largeConcepts.filter((c) => {
    if (query.type && query.type !== 'entity') return false;
    if (query.domain && c.domain !== query.domain) return false;
    if (query.q && !c.name.toLowerCase().includes(query.q.toLowerCase())) return false;
    if (query.calculated !== undefined && c.calculated !== query.calculated) return false;
    if (query.connected !== undefined && c.linkCount > 0 !== query.connected) return false;
    if (query.kindOf && !c.parents.includes(query.kindOf)) return false;
    if (query.status) {
      const wanted = Array.isArray(query.status) ? query.status : [query.status];
      if (!c.status || !wanted.includes(c.status)) return false;
    }
    return true;
  });
  if (query.sort === 'degree') items = [...items].sort((a, b) => b.degree - a.degree || a.name.localeCompare(b.name));
  const pageSize = query.pageSize ?? 50;
  const page = query.page ?? 1;
  return {
    items: items.slice((page - 1) * pageSize, page * pageSize).map(row),
    total: items.length,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(items.length / pageSize)),
  };
}

/** Breadth-first neighbourhood, cut at `limit` concepts (default 60). */
export function largeNeighbourhood(center: string, query: NeighbourhoodQuery = {}): Neighbourhood {
  const depth = query.depth ?? 1;
  const limit = query.limit ?? 60;
  const start = byName.get(center);
  if (start === undefined) throw new Error(`unknown concept ${center}`);
  const dist = new Map<number, number>([[start, 0]]);
  let frontier = [start];
  for (let d = 1; d <= depth; d += 1) {
    const next: number[] = [];
    for (const i of frontier) {
      for (const j of adjacency[i]) {
        if (!dist.has(j)) {
          dist.set(j, d);
          next.push(j);
        }
      }
    }
    frontier = next;
  }
  const all = [...dist.keys()];
  const kept = all.slice(0, limit);
  const keptSet = new Set(kept);
  const relationships = largeLinks
    .filter(([a, b]) => keptSet.has(a) && keptSet.has(b))
    .map(([a, b]) => {
      const key = `${largeName(a)}.links_${pad(b)}`;
      return {
        key,
        kind: 'link' as const,
        verbalizes: [`{${largeName(a)}} links to {${largeName(b)}}`],
        multiplicity: 'ManyToOne' as const,
        roles: [
          { concept: largeName(a), roleName: null, position: 0 },
          { concept: largeName(b), roleName: null, position: 1 },
        ],
        calculated: false,
        status: 'mapped' as const,
      };
    });
  return {
    center,
    concepts: kept.map((i) => ({ ...row(largeConcepts[i]), depth: dist.get(i), flags: [], attributes: [], sources: [] })),
    relationships,
    groups: [],
    truncated: all.length > kept.length,
    total: all.length,
  };
}

const childCount = new Map<string, number>();
for (const c of largeConcepts) for (const p of c.parents) childCount.set(p, (childCount.get(p) ?? 0) + 1);

export function largeHierarchy(parent?: string, limit = 1000): HierarchyLevel {
  const rows = largeConcepts
    .filter((c) => (parent ? c.parents.includes(parent) : c.parents.length === 0))
    .map((c) => {
      const children = childCount.get(c.name) ?? 0;
      return { name: c.name, displayName: c.displayName, children, descendants: children, parents: c.parents };
    });
  return { rows: rows.slice(0, limit), total: rows.length };
}

/** A search over the large ontology: one result of each type, in rank order. */
export function largeSearch(q: string, mode: 'hybrid' | 'lexical' = 'hybrid'): BusinessSearchResponse {
  const a = largeName(10);
  const b = largeName(0);
  return {
    mode,
    tookMs: 12,
    results: [
      { type: 'relationship', key: `${a}.links_${pad(0)}`, title: `${a} links to ${b}`, subtitle: `${a} \u00b7 Links`, snippet: null, score: 0.9, matchedBy: 'sentence', concept: a },
      { type: 'concept', key: largeName(20), title: largeName(20), subtitle: 'Entity \u00b7 Wells', snippet: `About ${q}`, score: 1, matchedBy: 'meaning', concept: largeName(20) },
      { type: 'rule', key: '#1', title: 'Volumes are never negative', subtitle: 'Ontology rule', snippet: null, score: 0.4, matchedBy: 'name', concept: null },
      { type: 'kpi', key: 'Daily output', title: 'Daily output', subtitle: 'KPI', snippet: null, score: 0.6, matchedBy: 'synonym', concept: largeName(30) },
    ],
  };
}
