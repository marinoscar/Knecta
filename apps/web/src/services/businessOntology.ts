// Business ontology API (epic #202): types and calls of the business layer
// endpoints under /api/ontologies/:id/business. Every business read or write
// of the web app goes through this one module, so the client follows the API
// in one place. Calls use the shared `api` client (web JWT, envelope unwrapped).
//
// Shapes: BO.4 (#206) `GET /business`, `GET /business/concepts/:name`;
// BO.5 (#207) `POST /business/seed`; BO.6 (#208) status on concepts and
// relationships; BO.7 (#209) the slice endpoints; BO.8 (#210) search.
import { saveBlob } from '../utils/saveBlob';
import { api, ApiError } from './api';
import { accessSentence, isTooManyRequests } from './errorCodes';
import { readBody } from './http';

const enc = encodeURIComponent;

/** Data status of a concept, an attribute or a link (epic 4.5). Calculated ones have none (null). */
export type MappingStatus = 'mapped' | 'partial' | 'conflicting' | 'none';

export const MAPPING_STATUSES: MappingStatus[] = ['mapped', 'partial', 'conflicting', 'none'];

/** Reason codes of a status (BO.6). */
export type MappingStatusReason =
  | 'no_object_mapping'
  | 'no_link_mapping'
  | 'unmapped_members'
  | 'unknown_dataset'
  | 'unknown_field'
  | 'several_sources';

export type RelationshipKind = 'attribute' | 'flag' | 'link';
export type Multiplicity = 'ManyToOne' | 'OneToOne' | null;

// --- GET /business (BO.4) ----------------------------------------------------

export interface BusinessModelSummary {
  ontologyId: string;
  /** False until the first write or the seed creates the record. */
  exists: boolean;
  name: string;
  description: string | null;
  specVersion: string;
  /** Layer version, incremented on every write; 0 before the first. */
  version: number;
  counts: {
    concepts: number;
    entityTypes: number;
    valueTypes: number;
    relationships: number;
    mappings: number; domains?: number;
  };
  updatedAt: string | null;
}

// --- GET /business/concepts/:name (BO.4, status from BO.6) --------------------

export interface ConceptRelationshipView {
  key: string;
  name: string;
  kind: RelationshipKind;
  /** Concepts of the additional roles, in order. */
  concepts: string[];
  verbalizes: string[];
  multiplicity: Multiplicity;
  calculated: boolean;
  status?: MappingStatus | null;
  statusReason?: MappingStatusReason | null;
}

export interface ConceptDetail {
  name: string;
  type: 'EntityType' | 'ValueType';
  /** Concept version; send it as If-Match on PUT. */
  version: number;
  origin: 'seeded' | 'user' | 'import';
  reviewStatus: 'draft' | 'reviewed';
  displayName: string | null;
  domain: string | null;
  synonyms: string[];
  calculated: boolean;
  /** The concept in the Ossie shape. */
  document: Record<string, unknown>;
  attributes: ConceptRelationshipView[];
  links: ConceptRelationshipView[];
  flags: ConceptRelationshipView[];
  rules: string[];
  kindOf: string[];
  subtypes: string[];
  inherited: Array<ConceptRelationshipView & { owner: string }>;
  referencedBy: string[];
  hasMapping: boolean;
  updatedAt: string;
  /** BO.6 */
  status?: MappingStatus | null;
  statusReason?: MappingStatusReason | null;
  /** Every reason that applies, most important first (BO.6). */
  statusReasons?: MappingStatusReason[];
  /** Datasets the mapping reads (`known: false` when the semantic model lacks one). */
  sources?: MappedSource[];
}

/** A dataset a concept mapping reads (BO.6). */
export interface MappedSource {
  dataset: string;
  /** `object` or the relationship names that read it. */
  via: string[];
  known: boolean;
}

// --- GET /business/concepts/:name/mapping (BO.4) --------------------------------

export interface ReferentMapping {
  relationship: string;
  expression?: string;
  referent_mappings?: ReferentMapping[];
}

export interface ObjectMapping {
  concept?: string;
  expression?: string;
  referent_mappings?: ReferentMapping[];
}

export interface LinkMapping {
  relationship?: string;
  object_mapping: ObjectMapping;
  children?: LinkMapping[];
}

/** One Ossie concept mapping. */
export interface ConceptMapping {
  concept: string;
  object_mappings?: ObjectMapping[];
  link_mappings?: LinkMapping[];
}

export interface ConceptMappingResponse {
  concept: string;
  version: number;
  /** Null when the concept has no mapping. */
  mapping: ConceptMapping | null;
}

// --- Layers above the safety limit (#699) ---------------------------------------

