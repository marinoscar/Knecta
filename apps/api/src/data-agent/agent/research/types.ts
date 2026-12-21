/**
 * Shared types of the Deep research mode (epic #333;
 * docs/specs/DATA_AGENT_RESEARCH.md section 3). The web app mirrors them in
 * `apps/web/src/types/index.ts`.
 *
 * This file holds the brief of the scope stage (DA4.9, #342). The later
 * stages add their types here (`LocatedSubQuestion`, `Finding`,
 * `ResearchReport`, ...).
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
