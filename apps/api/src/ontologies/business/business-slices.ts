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
import { totalPagesOf } from '../../common/utils/paging';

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
/** Most bytes of one slice, below the 300 KB of epic #202 with room for the response envelope. */
export const SLICE_MAX_BYTES = 290 * 1024;
/** Bytes the links of the overview always get, however long the list of names is. */
export const OVERVIEW_MIN_LINK_BYTES = 60 * 1024;
/** Rows handled between two pauses while the index is built (`SliceIndex.build`). */
export const INDEX_CHUNK_ROWS = 2000;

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

/** True counts of the projection, counted by query: they do not depend on what was loaded. */
export interface LayerCounts {
  entities: number;
  valueTypes: number;
  attributes: number;
  links: number;
  flags: number;
}

// ---------------------------------------------------------------------------
// Response shapes
// ---------------------------------------------------------------------------

/** True size of a layer above the safety limit of the slices (#699). */
export interface LayerTotals {
  /** Entity concepts and value types. */
  concepts: number;
  entityConcepts: number;
  relationships: number;
}

/**
 * On every slice when the layer is above the safety limit, so the slice was
 * cut from part of it: entity concepts and links are loaded first. Both
 * fields are absent otherwise. Not the `truncated` of a neighbourhood, which
 * says that its own `limit` left concepts out.
 */
export interface LayerNotice {
  layerTruncated?: true;
  layerTotals?: LayerTotals;
}

export interface StatusCounts {
  mapped: number;
  partial: number;
  conflicting: number;
  none: number;
}

/** `GET /business/summary` */
export interface BusinessSummary extends LayerNotice {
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
export interface BusinessOverview extends LayerNotice {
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
  /** Set when pairs were left out to keep the response within its size; every linked concept keeps some. */
  linksTruncated?: true;
  /** Linked pairs before the cut (with `linksTruncated`). */
  linkTotal?: number;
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

export interface ConceptListPage extends LayerNotice {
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
export interface BusinessNeighbourhood extends LayerNotice {
  center: string;
  concepts: NeighbourhoodConcept[];
  relationships: NeighbourhoodRelationship[];
  groups: NeighbourhoodGroup[];
  /** True when concepts were left out to stay within `limit`. */
  truncated: boolean;
  /** Distinct concepts within `depth` of the centre, groups expanded and nothing cut (centre included). */
  total: number;
  /**
   * Set when attributes were left out to keep the response within its size:
   * each concept has its first ones by name, `attributeCount` is the full count.
   */
  attributesTruncated?: true;
  /** Set when links were left out as well, once no attribute was left to drop; every concept keeps some. */
  relationshipsTruncated?: true;
  /** Links among the concepts of the slice before the cut (with `relationshipsTruncated`). */
  relationshipTotal?: number;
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

/** Shared by every concept without supertypes, sources or synonyms: most value types. */
export const NO_STRINGS: string[] = Object.freeze([]) as unknown as string[];

function push<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** An in-memory index of one ontology's projection, built once per version and cached. */
export class SliceIndex {
  /** Name order. */
  concepts: SliceConceptRow[] = [];
  /** Entity concepts, name order. */
  readonly entities: SliceConceptRow[] = [];
  /** In the order given: only the lists per concept are sorted. */
  readonly relationships: readonly SliceRelationshipRow[];
  readonly byName = new Map<string, SliceConceptRow>();
  /** Declared supertypes that are concepts of this ontology (deduplicated, self excluded); no entry without one. */
  readonly parents = new Map<string, string[]>();
  readonly children = new Map<string, string[]>();
  /** Link relationships each concept plays a role in, in key order. */
  readonly linksOf = new Map<string, SliceRelationshipRow[]>();
  /** Attributes and flags each concept owns, in key order. */
  readonly ownedOf = new Map<string, SliceRelationshipRow[]>();
  /** Spread into every slice; empty unless the layer is above the safety limit. */
  readonly notice: LayerNotice;
  private readonly kindOfMemo = new Map<string, string[]>();
  private readonly descendantsMemo = new Map<string, number>();

  /**
   * Builds the whole index at once. `cutFrom` is given when the rows are only
   * part of the layer: its true counts. `deferred` is for `build`, which runs
   * the steps itself.
   */
  constructor(
    concepts: SliceConceptRow[],
    relationships: SliceRelationshipRow[],
    readonly cutFrom?: LayerCounts,
    deferred = false,
  ) {
    this.relationships = relationships;
    this.notice = cutFrom
      ? {
          layerTruncated: true,
          layerTotals: {
            concepts: cutFrom.entities + cutFrom.valueTypes,
            entityConcepts: cutFrom.entities,
            relationships: cutFrom.attributes + cutFrom.links + cutFrom.flags,
          },
        }
      : {};
    if (!deferred) for (const _ of this.steps(concepts)) void _;
  }