/** True size of a business layer above the safety limit of the slices. */
export interface LayerTotals {
  /** Entity concepts and value types. */
  concepts: number;
  entityConcepts: number;
  relationships: number;
}

/**
 * On every slice of a layer above the safety limit, and absent otherwise: the
 * slice was cut from the part that is loaded (entity concepts and links
 * first), so its lists and totals cover that part only. Not the `truncated`
 * of a neighbourhood, which is about its `limit`.
 */
export interface LayerSlice {
  layerTruncated?: true;
  layerTotals?: LayerTotals;
}

// --- GET /business/summary (BO.7) ---------------------------------------------

export interface BusinessSummary extends LayerSlice {
  /** Entity concepts. */
  concepts: number;
  valueTypes: number;
  attributes: number;
  links: number;
  /** Concepts without a domain are counted under "Unassigned". */
  domains: Array<{ name: string; concepts: number; attention: { none: number; partial: number; conflicting: number } }>;
  /** Links between two different domains, counted once per pair. */
  domainLinks: Array<{ from: string; to: string; count: number }>;
  status: Record<MappingStatus, number>;
  /** Entity concepts with no link to another concept (the "Not connected" filter of Browse). */
  notConnected: number;
  calculated: number;
}

// --- GET /business/overview (BO.7) --------------------------------------------

export interface BusinessOverview extends LayerSlice {
  names: string[];
  /** Index into `domains`, per concept. */
  domain: number[];
  degree: number[];
  /** A code of OVERVIEW_STATUSES per concept; -1 without status (calculated). */
  status: number[];
  /** Domain names, in summary order. */
  domains: string[];
  /** Flat index pairs into `names`: [a0, b0, a1, b1, ...]. */
  links: number[];
  /** Pairs were left out to keep the response within its size; `linkTotal` is their number before the cut. */
  linksTruncated?: true;
  linkTotal?: number;
}

/** `overview.status` codes: the index is the code (0 none, 1 partial, 2 conflicting, 3 mapped). */
export const OVERVIEW_STATUSES: MappingStatus[] = ['none', 'partial', 'conflicting', 'mapped'];

/** The status of an `overview.status` code; null for -1 (or an unknown code). */
export function overviewStatus(code: number): MappingStatus | null {
  return OVERVIEW_STATUSES[code] ?? null;
}

// --- GET /business/attributes (#512) --------------------------------------------

/** Most concept names one `attributes` request may carry. */
export const ATTRIBUTES_MAX_CONCEPTS = 100;

/** One attribute as a card of the "every concept" view shows it. */
export interface ConceptAttribute {
  name: string;
  /** The value type (or built-in) of the attribute; null when it has none. */
  valueType: string | null;
  /** The concept is identified by this attribute. */
  identifier: boolean;
}

export interface ConceptAttributes {
  concept: string;
  /** Attributes the concept owns. */
  total: number;
  /** At most 8: identifiers first, then the rest by name. */
  attributes: ConceptAttribute[];
}

export interface ConceptAttributesResponse extends LayerSlice {
  /** In the order asked; a name that is not a concept is left out. */
  items: ConceptAttributes[];
  layerVersion: number;
}

// --- GET /business/concepts (BO.7) ---------------------------------------------

export interface ConceptListRow {
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  domain: string | null;
  /** Supertypes, nearest first (transitive). */
  kindOf: string[];
  /** First 160 characters of the description. */
  summary: string | null;
  linkCount: number;
  attributeCount: number;
  /** Links plus "kind of" edges: how connected the concept is. */
  degree: number;
  status: MappingStatus | null;
  statusReason: MappingStatusReason | null;
  calculated: boolean;
  /** Not in the BO.7 row; shown by the Glossary when the API returns it. */
  synonyms?: string[];
}

export interface ConceptListQuery {
  page?: number;
  pageSize?: number;
  /** Prefix or contains, case-insensitive, on name, display name and synonyms. */
  q?: string;
  /** A domain name; `Unassigned` matches concepts without one. */
  domain?: string;
  /** One status or several (sent comma-separated). */
  status?: MappingStatus | MappingStatus[];
  kindOf?: string;
  calculated?: boolean;
  connected?: boolean;
  type?: 'entity' | 'value';
  sort?: 'name' | 'degree' | 'attributes';
}

