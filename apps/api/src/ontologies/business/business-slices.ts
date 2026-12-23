/**
 * Slices of the business layer for screens that must never load all of it
 * (epic #202, 4.6 and 4.9; BO.7). Pure: `BusinessSlicesService` reads the
 * projection from Neo4j into a `SliceIndex`, and the functions here cut it
 * into the responses of the slice endpoints.
 *
 * Responses never carry an embedding or a full description: concepts carry a
 * `summary`, the first 160 characters of the description.
 */
import { BUILT_IN_VALUE_TYPES, type RelationshipKind } from './business.types';
import type { MappingStatus, MappingStatusReason } from './mapping-status';

const VALUE_BUILT_INS: ReadonlySet<string> = new Set(BUILT_IN_VALUE_TYPES);

/** Characters of a description returned as `summary`. */
export const SUMMARY_CHARS = 160;
/** Domain name of concepts without `knecta:domain` (epic 4.3). */
export const UNASSIGNED_DOMAIN = 'Unassigned';
/** A relationship bucket with more members than this collapses into a group. */
export const GROUP_THRESHOLD = 12;
export const NEIGHBOURHOOD_DEFAULT_LIMIT = 60;
export const NEIGHBOURHOOD_MAX_LIMIT = 150;
export const NEIGHBOURHOOD_MAX_DEPTH = 3;
export const LIST_DEFAULT_PAGE_SIZE = 50;
export const LIST_MAX_PAGE_SIZE = 100;
export const HIERARCHY_DEFAULT_LIMIT = 1000;
/** Most concepts one `attributes` request names (#512). */
export const ATTRIBUTES_MAX_CONCEPTS = 100;
/** Most attributes returned per concept by the `attributes` slice; `total` has the full count. */
export const ATTRIBUTES_PER_CONCEPT = 8;

/**
 * `overview.status` codes. -1 is "no status" (calculated concepts).
 * 0 none (No data yet), 1 partial, 2 conflicting, 3 mapped.
 */
export const OVERVIEW_STATUS_CODES: Record<MappingStatus, number> = { none: 0, partial: 1, conflicting: 2, mapped: 3 };
export const OVERVIEW_NO_STATUS = -1;

// ---------------------------------------------------------------------------
// Rows read from the projection
// ---------------------------------------------------------------------------

/** One `(:Concept)` as the slice queries read it (no embedding, no full description). */
export interface SliceConceptRow {
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  /** First 160 characters of the description, or null. */
  summary: string | null;
  domain: string | null;
  synonyms: string[];
  /** `extends` as declared (may name built-ins or undeclared concepts). */
  extends: string[];
  calculated: boolean;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
  attributeCount: number;
  linkCount: number;
  degree: number;
  /** Datasets the concept's mapping reads (MAPS_TO), in name order. */
  sources: string[];
}

export interface SliceRole {
  concept: string;
  roleName: string | null;
  /** 0 is the owning concept. */
  position: number;
}

/** A role as returned: `valueType` is true when a value type or a built-in value type plays it. */
export interface SliceRoleView extends SliceRole {
  valueType: boolean;
}

/** One `(:ConceptRelationship)` with its roles. */
export interface SliceRelationshipRow {
  key: string;
  owner: string;
  name: string;
  kind: RelationshipKind;
  verbalizes: string[];
  multiplicity: 'ManyToOne' | 'OneToOne' | null;
  /** Every role, owner first (position 0). */
  roles: SliceRole[];
  calculated: boolean;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
}

// ---------------------------------------------------------------------------
// Response shapes
// ---------------------------------------------------------------------------

export interface StatusCounts {
  mapped: number;
  partial: number;
  conflicting: number;
  none: number;
}

/** `GET /business/summary` */
export interface BusinessSummary {
  /** Entity concepts. */
  concepts: number;
  valueTypes: number;
  attributes: number;
  links: number;
  /** Entity concepts per domain, largest first; concepts with no domain are in "Unassigned". */
  domains: Array<{ name: string; concepts: number; attention: { none: number; partial: number; conflicting: number } }>;
  /** Link relationships between concepts of two different domains (from < to), most first. */
  domainLinks: Array<{ from: string; to: string; count: number }>;
  /** Mapping status of entity concepts (calculated ones have none). */
  status: StatusCounts;
  /** Entity concepts with no link to another concept. */
  notConnected: number;
  /** Calculated concepts (entity and value types). */
  calculated: number;
}

