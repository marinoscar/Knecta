import { z } from 'zod';
import { component } from '../openapi/response-schema';
import { LastAnswerSchema, OntologyAccessSchema } from '../data-agent/data-agent.responses';

export const HomeOntologySchema = component(
  'HomeOntology',
  z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    conceptCount: z.number().nullable().describe('Business concepts; null when the ontology has no business model.'),
    datasetCount: z.number(),
    verifiedAnswerCount: z.number().describe('Verified queries with status `active`.'),
    valuesRefreshedAt: z.string().nullable().describe('Newest `refreshed_at` of its value-index stats; null when none or the index is off.'),
    outOfDate: z.boolean().describe('The ontology was built from a different version of its semantic model.'),
  }),
);

export const HomeRecentChatSchema = component(
  'HomeRecentChat',
  z.object({
    id: z.string(),
    name: z.string(),
    ontologyId: z.string(),
    ontologyName: z.string(),
    ontologyAccess: OntologyAccessSchema.describe('Whether you can ask in this chat, as in the chat itself.'),
    updatedAt: z.string(),
    lastAnswer: LastAnswerSchema.nullable(),
  }),
);

export const HomeAttentionItemSchema = component(
  'HomeAttentionItem',
  z.object({
    kind: z.enum(['ontology_out_of_date', 'no_llm_provider', 'semantic_model_run_failed', 'ontology_failed', 'ontology_needs_treatment', 'draft_concepts']),
    severity: z.enum(['info', 'error', 'warning']),
    entityId: z.string().nullable().describe('The entity to fix (semantic model or ontology); null for `no_llm_provider`.'),
    entityName: z.string().nullable(),
    at: z.string().nullable(),
    count: z.number().nullable().describe('How many (draft concepts, open breaking findings); null when the kind has no count.'),
  }),
);

export const HomeCountsSchema = component(
  'HomeCounts',
  z.object({
    connections: z.number().nullable(),
    semanticModels: z.number().nullable(),
    ontologies: z.number().nullable(),
    dataImports: z.number().nullable().describe('Your own data imports; an administrator counts every one.'),
  }),
);

export const HomeSetupRunSchema = component(
  'HomeSetupRun',
  z.object({
    id: z.string(),
    semanticModelName: z.string().nullable(),
    status: z.enum(['pending', 'planning', 'executing']),
    progress: z.object({
      done: z.number(),
      total: z.number(),
    }).nullable(),
  }),
);

export const HomeSetupSchema = component(
  'HomeSetup',
  z.object({
    step: z.enum(['model', 'ontology', 'connect']),
    connection: z.object({
      id: z.string(),
      name: z.string(),
    }).nullable().describe('Needs connections:read.'),
    run: HomeSetupRunSchema.nullable().describe('Needs semantic_models:read. The newest semantic model run still in progress.'),
  }),
);

export const HomeSummarySchema = component(
  'HomeSummary',
  z.object({
    state: z.enum(['ready', 'new', 'setup', 'nothing_shared']).describe('`ready`: an ontology can be asked; `new`: no connection yet; `setup`: on the way there; `nothing_shared`: you have access to no ontology and may not create one.'),
    defaultOntologyId: z.string().nullable(),
    ontologies: z.array(HomeOntologySchema).nullable().describe('Needs data_agent:read and ontologies:read. Ready ontologies available in the Data Agent, at most 20.'),
    recentChats: z.array(HomeRecentChatSchema).nullable().describe("Needs data_agent:read. The caller's own chats, at most 5, never benchmark chats."),
    attention: z.array(HomeAttentionItemSchema).nullable().describe('At most 5, most severe first, then newest. Each kind only with the permission that can fix it and level `edit` on the item: no_llm_provider (llm_providers:write), semantic_model_run_failed (semantic_models:generate), ontology_failed, ontology_out_of_date, draft_concepts (ontologies:write). ontology_needs_treatment needs ontologies:read and any access: the latest check-up of a ready ontology has open breaking findings (count); it replaces ontology_out_of_date for the same ontology.'),
    counts: HomeCountsSchema.nullable().describe('Only what you have access to. Each count is null without its read permission.'),
    canCreateConnections: z.boolean().describe('Whether you may create a connection.'),
    setup: HomeSetupSchema.nullable().describe('Only when state is not ready.'),
    sectionErrors: z.array(z.enum(['ontologies', 'counts', 'state', 'setup', 'recentChats', 'attention'])).describe('Sections that failed to compute; each is null in the response.'),
  }),
);