export interface ConceptListPage extends LayerSlice {
  items: ConceptListRow[];
  /** Matches; of the loaded part only when `layerTruncated`. */
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

// --- GET /business/concepts/:name/neighbourhood (BO.7) --------------------------

/** A relationship with one additional role inside a concept: an attribute or a flag. */
export interface NeighbourhoodMember {
  key: string;
  name: string;
  verbalizes: string[];
  /** The value type of an attribute; absent for a flag. */
  concept?: string;
  multiplicity?: Multiplicity;
  calculated?: boolean;
  status?: MappingStatus | null;
}

export interface NeighbourhoodConcept extends Omit<ConceptListRow, 'type' | 'degree' | 'statusReason'> {
  type?: 'entity' | 'value';
  degree?: number;
  statusReason?: MappingStatusReason | null;
  /** Hops from the centre (0 for the centre). */
  depth?: number;
  /** Flags (relationships with no additional role), shown as chips on the card. */
  flags?: NeighbourhoodMember[];
  /** Attributes, shown inside the card (BO.10 lists them in the drawer). */
  attributes?: NeighbourhoodMember[];
  /**
   * Datasets of the semantic model its mapping draws on (Mapping view and KPIs).
   * Not in the BO.7 table; optional until the API returns it.
   */
  sources?: string[];
}

export interface NeighbourhoodRole {
  concept: string;
  roleName: string | null;
  /** 0 for the owning concept. */
  position: number;
  /** True when the role is played by a value type (drawn inside the pill, not as a card). */
  valueType?: boolean;
}

export interface NeighbourhoodRelationship {
  /** `Concept.relationship` */
  key: string;
  kind: RelationshipKind;
  verbalizes: string[];
  multiplicity: Multiplicity;
  roles: NeighbourhoodRole[];
  calculated: boolean;
  status: MappingStatus | null;
  /** Set when the relationship is owned by a supertype of a concept in view. */
  inheritedFrom?: string | null;
  description?: string | null;
}

export interface NeighbourhoodGroup {
  id: string;
  /** The concept the fan-out starts from. */
  around: string;
  relationshipKey: string;
  label: string;
  count: number;
}

export interface Neighbourhood extends LayerSlice {
  center: string;
  concepts: NeighbourhoodConcept[];
  relationships: NeighbourhoodRelationship[];
  groups: NeighbourhoodGroup[];
  truncated: boolean;
  /** Distinct concepts within `depth` of the centre, groups expanded and nothing cut (centre included). */
  total?: number;
  /** Attributes were left out to keep the response within its size; `attributeCount` is the full count. */
  attributesTruncated?: true;
  /** Links were left out as well; `relationshipTotal` is their number before the cut. */
  relationshipsTruncated?: true;
  relationshipTotal?: number;
}

export interface NeighbourhoodQuery {
  depth?: 1 | 2 | 3;
  limit?: number;
  /** A group id from `groups`, to return its members. */
  expand?: string;
}

// --- GET /business/hierarchy (BO.7) ---------------------------------------------

/** One row of a hierarchy level; a concept with several parents is listed under each. */
export interface HierarchyNode {
  name: string;
  displayName: string | null;
  children: number;
  descendants: number;
  parents: string[];
}

/** The layer fields come from the X-Layer-Truncated and X-Layer-Totals headers. */
export interface HierarchyLevel extends LayerSlice {
  rows: HierarchyNode[];
  /** Rows of the level before `limit` (the X-Total-Count header). */
  total: number;
}

// --- GET /business/search (BO.8) ------------------------------------------------

export type BusinessSearchType = 'concept' | 'relationship' | 'kpi' | 'rule';
export type BusinessSearchMatch = 'meaning' | 'name' | 'synonym' | 'sentence';

export const BUSINESS_SEARCH_TYPES: BusinessSearchType[] = ['concept', 'relationship', 'kpi', 'rule'];
/** Shortest query the API accepts. */
export const BUSINESS_SEARCH_MIN_QUERY = 2;
export const BUSINESS_SEARCH_MAX_QUERY = 200;

export interface BusinessSearchResult {
  type: BusinessSearchType;
  /** Concept name, relationship `Owner.name`, KPI name, or rule key. */
  key: string;
  title: string;
  subtitle: string | null;
  snippet: string | null;
  /** Normalised to (0, 1]. */
  score: number;
  matchedBy: BusinessSearchMatch;
  /** The concept to centre the graph on; null when there is none (an ontology rule). */
  concept: string | null;
}

export interface BusinessSearchResponse {
  results: BusinessSearchResult[];
  tookMs: number;
  /** `lexical` when search by meaning is unavailable: name matches only. */
  mode: 'hybrid' | 'lexical';
}

export interface BusinessSearchQuery {
  q: string;
  types?: BusinessSearchType[];
  /** 1 to 50; default 20. */
  limit?: number;
}

// --- helpers --------------------------------------------------------------------

function base(ontologyId: string): string {
  return `/ontologies/${enc(ontologyId)}/business`;
}

function queryString(params: Record<string, string | number | boolean | string[] | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length > 0) search.set(key, value.join(','));
      continue;
    }
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

// --- calls ------------------------------------------------------------------------

