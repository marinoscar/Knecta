import type { LastAnswer } from '../../data-agent/utils/derive-last-answer';
import type { OntologyAccess } from '../../data-agent/data-agent.responses';

/** Response of `GET /api/home/summary` (HOME.2, #399). */

/** `nothing_shared`: the person has access to no ontology and may not create one (ACC.7, #1381). */
export type HomeState = 'new' | 'setup' | 'ready' | 'nothing_shared';

export type HomeSectionName = 'state' | 'ontologies' | 'recentChats' | 'attention' | 'counts' | 'setup';

export interface HomeOntology {
  id: string;
  name: string;
  description: string | null;
  /** Business concepts; null when the ontology has no business model. */
  conceptCount: number | null;
  datasetCount: number;
  /** Verified queries with status `active`. */
  verifiedAnswerCount: number;
  /** Newest `refreshed_at` of its value-index stats; null when none or the index is off. */
  valuesRefreshedAt: string | null;
  /** The ontology was built from a different version of its semantic model. */
  outOfDate: boolean;
}

export interface HomeRecentChat {
  id: string;
  name: string;
  ontologyId: string;
  ontologyName: string;
  ontologyAccess: OntologyAccess;
  updatedAt: string;
  lastAnswer: LastAnswer | null;
}

export type HomeAttentionKind =
  | 'no_llm_provider'
  | 'semantic_model_run_failed'
  | 'ontology_failed'
  | 'ontology_needs_treatment'
  | 'ontology_out_of_date'
  | 'draft_concepts';

export type HomeAttentionSeverity = 'error' | 'warning' | 'info';

export interface HomeAttentionItem {
  kind: HomeAttentionKind;
  severity: HomeAttentionSeverity;
  /** The entity to fix (semantic model or ontology); null for `no_llm_provider`. */
  entityId: string | null;
  entityName: string | null;
  at: string | null;
  /** How many (draft concepts, open breaking findings); null when the kind has no count. */
  count: number | null;
}

export interface HomeCounts {
  connections: number | null;
  semanticModels: number | null;
  ontologies: number | null;
  /** The caller's own; every one for an administrator. */
  dataImports: number | null;
}

export type HomeSetupStep = 'connect' | 'model' | 'ontology';

export interface HomeSetupRun {
  id: string;
  semanticModelName: string | null;
  status: 'pending' | 'planning' | 'executing';
  progress: { done: number; total: number } | null;
}

export interface HomeSetup {
  step: HomeSetupStep;
  connection: { id: string; name: string } | null;
  run: HomeSetupRun | null;
}

export interface HomeSummary {
  state: HomeState;
  defaultOntologyId: string | null;
  ontologies: HomeOntology[] | null;
  recentChats: HomeRecentChat[] | null;
  attention: HomeAttentionItem[] | null;
  counts: HomeCounts | null;
  canCreateConnections: boolean;
  setup: HomeSetup | null;
  sectionErrors: HomeSectionName[];
}