/** `GET /business/overview`: entity concepts only, in name order; parallel arrays. */
export interface BusinessOverview {
  names: string[];
  /** Index into `domains`. */
  domain: number[];
  degree: number[];
  /** OVERVIEW_STATUS_CODES; -1 without status. */
  status: number[];
  /** Domain names, in summary order. */
  domains: string[];
  /** Flat pairs of indices into `names`, one pair per linked pair of concepts. */
  links: number[];
}

/** One row of `GET /business/concepts`. */
export interface ConceptListRow {
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  domain: string | null;
  /** Supertypes, nearest first (transitive). */
  kindOf: string[];
  summary: string | null;
  linkCount: number;
  attributeCount: number;
  degree: number;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
  calculated: boolean;
}

export interface ConceptListPage {
  items: ConceptListRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type ConceptListSort = 'name' | 'degree' | 'attributes';

export interface ConceptListQuery {
  page?: number;
  pageSize?: number;
  q?: string;
  domain?: string;
  status?: MappingStatus[];
  kindOf?: string;
  calculated?: boolean;
  /** Entity concepts with (true) or without (false) a link to another concept. */
  connected?: boolean;
  type?: 'entity' | 'value';
  sort?: ConceptListSort;
}

export interface NeighbourhoodAttribute {
  key: string;
  name: string;
  /** The concept of the one additional role (a value type or built-in). */
  valueType: string | null;
  verbalizes: string[];
  multiplicity: 'ManyToOne' | 'OneToOne' | null;
  calculated: boolean;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
}

export interface NeighbourhoodFlag {
  key: string;
  name: string;
  verbalizes: string[];
  calculated: boolean;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
}

export interface NeighbourhoodConcept {
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  domain: string | null;
  summary: string | null;
  kindOf: string[];
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
  /** Datasets the concept's mapping reads (MAPS_TO). */
  sources: string[];
  calculated: boolean;
  linkCount: number;
  attributeCount: number;
  degree: number;
  /** Hops from the centre (0 for the centre). */
  depth: number;
  /** Owned attributes and flags (never returned as relationships). */
  attributes: NeighbourhoodAttribute[];
  flags: NeighbourhoodFlag[];
}

export interface NeighbourhoodRelationship {
  key: string;
  owner: string;
  name: string;
  kind: RelationshipKind;
  verbalizes: string[];
  multiplicity: 'ManyToOne' | 'OneToOne' | null;
  roles: SliceRoleView[];
  calculated: boolean;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
  /** Set when the centre inherits this link: the supertype that plays the role the centre plays. */
  inheritedFrom?: string;
}

export interface NeighbourhoodGroup {
  /** Pass as `?expand=` to get the members. */
  id: string;
  /** The concept the relationship fans out from. */
  around: string;
  /** The relationship key, or `*.<name>` when several relationships of that name are pooled. */
  relationshipKey: string;
  label: string;
  /** Distinct member concepts. */
  count: number;
}

/** `GET /business/concepts/:name/neighbourhood` */
export interface BusinessNeighbourhood {
  center: string;
  concepts: NeighbourhoodConcept[];
  relationships: NeighbourhoodRelationship[];
  groups: NeighbourhoodGroup[];
  /** True when concepts were left out to stay within `limit`. */
  truncated: boolean;
  /** Distinct concepts within `depth` of the centre, groups expanded and nothing cut (centre included). */
  total: number;
}

export interface NeighbourhoodQuery {
  depth?: number;
  limit?: number;
  expand?: string[];
}

/** One attribute of a concept as a card of the "every concept" view shows it (#512). */
export interface ConceptAttribute {
  name: string;
  /** The concept of the one additional role (a value type or built-in). */
  valueType: string | null;
  /** The concept's `identify_by` names this attribute. */
  identifier: boolean;
}

export interface ConceptAttributes {
  concept: string;
  /** Attributes the concept owns (the list slice's `attributeCount`). */
  total: number;
  /** At most 8: identifiers first, then the rest, each by name. */
  attributes: ConceptAttribute[];
}

/** One row of `GET /business/hierarchy`. */
export interface HierarchyRow {
  name: string;
  displayName: string | null;
  /** Direct subtypes. */
  children: number;
  /** Distinct transitive subtypes. */
  descendants: number;
  /** Declared supertypes (a concept with several appears under each). */
  parents: string[];
}

// ---------------------------------------------------------------------------
// Index
// ---------------------------------------------------------------------------

function byName(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la !== lb) return la < lb ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** An in-memory index of one ontology's projection, built once per version and cached. */
export class SliceIndex {
  readonly concepts: SliceConceptRow[];
  readonly relationships: SliceRelationshipRow[];
  readonly byName = new Map<string, SliceConceptRow>();
  /** Declared supertypes that are concepts of this ontology (deduplicated, self excluded). */
  readonly parents = new Map<string, string[]>();
  readonly children = new Map<string, string[]>();
  /** Link relationships each concept plays a role in. */
  readonly linksOf = new Map<string, SliceRelationshipRow[]>();
  /** Attributes and flags each concept owns. */
  readonly ownedOf = new Map<string, SliceRelationshipRow[]>();
  private readonly kindOfMemo = new Map<string, string[]>();
  private readonly descendantsMemo = new Map<string, number>();