export function getBusinessModel(ontologyId: string): Promise<BusinessModelSummary> {
  return api.get<BusinessModelSummary>(base(ontologyId));
}

export function getConcept(ontologyId: string, name: string): Promise<ConceptDetail> {
  return api.get<ConceptDetail>(`${base(ontologyId)}/concepts/${enc(name)}`);
}

export function getConceptMapping(ontologyId: string, name: string): Promise<ConceptMappingResponse> {
  return api.get<ConceptMappingResponse>(`${base(ontologyId)}/concepts/${enc(name)}/mapping`);
}

export function getBusinessSummary(ontologyId: string): Promise<BusinessSummary> {
  return api.get<BusinessSummary>(`${base(ontologyId)}/summary`);
}

export function getBusinessOverview(ontologyId: string): Promise<BusinessOverview> {
  return api.get<BusinessOverview>(`${base(ontologyId)}/overview`);
}

/**
 * The first attributes of the named concepts (#512): 1 to 100 names, the
 * `concept` parameter once per name (a name can hold a comma).
 */
export function getConceptAttributes(ontologyId: string, names: string[]): Promise<ConceptAttributesResponse> {
  const search = new URLSearchParams();
  for (const name of [...new Set(names)].slice(0, ATTRIBUTES_MAX_CONCEPTS)) search.append('concept', name);
  return api.get<ConceptAttributesResponse>(`${base(ontologyId)}/attributes?${search.toString()}`);
}

export function listConcepts(ontologyId: string, query: ConceptListQuery = {}): Promise<ConceptListPage> {
  return api.get<ConceptListPage>(`${base(ontologyId)}/concepts${queryString({ ...query })}`);
}

export function getNeighbourhood(
  ontologyId: string,
  name: string,
  query: NeighbourhoodQuery = {},
): Promise<Neighbourhood> {
  return api.get<Neighbourhood>(`${base(ontologyId)}/concepts/${enc(name)}/neighbourhood${queryString({ ...query })}`);
}

/** The layer fields of a response that is a bare array; none when the layer is whole. */
function layerFromHeaders(headers: Headers): LayerSlice {
  if (headers.get('X-Layer-Truncated') !== 'true') return {};
  try {
    const totals = JSON.parse(headers.get('X-Layer-Totals') ?? '') as LayerTotals;
    return { layerTruncated: true, layerTotals: totals };
  } catch {
    return { layerTruncated: true };
  }
}

/** One level of the "kind of" hierarchy: the roots without `parent`. */
export async function getHierarchy(ontologyId: string, parent?: string, limit?: number): Promise<HierarchyLevel> {
  let header: string | null = null;
  let layer: LayerSlice = {};
  const rows = await api.get<HierarchyNode[]>(`${base(ontologyId)}/hierarchy${queryString({ parent, limit })}`, {
    onResponse: (res) => {
      header = res.headers.get('X-Total-Count');
      layer = layerFromHeaders(res.headers);
    },
  });
  const total = header === null ? NaN : Number(header);
  return { rows, total: Number.isFinite(total) ? total : rows.length, ...layer };
}

/**
 * Search by meaning (BO.8): grouped by the caller. 429 carries
 * `details.retryAfterSeconds`. Pass `signal` to drop a stale request.
 */
export function searchBusiness(ontologyId: string, query: BusinessSearchQuery, signal?: AbortSignal): Promise<BusinessSearchResponse> {
  return api.get<BusinessSearchResponse>(
    `${base(ontologyId)}/search${queryString({ q: query.q, types: query.types, limit: query.limit })}`,
    { signal },
  );
}

// --- Domains (SMQ.20, #483; used by SMQ.21) -------------------------------------

/** The name the API gives concepts without a domain in `summary` and the `domain` filter. */
export const UNASSIGNED_DOMAIN = 'Unassigned';
/** Most concepts one `domains/assign` call takes. */
export const MAX_ASSIGN_CONCEPTS = 500;
/** Longest domain name the API accepts. */
export const MAX_BUSINESS_DOMAIN_NAME = 60;
/** Longest domain description the API accepts. */
export const MAX_BUSINESS_DOMAIN_DESCRIPTION = 1000;

/** A domain of the ontology, with or without concepts. */
export interface BusinessDomain {
  name: string;
  description: string | null;
  /** Entity concepts in it. */
  concepts: number;
}

/** `GET /business/domains`: read from PostgreSQL, so it never lags a write. */
export interface BusinessDomains {
  /** Send it as If-Match on the domain writes. */
  layerVersion: number;
  /** In name order. */
  domains: BusinessDomain[];
  /** Entity concepts without a domain. */
  unassigned: number;
}

