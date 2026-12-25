import type { LastAnswer } from '../../data-agent/utils/derive-last-answer';

/** Response of `GET /api/home/summary` (HOME.2, #399). */

export type HomeState = 'new' | 'setup' | 'ready';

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
  setup: HomeSetup | null;
  sectionErrors: HomeSectionName[];
}

// ─── Swagger schema ───

const nullable = <T extends Record<string, unknown>>(s: T) => ({ ...s, nullable: true });
const uuid = { type: 'string', format: 'uuid' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;

export const HOME_SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    state: { type: 'string', enum: ['new', 'setup', 'ready'] },
    defaultOntologyId: nullable(uuid),
    ontologies: {
      type: 'array',
      nullable: true,
      description: 'Needs data_agent:read and ontologies:read. Ready ontologies available in the Data Agent, at most 20.',
      items: {
        type: 'object',
        properties: {
          id: uuid,
          name: { type: 'string' },
          description: { type: 'string', nullable: true },
          conceptCount: { type: 'integer', nullable: true },
          datasetCount: { type: 'integer' },
          verifiedAnswerCount: { type: 'integer' },
          valuesRefreshedAt: nullable(dateTime),
          outOfDate: { type: 'boolean' },
        },
      },
    },
    recentChats: {
      type: 'array',
      nullable: true,
      description: "Needs data_agent:read. The caller's own chats, at most 5, never benchmark chats.",
      items: {
        type: 'object',
        properties: {
          id: uuid,
          name: { type: 'string' },
          ontologyId: uuid,
          ontologyName: { type: 'string' },
          updatedAt: dateTime,
          lastAnswer: {
            type: 'object',
            nullable: true,
            properties: {
              status: { type: 'string', enum: ['running', 'answered', 'cannot_answer', 'clarification', 'failed', 'stopped'] },
              mode: { type: 'string', enum: ['standard', 'deep_research'] },
              verified: { type: 'boolean' },
              caveatCount: { type: 'integer' },
            },
          },
        },
      },
    },
    attention: {
      type: 'array',
      nullable: true,
      description:
        'At most 5, most severe first, then newest. Each kind only with the permission that can fix it: ' +
        'no_llm_provider (llm_providers:write), semantic_model_run_failed (semantic_models:generate), ' +
        'ontology_failed, ontology_out_of_date, draft_concepts (ontologies:write). ' +
        'ontology_needs_treatment needs ontologies:read only: the latest check-up of a ready ontology has open breaking findings ' +
        '(count); it replaces ontology_out_of_date for the same ontology.',
      items: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: [
              'no_llm_provider',
              'semantic_model_run_failed',
              'ontology_failed',
              'ontology_needs_treatment',
              'ontology_out_of_date',
              'draft_concepts',
            ],
          },
          severity: { type: 'string', enum: ['error', 'warning', 'info'] },
          entityId: nullable(uuid),
          entityName: { type: 'string', nullable: true },
          at: nullable(dateTime),
          count: { type: 'integer', nullable: true },
        },
      },
    },
    counts: {
      type: 'object',
      nullable: true,
      description: 'Each count is null without its read permission.',
      properties: {
        connections: { type: 'integer', nullable: true },
        semanticModels: { type: 'integer', nullable: true },
        ontologies: { type: 'integer', nullable: true },
      },
    },
    setup: {
      type: 'object',
      nullable: true,
      description: 'Only when state is not ready.',
      properties: {
        step: { type: 'string', enum: ['connect', 'model', 'ontology'] },
        connection: {
          type: 'object',
          nullable: true,
          description: 'Needs connections:read.',
          properties: { id: uuid, name: { type: 'string' } },
        },
        run: {
          type: 'object',
          nullable: true,
          description: 'Needs semantic_models:read. The newest semantic model run still in progress.',
          properties: {
            id: uuid,
            semanticModelName: { type: 'string', nullable: true },
            status: { type: 'string', enum: ['pending', 'planning', 'executing'] },
            progress: {
              type: 'object',
              nullable: true,
              properties: { done: { type: 'integer' }, total: { type: 'integer' } },
            },
          },
        },
      },
    },
    sectionErrors: {
      type: 'array',
      description: 'Sections that failed to compute; each is null in the response.',
      items: { type: 'string', enum: ['state', 'ontologies', 'recentChats', 'attention', 'counts', 'setup'] },
    },
  },
} as const;
