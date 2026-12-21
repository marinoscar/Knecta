/**
 * Shared types of the Deep research mode (epic #333;
 * docs/specs/DATA_AGENT_RESEARCH.md section 3). The web app mirrors them in
 * `apps/web/src/types/index.ts`.
 *
 * This file holds the brief of the scope stage (DA4.9, #342) and the located
 * sub-question of the Locate stage (DA4.10, #343). The later stages add their
 * types here (`Finding`, `ResearchReport`, ...).
 */

export type AgentMode = 'standard' | 'deep_research';

/**
 * Whether data backs a concept. Set in code from the business read service
 * (`deriveStatus`), never typed by a model:
 * - `full`: mapped (`deriveStatus` status `mapped`);
 * - `partial`: partly mapped, or sources disagree (`partial`, `conflicting`),
 *   or a calculated concept (no status of its own);
 * - `none`: nothing mapped ("No data yet").
 * A value type takes the best status of the attributes that use it.
 */
export type ConceptStatus = 'full' | 'partial' | 'none';

export type ResearchConceptRole = 'measure' | 'entity' | 'attribute' | 'filter';

export interface ResearchBriefConcept {
  /** Unique concept name in the ontology. */
  name: string;
  displayName: string;
  role: ResearchConceptRole;
  /** Set by code from the read service. */
  status: ConceptStatus;
  /** Set by code, cut to 1,200 characters. */
  definition: string | null;
  /** `semantic_model` when the concept was seeded from the semantic model, else `business_model`. */
  source: 'business_model' | 'semantic_model';
}

export interface ResearchSubQuestion {
  /** 'sq1', 'sq2', ... assigned by code, in brief order. */
  id: string;
  /** Answerable by one query in principle. */
  text: string;
  purpose: string;
  /** Ids of earlier sub-questions. */
  dependsOn: string[];
  /** Names from `ResearchBrief.concepts`, each with data; read by Locate (#343). */
  concepts: string[];
}

export interface ResearchAlternative {
  label: string;
  interpretation: string;
}

export interface ResearchBrief {
  /** One sentence restating the question. */
  interpretation: string;
  concepts: ResearchBriefConcept[];
  /** What is counted, with the rules that define it. */
  population: string | null;
  timeScope: string | null;
  subQuestions: ResearchSubQuestion[];
  /** Concepts the question needs that are defined with nothing mapped (status `none`). */
  noData: string[];
  assumptions: string[];
  /** Present when the question has two or more readings the ontology supports: the run pauses as a clarification. */
  alternatives?: ResearchAlternative[];
  /** Removed by code because no tool (and no starting search) returned the concept. */
  dropped: { concepts: number; subQuestions: number };
  /** Concept tool calls the scope stage used (counted against `maxConceptToolCalls`). */
  toolCalls: number;
}

/** Why Locate marks a sub-question `not_answerable` (it is then not run). */
export type NotAnswerableReason = 'no_data_yet' | 'no_join_path' | 'input_truncated';

/** Fields a concept's mapping reads in one dataset: what a finding's evidence cites. */
export interface LocatedMapping {
  concept: string;
  dataset: string;
  /** Field names as the mapping expressions spell them, first-seen order; empty when none could be read. */
  fields: string[];
}

/**
 * Where the data of one sub-question is (DA4.10, #343). Built in code by
 * `locateSubQuestion`, never by a model; stored at `metadata.research.located[]`.
 */
export interface LocatedSubQuestion {
  subQuestionId: string;
  /** The sub-question's concepts, as the brief names them (all of them, read by Locate). */
  concepts: string[];
  /**
   * Brief concepts no sub-question names (a filter, a population rule): their
   * definitions go in every pack's Business terms block. Absent when none.
   */
  contextConcepts?: string[];
  /** One entry per concept and dataset its mapping reads (`MAPS_TO`), for concepts and context concepts. */
  mappings: LocatedMapping[];
  /** Pack dataset names (candidates and bridges); empty when not run. */
  datasets: string[];
  /** Pack metric names; empty when not run. */
  metrics: string[];
  /**
   * `none_needed`: one dataset, nothing to join; `resolved`: the resolver
   * connects the concepts' datasets; `no_path`: no declared join path does;
   * `not_checked`: the sub-question stopped before joins were resolved
   * (`no_data_yet`).
   */
  joinStatus: 'resolved' | 'none_needed' | 'no_path' | 'not_checked';
  /** Pack warnings and Locate's own (e.g. `concept_without_own_mapping:<name>`). */
  warnings: string[];
  notAnswerable?: { reason: NotAnswerableReason; detail: string };
}