export interface DomainWriteResult {
  /** The layer version after the write: the If-Match of the next one. */
  layerVersion: number;
  /** Concepts whose domain changed. */
  changed: number;
  domains: BusinessDomain[];
}

export type DomainSuggestionScope = 'unassigned' | 'all';

/** One suggested placement of `POST /business/domains/suggest`. */
export interface ConceptDomainSuggestion {
  concept: string;
  displayName: string | null;
  currentDomain: string | null;
  domain: string;
  /** One short sentence from the AI; null for a domain taken from the semantic model. */
  reason: string | null;
  source: 'semantic_model' | 'ai';
  /** True when no concept of the ontology is in this domain yet. */
  newDomain: boolean;
}

export interface BusinessDomainSuggestion {
  layerVersion: number;
  suggestions: ConceptDomainSuggestion[];
  /** Entity concepts in scope that have no domain and got no suggestion. */
  unassigned: string[];
  domains: Array<{ name: string; existing: boolean; concepts: number }>;
  report: {
    fromModel: number;
    fromAi: number;
    dropped: number;
    /** The AI call failed twice: only the semantic model's domains are suggested. */
    fallback?: 'llm_error' | 'invalid_response';
    /** Why the AI was not asked although concepts were left. */
    skippedAi?: 'disabled';
    /** More concepts than one call places: the first 400 by name were sent. */
    truncated?: boolean;
    remaining?: number;
  };
  usage: { promptTokens: number; completionTokens: number };
}

/** `POST /business/seed { mode: 'fill_domains' }`: counts only. */
export interface DomainFillResult {
  mode: 'fill_domains';
  dryRun: boolean;
  /** Concepts that took the domain of their dataset. */
  filled: number;
  alreadyAssigned: number;
  /** Concepts whose dataset has no domain (or that read no single dataset). */
  noDatasetDomain: number;
  layerVersion: number;
}

export function getBusinessDomains(ontologyId: string): Promise<BusinessDomains> {
  return api.get<BusinessDomains>(`${base(ontologyId)}/domains`);
}

/** Add a domain, with or without concepts. `layerVersion` 0 before the first write. */
export function addBusinessDomain(ontologyId: string, domain: { name: string; description: string | null }, layerVersion: number): Promise<DomainWriteResult> {
  return api.post<DomainWriteResult>(`${base(ontologyId)}/domains`, domain, ifMatch(layerVersion));
}

/** Set the description of a domain, or take it away with `null`. */
export function describeBusinessDomain(ontologyId: string, domain: string, description: string | null, layerVersion: number): Promise<DomainWriteResult> {
  return api.post<DomainWriteResult>(`${base(ontologyId)}/domains/describe`, { domain, description }, ifMatch(layerVersion));
}

/** Set the domain of concepts (1 to 500 names), or clear it with `null`. All or nothing. */
export function assignConceptDomain(ontologyId: string, concepts: string[], domain: string | null, layerVersion: number): Promise<DomainWriteResult> {
  return api.post<DomainWriteResult>(`${base(ontologyId)}/domains/assign`, { concepts, domain }, ifMatch(layerVersion));
}

/** Rename a domain; when `to` is already a domain the two are merged. */
export function renameBusinessDomain(ontologyId: string, from: string, to: string, layerVersion: number): Promise<DomainWriteResult> {
  return api.post<DomainWriteResult>(`${base(ontologyId)}/domains/rename`, { from, to }, ifMatch(layerVersion));
}

/** Remove a domain: its concepts become unassigned; no concept is deleted. */
export function removeBusinessDomain(ontologyId: string, domain: string, layerVersion: number): Promise<DomainWriteResult> {
  return api.post<DomainWriteResult>(`${base(ontologyId)}/domains/remove`, { domain }, ifMatch(layerVersion));
}

/** Ask for domain suggestions. Can spend AI tokens; saves nothing. */
export function suggestBusinessDomains(ontologyId: string, scope: DomainSuggestionScope = 'unassigned'): Promise<BusinessDomainSuggestion> {
  return api.post<BusinessDomainSuggestion>(`${base(ontologyId)}/domains/suggest`, { scope });
}

/** Give each concept without a domain the domain of its one dataset in the semantic model. No AI call. */
export function fillDomainsFromSemanticModel(ontologyId: string): Promise<DomainFillResult> {
  return api.post<DomainFillResult>(`${base(ontologyId)}/seed`, { mode: 'fill_domains' });
}

/** True when the layer changed since the screen read it (409 on a domain write). */
export function isStaleLayer(err: unknown): boolean {
  if (!(err instanceof ApiError) || err.status !== 409) return false;
  const reason = (err.details as { reason?: string } | undefined)?.reason;
  return reason === 'stale' || reason === 'concurrent_write';
}

