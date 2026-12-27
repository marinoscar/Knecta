/**
 * Connecting data to an ontology that started from the business (BF.9, BF.10):
 * its semantic model once, then the matches a person confirmed in one write.
 */
import type { Ontology } from '../types';
import type { MappingStatus } from './businessOntology';
import { api } from './api';

export type MatchStrength = 'strong' | 'check' | 'none';

export interface DatasetAlternative {
  dataset: string;
  strength: MatchStrength;
  /** Codes; the words are in `components/ontologies/connect/connectText.ts`. */
  reasons: string[];
}

export interface AttributeSuggestion {
  attribute: string;
  displayName: string | null;
  field: string | null;
  strength: MatchStrength;
  reasons: string[];
}

export interface RelationshipSuggestion {
  name: string;
  verb: string;
  /** The concept it leads to. */
  concept: string;
  semanticRelationship: string | null;
  strength: MatchStrength;
  reasons: string[];
}

export interface DatasetSuggestion extends DatasetAlternative {
  attributes: AttributeSuggestion[];
  relationships: RelationshipSuggestion[];
}

export interface MappingSuggestion {
  concept: string;
  displayName: string | null;
  status: MappingStatus | null;
  /** Null when no dataset fits. */
  suggestion: DatasetSuggestion | null;
  alternatives: DatasetAlternative[];
}

export interface MappingSuggestionPage {
  items: MappingSuggestion[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface MappingSuggestionQuery {
  /** At most 100. Left out: every concept without data. One that has data is left out of the answer. */
  concepts?: string[];
  /** The dataset a person chose per concept, at most 100. */
  choices?: Array<{ concept: string; dataset: string }>;
  page?: number;
  pageSize?: number;
}

export interface ConfirmedMapping {
  concept: string;
  dataset: string;
  fields: Array<{ attribute: string; field: string }>;
  relationships: Array<{ name: string; semanticRelationship: string }>;
}

export interface MappingsApplied {
  layerVersion: number;
  connected: number;
  concepts: Array<{ name: string; status: MappingStatus | null }>;
}

/** A problem of a 422 `MAPPINGS_INVALID`. */
export interface MappingProblem {
  code: string;
  concept: string;
  dataset?: string;
  attribute?: string;
  field?: string;
  relationship?: string;
  semanticRelationship?: string;
  message: string;
}

export const SUGGESTIONS_PAGE_SIZE = 50;
export const SUGGESTIONS_MAX = 100;
/** Most concepts one write connects. */
export const APPLY_MAX = 500;

/** Once only. The graph is then built in the background: poll the ontology. */
export function connectSemanticModel(ontologyId: string, semanticModelId: string): Promise<Ontology> {
  return api.put<Ontology>(`/ontologies/${ontologyId}/semantic-model`, { semanticModelId });
}

/** Writes nothing. 30 requests per person and minute. */
export function suggestMappings(ontologyId: string, query: MappingSuggestionQuery = {}): Promise<MappingSuggestionPage> {
  return api.post<MappingSuggestionPage>(`/ontologies/${ontologyId}/business/mapping-suggestions`, query);
}

/** All or nothing, one version. 409 when the layer version is stale, 422 with `details.problems`. */
export function applyMappings(ontologyId: string, items: ConfirmedMapping[], layerVersion: number): Promise<MappingsApplied> {
  return api.post<MappingsApplied>(`/ontologies/${ontologyId}/business/mappings/apply`, { items }, { headers: { 'If-Match': `"${layerVersion}"` } });
}