  constructor(concepts: SliceConceptRow[], relationships: SliceRelationshipRow[]) {
    this.concepts = [...concepts].sort((a, b) => byName(a.name, b.name));
    this.relationships = [...relationships].sort((a, b) => byName(a.key, b.key));
    for (const c of this.concepts) this.byName.set(c.name, c);
    for (const c of this.concepts) {
      const parents = [...new Set(c.extends)].filter((p) => p !== c.name && this.byName.has(p));
      this.parents.set(c.name, parents);
      for (const p of parents) {
        const list = this.children.get(p) ?? [];
        list.push(c.name);
        this.children.set(p, list);
      }
    }
    for (const r of this.relationships) {
      if (r.kind === 'link') {
        for (const c of new Set(r.roles.map((x) => x.concept))) {
          if (!this.byName.has(c)) continue;
          const list = this.linksOf.get(c) ?? [];
          list.push(r);
          this.linksOf.set(c, list);
        }
      } else {
        const list = this.ownedOf.get(r.owner) ?? [];
        list.push(r);
        this.ownedOf.set(r.owner, list);
      }
    }
  }

  get entities(): SliceConceptRow[] {
    return this.concepts.filter((c) => c.type === 'entity');
  }

  /** Supertypes, nearest first, cycle-safe (same order as the concept detail's `kindOf`). */
  kindOf(name: string): string[] {
    const memo = this.kindOfMemo.get(name);
    if (memo) return memo;
    const out: string[] = [];
    const seen = new Set<string>([name]);
    const queue = [...(this.parents.get(name) ?? [])];
    while (queue.length > 0) {
      const n = queue.shift() as string;
      if (seen.has(n)) continue;
      seen.add(n);
      out.push(n);
      queue.push(...(this.parents.get(n) ?? []));
    }
    this.kindOfMemo.set(name, out);
    return out;
  }

  descendants(name: string): number {
    const memo = this.descendantsMemo.get(name);
    if (memo !== undefined) return memo;
    const seen = new Set<string>([name]);
    const stack = [...(this.children.get(name) ?? [])];
    let count = 0;
    while (stack.length > 0) {
      const n = stack.pop() as string;
      if (seen.has(n)) continue;
      seen.add(n);
      count += 1;
      stack.push(...(this.children.get(n) ?? []));
    }
    this.descendantsMemo.set(name, count);
    return count;
  }