/** What every domain control says when the layer changed under it. The control reloads first. */
export const STALE_LAYER_MESSAGE = 'Someone else changed this business model. The latest version is loaded: check it, then try again.';

/** Why a domain name cannot be used; null when it can. The API checks again. */
export function domainNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'A domain needs a name.';
  if (trimmed.length > MAX_BUSINESS_DOMAIN_NAME) return `A name has at most ${MAX_BUSINESS_DOMAIN_NAME} characters.`;
  if (trimmed.toLowerCase() === UNASSIGNED_DOMAIN.toLowerCase()) return `"${UNASSIGNED_DOMAIN}" means no domain, so it cannot be a domain name.`;
  return null;
}

/** Plain words for a failed domain write. */
export function domainWriteError(err: unknown): string {
  if (isStaleLayer(err)) return STALE_LAYER_MESSAGE;
  if (err instanceof ApiError) {
    if (err.status === 428) return 'The page did not send the version it had loaded. Reload the page, then try again.';
    if (err.code === 'CONCEPTS_NOT_FOUND') {
      const unknown = (err.details as { unknown?: string[] } | undefined)?.unknown ?? [];
      const n = unknown.length;
      return n > 0
        ? `${n === 1 ? '1 concept is' : `${n.toLocaleString('en-US')} concepts are`} no longer in this ontology (${unknown.slice(0, 3).join(', ')}${n > 3 ? ', …' : ''}). Nothing was changed. Reload, then try again.`
        : 'Some of these concepts are no longer in this ontology. Nothing was changed. Reload, then try again.';
    }
    if (err.code === 'DOMAIN_NOT_FOUND') return 'That domain is no longer in this ontology. Reload to see the domains as they are now.';
    if (err.code === 'DOMAIN_EXISTS') {
      const existing = (err.details as { domain?: string } | undefined)?.domain;
      return existing ? `There is already a domain called ${existing}.` : 'There is already a domain with that name.';
    }
    if (err.code === 'DOMAIN_DESCRIPTION_TOO_LONG') return `A description has at most ${MAX_BUSINESS_DOMAIN_DESCRIPTION.toLocaleString('en-US')} characters.`;
    if (err.code === 'DOMAIN_UNCHANGED') return 'That is the name the domain already has.';
    if (err.code === 'DOMAIN_NAME_INVALID') return `A domain name has 1 to ${MAX_BUSINESS_DOMAIN_NAME} characters and cannot be "${UNASSIGNED_DOMAIN}".`;
    if (err.status === 403) return accessSentence(err.code) ?? 'You do not have permission to change domains.';
  }
  return err instanceof Error && err.message ? err.message : 'The change failed';
}