  /** The same index, built in steps with `pause` awaited between them, so a large layer does not block the process. */
  static async build(
    concepts: SliceConceptRow[],
    relationships: SliceRelationshipRow[],
    cutFrom: LayerCounts | undefined,
    pause: () => Promise<unknown>,
  ): Promise<SliceIndex> {
    const index = new SliceIndex(concepts, relationships, cutFrom, true);
    for (const _ of index.steps(concepts)) {
      void _;
      await pause();
    }
    return index;
  }

  /** The work of building the index; yields after every INDEX_CHUNK_ROWS rows. */
  private *steps(concepts: SliceConceptRow[]): Generator<void> {
    let done = 0;
    const due = () => (done += 1) % INDEX_CHUNK_ROWS === 0;

    // Lower-cased once per name, not once per comparison.
    this.concepts = concepts
      .map((c) => ({ c, lower: c.name.toLowerCase() }))
      .sort((a, b) => (a.lower !== b.lower ? (a.lower < b.lower ? -1 : 1) : a.c.name < b.c.name ? -1 : a.c.name > b.c.name ? 1 : 0))
      .map((x) => x.c);
    yield;
    for (const c of this.concepts) {
      this.byName.set(c.name, c);
      if (c.type === 'entity') this.entities.push(c);
      if (due()) yield;
    }
    for (const c of this.concepts) {
      if (due()) yield;
      if (c.extends.length === 0) continue;
      const parents = [...new Set(c.extends)].filter((p) => p !== c.name && this.byName.has(p));
      if (parents.length === 0) continue;
      this.parents.set(c.name, parents);
      for (const p of parents) push(this.children, p, c.name);
    }
    for (const r of this.relationships) {
      if (due()) yield;
      if (r.kind === 'link') {
        for (const c of new Set(r.roles.map((x) => x.concept))) if (this.byName.has(c)) push(this.linksOf, c, r);
      } else {
        push(this.ownedOf, r.owner, r);
      }
    }
    for (const lists of [this.linksOf, this.ownedOf]) {
      for (const list of lists.values()) {
        list.sort((a, b) => byName(a.key, b.key));
        if (due()) yield;
      }
    }
  }

  /** Supertypes, nearest first, cycle-safe (same order as the concept detail's `kindOf`). */
  kindOf(name: string): string[] {
    if (!this.parents.has(name)) return NO_STRINGS;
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

/** The summary with every listed domain that no entity concept is in, with no concepts, after the others (#1291). */
export function withListedSummaryDomains(summary: BusinessSummary, listed: readonly string[]): BusinessSummary {
  const present = new Set(summary.domains.map((d) => d.name.toLowerCase()));
  const empty = listed.filter((name) => !present.has(name.toLowerCase())).sort(byName);
  if (empty.length === 0) return summary;
  const domains = empty.map((name) => ({ name, concepts: 0, attention: { none: 0, partial: 0, conflicting: 0 } }));
  return { ...summary, domains: [...summary.domains, ...domains] };
}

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

  const whole = index.cutFrom;
  return {
    // Of a layer above the safety limit: the true counts, not those of the loaded part.
    concepts: whole?.entities ?? entities.length,
    valueTypes: whole?.valueTypes ?? index.concepts.length - entities.length,
    attributes: whole?.attributes ?? attributes,
    links: whole?.links ?? links,
    domains: sortDomains([...domains.values()]),
    domainLinks: [...pairs.values()].sort((a, b) => b.count - a.count || byName(a.from, b.from) || byName(a.to, b.to)),
    status,
    notConnected: entities.filter((c) => c.degree === 0).length,
    calculated: index.concepts.filter((c) => c.calculated).length,
    ...index.notice,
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

  // A pair as one number (from * count + to): cheap to deduplicate and sort.
  const seen = new Set<number>();
  for (const r of index.relationships) {
    if (r.kind !== 'link') continue;
    const ids = index.participants(r).map((c) => position.get(c)!).sort((a, b) => a - b);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) seen.add(ids[i] * entities.length + ids[j]);
    }
  }
  let pairs = [...Float64Array.from(seen).sort()].map((k): [number, number] => [Math.floor(k / entities.length), k % entities.length]);