  /** Declared entity concepts of a link, deduplicated, in role order. */
  participants(r: SliceRelationshipRow): string[] {
    return [...new Set(r.roles.map((x) => x.concept))].filter((c) => this.byName.get(c)?.type === 'entity');
  }
}

function domainOf(c: Pick<SliceConceptRow, 'domain'>): string {
  return c.domain ?? UNASSIGNED_DOMAIN;
}

function emptyStatus(): StatusCounts {
  return { mapped: 0, partial: 0, conflicting: 0, none: 0 };
}

// ---------------------------------------------------------------------------
// Attributes of many concepts (#512)
// ---------------------------------------------------------------------------

/**
 * The first attributes of one concept: identifiers first, then the rest, each
 * group by name, at most `cap`. `identifiers` is the concept's `identify_by`
 * (relationship names); a name that is not an owned attribute is ignored.
 */
export function pickAttributes(
  owned: ReadonlyArray<Pick<SliceRelationshipRow, 'name' | 'kind' | 'roles'>>,
  identifiers: Iterable<string> = [],
  cap: number = ATTRIBUTES_PER_CONCEPT,
): ConceptAttribute[] {
  const ids = new Set(identifiers);
  return owned
    .filter((r) => r.kind === 'attribute')
    .map((r) => ({
      name: r.name,
      valueType: r.roles.find((x) => x.position === 1)?.concept ?? null,
      identifier: ids.has(r.name),
    }))
    .sort((a, b) => (a.identifier === b.identifier ? byName(a.name, b.name) : a.identifier ? -1 : 1))
    .slice(0, Math.max(0, cap));
}

/**
 * Attributes of the named concepts, in the order asked. Duplicates collapse
 * and a name that is not a concept of the ontology is left out.
 * `identifiersOf` gives the `identify_by` of a concept.
 */
export function conceptAttributes(
  index: SliceIndex,
  names: readonly string[],
  identifiersOf: (concept: string) => Iterable<string> | undefined = () => undefined,
): ConceptAttributes[] {
  const out: ConceptAttributes[] = [];
  for (const name of new Set(names)) {
    const concept = index.byName.get(name);
    if (!concept) continue;
    out.push({
      concept: concept.name,
      total: concept.attributeCount,
      attributes: pickAttributes(index.ownedOf.get(concept.name) ?? [], identifiersOf(concept.name) ?? []),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Summary and overview
// ---------------------------------------------------------------------------

export function buildSummary(index: SliceIndex): BusinessSummary {
  const entities = index.entities;
  const status = emptyStatus();
  const domains = new Map<string, BusinessSummary['domains'][number]>();
  for (const c of entities) {
    const name = domainOf(c);
    const d = domains.get(name) ?? { name, concepts: 0, attention: { none: 0, partial: 0, conflicting: 0 } };
    d.concepts += 1;
    if (c.status) {
      status[c.status] += 1;
      if (c.status !== 'mapped') d.attention[c.status] += 1;
    }
    domains.set(name, d);
  }

  const pairs = new Map<string, { from: string; to: string; count: number }>();
  let attributes = 0;
  let links = 0;
  for (const r of index.relationships) {
    if (r.kind === 'attribute') attributes += 1;
    if (r.kind !== 'link') continue;
    links += 1;
    const ds = [...new Set(index.participants(r).map((c) => domainOf(index.byName.get(c)!)))].sort(byName);
    for (let i = 0; i < ds.length; i++) {
      for (let j = i + 1; j < ds.length; j++) {
        const key = `${ds[i]}\u0000${ds[j]}`;
        const entry = pairs.get(key) ?? { from: ds[i], to: ds[j], count: 0 };
        entry.count += 1;
        pairs.set(key, entry);
      }
    }
  }

  return {
    concepts: entities.length,
    valueTypes: index.concepts.length - entities.length,
    attributes,
    links,
    domains: sortDomains([...domains.values()]),
    domainLinks: [...pairs.values()].sort((a, b) => b.count - a.count || byName(a.from, b.from) || byName(a.to, b.to)),
    status,
    notConnected: entities.filter((c) => c.degree === 0).length,
    calculated: index.concepts.filter((c) => c.calculated).length,
  };
}

function sortDomains<T extends { name: string; concepts: number }>(list: T[]): T[] {
  return list.sort((a, b) => b.concepts - a.concepts || byName(a.name, b.name));
}

export function buildOverview(index: SliceIndex): BusinessOverview {
  const entities = index.entities;
  const domainCounts = new Map<string, number>();
  for (const c of entities) domainCounts.set(domainOf(c), (domainCounts.get(domainOf(c)) ?? 0) + 1);
  const domains = sortDomains([...domainCounts.entries()].map(([name, concepts]) => ({ name, concepts }))).map((d) => d.name);
  const domainIndex = new Map(domains.map((d, i) => [d, i]));
  const position = new Map(entities.map((c, i) => [c.name, i]));

  const seen = new Set<string>();
  const pairs: Array<[number, number]> = [];
  for (const r of index.relationships) {
    if (r.kind !== 'link') continue;
    const ids = index.participants(r).map((c) => position.get(c)!).sort((a, b) => a - b);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = `${ids[i]}:${ids[j]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push([ids[i], ids[j]]);
      }
    }
  }
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  return {
    names: entities.map((c) => c.name),
    domain: entities.map((c) => domainIndex.get(domainOf(c))!),
    degree: entities.map((c) => c.degree),
    status: entities.map((c) => (c.status ? OVERVIEW_STATUS_CODES[c.status] : OVERVIEW_NO_STATUS)),
    domains,
    links: pairs.flat(),
  };
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

function listRow(index: SliceIndex, c: SliceConceptRow): ConceptListRow {
  return {
    name: c.name,
    type: c.type,
    displayName: c.displayName,
    domain: c.domain,
    kindOf: index.kindOf(c.name),
    summary: c.summary,
    linkCount: c.linkCount,
    attributeCount: c.attributeCount,
    degree: c.degree,
    status: c.status,
    statusReason: c.statusReason,
    calculated: c.calculated,
  };
}

/** 0 when `q` is a prefix of the name, display name or a synonym, 1 when contained, -1 otherwise. */
function matchRank(c: SliceConceptRow, q: string): number {
  const texts = [c.name, c.displayName ?? '', ...c.synonyms].map((t) => t.toLowerCase());
  if (texts.some((t) => t.startsWith(q))) return 0;
  if (texts.some((t) => t.includes(q))) return 1;
  return -1;
}

export function listConcepts(index: SliceIndex, query: ConceptListQuery): ConceptListPage {
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const pageSize = Math.min(LIST_MAX_PAGE_SIZE, Math.max(1, Math.floor(query.pageSize ?? LIST_DEFAULT_PAGE_SIZE)));
  const q = query.q?.trim().toLowerCase() ?? '';
  const ranks = new Map<string, number>();

  const rows = index.concepts.filter((c) => {
    if (query.type && c.type !== query.type) return false;
    if (query.domain !== undefined && domainOf(c) !== query.domain) return false;
    if (query.status && query.status.length > 0 && (!c.status || !query.status.includes(c.status))) return false;
    if (query.calculated !== undefined && c.calculated !== query.calculated) return false;
    // "Connected" applies to entity concepts: a value type is never a card.
    if (query.connected !== undefined && (c.type !== 'entity' || (c.degree > 0) !== query.connected)) return false;
    if (query.kindOf && !index.kindOf(c.name).includes(query.kindOf)) return false;
    if (q) {
      const rank = matchRank(c, q);
      if (rank < 0) return false;
      ranks.set(c.name, rank);
    }
    return true;
  });

  const sort = query.sort ?? 'name';
  rows.sort((a, b) => {
    if (sort === 'degree' && a.degree !== b.degree) return b.degree - a.degree;
    if (sort === 'attributes' && a.attributeCount !== b.attributeCount) return b.attributeCount - a.attributeCount;
    if (sort === 'name' && q) {
      const d = (ranks.get(a.name) ?? 1) - (ranks.get(b.name) ?? 1);
      if (d !== 0) return d;
    }
    return byName(a.name, b.name);
  });

  const total = rows.length;
  return {
    items: rows.slice((page - 1) * pageSize, page * pageSize).map((c) => listRow(index, c)),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

// ---------------------------------------------------------------------------
// Hierarchy
// ---------------------------------------------------------------------------

/**
 * Children of `parent` in the "kind of" hierarchy, or the entity concepts
 * without a declared supertype when `parent` is omitted. Name order, at most
 * `limit` rows; `total` is the count before the cap.
 */
export function hierarchy(
  index: SliceIndex,
  parent: string | undefined,
  limit = HIERARCHY_DEFAULT_LIMIT,
): { rows: HierarchyRow[]; total: number } {
  const names = parent
    ? [...(index.children.get(parent) ?? [])].sort(byName)
    : index.entities.filter((c) => (index.parents.get(c.name) ?? []).length === 0).map((c) => c.name);
  const rows = names.slice(0, limit).map((name) => ({
    name,
    displayName: index.byName.get(name)?.displayName ?? null,
    children: (index.children.get(name) ?? []).length,
    descendants: index.descendants(name),
    parents: index.parents.get(name) ?? [],
  }));
  return { rows, total: names.length };
}

// ---------------------------------------------------------------------------
// Neighbourhood
// ---------------------------------------------------------------------------

function humanize(s: string): string {
  return s.replace(/_+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
}

export function groupId(around: string, relationshipName: string, position: number): string {
  return `g:${around}:${relationshipName}:${position}`;
}

interface Bucket {
  id: string;
  name: string;
  position: number;
  keys: Set<string>;
  members: Set<string>;
}

/** A link the concept takes part in, directly or inherited from a supertype (centre only). */
interface Traversal {
  rel: SliceRelationshipRow;
  /** The concept whose role is played (the concept itself, or a supertype). */
  as: string;
}

function traversals(index: SliceIndex, name: string, withInherited: boolean): Traversal[] {
  const out: Traversal[] = (index.linksOf.get(name) ?? []).map((rel) => ({ rel, as: name }));
  if (!withInherited) return out;
  const direct = new Set(out.map((t) => t.rel.key));
  for (const sup of index.kindOf(name)) {
    for (const rel of index.linksOf.get(sup) ?? []) {
      if (direct.has(rel.key)) continue;
      direct.add(rel.key);
      out.push({ rel, as: sup });
    }
  }
  return out;
}

/** Relationships of `around`, bucketed by relationship name and the position `around` plays. */
function bucketsOf(index: SliceIndex, around: string, withInherited: boolean): Bucket[] {
  const buckets = new Map<string, Bucket>();
  for (const { rel, as } of traversals(index, around, withInherited)) {
    const position = Math.min(...rel.roles.filter((r) => r.concept === as).map((r) => r.position));
    const id = groupId(around, rel.name, position);
    const b = buckets.get(id) ?? { id, name: rel.name, position, keys: new Set(), members: new Set() };
    b.keys.add(rel.key);
    for (const c of index.participants(rel)) if (c !== around && c !== as) b.members.add(c);
    buckets.set(id, b);
  }
  return [...buckets.values()].sort((a, b) => byName(a.id, b.id));
}

function neighbourhoodConcept(index: SliceIndex, c: SliceConceptRow, depth: number): NeighbourhoodConcept {
  const owned = index.ownedOf.get(c.name) ?? [];
  return {
    name: c.name,
    type: c.type,
    displayName: c.displayName,
    domain: c.domain,
    summary: c.summary,
    kindOf: index.kindOf(c.name),
    status: c.status,
    statusReason: c.statusReason,
    sources: c.sources,
    calculated: c.calculated,
    linkCount: c.linkCount,
    attributeCount: c.attributeCount,
    degree: c.degree,
    depth,
    attributes: owned
      .filter((r) => r.kind === 'attribute')
      .map((r) => ({
        key: r.key,
        name: r.name,
        valueType: r.roles.find((x) => x.position === 1)?.concept ?? null,
        verbalizes: r.verbalizes,
        multiplicity: r.multiplicity,
        calculated: r.calculated,
        status: r.status,
        statusReason: r.statusReason,
      })),
    flags: owned
      .filter((r) => r.kind === 'flag')
      .map((r) => ({
        key: r.key,
        name: r.name,
        verbalizes: r.verbalizes,
        calculated: r.calculated,
        status: r.status,
        statusReason: r.statusReason,
      })),
  };
}

function relationshipView(index: SliceIndex, r: SliceRelationshipRow, inheritedFrom?: string): NeighbourhoodRelationship {
  return {
    key: r.key,
    owner: r.owner,
    name: r.name,
    kind: r.kind,
    verbalizes: r.verbalizes,
    multiplicity: r.multiplicity,
    roles: r.roles.map((role) => ({
      ...role,
      valueType: index.byName.get(role.concept)?.type === 'value' || VALUE_BUILT_INS.has(role.concept),
    })),
    calculated: r.calculated,
    status: r.status,
    statusReason: r.statusReason,
    ...(inheritedFrom ? { inheritedFrom } : {}),
  };
}

/**
 * Concepts and link relationships within `depth` hops of `center`, at most
 * `limit` concepts (the centre included), nearest and most connected first.
 *
 * - A bucket of relationships of `around` (same relationship name, same role
 *   played by `around`) with more than 12 other concepts collapses into a
 *   group entry; `expand` lists group ids to open.
 * - The centre also walks the links of its supertypes; those come back with
 *   `inheritedFrom`.
 * - A link is returned when two of its concepts are in the slice (or it is a
 *   loop on a concept in the slice), so links among neighbours are drawn too.
 *
 * Returns null when the centre is not a concept of the ontology.
 */
export function neighbourhood(index: SliceIndex, center: string, query: NeighbourhoodQuery = {}): BusinessNeighbourhood | null {
  const root = index.byName.get(center);
  if (!root) return null;
  const depth = Math.min(NEIGHBOURHOOD_MAX_DEPTH, Math.max(1, Math.floor(query.depth ?? 1)));
  const limit = Math.min(NEIGHBOURHOOD_MAX_LIMIT, Math.max(1, Math.floor(query.limit ?? NEIGHBOURHOOD_DEFAULT_LIMIT)));
  const expand = new Set(query.expand ?? []);
  const rank = (a: string, b: string) => (index.byName.get(b)!.degree - index.byName.get(a)!.degree) || byName(a, b);

  const selected = new Map<string, number>([[center, 0]]);
  const groups: NeighbourhoodGroup[] = [];
  const groupIds = new Set<string>();
  let truncated = false;
  let frontier = [center];
  for (let d = 1; d <= depth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const around of frontier) {
      for (const bucket of bucketsOf(index, around, around === center)) {
        const members = [...bucket.members].sort(rank);
        if (members.length > GROUP_THRESHOLD && !expand.has(bucket.id)) {
          if (!groupIds.has(bucket.id)) {
            groupIds.add(bucket.id);
            groups.push({
              id: bucket.id,
              around,
              relationshipKey: bucket.keys.size === 1 ? [...bucket.keys][0] : `*.${bucket.name}`,
              label: `${members.length} concepts · ${humanize(bucket.name)}`,
              count: members.length,
            });
          }
          continue;
        }
        for (const m of members) {
          if (selected.has(m)) continue;
          if (selected.size >= limit) {
            truncated = true;
            continue;
          }
          selected.set(m, d);
          next.push(m);
        }
      }
    }
    frontier = next.sort(rank);
  }

  // Links among the selected concepts; inherited ones of the centre with `inheritedFrom`.
  const relationships: NeighbourhoodRelationship[] = [];
  const included = new Set<string>();
  for (const name of selected.keys()) {
    for (const rel of index.linksOf.get(name) ?? []) {
      if (included.has(rel.key)) continue;
      const parts = index.participants(rel);
      const present = parts.filter((c) => selected.has(c)).length;
      const isLoop = parts.length === 1 && rel.roles.filter((r) => r.concept === parts[0]).length >= 2;
      if (present >= 2 || (isLoop && present === 1)) {
        included.add(rel.key);
        relationships.push(relationshipView(index, rel));
      }
    }
  }
  for (const { rel, as } of traversals(index, center, true)) {
    if (as === center || included.has(rel.key)) continue;
    if (index.participants(rel).some((c) => c !== as && c !== center && selected.has(c)) || rel.roles.filter((r) => r.concept === as).length >= 2) {
      included.add(rel.key);
      relationships.push(relationshipView(index, rel, as));
    }
  }
  relationships.sort((a, b) => byName(a.key, b.key));

  const concepts = [...selected.entries()]
    .sort((a, b) => a[1] - b[1] || (a[1] === 0 ? 0 : rank(a[0], b[0])))
    .map(([name, d]) => neighbourhoodConcept(index, index.byName.get(name)!, d));

  return { center, concepts, relationships, groups, truncated, total: reachable(index, center, depth) };
}

/** Distinct concepts within `depth` hops, nothing collapsed or cut (centre included). */
function reachable(index: SliceIndex, center: string, depth: number): number {
  const seen = new Set<string>([center]);
  let frontier = [center];
  for (let d = 1; d <= depth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const around of frontier) {
      for (const { rel } of traversals(index, around, around === center)) {
        for (const c of index.participants(rel)) {
          if (seen.has(c)) continue;
          seen.add(c);
          next.push(c);
        }
      }
    }
    frontier = next;
  }
  return seen.size;
}