/** Plain words for a failed suggestion. */
export function domainSuggestError(err: unknown): string {
  if (err instanceof ApiError && err.status === 409 && err.code === 'LLM_NOT_CONFIGURED') {
    return 'No AI provider is set up, so domains cannot be suggested. An administrator adds one in Administration, LLM providers.';
  }
  if (err instanceof ApiError && isTooManyRequests(err)) {
    const seconds = (err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
    return typeof seconds === 'number' && seconds > 0
      ? `You asked for suggestions too many times. Try again in ${Math.ceil(seconds)} seconds.`
      : 'You asked for suggestions too many times. Try again in a minute.';
  }
  return err instanceof Error && err.message ? err.message : 'The suggestion failed';
}

/** Create the draft business model from the semantic model (BO.5, `ontologies:write`). */
export function seedBusinessModel(
  ontologyId: string,
  mode?: 'add_missing',
): Promise<BusinessModelSummary> {
  return api.post<BusinessModelSummary>(`${base(ontologyId)}/seed`, mode ? { mode } : {});
}

/** How the seed chose the key of a mapped concept (#508). */
export type SeedKeySource = 'primary_key' | 'unique_key' | 'relationship' | 'row';

/** Why `map_unmapped` left a concept without a mapping. */
export type MapUnmappedSkipReason = 'no_matching_dataset' | 'relationships_changed';

/** `POST /business/seed { mode: 'map_unmapped' }` (#508). */
export interface MapUnmappedResult {
  mode: 'map_unmapped';
  /** Concepts that had no mapping and now read a dataset of the semantic model. */
  mapped: Array<{ concept: string; dataset: string; keySource: SeedKeySource }>;
  skipped: Array<{ concept: string; reason: MapUnmappedSkipReason }>;
  layerVersion: number;
}

/**
 * Map the concepts that have no mapping at all to their dataset of the
 * semantic model (#508, `ontologies:write`). Deterministic; a concept that has
 * a mapping never changes. Nothing to map answers with an empty `mapped`.
 */
export function mapUnmappedConcepts(ontologyId: string): Promise<MapUnmappedResult> {
  return api.post<MapUnmappedResult>(`${base(ontologyId)}/seed`, { mode: 'map_unmapped' });
}

/**
 * The concept to open first in Explore: the most connected entity concept,
 * of one domain when given (`Unassigned` for none), or null when there is none.
 */
export async function getMostConnectedConcept(ontologyId: string, domain?: string): Promise<string | null> {
  const page = await listConcepts(ontologyId, { sort: 'degree', pageSize: 1, type: 'entity', domain });
  return page.items[0]?.name ?? null;
}

// --- Edit, validate, export, import (BO.4; used by BO.11) ----------------------

/** A problem of the validator (BO.3), with the concept it falls in (BO.4). */
export interface BusinessProblem {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  /** JSON pointer into the whole ontology or mapping document. */
  path: string;
  document: 'ontology' | 'mapping';
  /** Closest declared name, when a reference is unknown. */
  suggestion?: string;
  /** The concept (or concept mapping) the path falls in. */
  concept?: string;
  /** JSON pointer relative to that concept or concept mapping. */
  conceptPath?: string;
}

export interface ValidateResult {
  valid: boolean;
  problems: BusinessProblem[];
}

export interface ConceptWriteResult {
  concept: ConceptDetail;
  warnings: BusinessProblem[];
  layerVersion: number;
  /** The old name, when the write renamed the concept. */
  renamedFrom?: string;
  /** Other concepts whose references a rename rewrote. */
  rewritten?: string[];
}

export interface MappingWriteResult extends ConceptMappingResponse {
  warnings: BusinessProblem[];
  layerVersion: number;
}

export interface ImportRequest {
  mode: 'replace' | 'merge';
  dryRun?: boolean;
  /** Ossie ontology document: YAML or JSON text. */
  ontology: string;
  /** Optional Ossie mapping document: YAML or JSON text. */
  mapping?: string | null;
}

export interface ImportResult {
  dryRun: boolean;
  added: string[];
  changed: string[];
  removed: string[];
  /** What the import changes of the domains, by name (#1291). */
  domains?: { added: string[]; changed: string[]; removed: string[] };
  problems: BusinessProblem[];
  valid: boolean;
  layerVersion: number;
}

export type ExportFormat = 'yaml' | 'json';
export type ExportPart = 'ontology' | 'mapping';

/** A downloaded document: its text, the file name the server gave and its content type. */
export interface ExportedFile {
  text: string;
  fileName: string;
  contentType: string;
}

function ifMatch(version: number | undefined): RequestInit | undefined {
  return version === undefined ? undefined : { headers: { 'If-Match': `"${version}"` } };
}

/** Validate without saving (`ontologies:write`): a concept replacing `originalName`, or a concept mapping. */
export function validateBusiness(
  ontologyId: string,
  body: { concept?: Record<string, unknown>; originalName?: string; conceptMapping?: Record<string, unknown> },
): Promise<ValidateResult> {
  return api.post<ValidateResult>(`${base(ontologyId)}/validate`, body);
}

/** Replace (or rename) a concept. 409 when `version` is stale, 422 with `details.problems`. */
export function replaceConcept(ontologyId: string, name: string, document: Record<string, unknown>, version: number): Promise<ConceptWriteResult> {
  return api.put<ConceptWriteResult>(`${base(ontologyId)}/concepts/${enc(name)}`, document, ifMatch(version));
}

// --- The concept form (BF.3 #1230, BF.4 #1231): a concept with its attributes and relationships ---

export type ConceptValueKind = 'text' | 'integer' | 'decimal' | 'boolean' | 'date' | 'datetime';

/** What a concept has that the form does not show. A save leaves it as it is. */
export type ConceptFormHidden =
  | 'rules'
  | 'hierarchy'
  | 'derived_concept'
  | 'derived_attributes'
  | 'derived_relationships'
  | 'multi_role_relationships'
  | 'flags'
  | 'custom_value_types'
  | 'identifiers'
  | 'multiplicity'
  | 'wording'
  | 'attribute_synonyms'
  | 'annotations';

export interface ConceptFormAttributeInput {
  /** Technical name of an existing attribute; left out for a new one. */
  name?: string;
  displayName: string;
  valueKind: ConceptValueKind;
  description?: string | null;
  identifier?: boolean;
}

export interface ConceptFormRelationshipInput {
  /** Technical name of an existing relationship; left out for a new one. */
  name?: string;
  verb: string;
  /** Technical name of an existing concept or, with `createIfMissing`, the display name of a new one. */
  concept: string;
  createIfMissing?: boolean;
  description?: string | null;
}

export interface ConceptFormInput {
  displayName: string;
  domain?: string | null;
  description?: string | null;
  synonyms: string[];
  attributes: ConceptFormAttributeInput[];
  relationships: ConceptFormRelationshipInput[];
}

export interface ConceptFormView {
  name: string;
  displayName: string | null;
  domain: string | null;
  description: string | null;
  synonyms: string[];
  attributes: Array<{ name: string; displayName: string; valueKind: ConceptValueKind; description: string | null; identifier: boolean; mapped: boolean }>;
  relationships: Array<{ name: string; verb: string; concept: string; conceptDisplayName: string | null; description: string | null }>;
  notShown: ConceptFormHidden[];
  /** Send it as If-Match on the next write. The same as before after a save that changed nothing. */
  layerVersion: number;
  /** Technical names of the concepts a write created by name only (`createIfMissing`). */
  createdConcepts?: string[];
}

/** One problem of a compose write (422). `path` points into the request ("attributes[2].displayName"), or is empty. */
export interface ConceptFormProblem {
  path: string;
  message: string;
}

/** `GET /business/concepts/:name/compose`: a concept as the form shows it. */
export function getConceptForm(ontologyId: string, name: string): Promise<ConceptFormView> {
  return api.get<ConceptFormView>(`${base(ontologyId)}/concepts/${enc(name)}/compose`);
}

/** Create a concept with its attributes and relationships in one write. 409 when the layer version is stale, 422 with `details.problems`. */
export function composeConcept(ontologyId: string, input: ConceptFormInput, layerVersion: number): Promise<ConceptFormView> {
  return api.post<ConceptFormView>(`${base(ontologyId)}/concepts/compose`, input, ifMatch(layerVersion));
}

/** Edit the same. An attribute or relationship left out is removed, with its link to data; the rest of the mapping stays. */
export function recomposeConcept(ontologyId: string, name: string, input: ConceptFormInput, layerVersion: number): Promise<ConceptFormView> {
  return api.put<ConceptFormView>(`${base(ontologyId)}/concepts/${enc(name)}/compose`, input, ifMatch(layerVersion));
}

/** Replace the concept mapping. 409 when `version` is stale, 422 with `details.problems`. */
export function putConceptMapping(ontologyId: string, name: string, mapping: Record<string, unknown>, version?: number): Promise<MappingWriteResult> {
  return api.put<MappingWriteResult>(`${base(ontologyId)}/concepts/${enc(name)}/mapping`, mapping, ifMatch(version));
}

/** Import an Ossie ontology (and mapping) document; `dryRun` returns the diff and writes nothing. */
export function importBusiness(ontologyId: string, request: ImportRequest): Promise<ImportResult> {
  return api.post<ImportResult>(`${base(ontologyId)}/import`, request);
}

/** The starter ontology file (#1294): the examples of the Excel template, to edit and import. */
export async function downloadStarterOntology(format: 'yaml' | 'json'): Promise<void> {
  const response = await api.getRaw(`/ontologies/business/template?format=${format}`);
  const name = attachmentName(response.headers.get('Content-Disposition'), `knecta-ontology-starter.${format}`);
  saveBlob(await readBody(() => response.blob()), name);
}

/** The file name of a Content-Disposition header, or the fallback. */
export function attachmentName(header: string | null, fallback: string): string {
  const match = header ? /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header) : null;
  return match ? decodeURIComponent(match[1]) : fallback;
}