  const base = {
    names: entities.map((c) => c.name),
    domain: entities.map((c) => domainIndex.get(domainOf(c))!),
    degree: entities.map((c) => c.degree),
    status: entities.map((c) => (c.status ? OVERVIEW_STATUS_CODES[c.status] : OVERVIEW_NO_STATUS)),
    domains,
  };
  const linkTotal = pairs.length;
  // Two indices and their commas.
  const pairBytes = ([a, b]: [number, number]) => String(a).length + String(b).length + 2;
  pairs = fitLinks(pairs, (p) => p, pairBytes, Math.max(OVERVIEW_MIN_LINK_BYTES, SLICE_MAX_BYTES - jsonBytes(base)));
  return {
    ...base,
    links: pairs.flat(),
    ...(pairs.length < linkTotal ? { linksTruncated: true as const, linkTotal } : {}),
    ...index.notice,
  };
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/**
 * The links that fit in `maxBytes`, in the order given (the same array when
 * all do). When some must go, the first link of every concept is kept before
 * the second of any, and so on: the most connected concepts lose links, and
 * none looks unconnected because of the cut.
 */
export function fitLinks<T>(links: T[], endsOf: (link: T) => ReadonlyArray<string | number>, bytesOf: (link: T) => number, maxBytes: number): T[] {
  const sizes = links.map(bytesOf);
  if (sizes.reduce((sum, n) => sum + n, 0) <= maxBytes) return links;
  const count = new Map<string | number, number>();
  const ranked = links
    .map((link, at) => {
      let rank = Infinity;
      for (const end of new Set(endsOf(link))) {
        const nth = (count.get(end) ?? 0) + 1;
        count.set(end, nth);
        rank = Math.min(rank, nth);
      }
      return { at, rank };
    })
    .sort((a, b) => a.rank - b.rank || a.at - b.at);
  let left = maxBytes;
  const kept: number[] = [];
  for (const { at } of ranked) {
    left -= sizes[at];
    if (left < 0) break;
    kept.push(at);
  }
  return kept.sort((a, b) => a - b).map((at) => links[at]);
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

  // index.concepts is in name order and the sort is stable: ties stay by name.
  const sort = query.sort ?? 'name';
  rows.sort((a, b) => {
    if (sort === 'degree' && a.degree !== b.degree) return b.degree - a.degree;
    if (sort === 'attributes' && a.attributeCount !== b.attributeCount) return b.attributeCount - a.attributeCount;
    if (sort === 'name' && q) {
      const d = (ranks.get(a.name) ?? 1) - (ranks.get(b.name) ?? 1);
      if (d !== 0) return d;
    }
    return 0;
  });

  const total = rows.length;
  return {
    items: rows.slice((page - 1) * pageSize, page * pageSize).map((c) => listRow(index, c)),
    total,
    page,
    pageSize,
    totalPages: totalPagesOf(total, pageSize),
    ...index.notice,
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

  const slice: BusinessNeighbourhood = {
    center,
    concepts: [...selected.entries()]
      .sort((a, b) => a[1] - b[1] || (a[1] === 0 ? 0 : rank(a[0], b[0])))
      .map(([name, d]) => neighbourhoodConcept(index, index.byName.get(name)!, d)),
    relationships,
    groups,
    truncated,
    total: reachable(index, center, depth),
    ...index.notice,
  };
  return fitNeighbourhood(slice, SLICE_MAX_BYTES);
}

/**
 * Keep a neighbourhood within `maxBytes`: every concept keeps the same number
 * of its first attributes, the largest that fits, and links go only when that
 * is not enough. A seeded concept has one attribute per column, so 150
 * concepts can hold thousands (#699).
 */
export function fitNeighbourhood(slice: BusinessNeighbourhood, maxBytes: number): BusinessNeighbourhood {
  let excess = jsonBytes(slice) - maxBytes;
  if (excess <= 0) return slice;
  const sizes = slice.concepts.map((c) => c.attributes.map((a) => jsonBytes(a) + 1));
  let cap = Math.max(0, ...sizes.map((s) => s.length));
  while (excess > 0 && cap > 0) {
    cap -= 1;
    for (const s of sizes) excess -= s[cap] ?? 0;
  }
  const fitted: BusinessNeighbourhood = { ...slice };
  if (sizes.some((s) => s.length > cap)) {
    fitted.concepts = slice.concepts.map((c) => (c.attributes.length > cap ? { ...c, attributes: c.attributes.slice(0, cap) } : c));
    fitted.attributesTruncated = true;
  }
  if (excess > 0) {
    const bytesOf = (r: NeighbourhoodRelationship) => jsonBytes(r) + 1;
    const all = slice.relationships.reduce((sum, r) => sum + bytesOf(r), 0);
    fitted.relationships = fitLinks(slice.relationships, (r) => r.roles.map((x) => x.concept), bytesOf, all - excess);
    fitted.relationshipsTruncated = true;
    fitted.relationshipTotal = slice.relationships.length;
  }
  return fitted;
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
