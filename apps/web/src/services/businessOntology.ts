// Business ontology API (epic #202): types and calls of the business layer
// endpoints under /api/ontologies/:id/business. Every business read or write
// of the web app goes through this one module, so the client follows the API
// in one place. Calls use the shared `api` client (web JWT, envelope unwrapped).
//
// Shapes: BO.4 (#206) `GET /business`, `GET /business/concepts/:name`;
// BO.5 (#207) `POST /business/seed`; BO.6 (#208) status on concepts and
// relationships; BO.7 (#209) the slice endpoints.
import { api } from './api';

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
    mappings: number;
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

// --- GET /business/summary (BO.7) ---------------------------------------------

export interface BusinessSummary {
  concepts: number;
  valueTypes: number;
  attributes: number;
  links: number;
  domains: Array<{ name: string; concepts: number; attention: { none: number; partial: number; conflicting: number } }>;
  domainLinks: Array<{ from: string; to: string; count: number }>;
  status: Record<MappingStatus, number>;
  notConnected: number;
  calculated: number;
}

// --- GET /business/overview (BO.7) --------------------------------------------

export interface BusinessOverview {
  names: string[];
  /** Index into `domains`, per concept. */
  domain: number[];
  degree: number[];
  /** Index into MAPPING_STATUSES (or -1 for none), per concept. */
  status: number[];
  domains: string[];
  /** Flat index pairs: [a0, b0, a1, b1, ...]. */
  links: number[];
}

// --- GET /business/concepts (BO.7) ---------------------------------------------

export interface ConceptListRow {
  name: string;
  displayName: string | null;
  domain: string | null;
  kindOf: string[];
  /** First 160 characters of the description. */
  summary: string | null;
  linkCount: number;
  attributeCount: number;
  status: MappingStatus | null;
  calculated: boolean;
}

export interface ConceptListQuery {
  page?: number;
  pageSize?: number;
  q?: string;
  domain?: string;
  status?: MappingStatus;
  kindOf?: string;
  calculated?: boolean;
  connected?: boolean;
  type?: 'entity' | 'value';
  sort?: 'name' | 'degree' | 'attributes';
}

export interface ConceptListPage {
  items: ConceptListRow[];
  total: number;
  page: number;
  pageSize: number;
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

export interface NeighbourhoodConcept extends ConceptListRow {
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

export interface Neighbourhood {
  center: string;
  concepts: NeighbourhoodConcept[];
  relationships: NeighbourhoodRelationship[];
  groups: NeighbourhoodGroup[];
  truncated: boolean;
}

export interface NeighbourhoodQuery {
  depth?: 1 | 2 | 3;
  limit?: number;
  /** A group id from `groups`, to return its members. */
  expand?: string;
}

// --- GET /business/hierarchy (BO.7) ---------------------------------------------

export interface HierarchyNode {
  name: string;
  displayName: string | null;
  children: number;
  descendants: number;
  parents: string[];
}

// --- helpers --------------------------------------------------------------------

function base(ontologyId: string): string {
  return `/ontologies/${enc(ontologyId)}/business`;
}

function queryString(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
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

export function getHierarchy(ontologyId: string, parent?: string): Promise<HierarchyNode[]> {
  return api.get<HierarchyNode[]>(`${base(ontologyId)}/hierarchy${queryString({ parent })}`);
}

/** Create the draft business model from the semantic model (BO.5, `ontologies:write`). */
export function seedBusinessModel(
  ontologyId: string,
  mode?: 'add_missing',
): Promise<BusinessModelSummary> {
  return api.post<BusinessModelSummary>(`${base(ontologyId)}/seed`, mode ? { mode } : {});
}

/**
 * The concept to open first in Explore: the most connected entity concept
 * (until BO.12 adds Domains), or null when the model has none.
 */
export async function getMostConnectedConcept(ontologyId: string): Promise<string | null> {
  const page = await listConcepts(ontologyId, { sort: 'degree', pageSize: 1, type: 'entity' });
  return page.items[0]?.name ?? null;
}