async function exported(endpoint: string, fallbackName: string, format: ExportFormat): Promise<ExportedFile> {
  const response = await api.getRaw(endpoint);
  return {
    text: await readBody(() => response.text()),
    fileName: attachmentName(response.headers.get('Content-Disposition'), fallbackName),
    contentType: response.headers.get('Content-Type') ?? (format === 'json' ? 'application/json' : 'application/yaml'),
  };
}

/** `GET /business/export`: the whole ontology or mapping document (`<ontology>.ontology.yaml`, `<ontology>.mapping.yaml`). */
export function exportBusiness(ontologyId: string, part: ExportPart, format: ExportFormat): Promise<ExportedFile> {
  return exported(`${base(ontologyId)}/export${queryString({ part, format })}`, `ontology.${part}.${format}`, format);
}

/** `GET /business/concepts/:name/export`: one concept (`<name>.yaml`). */
export function exportConcept(ontologyId: string, name: string, format: ExportFormat): Promise<ExportedFile> {
  return exported(`${base(ontologyId)}/concepts/${enc(name)}/export${queryString({ format })}`, `${fileStem(name)}.${format}`, format);
}

/** A safe file name stem, as the API makes it: letters, digits, dot, dash and underscore. */
function fileStem(name: string): string {
  const stem = name.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|_+$/g, '');
  return stem.length > 0 ? stem.slice(0, 120) : 'ontology';
}
